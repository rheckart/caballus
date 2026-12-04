/**
 * Registration for the `/api/v1` layer, and the place seven of ADR 0016's
 * invariants are types rather than lint rules — because the type checker runs
 * on every keystroke and lint runs when something invokes it.
 *
 * 1. Every handler declares the authorization it requires. `route` takes it as
 *    a required argument and there is no overload without one, so omission
 *    does not compile.
 * 2. Every queueable mutation carries an idempotency key. `mutation` takes no
 *    schema at all — the payload is the contract's, and the key is added to it
 *    here — so a keyless mutation is not a thing anybody can write (ADR 0005).
 * 3. Every mutation answers with an `ApiResponse`, which only `answer.ts`
 *    builds — so a stored answer can be replayed exactly rather than
 *    approximately (ADR 0020).
 * 4. Every path is one the contract declares, and every handler answers the
 *    shape it promised. A path nothing serves is a type error rather than a
 *    404 at 6am, on this side and on the phone's (#26).
 * 5. Every write's authorization names a person. `mutation` takes
 *    `PersonAuthorization`, so the Board's — which resolves to the barn's
 *    tablet and to no actor — cannot be spelled on one (ADR 0022).
 * 6. Every read's authorization is settled by the session alone. `route` takes
 *    `ReadAuthorization`, so Shift Authority — half of which is a join against
 *    the `shiftId` a *payload* names — cannot be spelled on one (ADR 0010).
 *    And a write that does declare it must accept a `shiftId`, which the
 *    `auth` parameter's type below makes a condition of the path.
 * 7. Every endpoint says which Feature it belongs to, or that it belongs to
 *    none (ADR 0031). `feature` is a required field of the contract's `Read`
 *    and `Write`, so an endpoint added without deciding does not compile — and
 *    `mutation` refuses a write whose Feature the Organisation does not use
 *    before its handler runs, so no handler can forget to ask.
 *
 * The key is also *acted on* here rather than in handlers. `mutation` opens
 * the transaction, records the key inside it and hands the handler the scoped
 * handle — so a handler cannot opt out of dedupe and cannot forget it, which
 * is what ADR 0016 means by refusing to enforce an invariant in prose.
 */
import { Hono, type Context } from 'hono'
import { z } from 'zod'

import type { OrgId, OrgScopedDatabase } from '../../db/for-org'
import { sqliteIdempotency, type Idempotency, type Outcome } from '../../db/idempotency'
import {
  API_BASE,
  API_VERSION,
  UNSUPPORTED_API_VERSION,
  apiVersionOf,
} from '../../shared/api-client'
import {
  contract,
  type BatchEndpoint,
  type BatchPath,
  type Contract,
  type ReadPath,
  type Received,
  type ReceivedBatch,
  type RoutePath,
  type Sends,
  type SendsBatch,
  type SendsWrite,
  type StreamPath,
  type WritePath,
} from '../../shared/api-contract'
import { log, report } from '../observability'
import {
  anonymousContext,
  requestContext,
  UnknownRescue,
  type Actor,
  type RequestContext,
} from '../request-context'
import { rescueFor, UNKNOWN_RESCUE } from '../rescues'
import { organisationSettings } from '../organisation/settings'
import { holdsShiftAuthority } from '../shifts/authority'
import { featureNamed, isInUse, notUsedSentence, type Settings } from '../../shared/settings'
import { json, rebuild, type ApiResponse } from './answer'
import {
  authorize,
  describeAuthorization,
  type Authorization,
  type AnywhereAuthorization,
  type PersonAuthorization,
  type ReadAuthorization,
} from './authorization'
import { fingerprint } from './fingerprint'

/**
 * Reads only.
 *
 * A `route('POST', …)` would be a write with no schema and no idempotency key,
 * and it would be *shorter* to write than `mutation` — which is the exact
 * condition ADR 0016 exists to remove, since a rule whose violation is easier
 * to write than its observance does not survive contact with an agent under
 * context pressure. Every write goes through `mutation`, and there is no other
 * door.
 */
