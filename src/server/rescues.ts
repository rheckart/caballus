/**
 * Which rescue a request is for: the host it arrived at (#112, ADR 0030).
 *
 * **`RESCUES` is one piece of configuration, keyed by host.** JSON, validated
 * once and failing loudly on a malformed value, mapping every host this
 * deployment answers at to the organisation behind it:
 *
 *   RESCUES={"freedom-hill.caballus.tech":{"orgId":"01a0…"},"localhost:3000":{"orgId":"…"}}
 *
 * A rescue's whole configuration is one entry — its organisation, its kiosk
 * token, whether it may text (#113) — so whatever else becomes one per rescue
 * joins that entry rather than becoming a second map keyed some other way:
 *
 *   {"freedom-hill.caballus.tech":{"orgId":"01a0…","boardToken":"…","sms":true}}
 *
 * **Configuration, and deliberately not a column on `orgs`.** The `orgs` policy
 * is keyed on `app.org_id`, so reading a host off it would be a read before the
 * tenant is known — an exemption in the policy catalogue for the one query
 * every request makes. And adding a rescue is meant to be a deploy, the way a
 * migration is (ADR 0007), rather than a row anybody with database access can
 * insert.
 *
 * **The host chooses a door and never a person.** ADR 0008 forbids deriving
 * the tenant from a header, because a caller naming a tenant and being believed
 * is the impersonation vector. The host is not believed: the session still has
 * to resolve to an Account of the rescue it names, and since #111 an Account
 * belongs to exactly one, so a rescue-A cookie at rescue B's host is nobody.
 *
 * **A key is the `Host` header exactly** — lowercased, port included. A browser
 * sends no port for the scheme's default, so a production key is
 * `freedom-hill.caballus.tech`, and a development key is `localhost:3000`. Only `Host` is
 * read, never `X-Forwarded-Host`: Traefik passes the original `Host` through,
 * and a forwarded header is whatever the client chose to write.
 */
import { z } from 'zod'

import { API_ROOT } from '../shared/api-client'

/**
 * Per-Organisation Twilio messaging sender credentials (ADR 0033, amending
 * ADR 0028/0030). Keeping these in `RESCUES` keeps carrier secrets out of each
 * Organisation's SQLite database and therefore out of Litestream backups.
 */
export interface SmsSenderConfig {
  readonly accountSid: string
  readonly authToken: string
  readonly fromNumber?: string | undefined
  readonly messagingServiceSid?: string | undefined
}

/**
 * One rescue's configuration — the secrets and switches that are one per
 * rescue (#113, ADR 0030, ADR 0033). Facts somebody might reasonably correct,
 * like where the barn is, are columns on `orgs` instead; what lives here is
 * what only a deploy should change.
 */
export interface Rescue {
  readonly host: string
  readonly orgId: string
  /**
   * The barn tablet's kiosk token (ADR 0022, amended by ADR 0030), or `null`
   * for a rescue with no kiosk. One per rescue, so rescue A's tablet presenting
   * its token at rescue B's host is refused.
   */
  readonly boardToken: string | null
  /**
   * Whether and how this Organisation sends Urgent SMS (ADR 0028, ADR 0033):
   * - An `SmsSenderConfig` object gives this Organisation its own 10DLC Twilio
   *   account/subaccount and sender number or messaging service SID.
   * - Legacy boolean `true` falls back to process-wide `TWILIO_*` env vars.
   * - `false` (default) refuses every Urgent Send cleanly.
   * Sign-in by text via Twilio Verify is platform-wide and untouched (ADR 0029).
   */
  readonly sms: boolean | SmsSenderConfig
}

export function isSmsSenderConfig(value: boolean | SmsSenderConfig): value is SmsSenderConfig {
  return typeof value === 'object' && value !== null
}