export type Method = 'GET'

export interface HandlerContext {
  readonly request: Request
  readonly params: Record<string, string>
  readonly context: RequestContext
}

/**
 * A read's handler. It answers the shape the contract promised for that path,
 * or a refusal — and it is the contract's schema on both ends of the wire, so
 * the client parses what this returns rather than asserting it (#26).
 */
export type Handler<TAnswer> = (
  ctx: HandlerContext,
) => ApiResponse<TAnswer> | Promise<ApiResponse<TAnswer>>

/**
 * What a write gets that a read does not: the transaction its effect belongs
 * in. It is the same one the idempotency key is recorded in, so a rollback
 * takes both — which is the guarantee, and it is structural rather than
 * remembered.
 */
export interface MutationContext extends HandlerContext {
  readonly db: OrgScopedDatabase
  /**
   * Registers post-commit side-effect work to run ONLY after `idempotency.once`
   * commits (`outcome.kind === 'performed'`). Replays never re-run hooks.
   * Returning an `ApiResponse` updates the stored idempotency response and
   * becomes the response sent to the client.
   */
  readonly afterCommit: (work: () => Promise<ApiResponse | void>) => void
}

/**
 * A write answers with something this layer built, and a read may answer with
 * anything.
 *
 * Not symmetry for its own sake: a write's answer is stored and handed to a
 * retry days later (ADR 0020), and only what `answer.ts` builds can be put back
 * together from the status and body that were stored. A read is answered once
 * and never replayed, so nothing there is claiming to reproduce it.
 */
export type MutationHandler<TInput, TAnswer> = (
  input: TInput,
  ctx: MutationContext,
) => ApiResponse<TAnswer> | Promise<ApiResponse<TAnswer>>

export type BatchHandler<TInput, TAnswer> = (
  input: TInput,
  ctx: HandlerContext,
) => ApiResponse<TAnswer> | Promise<ApiResponse<TAnswer>>

export type StreamHandler = (ctx: HandlerContext) => Response | Promise<Response>

/**
 * Minted on the phone before the first attempt, and the same on every retry
 * (ADR 0005). It is not an entity id, even where the two would coincide.
 *
 * Not exported: since #26 no endpoint declares its own payload schema, so
 * nothing outside this module has a use for the key's — which is the point.
 */
const idempotencyKey = z.uuid()

/**
 * What a given write may declare.
 *
 * `PersonAuthorization` on a path whose payload carries a `shiftId`, and
 * everything except Shift Authority on a path that does not — because half of
 * that check is a join against the Shift the payload names, and a write
 * declaring it without one would be a write nothing could resolve. ADR 0016's
 * rule again: an invariant is a type where it can be, and this one can be.
 */
export type MutationAuthorization<C extends Contract, P extends WritePath<C>> =
  Received<C, P> extends { readonly shiftId: string } ? PersonAuthorization : AnywhereAuthorization

/** The request schema for a write: what its contract accepts, and the key. */
function queueable<TShape extends z.ZodRawShape>(
  shape: TShape,
): z.ZodObject<TShape & { idempotencyKey: typeof idempotencyKey }> {
  return z.object({ ...shape, idempotencyKey })
}

/**
 * The API of one contract.
 *
 * Generic over it so that the tests of this module's own decisions bind a
 * contract of their own; the application binds the real one, which is the
 * default. A path the contract does not declare does not compile, on this side
 * as on the client's — that is the whole of #26's *a wrong path is a type
 * error, not a 404 at 6am*.
 */
export interface Api<C extends Contract> {
  /** Registers a read. The authorization argument is not optional. */
  route<P extends ReadPath<C>>(
    method: Method,
    path: P,
    auth: ReadAuthorization,
    handler: Handler<Sends<C, P>>,
  ): Api<C>

  /**
   * Registers a queueable write.
   *
   * There is no schema argument: the payload is the contract's `accepts`, and
   * the idempotency key is added to it here (ADR 0005). A write that forgot its
   * key is not something to catch — it is not something anybody can write.
   */
  mutation<P extends WritePath<C>>(
    path: P,
    auth: MutationAuthorization<C, P>,
    handler: MutationHandler<Received<C, P>, SendsWrite<C, P>>,
  ): Api<C>

  /** Registers an offline-sync batch dispatcher whose inner mutations hold per-item idempotency. */
  batch<P extends BatchPath<C>>(
    path: P,
    auth: PersonAuthorization,
    handler: BatchHandler<ReceivedBatch<C, P>, SendsBatch<C, P>>,
  ): Api<C>

  /** Registers a Server-Sent Events stream with session or kiosk authorization. */
  stream<P extends StreamPath<C>>(path: P, auth: ReadAuthorization, handler: StreamHandler): Api<C>

  /**
   * Every path the contract declares has a handler, or this throws.
   *
   * The other direction of #26's *a wrong path is a type error, not a 404 at
   * 6am*: registering a path nothing declares does not compile, and declaring
   * one nothing registers would otherwise be a 404 the phone meets first. The
   * application calls this once, after registration, so the failure is a
   * container that will not start rather than a volunteer's tick going nowhere.
   */
  sealed(): Api<C>

  fetch(request: Request): Response | Promise<Response>
}

/**
 * A segment that could be a version somebody once shipped, which is the only
 * kind of rejection worth a line on the log.
 *
 * Everything under the root that is not the served version gets the same 400,
 * deliberately: a client that forgot the version and one asking for a version
 * called `day` are the same request and deserve the same answer. But logging
 * all of them hands the internet a write primitive — `/api/.env`, `/api/config`
 * and the rest of the scanner's list would each leave a `warn` carrying a
 * string somebody else chose, on a box where the log is read over SSH (ADR
 * 0006). The shape is bounded so that what reaches the line is too.
 *
 * The cost is honest: a versionless path from our own client — `/api/day`,
 * from a call site that skipped the typed client — is answered but not logged.
 * That one is already a lint error (ADR 0016) and a rejection the caller sees.
 */
const VERSION_SHAPED = /^v\d{1,4}$/

/**
 * The largest body read for the sake of a log line. An unmatched path is
 * unauthenticated, and buffering whatever arrives on one is a cost this
 * endpoint should not be able to be made to pay. A queued tick is small JSON
 * (ADR 0007); nothing this exists to record comes anywhere near it.
 */
const MAX_REJECTED_BODY = 64 * 1024

/**
 * The key a rejected write was carrying, if it was a write and it was carrying
 * one — read here because nothing downstream will ever see this request.
 */
async function rejectedIdempotencyKey(request: Request): Promise<string | null> {
  if (request.method !== 'POST') return null

  const text = await boundedBody(request)
  if (text === null) return null
  const body: unknown = await new Response(text).json().catch(() => undefined)
  if (typeof body !== 'object' || body === null) return null

  const { idempotencyKey: key } = body as { idempotencyKey?: unknown }
  return typeof key === 'string' ? key : null
}

/**
 * The body, if it fits — read a chunk at a time against the cap rather than
 * trusting `content-length`, which is the requester's claim about itself and
 * is absent altogether from a chunked body. Over the cap the read is
 * abandoned: a log line is not worth holding whatever somebody chose to send.
 */
async function boundedBody(request: Request): Promise<string | null> {
  if (request.body === null) return null

  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_REJECTED_BODY) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/**
 * What the wrapper answers, and the second line it leaves behind.
 *
 * `mutation` has already logged that the key arrived. This says what the
 * server did with it, so that ADR 0007's question — *did the server see key X,
 * and what did it answer* — is one grep and not a reconstruction.
 */