// `guid` rather than `uuid`: Postgres takes any 8-4-4-4-12 hex, and RFC 9562's
// version digit is not a fact about which rescue this is.
//
// A kiosk token short enough to guess is a feed grid anybody can read; the
// floor is the 32 bytes `.env.example` tells an operator to generate, as
// base64url, with room below it for a hand-made one. base64url and nothing
// else, which is also what keeps a quote or a dollar sign out of a line compose
// reads — and `deploy/render-env.sh` checks the same pattern, so the render and
// the application cannot disagree about a token.
const KIOSK_TOKEN = /^[A-Za-z0-9_-]{24,}$/
const ENV_SAFE_VALUE = /^[^\s']+$/
const smsSenderSchema = z
  .object({
    accountSid: z.string().min(1).regex(ENV_SAFE_VALUE, 'invalid accountSid'),
    authToken: z.string().min(1).regex(ENV_SAFE_VALUE, 'invalid authToken'),
    fromNumber: z.string().min(1).regex(ENV_SAFE_VALUE, 'invalid fromNumber').optional(),
    messagingServiceSid: z
      .string()
      .min(1)
      .regex(ENV_SAFE_VALUE, 'invalid messagingServiceSid')
      .optional(),
  })
  .strict()
  .refine(
    (sender) => sender.fromNumber !== undefined || sender.messagingServiceSid !== undefined,
    'sms sender requires fromNumber or messagingServiceSid',
  )

const entry = z
  .object({
    orgId: z.guid(),
    boardToken: z
      .string()
      .regex(KIOSK_TOKEN, 'a kiosk token is at least 24 base64url characters')
      .optional(),
    sms: z.union([z.boolean(), smsSenderSchema]).optional(),
  })
  .strict()

/**
 * A host as a browser sends it: a name, optionally a port, and nothing else —
 * no scheme, no path, no uppercase. A key that could never equal a `Host`
 * header is a rescue nobody can reach, and saying so at boot beats finding out
 * from a volunteer.
 */
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/

const map = z
  .record(
    z
      .string()
      .regex(
        HOST,
        'a key is a host as the browser sends it, like freedom-hill.caballus.tech or localhost:3000',
      ),
    entry,
  )
  .refine((rescues) => Object.keys(rescues).length > 0, 'RESCUES names no rescue at all')
  // One host per rescue. A rescue's origin — the link in a text it sends — is
  // its host, and two hosts for one organisation would make that a guess.
  .refine((rescues) => {
    const ids = Object.values(rescues).map((rescue) => rescue.orgId.toLowerCase())
    return new Set(ids).size === ids.length
  }, 'RESCUES maps two hosts to the same organisation')

/** A configuration that will not parse — thrown, so the process refuses to serve. */
export class MalformedRescues extends Error {}

/**
 * Parses `RESCUES`, or throws saying why.
 *
 * Exported for `deploy/render-env.sh`'s twin and for the tests; the
 * application reads it through `rescues()` below.
 */
export function parseRescues(raw: string | undefined): ReadonlyMap<string, Rescue> {
  if (raw === undefined || raw.trim() === '') {
    throw new MalformedRescues('RESCUES is not set: no host is mapped to a rescue')
  }
  // `render-env.sh` writes the map single-quoted, so compose and Node read its
  // double quotes literally (#116). Both strip the quotes; a reader that did
  // not would hand this the quotes too, and the map is unwrapped rather than
  // refused, because the failure would be every rescue at once.
  const unwrapped = /^'.*'$/s.test(raw.trim()) ? raw.trim().slice(1, -1) : raw
  let json: unknown
  try {
    json = JSON.parse(unwrapped)
  } catch {
    throw new MalformedRescues('RESCUES is not JSON')
  }
  const parsed = map.safeParse(json)
  if (!parsed.success) {
    throw new MalformedRescues(`RESCUES is malformed: ${z.prettifyError(parsed.error)}`)
  }
  return new Map(
    Object.entries(parsed.data).map(([host, rescue]) => [
      host,
      {
        host,
        orgId: rescue.orgId,
        boardToken: rescue.boardToken ?? null,
        sms: rescue.sms ?? false,
      },
    ]),
  )
}

let injected: ReadonlyMap<string, Rescue> | null = null
let cached: {
  readonly raw: string | undefined
  readonly value: ReadonlyMap<string, Rescue>
} | null = null

/**
 * Every rescue this deployment serves.
 *
 * Parsed on first use and kept, which is *once at startup* for a process that
 * serves a request as soon as it boots — and `src/start.ts`'s gate is the
 * first thing every request meets. Re-parsed only if the variable itself
 * changed, which in a running container it does not.
 */
export function rescues(): ReadonlyMap<string, Rescue> {
  if (injected !== null) return injected
  const raw = process.env.RESCUES
  if (cached === null || cached.raw !== raw) cached = { raw, value: parseRescues(raw) }
  return cached.value
}

/**
 * Puts a map in place of configuration, or `null` to go back to it — the
 * seam `setEmailTransport` already is, so a test names its rescues rather than
 * writing JSON into the environment.
 */
export function setRescues(replacement: ReadonlyMap<string, Rescue> | null): void {
  injected = replacement
}

/**
 * The host a request arrived at, as `RESCUES` keys it.
 *
 * The `Host` header, and the URL's host only when there is no header at all —
 * which is a `Request` built in-process by a test, never one off the wire:
 * Node's server always has the header, and it is what it builds the URL from.
 */
export function hostOf(request: Request): string {
  const header = request.headers.get('host')
  const host = header ?? new URL(request.url).host
  return host.toLowerCase().replace(/\.$/, '').replace(/\.:/, ':')
}

/** The rescue this request knocked at, or `null` for a host nobody mapped. */
export function rescueFor(request: Request): Rescue | null {
  return rescues().get(hostOf(request)) ?? null
}

/**
 * The rescue an organisation is, for the code that has an `OrgId` in hand and
 * no request — a send fanning out, a composer naming a link. One host per
 * rescue (the map refuses two), so the answer is unambiguous.
 */
export function rescueOfOrg(orgId: string): Rescue | null {
  for (const rescue of rescues().values()) if (rescue.orgId === orgId) return rescue
  return null
}

/**
 * Resolves the Twilio sender credentials configured for an Organisation, or
 * `null` when texting is unconfigured/disabled for that Organisation.
 */
export function smsSenderOfOrg(orgId: string): SmsSenderConfig | null {
  const rescue = rescueOfOrg(orgId)
  if (rescue === null) return null
  if (isSmsSenderConfig(rescue.sms)) return rescue.sms
  if (rescue.sms !== true) return null

  const accountSid = (process.env.TWILIO_ACCOUNT_SID ?? '').trim()
  const authToken = (process.env.TWILIO_AUTH_TOKEN ?? '').trim()
  const fromNumber = (process.env.TWILIO_FROM_NUMBER ?? '').trim()
  if (accountSid === '' || authToken === '' || fromNumber === '') return null
  return { accountSid, authToken, fromNumber }
}

/**
 * Where a rescue is reached, as the start of a link (#113): `https://` and its
 * host, or `http://` for a development box on `localhost`, which has no
 * certificate. The link in a text a rescue sends names this, so a Short sent
 * at rescue B links to B's own `/shifts`.
 */
export function originOf(rescue: Rescue): string {
  const name = rescue.host.replace(/:[0-9]+$/, '')
  const local = name === 'localhost' || name === '127.0.0.1'
  return `${local ? 'http' : 'https'}://${rescue.host}`
}

/** The sentence an unmapped host is answered with, on every surface. */
export const UNKNOWN_RESCUE =
  'No rescue is served at this address. Check the address you were given by your rescue.'

/**
 * The answer to a request at a host nobody mapped: a 404 and a sentence, never
 * the first rescue in the map. Defaulting would hand somebody who mistyped a
 * subdomain a sign-in screen for a rescue they do not belong to.
 *
 * JSON under the API root, where the phone's client reads a body; plain text
 * everywhere else, including a server function, whose caller shows the text.
 */
export function unknownRescueResponse(request: Request): Response {
  const path = new URL(request.url).pathname
  if (path === API_ROOT || path.startsWith(`${API_ROOT}/`)) {
    return Response.json({ error: 'unknown_rescue', message: UNKNOWN_RESCUE }, { status: 404 })
  }
  return new Response(UNKNOWN_RESCUE, {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}