function respond(
  outcome: Outcome,
  about: { route: string; key: string; requestId: string },
): ApiResponse {
  const line = { route: about.route, idempotencyKey: about.key, requestId: about.requestId }

  switch (outcome.kind) {
    case 'performed':
      log('info', 'mutation_answered', {
        ...line,
        outcome: 'performed',
        status: outcome.answered.status,
      })
      // Built here rather than passed through from the handler, which is what
      // makes the two branches below provably the same answer: one function,
      // one call site, and the store keeps a status and a body rather than a
      // response it would have to reproduce (#30).
      return rebuild(outcome.answered.body, outcome.answered.status)

    case 'replayed':
      // Not a warning. A replay is the retry queue working exactly as ADR 0005
      // intends, and a log that cries about it is a log nobody reads.
      log('info', 'mutation_answered', {
        ...line,
        outcome: 'replayed',
        status: outcome.answered.status,
        firstRecordedAt: outcome.recordedAt,
      })
      return rebuild(outcome.answered.body, outcome.answered.status)

    case 'reused':
      // One key, two different requests. Answering with the first response
      // would report success for a write nothing recorded, so it is refused —
      // and refused with a 409, which every client already reads as *stop
      // retrying, this will not become true*.
      log('warn', 'mutation_answered', {
        ...line,
        outcome: 'key_reused',
        status: 409,
        firstRoute: outcome.firstRoute,
        firstRecordedAt: outcome.recordedAt,
      })
      return json({ error: 'idempotency_key_reused' }, 409)

    case 'unfinished':
      log('warn', 'mutation_answered', {
        ...line,
        outcome: 'key_unfinished',
        status: 409,
        firstRecordedAt: outcome.recordedAt,
      })
      return json({ error: 'idempotency_key_unfinished' }, 409)
  }
}

/**
 * Where a request was actually sent, in the two forms this module needs it.
 *
 * The pattern is the same string for every horse in the barn, so a digest built
 * from it reads one key spent on `/horses/alfie/observations` and then on
 * `/horses/bramble/observations` as one request twice — and answers bramble
 * with alfie's response while nothing records it. ADR 0020 settles the rest:
 * `identity` carries the query and `route` does not, and the reasons are there
 * rather than restated here.
 */
interface Target {
  /** For the table and the log: the path as sent, without its query. */
  readonly route: string
  /** For the digest: the same path, decoded, with its query beside it. */
  readonly identity: Identity
}

/**
 * A request's *where*, canonicalised the way `fingerprint` canonicalises its
 * *what* — because the two halves of one digest cannot hold each other to
 * different standards. Key order in a body does not make a retry a conflict,
 * and neither may the spelling of a path: `/horses/al%66ie` and
 * `/horses/alfie` reach the same handler with the same `horseId`, so a client
 * that re-encodes its queue between attempts must not be handed a 409 its
 * write can never drain past (ADR 0005).
 *
 * The path is its decoded segments rather than a joined string, so that a
 * segment containing a slash cannot spell itself as two.
 */
interface Identity {
  readonly method: string
  readonly path: readonly string[]
  /** Sorted, for the same reason object keys are: order is not a difference. */
  readonly query: readonly (readonly [string, string])[]
}

function target(request: Request): Target {
  const url = new URL(request.url)
  const path = url.pathname.split('/').map(decodeSegment)
  const query = [...url.searchParams]
    .map(([name, value]): readonly [string, string] => [name, value])
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))

  return {
    route: `${request.method} ${url.pathname}`,
    identity: { method: request.method, path, query },
  }
}

/**
 * A path segment as the router will read it. A stray `%` is not an escape and
 * throws here rather than in the digest, so the segment stands as it arrived —
 * which is what the router matched on anyway.
 */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * Re-exported so a handler has one import and one door. What an answer may be
 * is decided in `answer.ts`, because a stored one has to be rebuildable from
 * what was stored (ADR 0020, #30).
 */
export { json, noContent, type ApiResponse } from './answer'

export interface ApiOptions<C extends Contract> {
  /**
   * How a request becomes a context. The default reads the organisation from
   * configuration and the actor from the session; a test supplies its own to
   * put somebody in the barn without signing them in.
   *
   * It may answer asynchronously, because the real one does: resolving the
   * actor is a session lookup and two indexed reads (ADR 0008).
   */
  readonly context?: (request: Request) => RequestContext | Promise<RequestContext>

  /**
   * Where a key is written down and looked up. The default is the table; a
   * test of this module's own decisions supplies the in-memory one, which is
   * the same contract and proves nothing about the index (ADR 0007).
   */
  readonly idempotency?: Idempotency

  /**
   * The endpoints this API serves, which the client reads to know their shapes
   * (#26). The default is the application's; a test of this module's decisions
   * binds one of its own rather than putting its fixtures in the real one.
   */
  readonly contract?: C

  /**
   * The second half of a Shift Authority check: does this actor hold `lead`,
   * `co_lead` or `acting_lead` on the Shift the payload names, or `roster`
   * (ADR 0010)?
   *
   * Injectable for the same reason `idempotency` is — a test of this module's
   * own decisions has no roster to join against — and defaulted to the real
   * one, so an application that forgets to pass it is still checked.
   */
  readonly shiftAuthority?: (
    orgId: OrgId,
    actor: Actor,
    shiftId: string,
  ) => boolean | Promise<boolean>

  /**
   * The Organisation's Settings, for refusing a write to a Feature it does not
   * use (ADR 0031). Injectable for the reason `shiftAuthority` is — a test of
   * this module's own decisions has no `orgs` row — and defaulted to the real
   * one. Asked only for a write that belongs to a Feature, so the rest of this
   * module's tests never reach it.
   */
  readonly settings?: (orgId: OrgId) => Settings | Promise<Settings>
}

/**
 * The application's API, against the contract it serves.
 *
 * Two signatures rather than a default type parameter: `createApi<Whatever>()`
 * with a default would compile and quietly serve the *real* contract, so a
 * handler could register a path the running server does not have — the type
 * saying yes while the runtime says something else, which is the shape of
 * failure ADR 0016 exists to make unrepresentable.
 */
export function createApi(
  options?: Omit<ApiOptions<typeof contract>, 'contract'>,
): Api<typeof contract>

/** The same, against a contract of the caller's — which it has to hand over. */
export function createApi<C extends Contract>(
  options: ApiOptions<C> & { readonly contract: C },
): Api<C>

export function createApi<C extends Contract>(options: Partial<ApiOptions<C>> = {}): Api<C> {
  const contextOf = options.context ?? requestContext
  const idempotency = options.idempotency ?? sqliteIdempotency()
  const overTheShift = options.shiftAuthority ?? holdsShiftAuthority
  const settingsOf = options.settings ?? organisationSettings
  // Sound because of the overloads above: without a contract argument the only
  // callable signature is the one that returns the real contract's API.
  const against = options.contract ?? (contract as unknown as C)
  const app = new Hono().basePath(API_BASE)

  /**
   * A host no rescue is mapped to is answered here, before anything resolves
   * a context (#112, ADR 0030): a 404 and a sentence, never the first rescue in
   * the map. `src/start.ts` answers the same request the same way before it
   * reaches this application at all; this is the same gate for whatever calls
   * the application directly, which is every test and nothing else.
   */
  app.use('*', async (c, next) => {
    if (rescueFor(c.req.raw) === null) {
      return json({ error: 'unknown_rescue', message: UNKNOWN_RESCUE }, 404)
    }
    await next()
    return undefined
  })

  /**
   * Nothing matched. Either the version does not claim this path, or the
   * request named a version this server does not serve — and those are
   * different facts that ADR 0010 requires different answers for, because *you
   * may not do this* and *your client is too old* produce very different things
   * on a phone in a barn.
   *
   * A queued write that comes back 404 looks like a mistyped path to whoever
   * reads the log; the same write told its version is gone is a bundle that
   * needs reloading, and no amount of retrying will change it. This is the
   * whole reason the version is in the path (ADR 0007).
   */
  app.notFound(async (c) => {
    const version = apiVersionOf(c.req.path)
    if (version !== null && version !== API_VERSION) {
      // 400 rather than 404, which this would otherwise be indistinguishable
      // from, and rather than 410 — a retired version and one from a client
      // ahead of this server both land here, and Gone is a lie about the
      // second. What the client needs is *stop retrying and reload*, which
      // every 4xx that is not 401 already says.
      if (VERSION_SHAPED.test(version)) await logVersionRejection(c, version)
      return json(
        { error: UNSUPPORTED_API_VERSION, supported: API_VERSION, received: version },
        400,
      )
    }
    return json({ error: 'not_found' }, 404)
  })

  /**
   * The rejection, on a line that answers what ADR 0007 asks of the log.
   *
   * A queued write turned away here never reaches `mutation`, so this is the
   * only place its idempotency key is ever written down — and "did the server
   * ever see key X" is the question this log exists for. The request id and
   * org put it beside the denial `register` logs, so the two can be read as
   * one request rather than two unrelated lines.
   */
  async function logVersionRejection(c: Context, version: string): Promise<void> {
    // `anonymousContext`, not `contextOf`. Two reasons, and the second is the
    // one that matters: this request was rejected before anything wanted to
    // know who sent it, so resolving an actor is a session lookup and two
    // scoped reads spent on a log line — and if the database is unreachable or
    // the signing secret is unset, that resolution *throws*, `onError` turns
    // it into a 500, and a stale client that needed `400 unsupported_api_version`
    // to know it must reload is handed a retryable error instead.
    const ctx = anonymousContext(c.req.raw)
    log('warn', 'unsupported_api_version', {
      route: `${c.req.method} ${c.req.path}`,
      received: version,
      supported: API_VERSION,
      idempotencyKey: await rejectedIdempotencyKey(c.req.raw),
      requestId: ctx.requestId,
      orgId: ctx.orgId,
    })
  }
  app.onError((error, c) => {
    // A path the gate above does not cover — the not-found handler logging a
    // version it does not serve — meeting a host nobody mapped. The same 404.
    if (error instanceof UnknownRescue) {
      return json({ error: 'unknown_rescue', message: UNKNOWN_RESCUE }, 404)
    }
    report(error, { route: `${c.req.method} ${c.req.path}` })
    return json({ error: 'internal_error' }, 500)
  })

  /**
   * Registration, for any method. Not exported: a read takes `route`, a write
   * takes `mutation`, and there is no third door.
   */
  function register(
    method: 'GET' | 'POST',
    path: RoutePath,
    auth: Authorization,
    handler: Handler<unknown>,
  ): Api<C> {
    app.on(method, path, async (c) => {
      const ctx = await contextOf(c.req.raw)
      // The whole context, because who is asking is a person *or* the barn's
      // tablet, and only one of those is an actor (ADR 0022).
      const decision = authorize(auth, ctx)
      if (decision.outcome === 'refused') {
        return deny(`${method} ${path}`, ctx, decision.wanted, decision.status)
      }
      return handler({ request: c.req.raw, params: c.req.param(), context: ctx })
    })
    return api
  }

  /**
   * The one refusal, and the one line it leaves behind.
   *
   * A denial is a structured log and never an audit row (ADR 0010): a table of
   * things that did not happen is a table nobody reads, and *why couldn't Terry
   * do that* wants to be a grep over SSH.
   *
   * The route is the pattern that was registered rather than the path that was
   * sent — a denial is decided before anything authenticated the caller, and
   * the segments of a matched path are still a stranger's string. What joins
   * this line to the rest of its request is `requestId`, which every line
   * carries.
   */
  function deny(route: string, ctx: RequestContext, wanted: string, status: 401 | 403) {
    log('warn', 'denied', { route, wanted, requestId: ctx.requestId, orgId: ctx.orgId })
    return json({ error: 'not_authorized', wanted }, status)
  }

  /** The paths that have a handler, for `sealed` to check the contract against. */
  const served = new Set<string>()

  function route<P extends ReadPath<C>>(
    method: Method,
    path: P,
    auth: Authorization,
    handler: Handler<Sends<C, P>>,
  ): Api<C> {
    served.add(`read:${path}`)
    return register(method, path, auth, handler as Handler<unknown>)
  }

  function mutation<P extends WritePath<C>>(
    path: P,
    auth: PersonAuthorization,
    handler: MutationHandler<Received<C, P>, SendsWrite<C, P>>,
  ): Api<C> {
    served.add(`write:${path}`)
    // The payload the contract declares, plus the key ADR 0005 puts on every
    // write. Built here rather than passed in, so there is one statement of
    // what this endpoint accepts and the phone is parsed against the same one
    // it was typed against (#26).
    const schema = queueable(against.writes[path].accepts.shape)

    return register('POST', path, auth, async (ctx) => {
      const body: unknown = await ctx.request.json().catch(() => undefined)
      const parsed = schema.safeParse(body)
      if (!parsed.success) {
        // Explicitly rejected and surfaced, never accepted and
        // misinterpreted (ADR 0007).
        return json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
      }

      // The shape constraint guarantees the key at the call site; inside the
      // generic it has to be named.
      // The Shift half of a Shift Authority check, resolved from the payload
      // and before the handler — because `authorize` settles being signed in
      // and nothing more, and a handler left to remember the join is the
      // invariant-in-prose ADR 0016 refuses. `MutationAuthorization` is what
      // guarantees the `shiftId` this reads is there.
      // Asked again rather than threaded through from `register`, because the
      // question is whether the *payload's* Shift settles what the session
      // could not — and `authorize` is a pure function of the two, so asking it
      // twice is cheaper than a second statement of the same rule. A scope the
      // endpoint named has already answered `allowed` and never reaches here.
      if (authorize(auth, ctx.context).outcome === 'over-the-shift-it-names') {
        const asking = ctx.context.actor
        const { shiftId } = parsed.data as { shiftId?: unknown }
        const held =
          asking !== null &&
          typeof shiftId === 'string' &&
          (await overTheShift(ctx.context.orgId, asking, shiftId))
        if (!held) {
          return deny(`POST ${path}`, ctx.context, describeAuthorization(auth), 403)
        }
      }

      // A write to a Feature this Organisation does not use, refused in words
      // and before the handler — after authorization, so 401 and 403 keep
      // meaning *who are you* and *you may not*, and before the key is
      // recorded, so switching the Feature back on lets the same tick through
      // rather than replaying a refusal for a policy that has since changed.
      const belongs = against.writes[path].feature
      if (belongs !== null && !isInUse(belongs, await settingsOf(ctx.context.orgId))) {
        const feature = featureNamed(belongs)
        log('info', 'feature_not_used', {
          route: `POST ${path}`,
          feature,
          requestId: ctx.context.requestId,
          orgId: ctx.context.orgId,
        })
        return json({ error: 'feature_not_used', feature, message: notUsedSentence(feature) }, 403)
      }

      const { idempotencyKey: key } = parsed.data as { idempotencyKey: string }
      // The path that was sent, not the pattern registered above — two
      // horses are two requests, and a digest that cannot tell them apart
      // answers the second with the first one's response.
      const { route, identity } = target(ctx.request)

      // Every mutation logs its key, actor, org and route, so that "did the
      // server ever see key X" is a grep over SSH (ADR 0007). This line is
      // written on arrival rather than on the way out, so it survives a
      // handler that throws — receipt is the half of the question that a
      // failed write still has to answer.
      log('info', 'mutation', {
        route,
        idempotencyKey: key,
        requiring: describeAuthorization(auth),
        actor: ctx.context.actor?.volunteerId ?? null,
        orgId: ctx.context.orgId,
        requestId: ctx.context.requestId,
      })

      let hooks: (() => Promise<ApiResponse | void>)[] = []

      const outcome = await idempotency.once(
        {
          orgId: ctx.context.orgId,
          key,
          route,
          fingerprint: fingerprint(identity, parsed.data),
        },
        // The store is handed the two fields it keeps, not a response: a body
        // can be read only once, and the thing that gets stored has to be the
        // thing the caller is handed back (#30).
        async (db) => {
          hooks = []
          // `schema` is this path's `accepts` with the key added, so what it
          // parsed *is* `Received`. Inside the generic that is a fact about
          // `queueable` that the checker cannot follow, so it is said here
          // once rather than being unsaid at every call site.
          const answered = await handler(parsed.data as Received<C, P>, {
            ...ctx,
            db,
            afterCommit(work) {
              hooks.push(work)
            },
          })
          return { status: answered.status, body: await answered.text() }
        },
      )

      if (outcome.kind === 'performed' && hooks.length > 0) {
        let finalAnswered = outcome.answered
        for (const work of hooks) {
          const next = await work()
          if (next !== undefined) {
            finalAnswered = { status: next.status, body: await next.text() }
          }
        }
        if (finalAnswered !== outcome.answered) {
          await idempotency.updateAnswer(ctx.context.orgId, key, finalAnswered)
        }
        return respond(
          { ...outcome, answered: finalAnswered },
          { route, key, requestId: ctx.context.requestId },
        )
      }

      return respond(outcome, { route, key, requestId: ctx.context.requestId })
    })
  }

  function batch<P extends BatchPath<C>>(
    path: P,
    auth: PersonAuthorization,
    handler: BatchHandler<ReceivedBatch<C, P>, SendsBatch<C, P>>,
  ): Api<C> {
    served.add(`batch:${path}`)
    const batchDef = against.batches?.[path] as BatchEndpoint | undefined
    if (batchDef === undefined) {
      throw new Error(`No batch endpoint is declared at ${path}. Add it to the API contract.`)
    }

    return register('POST', path, auth, async (ctx) => {
      const body: unknown = await ctx.request.json().catch(() => undefined)
      const parsed = batchDef.accepts.safeParse(body)
      if (!parsed.success) {
        return json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
      }

      const belongs = batchDef.feature
      if (belongs !== null && !isInUse(belongs, await settingsOf(ctx.context.orgId))) {
        const feature = featureNamed(belongs)
        return json({ error: 'feature_not_used', feature, message: notUsedSentence(feature) }, 403)
      }

      return handler(parsed.data as ReceivedBatch<C, P>, ctx)
    })
  }

  function stream<P extends StreamPath<C>>(
    path: P,
    auth: ReadAuthorization,
    handler: StreamHandler,
  ): Api<C> {
    served.add(`stream:${path}`)
    return register('GET', path, auth, handler as Handler<unknown>)
  }

  /** Every declared path has a handler, or the application does not start. */
  function sealed(): Api<C> {
    const declared = [
      ...Object.keys(against.reads).map((p) => `read:${p}`),
      ...Object.keys(against.writes).map((p) => `write:${p}`),
      ...Object.keys(against.batches ?? {}).map((p) => `batch:${p}`),
      ...Object.keys(against.streams ?? {}).map((p) => `stream:${p}`),
    ]
    const unserved = declared.filter((key) => !served.has(key))
    if (unserved.length > 0) {
      throw new Error(
        `The contract declares ${unserved.join(', ')}, and nothing serves ${
          unserved.length === 1 ? 'it' : 'them'
        }. Register a handler, or take the endpoint out of the contract.`,
      )
    }
    return api
  }

  const api: Api<C> = {
    route,
    mutation,
    batch,
    stream,
    sealed,
    fetch(request) {
      return app.fetch(request)
    },
  }

  return api
}
