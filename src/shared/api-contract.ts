/**
 * What the API is, in one place both sides read.
 *
 * ADR 0016 bans `/api/` path literals on a premise — *with a typed client
 * nobody has a reason to write the path* — and the skeleton (#22) landed the
 * ban without the typing: the client took any `` `/${string}` `` and asserted
 * whatever shape the caller named. This is the thing that makes the premise
 * true. A path that is not below is a type error on both sides, and the answer's
 * shape is one schema rather than a server's object literal and a client's `as`.
 *
 * **Hand-written Zod, not generated from the tables** (ADR 0007). A wire shape
 * and a column are different things that happen to agree today: the schema is
 * what the phone in the barn is promised, and it should change when somebody
 * decides it changes rather than when a migration runs.
 *
 * The schema is the *contract*, so it is also what the client parses an answer
 * with. That is the whole of "no `as T`": the type comes from the schema, and
 * so does the check that the thing on the wire matches it.
 */
import { z } from 'zod'

import { ALERT_KINDS } from './alerts'
import { ATTENDANCE_CATEGORIES, ATTESTATION_RELATIONSHIPS } from './attendance'
import { DOMAIN_SCOPES } from './domain-scopes'
import { ROUTES } from './feed-schedule'
import { ITEM_OUTCOMES } from './item-outcomes'
import {
  ITEM_KINDS,
  TASK_ASSIGNMENT_STANCES,
  TASK_PERIODS,
  TASK_PRIORITIES,
  TASK_SUBJECT_KINDS,
} from './materialization'
import { MEASUREMENT_KINDS, MEASUREMENT_METHODS } from './measurements'
import { OBSERVATION_DISPOSITIONS, OBSERVATION_SUBJECT_KINDS } from './observations'
import {
  HORSE_BATCH_SKIPS,
  MOST_AT_ONCE,
  VOLUNTEER_BATCH_SKIPS,
  type VolunteerBatchAct,
} from './batch'
import { PRODUCT_KINDS } from './products'
import { ROLES } from './roles'
import { ROSTER_GAPS } from './rostering'
import { FEATURE_LIST, SETTINGS, type FeatureGate } from './settings'
import { SETUP_STAGE_IDS } from './setup'
import { HERD_KINDS, MOST_SPACES_AT_ONCE, SPACE_KINDS } from './spaces'
import {
  MOST_IMAGE_BASE64_CHARS,
  WHITEBOARD_IMAGE_TYPES,
  WHITEBOARD_PANELS,
  WHITEBOARD_RECORDS,
} from './whiteboard'
import { STAFFING_GAPS } from './staffing'
import {
  ASSIGNABLE_POSITIONS,
  ROSTER_END_KINDS,
  ROSTER_ORIGINS,
  SHIFT_POSITIONS,
  SHIFT_STATES,
  STAFFING_MODES,
  WEEKDAYS,
  isTimeOfDay,
} from './shifts'
import {
  CONDITIONS,
  CONDITION_SCOPES,
  METRICS,
  STANCES,
  THRESHOLD_KINDS,
  THRESHOLD_SOURCES,
  UNRESOLVED_REASONS,
  WEATHER_PROVIDERS,
} from './weather'
import { isDayString, type DayString } from './time'

/**
 * A day the server resolved in the organisation's timezone (ADR 0007), branded
 * rather than `z.string()`.
 *
 * One definition for every endpoint that carries one, in either direction: a
 * contract promising `string` promises less than the code already keeps, and
 * seven copies of this custom check would be seven chances for one of them to
 * be laxer than the rest.
 */
export const dayOfTheOrganisation = z.custom<DayString>(
  (value) => typeof value === 'string' && isDayString(value),
  { message: 'not a YYYY-MM-DD day' },
)

/**
 * A path below the version — `/day`, not `/api/v1/day`.
 *
 * One definition, imported by the server's registration and the client alike.
 * Two copies of this is what #26 was filed about: they were the same today and
 * had nothing holding them together tomorrow.
 */
export type RoutePath = `/${string}`

/**
 * The `:name` segments of a path, as a union — `/horses/:horseId` gives
 * `'horseId'`, and a path with none gives `never`.
 *
 * ADR 0021 named this gap on purpose: it declared a parameterised path legal
 * in the contract and left the client unable to call one without the caller
 * writing the literal `:horseId`, deferred until an endpoint needed it. This
 * ticket's horse profile is that endpoint.
 */
export type PathParamNames<P extends string> = P extends `${string}:${infer Param}/${infer Rest}`
  ? Param | PathParamNames<`/${Rest}`>
  : P extends `${string}:${infer Param}`
    ? Param
    : never

/** The params object a path needs to be interpolated — `never` names give `Record<string, never>`, so a plain path takes none. */
export type PathParams<P extends string> = [PathParamNames<P>] extends [never]
  ? Record<string, never>
  : { readonly [K in PathParamNames<P>]: string }

/**
 * The Feature an endpoint belongs to, or `null` for none (ADR 0031).
 *
 * **Required on every entry, read and write alike**, so an endpoint added
 * without deciding is a type error rather than a write that goes on working
 * at an Organisation that switched its Feature off (ADR 0016, ADR 0021).
 * `mutation` refuses a write whose Feature is not in use before its handler
 * runs; a read still answers, because what was recorded is still history.
 */
export interface BelongsToAFeature {
  readonly feature: FeatureGate | null
}

/** A read: the path, the Feature it belongs to, and the shape of what it answers. */
export interface Read extends BelongsToAFeature {
  readonly answers: z.ZodType
}

/**
 * A write: what it takes, and what it answers.
 *
 * `accepts` is the payload *without* the idempotency key. The key is ADR 0005's
 * and belongs to every write alike, so the client adds it on the way out and
 * the server's registration adds it to the schema it parses with — neither
 * endpoint writes it down, and neither can forget it.
 *
 * An object, specifically, because that key has to be added to it.
 */
export interface Write extends BelongsToAFeature {
  readonly accepts: z.ZodObject<z.ZodRawShape>
  readonly answers: z.ZodType
  /**
   * **This write must never be queued** — ADR 0011's carve-out from ADR 0005,
   * restated by ADR 0018 as *the app queues when it is the ledger, and does not
   * queue when it is the medium*.
   *
   * A tick, an Attendance, an Observation are true whether or not the app knows
   * — the queue is transport for a fact that already exists in the world. A
   * Cover and a Drop are **not true until they arrive**: two volunteers each
   * looking at their own phone, each seeing that they have Thursday covered, is
   * a Thursday with nobody on it. So they are online-only writes, and the phone
   * says so plainly when one cannot be sent.
   *
   * Declared here rather than remembered by whoever builds the queue, because
   * the queue is a later ticket and this is the contract both sides read
   * (ADR 0021). The key still travels: it is what stops a double tap becoming
   * two Covers, which is a different problem from replaying one from a pocket
   * on Thursday.
   */
  readonly neverQueued?: true
}

/**
 * What any endpoint may answer instead of its own shape: a refusal, naming
 * itself. Every one this application sends is built by `json` at the API layer
 * — `not_authorized`, `not_found`, `invalid_request` — and the client reads
 * them as an `ApiError` rather than parsing them, so this is a type and not a
 * schema.
 */
export interface Failure {
  readonly error: string
}

export interface BatchEndpoint extends BelongsToAFeature {
  readonly accepts: z.ZodObject<z.ZodRawShape>
  readonly answers: z.ZodType
}

export interface StreamEndpoint extends BelongsToAFeature {
  readonly event: z.ZodType
}

/** The endpoints of one version, as both sides see them. */
export interface Contract {
  readonly reads: Readonly<Record<RoutePath, Read>>
  readonly writes: Readonly<Record<RoutePath, Write>>
  readonly batches?: Readonly<Record<RoutePath, BatchEndpoint>>
  readonly streams?: Readonly<Record<RoutePath, StreamEndpoint>>
}

/**
 * The day, in the organisation's timezone.
 *
 * The one endpoint the client cannot do without: a browser deriving its own day
 * is right for most of the year and wrong at the edges that matter, which is
 * ADR 0007's day-boundary rule seen from the phone.
 */
export const day = z.object({
  day: dayOfTheOrganisation,
  timeZone: z.string(),
  organisation: z.string(),
})

/** Every Setting's value, total (ADR 0031). */
export const organisationSettings = z.object(
  Object.fromEntries(SETTINGS.map((setting) => [setting, z.boolean()])) as {
    [S in (typeof SETTINGS)[number]]: z.ZodBoolean
  },
)

/**
 * Who the session says is asking.
 *
 * A Volunteer and their Domain Scopes, never an Account: ADR 0010 hangs
 * authorization off the person the barn knows, and the Better Auth user in the
 * middle is not a thing the phone has any use for.
 *
 * There is no signed-out shape here on purpose. A signed-out request gets the
 * explicit denial every other read gets — `401 not_authorized` — because a
 * body saying `{ signedIn: false }` would be a second way of expressing the
 * same fact, and the client would then have two of them to keep in step.
 */
export const me = z.object({
  volunteerId: z.string(),
  name: z.string(),
  /**
   * Your own contact details, which is **not** a hole in ADR 0017's redaction
   * (#68, ADR 0027). `behindRoster` on the people list protects *other
   * people's* details from a reader without `roster`; it was never about your
   * own, which you read on your own screen and now edit there.
   */
  email: z.string().nullable(),
  mobile: z.string().nullable(),
  /**
   * Your own texting state, in the two facts it is actually made of (#82).
   *
   * A screen offering *turn my texts back on* has to be able to say what is
   * true now, and *cleared the STOP but never consented* is a real state that
   * one boolean could not tell from *reachable*. Both are your own record, so
   * neither is a hole in ADR 0017's redaction for the same reason the address
   * above is not.
   */
  smsConsentAt: z.number().nullable(),
  smsStoppedAt: z.number().nullable(),
  domainScopes: z.array(z.enum(DOMAIN_SCOPES)),
  /**
   * The Organisation's Settings (ADR 0031), on the read the phone already
   * makes rather than a second call fired beside it — a navigation that drew
   * a Destination and then took it away would be #60's half-loaded screen.
   * What hides is cosmetic; the server refuses on its own.
   */
  settings: organisationSettings,
})

/** Server-composed shell navigation & surface capability flags (ADR 0033). */
export const shell = z.object({
  organisation: z.string(),
  me,
  groups: z.array(
    z.object({
      group: z.enum(['general', 'admin']),
      name: z.string(),
      destinations: z.array(
        z.object({
          to: z.string(),
          label: z.string(),
          group: z.enum(['general', 'admin']),
        }),
      ),
    }),
  ),
  mobileTabs: z.array(
    z.object({
      to: z.string(),
      label: z.string(),
    }),
  ),
  activeFeatures: z.array(z.enum(FEATURE_LIST)),
  surfaceCapabilities: z.object({
    allowedTaskSubjects: z.array(z.enum(TASK_SUBJECT_KINDS)),
    allowedWhiteboardPanels: z.array(z.enum(WHITEBOARD_PANELS)),
    volunteerTabs: z.array(z.string()),
    volunteerKpis: z.array(z.string()),
    volunteerBulkActions: z.array(z.string()),
    urgentSmsEnabled: z.boolean(),
    shiftReportEnabled: z.boolean(),
    leadsEnabled: z.boolean(),
    weatherEnabled: z.boolean(),
    horseRecordsEnabled: z.boolean(),
    medicationAuthorityEnabled: z.boolean(),
    perHorseThresholdsEnabled: z.boolean(),
  }),
})

/**
 * A Volunteer as the people list carries them.
 *
 * **Two tiers in one object, and the split is ADR 0010's floor.** Everything at
 * the top level is readable by every Volunteer, because it is all on a wall in
 * a barn that every volunteer walks into. `behindRoster` is `null` for a reader
 * who does not hold `roster` — absent rather than empty, so a screen cannot
 * mistake *you may not see this* for *there is nothing here*.
 *
 * The date of birth is the one that took an ADR to place. Day and month are on
 * the floor because that is what a birthday is and the rescue has a party; the
 * **year** and the age derived from it are the whole of the sensitive part and
 * the whole of the gate input, so they sit behind `roster` with contact
 * details. Under-18 is on the floor and **as a state**: a Lead needs to know a
 * minor is a minor, not that she is fifteen (ADR 0017).
 */
export const person = z.object({
  id: z.string(),
  name: z.string(),
  /** `candidate` until the Orientation. The word stops there. */
  state: z.enum(['candidate', 'volunteer']),
  rosterable: z.boolean(),
  /**
   * Which gate is open. This is the **flag** a failing gate raises: nothing is
   * auto-removed from a roster, ever, so this is what the Coordinator and the
   * Lead see instead (ADR 0017).
   */
  gaps: z.array(z.enum(ROSTER_GAPS)),
  isMinor: z.boolean(),
  birthday: z.object({ month: z.number(), day: z.number() }).nullable(),
  roles: z.array(z.enum(ROLES)),
  domainScopes: z.array(z.enum(DOMAIN_SCOPES)),
  /** The qualification, which is not a Domain Scope (ADR 0010). */
  medicationAuthority: z.boolean(),
  hasAccount: z.boolean(),
  consentIsHistorical: z.boolean(),
  behindRoster: z
    .object({
      email: z.string().nullable(),
      mobile: z.string().nullable(),
      /**
       * **SMS Consent** and the STOP against it, in epoch milliseconds (ADR
       * 0028, #77). Behind `roster` with the rest of the contact details: both
       * are facts about how to reach one person, and *when did she agree to
       * this* is the question the record exists to answer.
       */
      smsConsentAt: z.number().nullable(),
      smsStoppedAt: z.number().nullable(),
      dateOfBirth: dayOfTheOrganisation.nullable(),
      dateOfBirthProvenance: z.string().nullable(),
      age: z.number().nullable(),
      turnsEighteenOn: dayOfTheOrganisation.nullable(),
      orientedOn: dayOfTheOrganisation.nullable(),
      consentedOn: dayOfTheOrganisation.nullable(),
      parentName: z.string().nullable(),
      signatures: z.array(
        z.object({
          id: z.string(),
          versionLabel: z.string(),
          signedOn: dayOfTheOrganisation,
          byParent: z.boolean(),
          revoked: z.boolean(),
        }),
      ),
    })
    .nullable(),
})

/**
 * How many of how many an Urgent Send would actually reach (#77, ADR 0028).
 *
 * Shown **before** the send and never after it. A sender who believes they
 * told everyone and did not is the failure this exists to fix, and the
 * shortfall is the number that changes somebody's mind.
 */
const reach = z.object({ reachable: z.number(), total: z.number() })

export const reachReport = z.object({
  /**
   * Whether a text from this rescue would leave at all (#113): false on a box
   * with no Twilio, and false for a rescue the one sender is not registered
   * for. The send screen reads it before offering a count to confirm.
   */
  texts: z.boolean(),
  /** Everybody at the rescue, which is an Announcement's audience. */
  everyone: reach,
  /**
   * Per Shift, which is *who could cover it* rather than everybody — the
   * people already standing on it are not the audience for *we are short*.
   * Carried whole rather than asked for a Shift at a time, because the Shifts
   * screen shows a row per Shift and would otherwise fire a request per row.
   */
  shifts: z.array(z.object({ shiftId: z.string(), reach })),
})

/**
 * What an Urgent Send answers with: how many it was meant to reach, how many
 * it did, and how many it could not reach at all.
 *
 * `sent` against `recipients` rather than a bare success, for
 * `/shifts/digest`'s own reason: a half-delivered send has to be visible
 * instead of looking like it worked.
 */
export const urgentSent = z.object({
  recipients: z.number(),
  sent: z.number(),
  unreachable: z.number(),
})

export const people = z.object({
  /**
   * The day the gates were derived against, carried so the screen shows what
   * the server decided rather than deriving a second answer in the browser's
   * timezone (ADR 0007).
   */
  today: dayOfTheOrganisation,
  people: z.array(person),
  /**
   * Scopes **no non-officer holds**. A staffing problem to show, not an
   * authorization state to model — because officers hold every scope, no scope
   * is ever literally vacant and routing never has nowhere to go. `supplies`
   * standing here is the app asking the rescue a question it has not answered.
   */
  unstaffedScopes: z.array(z.enum(DOMAIN_SCOPES)),
})

export const releaseVersionList = z.object({
  /** Newest first; the current one is the first. */
  versions: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      validFrom: dayOfTheOrganisation,
      obsoletesPrior: z.boolean(),
    }),
  ),
})

/** The audit log, behind `roster` with contact details (ADR 0010). */
export const auditLog = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      /** Epoch milliseconds. A day belongs to the organisation, and this is not one. */
      recordedAt: z.number(),
      actorVolunteerId: z.string().nullable(),
      entity: z.string(),
      entityId: z.string(),
      field: z.string().nullable(),
      before: z.string().nullable(),
      after: z.string().nullable(),
      reason: z.string().nullable(),
    }),
  ),
})

/** A Space, as the wire carries its kind (ADR 0002). */
const spaceKind = z.enum(SPACE_KINDS)

const spaceRef = z.object({ id: z.string(), name: z.string() })

/** One Space: a kind, a name, and who currently holds it — visible even at zero (ADR 0002). */
export const space = z.object({
  id: z.string(),
  kind: spaceKind,
  name: z.string(),
  occupants: z.array(z.object({ id: z.string(), name: z.string() })),
  retiredOn: dayOfTheOrganisation.nullable(),
})

export const spaceList = z.object({ spaces: z.array(space) })

/** Which panel of the paper board was photographed, said by a person (ADR 0023). */
const whiteboardPanel = z.enum(WHITEBOARD_PANELS)

/** What a Whiteboard Read created, by kind (ADR 0023). */
const whiteboardRecord = z.enum(WHITEBOARD_RECORDS)

/**
 * What a Whiteboard Read answers with: **the report is the answer, not a
 * table** (ADR 0023).
 *
 * Four sections and a fifth for checking, because the durable trail is one
 * audit entry per created record — a fifth log to remember an import that
 * already left one is what ADR 0019 warned about. `blank` is the rule that
 * stands in for a human confirming each record: a cell that is not clearly
 * legible is left blank and named here, the same rule a blank Item follows,
 * because a model's own confidence is not calibrated and would be trusted
 * anyway.
 */
export const whiteboardReport = z.object({
  created: z.array(z.object({ record: whiteboardRecord, name: z.string(), id: z.string() })),
  /** Already held under that kind, and named back the way `/spaces/batch` names its own. */
  skipped: z.array(z.object({ record: whiteboardRecord, name: z.string() })),
  /** A cell that was not clearly legible, in the words somebody could go and check. */
  blank: z.array(z.string()),
  /** Read, but not something this panel writes, or not something that parsed. */
  couldNotPlace: z.array(z.string()),
  /**
   * Every created `medication`: `prescription` is required on `/products` and
   * no board says it, so the model proposes it from the drug name and a
   * `horse_care` holder checks it here.
   */
  check: z.array(z.string()),
})

/** What a Product is, a fact about the Product and not about where it was written down (ADR 0019). */
const productKind = z.enum(PRODUCT_KINDS)

/**
 * One of the Organisation's own Shift Types, by id (#135, ADR 0031).
 *
 * A string rather than an enum, because each Organisation names its own: what
 * makes one valid is that **this** Organisation has it and has not Retired it,
 * which only the server can answer — `shiftTypeForNewWork` in
 * `src/server/shifts/types.ts` refuses anything else in words, and the
 * composite foreign key under every column naming one refuses it again.
 */
const shiftType = z.string().min(1).max(64)

/** A Shift Type as every screen that names one reads it, in the Organisation's order. */
const shiftTypeName = z.object({
  id: z.string(),
  name: z.string(),
  position: z.number().int(),
  /** Still listed, because a Shift that ran under it still has to be called something. */
  retired: z.boolean(),
})

/**
 * The Organisation's Shift Types, carried on every read whose screen names
 * one rather than fetched beside it — the name is joined at read time, so a
 * rename reaches every Shift already standing, and a second call would be
 * #60's half-loaded screen.
 */
const shiftTypeList = z.array(shiftTypeName)

/** How a Product reaches the horse — a syringe medication is visibly not in-feed (`CONTEXT.md`). */
const route = z.enum(ROUTES)

/** Where a Product comes from (ADR 0019, `CONTEXT.md`'s Supplier). It never points at a Contact. */
export const supplier = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string().nullable(),
  note: z.string().nullable(),
})

export const supplierList = z.object({ suppliers: z.array(supplier) })

/**
 * A posted number: who to phone, the hours it is answered, and what it is for
 * (`CONTEXT.md`'s Contacts; ADR 0014). It carries no field that could let an
 * Escalation resolve to it — the app never dials or routes to this screen.
 */
export const contact = z.object({
  id: z.string(),
  name: z.string(),
  number: z.string(),
  /** Display text a person reads at 2am, not a modelled availability window (ADR 0014). */
  hours: z.string().nullable(),
  purpose: z.string(),
  /** The Boss, shown at the top of every Shift's Work Surface (#141). At most one is. */
  pinned: z.boolean(),
})

/** A rescue-wide safety rule belonging to no Task and no Space (ADR 0018). */
export const standingRule = z.object({ id: z.string(), text: z.string() })

export const contactsPage = z.object({
  contacts: z.array(contact),
  standingRules: z.array(standingRule),
})

/**
 * The catalogue (ADR 0019, `CONTEXT.md`'s Product). `supplierName` rides along
 * so a list renders without a second read; the id is what a Feed Schedule line
 * names.
 */
export const product = z.object({
  id: z.string(),
  name: z.string(),
  kind: productKind,
  supplierId: z.string().nullable(),
  supplierName: z.string().nullable(),
  prescription: z.boolean(),
  reorderPointDays: z.number().nullable(),
  orderingNote: z.string().nullable(),
  /**
   * The day the rescue stopped using it, or null — Retired, and a date rather
   * than a delete (#64). A Retired Product is carried here and hidden by each
   * surface that offers one, the same division `horseList` keeps for Departed.
   */
  retiredOn: dayOfTheOrganisation.nullable(),
  /**
   * How many non-Departed horses' current Feed Schedules name it. On the read
   * so the catalogue can say *on 9 Feed Schedules* and disable the button
   * before anybody clicks it — a refusal nobody hits beats one that explains
   * itself.
   */
  onFeedSchedules: z.number(),
})

export const productList = z.object({ products: z.array(product) })

/**
 * One count against a Product — a date, an actor and a number of days, ADR
 * 0003's measurement-series tier: appended, never edited, no reason field
 * (ADR 0019, #47).
 */
const suppliesReading = z.object({
  daysRemaining: z.number(),
  countedOn: dayOfTheOrganisation,
  recordedBy: z.string(),
  recordedByName: z.string(),
})

/**
 * One Product's forecast: the last count, decremented by the days elapsed
 * since it was taken and floored at zero (ADR 0019). `latestReading` null is
 * a Product nobody has ever counted — never a reading of zero standing in for
 * *nobody knows*. `atOrBelowReorderPoint` is the one fact this ticket
 * surfaces to `supplies` holders, never as an email.
 */
export const productSupply = z.object({
  productId: z.string(),
  productName: z.string(),
  productKind,
  reorderPointDays: z.number().nullable(),
  latestReading: suppliesReading.nullable(),
  projectedDaysRemaining: z.number().nullable(),
  atOrBelowReorderPoint: z.boolean(),
})

/** Every Product's forecast, whole — the Supplies screen's own read (ADR 0019). */
export const suppliesForecast = z.object({
  today: dayOfTheOrganisation,
  products: z.array(productSupply),
})

/** One Feed Schedule line: a Product, an amount and a Route (`CONTEXT.md`'s Feed Schedule). */
const feedScheduleLine = z.object({
  productId: z.string(),
  productName: z.string(),
  productKind,
  amount: z.string(),
  route,
})

/**
 * The current Feed Schedule for one horse at one Shift Type — only the Shift
 * Types that actually have one appear, so a horse with no Lunch feeding simply
 * has no `lunch` entry (#36's Dawson-and-Apollo case).
 */
const feedSchedule = z.object({
  shiftType,
  validFrom: dayOfTheOrganisation,
  /** Derived from `validFrom` against today, and ageing out on its own (`CONTEXT.md`'s New). */
  isNew: z.boolean(),
  lines: z.array(feedScheduleLine),
})

const measurementKind = z.enum(MEASUREMENT_KINDS)
const measurementMethod = z.enum(MEASUREMENT_METHODS)

/** One weight entry — append-only, and carrying the noise floor's own field: how it was taken. */
const weightEntry = z.object({
  id: z.string(),
  value: z.number(),
  method: measurementMethod.nullable(),
  takenOn: dayOfTheOrganisation,
  recordedBy: z.string().nullable(),
})

/** One body-condition entry — the same shape, minus the weight-only method. */
const bodyConditionEntry = z.object({
  id: z.string(),
  value: z.number(),
  takenOn: dayOfTheOrganisation,
  recordedBy: z.string().nullable(),
})

/** Both measurement series for one horse, oldest first (ADR 0003's measurement tier). */
const horseMeasurements = z.object({
  weights: z.array(weightEntry),
  bodyConditions: z.array(bodyConditionEntry),
})

/** One of the three kinds an Alert may be — a closed fence (ADR 0024). */
const alertKind = z.enum(ALERT_KINDS)

/**
 * A standing warning on a horse, in **full text** wherever it is shown (ADR
 * 0024, #60). One shape for all three surfaces: a count on a wall read across
 * a barn tells nobody the horse bites, and two shapes would be two chances to
 * disagree about what a Prohibition is.
 *
 * `endedAt` null is standing. An ended Alert always carries all three of
 * `endedAt`, `endedBy` and `endingReason` — the audit entry answers who and
 * when, and only the reason answers *why the biting Alert is gone*.
 */
export const alert = z.object({
  id: z.string(),
  horseId: z.string(),
  kind: alertKind,
  text: z.string(),
  raisedBy: z.string(),
  raisedByName: z.string(),
  /** Epoch milliseconds. A day belongs to the organisation, and this is not one. */
  raisedAt: z.number(),
  /** Epoch milliseconds, or null while standing. */
  endedAt: z.number().nullable(),
  endedBy: z.string().nullable(),
  endedByName: z.string().nullable(),
  endingReason: z.string().nullable(),
})

/**
 * A horse, as ADR 0003's current-state tier and #32's stories carry it for
 * this ticket. `photoUrl` is where the photo is hosted, not the photo itself —
 * this application has no object storage yet (the same gap #34 left the
 * release template pointing at).
 *
 * **No Alerts field**, and this is the one shape that deliberately has none:
 * the directory screen does not show them, and a promise nothing reads is a
 * promise that goes stale unwitnessed — the same call this file already makes
 * about the Board and a horse's blanket size. They are on `horseProfile`
 * below, on `boardHorse`, and on the Shift's own checklist: the three surfaces
 * #60 names.
 */
export const horse = z.object({
  id: z.string(),
  name: z.string(),
  halterColour: z.string().nullable(),
  blanketSize: z.string().nullable(),
  height: z.string().nullable(),
  photoUrl: z.string().nullable(),
  /** A date, never a delete (ADR 0002). `null` for a horse still at the rescue. */
  departedOn: dayOfTheOrganisation.nullable(),
  spaces: z.object({
    stall: spaceRef.nullable(),
    pasture: spaceRef.nullable(),
    paddock: spaceRef.nullable(),
    barn: spaceRef.nullable(),
  }),
})

/**
 * An Escalation as a horse's Timeline carries it: its state and how big the
 * thread is, and **not the thread** (#74). `/escalations` is where a report is
 * read; this is where somebody notices it happened and where it got to.
 */
const horseEscalation = z.object({
  id: z.string(),
  scope: z.enum(DOMAIN_SCOPES),
  framing: z.string(),
  escalatedBy: z.string(),
  escalatedByName: z.string(),
  /** Epoch milliseconds, like every other moment on the Timeline. */
  escalatedAt: z.number(),
  closedAt: z.number().nullable(),
  closedByName: z.string().nullable(),
  closingNote: z.string().nullable(),
  commentCount: z.number(),
})

/**
 * What every Timeline entry carries whatever kind it is (#74).
 *
 * `at` is when the record was **written down**, never the date it is about — a
 * weight taken on the 1st and recorded on the 5th sits on the 5th, and
 * `takenOn` travels beside it. One rule for five kinds; `src/shared/timeline.ts`
 * is where it is argued and where the ordering lives.
 */
const timelineEntryBase = {
  /** Unique across the whole Timeline: one Alert produces two entries. */
  id: z.string(),
  at: z.number(),
  /**
   * The same moment as a day the **server** resolved in the organisation's
   * timezone (ADR 0007, ADR 0016). `at` is what the order is decided by and
   * this is what a person reads: a browser deriving its own day off epoch
   * milliseconds is right for most of the year and wrong at the edges, and
   * the calendar lives in two modules neither of which is a screen.
   */
  on: dayOfTheOrganisation,
  by: z.string().nullable(),
  byName: z.string().nullable(),
}

/**
 * One thing that happened to a horse (#74).
 *
 * A discriminated union rather than a flattened row of nullable columns,
 * because the five kinds genuinely carry different things and a shape where
 * `value` and `framing` are both optional is a shape a renderer has to guess
 * at. The discriminant is `TIMELINE_KINDS` in `src/shared/timeline.ts`, and a
 * sixth is a deploy on both sides.
 */
const timelineEntry = z.discriminatedUnion('kind', [
  z.object({
    ...timelineEntryBase,
    kind: z.literal('observation'),
    text: z.string(),
    subjectLabel: z.string().nullable(),
    /** Under the Observation they framed, never as a second entry (#74). */
    escalations: z.array(horseEscalation),
  }),
  z.object({
    ...timelineEntryBase,
    kind: z.literal('alert_raised'),
    alertKind,
    text: z.string(),
  }),
  z.object({
    ...timelineEntryBase,
    kind: z.literal('alert_ended'),
    alertKind,
    text: z.string(),
    /** Required at the door (ADR 0024): only this answers *why it is gone*. */
    reason: z.string().nullable(),
  }),
  z.object({
    ...timelineEntryBase,
    kind: z.literal('measurement'),
    measurementKind: z.enum(MEASUREMENT_KINDS),
    value: z.number(),
    method: z.string().nullable(),
    /** The day it was taken, which is not the day it was written down. */
    takenOn: dayOfTheOrganisation,
  }),
  z.object({
    ...timelineEntryBase,
    kind: z.literal('feed_schedule'),
    shiftType,
    validFrom: dayOfTheOrganisation,
  }),
])

/**
 * A horse with something going on, and the newest sentence against her name
 * (#74).
 *
 * Derived on every read from an open Escalation or a standing Alert — there is
 * no `has_issues` column and no `watching` table, so closing the one or ending
 * the other drops her out with nothing to remember to clear.
 */
const horseAttention = z.object({
  horseId: z.string(),
  horseName: z.string(),
  /** Which of the two facts produced the sentence, so the screen can say. */
  because: z.enum(['alert', 'escalation']),
  text: z.string(),
  at: z.number(),
})

/**
 * The directory, and beside it the horses with something going on.
 *
 * The second list rides on this read rather than one of its own, on
 * `horseProfile`'s own argument: two calls is two ways for the screen to be
 * half-answered, and the tab would sit there empty on barn signal while the
 * directory beside it was full.
 *
 * **The rows themselves still carry no Alerts** — #60 decided that
 * deliberately, and a list of horses *with something going on* is a different
 * promise from an alert badge on every row.
 */
export const horseList = z.object({
  horses: z.array(horse),
  attention: z.array(horseAttention),
})

/**
 * The single-horse read, carrying what the list does not: the current Feed
 * Schedule per Shift Type and both measurement series, in one round trip
 * rather than three on a connection that mostly works (#36). The list stays
 * `horse` above — a directory of sixty rows has no use for another horse's
 * feed lines, and the phone's list screen never asked for them.
 */
export const horseProfile = horse.extend({
  shiftTypes: shiftTypeList,
  /**
   * Standing Alerts, in the order `compareAlerts` fixes — never a count, and
   * riding here rather than on a read of its own: a second call would leave a
   * horse looking alert-free whenever it is slow, which is the wrong direction
   * to fail (#36, ADR 0024).
   */
  alerts: z.array(alert),
  /** Only the Shift Types this horse currently has a schedule for (#36). */
  feedSchedules: z.array(feedSchedule),
  measurements: horseMeasurements,
  /**
   * Ended Alerts, newest ending first — the profile alone, and on the
   * read-everything floor (ADR 0024). The history must not leave with the
   * record, which is ADR 0002's own argument for a departure date, and *she
   * used to bite and we stopped saying so* is care history the floor already
   * reads everything of.
   */
  endedAlerts: z.array(alert),
  /**
   * Everything that has happened to this horse, newest first (#74).
   *
   * Composed server-side and carried on this read for the reason `alerts`
   * already is: a second call fired alongside the rest leaves the horse
   * looking eventless whenever it is slow. **A Departed horse keeps hers in
   * full** — the profile stays reachable so the history never goes with the
   * horse leaving (#35).
   */
  timeline: z.array(timelineEntry),
})

/**
 * A horse as one row of the Board carries it (`CONTEXT.md`'s Board; #37).
 *
 * The feeding is `feedSchedule` itself rather than a shape of its own: the
 * grid's cell and the profile's section are the same fact read at two
 * distances, and two schemas for it would be two chances to disagree about
 * what a Route is.
 *
 * `alerts` is the standing ones in full text, because the Board's own column
 * writes the words rather than a count: *2 alerts* on a wall read across a barn
 * tells nobody the horse bites, which is the failure ADR 0024 exists to
 * prevent, and the paper board writes the words.
 *
 * No blanket size and no height either, though the whiteboard's rows carry
 * both: #37 names what this surface shows, the grid does not show them, and a
 * promise nothing reads is a promise that goes stale unwitnessed. They are one
 * tap away on the profile, and this schema gains them the day the Board renders
 * them.
 */
const boardHorse = z.object({
  id: z.string(),
  name: z.string(),
  halterColour: z.string().nullable(),
  pasture: spaceRef.nullable(),
  feedings: z.array(feedSchedule),
  /** Standing only — an ended Alert leaves the wall (ADR 0024). */
  alerts: z.array(alert),
})

/**
 * One row: a Stall, the horse in it, or a Stall with no horse — which is how
 * the OPEN stall keeps its row (ADR 0002). A horse with no Stall has a row
 * with no Stall on it, in its barn's section.
 */
const boardRow = z.object({
  stall: spaceRef.nullable(),
  horse: boardHorse.nullable(),
})

/** What a number is measured in, and whose scale it was set against (ADR 0015). */
const metric = z.enum(METRICS)
const weatherProvider = z.enum(WEATHER_PROVIDERS)
const thresholdKind = z.enum(THRESHOLD_KINDS)

/**
 * One Threshold in force: the number, and where it came from.
 *
 * `value` is null exactly when the stance is `follows_default` — a horse
 * deliberately on the rescue's number holds no number of its own, because one
 * copied here would stop moving when the default did (ADR 0015).
 */
const thresholdRecord = z.object({
  kind: thresholdKind,
  stance: z.enum(STANCES),
  value: z.number().nullable(),
  metric,
  provider: weatherProvider,
  validFrom: dayOfTheOrganisation,
  /** Derived from `validFrom` against today, and ageing out on its own (`CONTEXT.md`'s New). */
  isNew: z.boolean(),
})

/**
 * One horse's numbers, and what is still owed on it.
 *
 * `undecided` is the third state made visible: a per-horse kind with no record
 * is an unanswered question rather than agreement with the default, and the
 * screen has to be able to say so (ADR 0015).
 */
const horseThresholds = z.object({
  horseId: z.string(),
  horseName: z.string(),
  records: z.array(thresholdRecord),
  undecided: z.array(thresholdKind),
})

export const thresholds = z.object({
  today: dayOfTheOrganisation,
  perHorseEnabled: z.boolean(),
  /** The rescue-wide numbers — the board's *Rest of Horses*, as a real record. */
  defaults: z.array(thresholdRecord),
  horses: z.array(horseThresholds),
})

/** One hour of the series a Reading read, kept raw (#6, ADR 0015). */
const readingHour = z.object({
  /** Epoch milliseconds. A day belongs to the organisation, and this is not one. */
  at: z.number(),
  day: dayOfTheOrganisation,
  /** Hour of the day, 0–23, in the organisation's timezone. */
  hour: z.number(),
  airTempF: z.number().nullable(),
  /** Null where the provider carried none — the fallback carries no apparent temperature. */
  apparentTempF: z.number().nullable(),
  precipitation: z.boolean().nullable(),
})

/**
 * What a Reading resolved to, per (Condition, subject).
 *
 * `holds` is nullable and that is the point: a Condition the forecast could not
 * answer is **not a false one**, and `unresolved` says which of the three
 * reasons stopped it (ADR 0015).
 */
const conditionResolution = z.object({
  condition: z.enum(CONDITIONS),
  horseId: z.string().nullable(),
  horseName: z.string().nullable(),
  scope: z.enum(CONDITION_SCOPES),
  holds: z.boolean().nullable(),
  unresolved: z.enum(UNRESOLVED_REASONS).nullable(),
  metric,
  thresholdValue: z.number().nullable(),
  thresholdSource: z.enum(THRESHOLD_SOURCES).nullable(),
  /** The number off the forecast that decided it — *Dawson: 38 °F, sheets under 50°*. */
  readingValue: z.number().nullable(),
  atHour: z.number().nullable(),
})

/**
 * The weather as it stood when the day was fixed (`CONTEXT.md`'s Reading).
 *
 * Carried whole rather than as the decision it produced, and **the provider is
 * named**: the rescue has no single authoritative source today, so a Board that
 * says 96 while a volunteer's phone says 89 has to be able to say whose number
 * it is showing (ADR 0015).
 */
export const reading = z.object({
  id: z.string(),
  day: dayOfTheOrganisation,
  provider: weatherProvider,
  fellBackFrom: weatherProvider.nullable(),
  fellBackBecause: z.string().nullable(),
  stale: z.boolean(),
  fetchedAt: z.number(),
  hours: z.array(readingHour),
  conditions: z.array(conditionResolution),
})

export const weather = z.object({
  day: dayOfTheOrganisation,
  /** Null where nothing has fixed today's weather yet — an unanswered question, not a calm day. */
  reading: reading.nullable(),
})

/**
 * News about the rescue, belonging to no Shift and no horse (`CONTEXT.md`'s
 * Announcement; ADR 0018). **No subject field exists**, on either the read or
 * the write below — the type is the refusal ADR 0018 asks for.
 */
export const announcement = z.object({
  id: z.string(),
  text: z.string(),
  expiresOn: dayOfTheOrganisation,
  authoredBy: z.string(),
  authoredByName: z.string(),
  /** Epoch milliseconds. */
  authoredAt: z.number(),
  lastEditedBy: z.string().nullable(),
  lastEditedByName: z.string().nullable(),
  /** Epoch milliseconds, or null before the first edit. */
  lastEditedAt: z.number().nullable(),
  /**
   * When somebody put this in front of people by text, or null (#77, ADR
   * 0028). Carried so the screen does not offer a send that `already_sent`
   * would refuse — *nobody is told twice* has to be visible, not only enforced.
   */
  urgentSentAt: z.number().nullable(),
})

export const announcementList = z.object({
  today: dayOfTheOrganisation,
  /** Unexpired only, newest posted first — what has already left the wall is not here (ADR 0018). */
  announcements: z.array(announcement),
})

/** The stalls in stall order, then each barn that holds horses without one. */
const boardSection = z.object({ heading: z.string(), rows: z.array(boardRow) })

/**
 * The whole screen in one read, ordered by the server.
 *
 * The tablet repaints all of it every minute; a grid stitched from four reads
 * is four chances for one part of the wall to be a minute older than the rest.
 * There is no `asOf` here on purpose — the screen times its own successful
 * polls, which is an elapsed measurement rather than a comparison between two
 * clocks that a barn tablet has no reason to have agreeing.
 */
export const board = z.object({
  today: dayOfTheOrganisation,
  shiftTypes: shiftTypeList,
  sections: z.array(boardSection),
  /**
   * Today's Reading and what it resolved to, so *staying in* is visible across
   * the barn (#38). The whole Reading rather than a shape of its own, for the
   * reason the grid carries `feedSchedule` itself: the panel and the weather
   * screen are the same fact read at two distances.
   */
  weather: reading.nullable(),
  /**
   * Unexpired Announcements, the whiteboard's missing panel (#46, ADR 0018) —
   * the same shape and the same read `/announcements` answers with, because
   * the Board and the home screen are the same wall read at two distances.
   */
  announcements: z.array(announcement),
})

/** The day of the week a Shift Pattern recurs on — a word, never a number (ADR 0001). */
const weekday = z.enum(WEEKDAYS)

/** What kind of work a Shift is: one of the Organisation's own, or `POP_UP` (#135). */
const anyShiftType = z.string().min(1).max(64)

/** `HH:MM` on the barn's own clock. Not an instant: a Shift starts at six whatever the clocks did. */
const timeOfDay = z.string().refine(isTimeOfDay, { message: 'not a HH:MM time of day' })

/** What somebody may be assigned to; `acting_lead` is claimed, never assigned (ADR 0010). */
const assignablePosition = z.enum(ASSIGNABLE_POSITIONS)

/**
 * One person on a roster, with the gate derived against today beside them.
 *
 * `rosterable` and `gaps` ride along because gating happens at assignment and
 * never at generation (ADR 0011): somebody who went stale after being assigned
 * is still on the Shift, and the screen has to be able to flag that rather than
 * the app quietly dropping them (ADR 0017).
 */
const rosterMember = z.object({
  volunteerId: z.string(),
  name: z.string(),
  position: z.enum(SHIFT_POSITIONS),
  rosterable: z.boolean(),
  gaps: z.array(z.enum(ROSTER_GAPS)),
})

/** A Shift Pattern and the Standing Roster it will copy onto every Shift it generates. */
const shiftPattern = z.object({
  id: z.string(),
  weekday,
  shiftType: anyShiftType,
  startTime: timeOfDay,
  targetHeadcount: z.number(),
  retired: z.boolean(),
  roster: z.array(rosterMember),
})

export const shiftPatternList = z.object({
  today: dayOfTheOrganisation,
  shiftTypes: shiftTypeList,
  patterns: z.array(shiftPattern),
})

/** One person on one dated Shift: how they got there, and whether they still stand. */
const shiftRosterMember = rosterMember.extend({
  origin: z.enum(ROSTER_ORIGINS),
  /**
   * The qualification, which is a grant on the Volunteer and never a position
   * on this Shift (ADR 0010). Beside the name because *nobody who can give
   * medication* is a sentence the screen has to be able to make concrete, and
   * because an acting Lead without it still cannot medicate.
   */
  medicationAuthority: z.boolean(),
  /**
   * Null while the commitment stands. *Rostered and dropped* is not *never
   * rostered*, and the row is marked rather than removed so both stay
   * answerable (ADR 0011).
   */
  endedAs: z.enum(ROSTER_END_KINDS).nullable(),
  endedReason: z.string().nullable(),
})

/**
 * What the app **computes** about a Shift's staffing (ADR 0011).
 *
 * The internal names cross the wire because the derivation is the server's;
 * `staffingFact` in `src/shared/staffing.ts` is what a screen renders, and the
 * phrase *staffing gap* appears on none of them.
 */
const shiftStaffing = z.object({
  gaps: z.array(z.enum(STAFFING_GAPS)),
  /**
   * Whom to offer the Acting Lead claim to first — Medication Authority, then
   * tenure — or null where somebody already carries Shift Authority. A
   * suggestion and never a restriction: the endpoint takes the claim from
   * anybody rostered (ADR 0010).
   */
  suggestedActingLead: z.string().nullable(),
})

/**
 * What a person **declared** about it, which is a different thing entirely.
 *
 * Null until somebody says so, and null again once somebody clears it: *nobody
 * has said this Shift is short* is not *somebody said it and took it back*, and
 * neither is arithmetic. It carries the actor and the time because it is a
 * judgement somebody is accountable for (ADR 0011).
 */
const declaredShort = z.object({
  /** Epoch milliseconds. A day belongs to the organisation, and this is not one. */
  declaredAt: z.number(),
  declaredBy: z.string().nullable(),
  /**
   * When this declaration was put in front of people by text, or null (#77).
   *
   * On the declaration rather than beside it, because that is what makes it
   * answerable: a Shift cleared and called short again is a **new**
   * `declaredAt` with nothing sent against it, and the screen offers the send
   * again without any column having been reset.
   */
  urgentSentAt: z.number().nullable(),
})

/**
 * Arrival and departure only, floor-readable so a Lead can see who has
 * arrived without a `roster` grant (ADR 0012). The full ledger — description,
 * category, who recorded it, the Supervising Adult — is `/attendance`, behind
 * `roster`.
 */
const shiftAttendanceMember = z.object({
  volunteerId: z.string(),
  /** Epoch milliseconds. */
  arrivedAt: z.number(),
  departedAt: z.number().nullable(),
})

/**
 * One dated Shift (`CONTEXT.md`'s Shift).
 *
 * `state` is derived from the clock rather than stored, and there is no
 * `cancelled`: the property is never closed, so a Shift nobody can staff is
 * still a Shift, still visible and escalating (ADR 0001).
 */
const shift = z.object({
  id: z.string(),
  /** Null for a Pop-up, which is an occurrence of nothing (ADR 0011). */
  patternId: z.string().nullable(),
  day: dayOfTheOrganisation,
  shiftType: anyShiftType,
  startTime: timeOfDay,
  targetHeadcount: z.number(),
  staffingMode: z.enum(STAFFING_MODES),
  purpose: z.string().nullable(),
  state: z.enum(SHIFT_STATES),
  roster: z.array(shiftRosterMember),
  staffing: shiftStaffing,
  short: declaredShort.nullable(),
  attendance: z.array(shiftAttendanceMember),
})

/**
 * The schedule, from today to the end of the horizon.
 *
 * One read for the Coordinator's desktop and the volunteer's phone alike: *my
 * Thursday* and *the fortnight* are the same rows at two distances, and two
 * reads would be two chances for the phone to disagree with the desk.
 */
export const shiftList = z.object({
  today: dayOfTheOrganisation,
  shiftTypes: shiftTypeList,
  shifts: z.array(shift),
})

/** Who a Task or an Item is about — a horse, a Space, or the rescue as a whole (ADR 0013). */
const taskSubjectKind = z.enum(TASK_SUBJECT_KINDS)
const taskPriority = z.enum(TASK_PRIORITIES)
const taskPeriod = z.enum(TASK_PERIODS)
const taskAssignmentStance = z.enum(TASK_ASSIGNMENT_STANCES)
const itemKind = z.enum(ITEM_KINDS)
const conditionName = z.enum(CONDITIONS)
/** Everything a claim can record — blank, the fourth, is `null` rather than a value (ADR 0013, #45). */
const itemOutcome = z.enum(ITEM_OUTCOMES)

/**
 * A Task, exactly as the rescue may edit it (ADR 0013). What it may choose
 * among is fixed — subject kind, priority, period, whether it needs
 * Medication Authority, an optional Condition gate, an optional Prep target, a
 * nullable tolerance, the closing flag, and instruction text — and this is
 * the whole of it; there is no ninth field to invent.
 */
export const task = z.object({
  id: z.string(),
  subjectKind: taskSubjectKind,
  priority: taskPriority,
  period: taskPeriod,
  requiresMedicationAuthority: z.boolean(),
  conditionName: conditionName.nullable(),
  prepForShiftType: shiftType.nullable(),
  /** Nullable, in this Task's own `period` unit — null means never overdue. */
  toleranceCount: z.number().nullable(),
  closing: z.boolean(),
  instructionText: z.string(),
  /** Its place in the order the Organisation wants its work listed, 1-based (#136). */
  position: z.number().int(),
})

export const taskList = z.object({ tasks: z.array(task), shiftTypes: shiftTypeList })

/** One Subject a Task Assignment may name — a horse or a Space, carrying its name for a screen to render. */
const taskAssignmentSubject = z.object({
  horseId: z.string().nullable(),
  spaceId: z.string().nullable(),
  name: z.string(),
})

/** One Task Assignment in force: which Shift Type normally does a Task for one Subject (ADR 0013, ADR 0015's tri-state). */
const taskAssignmentRecord = taskAssignmentSubject.extend({
  stance: taskAssignmentStance,
  /** Set exactly when `stance` is `assigned`. */
  shiftType: shiftType.nullable(),
  /** Subject-specific instruction text, shown second on the Item. */
  instructionText: z.string().nullable(),
  validFrom: dayOfTheOrganisation,
})

/**
 * One Task's Assignments, and the Subjects nobody has decided for yet.
 *
 * `undecided` is the unanswered question rendered as one — never as no work
 * (ADR 0013) — the same discipline `HorseThresholds.undecided` follows for a
 * Threshold nobody has set.
 */
const taskAssignmentsForTask = z.object({
  taskId: z.string(),
  assignments: z.array(taskAssignmentRecord),
  undecided: z.array(taskAssignmentSubject),
})

export const taskAssignmentList = z.object({
  today: dayOfTheOrganisation,
  tasks: z.array(taskAssignmentsForTask),
})

/**
 * One materialized Item, as a Shift's checklist carries it (ADR 0013): the
 * frozen decision, with the Subject's name carried along so a card renders
 * without a second read.
 */
const checklistItem = z.object({
  id: z.string(),
  kind: itemKind,
  subjectKind: taskSubjectKind,
  horseId: z.string().nullable(),
  horseName: z.string().nullable(),
  /** The horse's own stall, where it has one — what a card sorts by (#42). */
  horseStallName: z.string().nullable(),
  spaceId: z.string().nullable(),
  spaceName: z.string().nullable(),
  priority: taskPriority,
  requiresMedicationAuthority: z.boolean(),
  instructionText: z.string(),
  /** A hint for grouping — which Shift Type normally does this — never a gate (ADR 0013). */
  assignedShiftType: shiftType.nullable(),
  /** True where nobody has decided which Shift Type normally does this — an unanswered question, never no work. */
  assignmentUndecided: z.boolean(),
  prepForShiftType: shiftType.nullable(),
  closing: z.boolean(),
  conditionName: conditionName.nullable(),
  /** Whether the latest claim against this Item is Done (ADR 0013, #42). */
  done: z.boolean(),
  /** Epoch milliseconds, or null where nobody has ticked this yet. */
  doneAt: z.number().nullable(),
  doneByName: z.string().nullable(),
  /** The latest claim's own outcome — `null` is blank, and is never softer than that (ADR 0013, #45). */
  outcome: itemOutcome.nullable(),
  /** Carried by Dropped and Not done; null for Done and for blank. */
  outcomeReason: z.string().nullable(),
  /** Epoch milliseconds, or null while blank — the same instant as `doneAt` when `outcome` is `done`. */
  outcomeAt: z.number().nullable(),
  outcomeByName: z.string().nullable(),
  /** Set on a claim recorded after this Item's Shift had already closed (ADR 0013's late claims, #45). */
  outcomeLate: z.boolean(),
  /**
   * Whether this Item has reached its Task's Discretionary tolerance — Drop
   * is withdrawn, and only Not-done-with-a-reason remains (ADR 0013, #45).
   */
  overdue: z.boolean(),
  /** A hint at who is expected to do this Item — never a gate (ADR 0013, #45). */
  assignedToVolunteerId: z.string().nullable(),
  assignedToVolunteerName: z.string().nullable(),
  /**
   * The place of this Item's Task in the Organisation's list, read from the
   * Task now rather than fixed at materialization, so a reorder moves today's
   * list too (#136). `null` for a Feed or Medicate Item, which has no Task and
   * comes first on its horse's card.
   */
  taskPosition: z.number().int().nullable(),
  /**
   * The note for this occurrence — an address, say — shown beneath the Task's
   * instruction, on an Item added by hand (#137). Never a chore's name.
   */
  note: z.string().nullable(),
  /** Who added this Item by hand, or null for one materialization derived. */
  addedByName: z.string().nullable(),
})

/** One entry in a Shift's own handover log, curated by Shift Authority (`CONTEXT.md`'s Shift Notes; ADR 0013, #45). */
const shiftNote = z.object({
  id: z.string(),
  day: dayOfTheOrganisation,
  text: z.string(),
  horseId: z.string().nullable(),
  horseName: z.string().nullable(),
  authoredBy: z.string(),
  authoredByName: z.string(),
  /** Epoch milliseconds. */
  authoredAt: z.number(),
  /** Written after this Shift's own Shift Authority window closed — `horse_care`'s own act (ADR 0010's amendment, #45). */
  postClose: z.boolean(),
})

/**
 * The checklist a Shift shows on opening (ADR 0013): its own Items, plus the
 * day's per-Day ones, and the Prep this Shift Type is owed from earlier today
 * or the day before.
 *
 * `materialized: false` with an empty `items` is a Shift whose day nothing has
 * fixed yet — an honest state rather than a live preview this ticket does not
 * build.
 *
 * **Closing is blocked by counts this read carries, and by nothing else this
 * screen has to compute for itself** (#45): `openAttendanceCount` and
 * `undispositionedObservationCount` come off the server's own two doors, and
 * the phone merges them with its own Unsent queue length through
 * `src/shared/shift-close.ts`'s one pure function — the same one the write
 * itself checks, so the button and the refusal cannot disagree.
 */
export const shiftChecklist = z.object({
  shiftId: z.string(),
  shiftTypes: shiftTypeList,
  day: dayOfTheOrganisation,
  shiftType,
  /**
   * What this Shift was planned to start at and how many it wants, as it
   * stands now — the Lead changes Thursday from here (#70), so the form has to
   * open on Thursday's own numbers rather than the Pattern's.
   */
  startTime: timeOfDay,
  targetHeadcount: z.number(),
  materialized: z.boolean(),
  items: z.array(checklistItem),
  prepOwed: z.array(checklistItem),
  /** Epoch milliseconds, or null while open. A closed Shift is immutable domain fact (#45). */
  closedAt: z.number().nullable(),
  openAttendanceCount: z.number(),
  undispositionedObservationCount: z.number(),
  /** Recent Shift Notes, newest first — this Shift's own day and the day before (ADR 0013, #45). */
  shiftNotes: z.array(shiftNote),
  /**
   * Standing Alerts on every horse this Shift has a card for, flat — the card
   * groups them by `horseId` (ADR 0024, #60). They ride on this read rather
   * than a second one, for the reason the Board's do: a card that renders
   * before its warnings arrive is a volunteer who has already walked into the
   * stall.
   */
  alerts: z.array(alert),
  /**
   * The pinned Contact — the Boss — with Call and Text beside them on the
   * Work Surface, or null where nobody is pinned (#141, ADR 0031). On this
   * read rather than a second one, #60's rule. Caballus sends them nothing
   * and records nothing: both buttons hand off to the phone's own apps.
   */
  boss: contact.nullable(),
})

/** An optional note on a grant, a revocation or a correction (ADR 0010). */
const reason = z.string().max(500).nullish()

const volunteerId = z.uuid()
const horseId = z.uuid()
const spaceId = z.uuid()

/** The people a batch names: one change applied to each, never a spreadsheet (#100). */
const volunteerIds = z.array(volunteerId).min(1).max(MOST_AT_ONCE)

/**
 * What every volunteer batch answers: who it landed on, and who it left alone
 * with the reason each — `/spaces/batch`'s rule, so one already-oriented
 * person never refuses a class of eight (#100).
 */
function volunteerBatchAnswer<A extends VolunteerBatchAct>(act: A) {
  return z.object({
    done: z.array(z.string()),
    skipped: z.array(
      z.object({ volunteerId: z.string(), because: z.enum(VOLUNTEER_BATCH_SKIPS[act]) }),
    ),
  })
}
const supplierId = z.uuid()
const productId = z.uuid()
const shiftId = z.uuid()
const attendanceCategory = z.enum(ATTENDANCE_CATEGORIES)

/**
 * One row of the sign-in sheet, replaced (ADR 0012): a person, an arrival, a
 * departure, an optional Shift, and — for a Visit — the job in the
 * volunteer's own words plus its category.
 *
 * `departedAt` null is an open Attendance: never invented by the app, and
 * closable only by a person recording it (ADR 0012). Everybody's name rides
 * along rather than an id alone — this is the ledger a report is built from,
 * and a screen resolving sixty names one at a time is the slowness ADR 0007's
 * roster read was written against.
 */
const attendanceRecord = z.object({
  id: z.string(),
  volunteerId: z.string(),
  volunteerName: z.string(),
  /** Null for a Visit. */
  shiftId: z.string().nullable(),
  day: dayOfTheOrganisation,
  category: attendanceCategory,
  description: z.string().nullable(),
  /** Epoch milliseconds. */
  arrivedAt: z.number(),
  arrivedBy: z.string(),
  arrivedByName: z.string(),
  departedAt: z.number().nullable(),
  departedBy: z.string().nullable(),
  departedByName: z.string().nullable(),
  /** Who supervised, as a Volunteer — distinct from who was merely present (ADR 0012). */
  supervisingAdultId: z.string().nullable(),
  supervisingAdultName: z.string().nullable(),
  supervisingAdultPhone: z.string().nullable(),
  /** What the Attestor was to the minor, when one was named — MSDE refuses `parent`, `guardian` and `relative` (ADR 0012, #45). */
  attestationRelationship: z.enum(ATTESTATION_RELATIONSHIPS).nullable(),
})

/**
 * The whole ledger, newest first, behind `roster` — the hours report is built
 * from this on the desktop, and it is the one Attendance read this ticket
 * puts behind that scope rather than on ADR 0010's floor (`src/server/attendance/list.ts`
 * says why).
 */
export const attendanceLedger = z.object({ entries: z.array(attendanceRecord) })

/** Where an Observation's subject came from — the closed vocabulary ADR 0014 names. */
const observationSubjectKind = z.enum(OBSERVATION_SUBJECT_KINDS)

/** The Visit's own two exits at sign-out; a Shift's third — curated into Shift Notes — is #45's. */
const observationDisposition = z.enum(OBSERVATION_DISPOSITIONS)

/**
 * One Observation: free text with an optional subject, never edited or
 * deleted once it reaches the server (`CONTEXT.md`'s Observation; ADR 0014).
 * `recordedBy` and `observedBy` differ only when Shift Authority recorded it
 * on a rostered volunteer's behalf. `escalatedScopes` names every Scope it
 * has been escalated to, without the thread each one carries — that is
 * `escalation` below, read from `/escalations`.
 */
export const observation = z.object({
  id: z.string(),
  attendanceId: z.string(),
  text: z.string(),
  subjectKind: observationSubjectKind.nullable(),
  subjectId: z.string().nullable(),
  subjectLabel: z.string().nullable(),
  recordedBy: z.string(),
  recordedByName: z.string(),
  observedBy: z.string(),
  observedByName: z.string(),
  /** Epoch milliseconds. */
  recordedAt: z.number(),
  /** Epoch milliseconds, or null while nobody has dispositioned it yet. */
  dispositionedAt: z.number().nullable(),
  disposition: observationDisposition.nullable(),
  escalatedScopes: z.array(z.enum(DOMAIN_SCOPES)),
})

export const observationList = z.object({ observations: z.array(observation) })

/** One entry in an Escalation's thread — floor-writable, before close and after (ADR 0014). */
const escalationComment = z.object({
  id: z.string(),
  text: z.string(),
  authoredBy: z.string(),
  authoredByName: z.string(),
  /** Epoch milliseconds. */
  authoredAt: z.number(),
})

/**
 * One Escalation: the escalator's own framing, addressed to exactly one
 * Domain Scope, carrying the Observation's own words and its thread whole
 * (`CONTEXT.md`'s Escalation; ADR 0014). `closedAt` null is Open; there is no
 * reopen.
 */
export const escalation = z.object({
  id: z.string(),
  observationId: z.string(),
  observationText: z.string(),
  observationSubjectLabel: z.string().nullable(),
  scope: z.enum(DOMAIN_SCOPES),
  framing: z.string(),
  escalatedBy: z.string(),
  escalatedByName: z.string(),
  /** Epoch milliseconds. */
  escalatedAt: z.number(),
  /** Epoch milliseconds, or null while Open. */
  closedAt: z.number().nullable(),
  closedBy: z.string().nullable(),
  closedByName: z.string().nullable(),
  closingNote: z.string().nullable(),
  comments: z.array(escalationComment),
})

export const escalationList = z.object({ escalations: z.array(escalation) })

/**
 * One entry in a Reorder's thread — where the dates go, ordered, chased,
 * arrived (ADR 0019, #47). Unlike the Escalation's own thread, this one is
 * writable by `supplies` holders alone: a Reorder has no reporter with
 * standing the way an Observation does, and the linked Escalation's thread —
 * still floor-writable — is where the floor keeps its voice.
 */
const reorderComment = z.object({
  id: z.string(),
  text: z.string(),
  authoredBy: z.string(),
  authoredByName: z.string(),
  /** Epoch milliseconds. */
  authoredAt: z.number(),
})

/**
 * One Reorder: Open or Closed, against exactly one Product, carrying no
 * quantity and naming no horse (`CONTEXT.md`'s Reorder; ADR 0019). It borrows
 * the Escalation's shape — two states, closed with a note, an append-only
 * thread — and may be created from one, `escalationId` linking back with no
 * shared state: the Escalation closes when answered, this Reorder when the
 * feed arrives. `closedAt` null is Open; there is no reopen.
 */
export const reorder = z.object({
  id: z.string(),
  productId: z.string(),
  productName: z.string(),
  escalationId: z.string().nullable(),
  openedBy: z.string(),
  openedByName: z.string(),
  /** Epoch milliseconds. */
  openedAt: z.number(),
  /** Epoch milliseconds, or null while Open. */
  closedAt: z.number().nullable(),
  closedBy: z.string().nullable(),
  closedByName: z.string().nullable(),
  closingNote: z.string().nullable(),
  comments: z.array(reorderComment),
})

export const reorderList = z.object({ reorders: z.array(reorder) })

const announcementId = z.uuid()
const contactId = z.uuid()
const standingRuleId = z.uuid()
const alertId = z.uuid()
const observationId = z.uuid()
const escalationId = z.uuid()
/**
 * Home, composed by the server (#67, ADR 0018).
 *
 * **One read rather than four**, which is `/board`'s own precedent rather than
 * a preference. Every section below is derivable from floor reads that already
 * exist — `/shifts` carries the rosters and the staffing, `/announcements` and
 * `/escalations` are floor reads too — so the phone could compose this itself
 * and the server would need no new endpoint at all. That is rejected: four
 * requests is four ways to be half-loaded, and #60 already refused a second
 * call on the Board because *a horse looking alert-free whenever it is slow*.
 * This is the first screen opened, cold, on barn signal.
 *
 * `me` rides along for the same reason: the Announcement controls need the
 * Scopes, and a second `/me` call to decide whether to draw a button is the
 * half-loaded state again, smaller. Your *name* is the sidebar footer's job
 * since #66 and this screen no longer prints it (#88).
 *
 * There is no signed-out shape, exactly as `/me` has none: a signed-out request
 * gets `401 not_authorized` and the screen reads that back.
 */
/**
 * Guided Organisation Setup wire shapes (ADR 0034).
 *
 * Step completion is derived from live domain tables on every read; only
 * post-readiness card dismissal and skipped optional step IDs persist on `orgs`.
 */
export const setupStageId = z.enum(SETUP_STAGE_IDS)

export const setupStepOwner = z.union([z.literal('core'), z.enum(FEATURE_LIST)])

export const setupStepMode = z.enum(['inline', 'deep_link'])

export const setupStepStatus = z.enum(['complete', 'skipped', 'blocked', 'available'])

export const setupStepDependency = z.object({
  stepId: z.string(),
  reason: z.string(),
})

export const setupStep = z.object({
  id: z.string(),
  stage: setupStageId,
  title: z.string(),
  description: z.string(),
  owner: setupStepOwner,
  owners: z.array(setupStepOwner),
  requiredScopes: z.array(z.enum(DOMAIN_SCOPES)),
  canAct: z.boolean(),
  mode: setupStepMode,
  to: z.string(),
  skippable: z.boolean(),
  requiredForReadiness: z.boolean(),
  status: setupStepStatus,
  completed: z.boolean(),
  skipped: z.boolean(),
  blocked: z.boolean(),
  blockedReasons: z.array(z.string()),
  dependsOn: z.array(setupStepDependency),
  summary: z.string().nullable(),
})

export const setupStage = z.object({
  id: setupStageId,
  title: z.string(),
  steps: z.array(setupStep),
})

export const setupRemainingStep = z.object({
  id: z.string(),
  title: z.string(),
  stage: setupStageId,
  to: z.string(),
})

export const starterShiftTypeSuggestion = z.object({
  name: z.string(),
  description: z.string(),
})

export const setupEnvironment = z.object({
  hasBarnCoordinates: z.boolean(),
  boardTokenConfigured: z.boolean(),
  smsSenderConfigured: z.boolean(),
  reachableWorkerCount: z.number().int().nonnegative(),
  activeWorkerCount: z.number().int().nonnegative(),
})

export const setupPage = z.object({
  today: dayOfTheOrganisation,
  organisation: z.string(),
  timeZone: z.string(),
  settings: organisationSettings,
  activeFeatures: z.array(z.enum(FEATURE_LIST)),
  allowedWhiteboardPanels: z.array(z.enum(WHITEBOARD_PANELS)),
  allowedTaskSubjects: z.array(z.enum(TASK_SUBJECT_KINDS)),
  isOperationallyReady: z.boolean(),
  shouldRedirectToSetup: z.boolean(),
  showSetupCard: z.boolean(),
  hasClosedShift: z.boolean(),
  /** Epoch milliseconds, or null when not dismissed. */
  dismissedAt: z.number().nullable(),
  dismissedBy: z.string().nullable(),
  skippedSteps: z.array(z.string()),
  completedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  remainingSteps: z.array(setupRemainingStep),
  nextUpcomingShiftId: z.string().nullable(),
  starterShiftTypeSuggestions: z.array(starterShiftTypeSuggestion),
  environment: setupEnvironment,
  stages: z.array(setupStage),
})

/**
 * Home's Organisation Setup summary (ADR 0034, honoring ADR 0026).
 *
 * `officer` is strictly `null` for plain Workers so no setup progress chrome or
 * admin metadata crosses the wire to them; `orgStillSettingUp` carries the
 * calm empty-state fact alone.
 */
export const homeSetupSummary = z.object({
  orgStillSettingUp: z.boolean(),
  hasAnyShift: z.boolean(),
  officer: z
    .object({
      shouldRedirectToSetup: z.boolean(),
      showSetupCard: z.boolean(),
      isOperationallyReady: z.boolean(),
      completedCount: z.number().int().nonnegative(),
      totalCount: z.number().int().nonnegative(),
      remainingSteps: z.array(setupRemainingStep),
      dismissedAt: z.number().nullable(),
    })
    .nullable(),
})

export const homePage = z.object({
  today: dayOfTheOrganisation,
  shiftTypes: shiftTypeList,
  /**
   * The rescue's own name, which is this screen's heading (#88).
   *
   * On the composed read rather than a second call to `/day`, for the reason
   * every other field here is: a heading that arrives after the cards is the
   * half-loaded screen #60 refused. It costs no query — `clockHere` already
   * reads the name off the same `orgs` row it reads the timezone from.
   *
   * The sidebar's wordmark stays *Caballus* (#66). That is the application's
   * name and the way home from twenty screens; this is whose barn you are
   * standing in, and they are different facts.
   */
  organisation: z.string(),
  /**
   * Who is reading — three fields and not `/me` whole.
   * Your email and your mobile are yours to read and edit on `/me`'s own
   * screen (#68); a dashboard has no use for them, and a field a screen does
   * not render is a field that goes stale unwitnessed.
   */
  me: me.pick({ volunteerId: true, name: true, domainScopes: true }),
  /**
   * The next Shift you are **standing on** — a roster row naming you that has
   * not ended — or null. `more` is how many of your own follow it, so the card
   * can offer the rest without a second list.
   *
   * A Shift that has closed is not here: it is over, and offering its checklist
   * would be offering a door the server has already shut (#45).
   */
  nextShift: z
    .object({
      id: z.string(),
      day: dayOfTheOrganisation,
      shiftType: anyShiftType,
      startTime: timeOfDay,
      purpose: z.string().nullable(),
      state: z.enum(SHIFT_STATES),
      more: z.number(),
    })
    .nullable(),
  /** Unexpired, newest posted first — the same list `/announcements` answers. */
  announcements: z.array(announcement),
  /**
   * Shifts short of people that **you** could Cover — you are not on them, they
   * are missing something, and a Cover from you would not be refused (ADR 0011:
   * a Cover is refused only for a missing Orientation).
   *
   * The gaps travel rather than the sentences, so `staffingFact` stays the one
   * place those words are written and this screen cannot describe Thursday
   * differently from the Shifts screen or the evening digest.
   */
  cover: z.array(
    z.object({
      id: z.string(),
      day: dayOfTheOrganisation,
      shiftType: anyShiftType,
      startTime: timeOfDay,
      targetHeadcount: z.number(),
      /** How many are still standing on it, for `below_target_headcount`'s sentence. */
      standing: z.number(),
      gaps: z.array(z.enum(STAFFING_GAPS)),
    }),
  ),
  /**
   * Your open Escalations: addressed to a Domain Scope **you hold**, and not
   * yet closed. That is what `/escalations`' own screen already means by
   * *mine*, and what `closeEscalation` admits — so a volunteer holding no Scope
   * has none of these, and the section is absent rather than empty.
   *
   * The thread does not travel. It is on `/escalations`, one tap away, and
   * carrying every comment on every open Escalation onto the first screen of
   * the morning is the cost this composed read exists to avoid.
   */
  escalations: z.array(
    z.object({
      id: z.string(),
      scope: z.enum(DOMAIN_SCOPES),
      framing: z.string(),
      observationText: z.string(),
      observationSubjectLabel: z.string().nullable(),
      /** Epoch milliseconds. */
      escalatedAt: z.number(),
      comments: z.number(),
    }),
  ),
  /** Guided Organisation Setup state for Home redirect, progress card, or calm Worker empty state (ADR 0034). */
  setup: homeSetupSummary,
})

const reorderId = z.uuid()

/**
 * One Item of a past Shift, as History shows it (#140): what it said to do,
 * and its latest outcome with who recorded it and whether it was late.
 */
const historyItem = z.object({
  id: z.string(),
  kind: itemKind,
  subjectKind: taskSubjectKind,
  horseName: z.string().nullable(),
  horseStallName: z.string().nullable(),
  spaceName: z.string().nullable(),
  instructionText: z.string(),
  /** The note for this occurrence, on a hand-added Item alone (#137). */
  note: z.string().nullable(),
  addedByName: z.string().nullable(),
  taskPosition: z.number().int().nullable(),
  /** `null` is blank — nobody recorded anything, which is itself the record. */
  outcome: itemOutcome.nullable(),
  outcomeReason: z.string().nullable(),
  /** Epoch milliseconds. */
  outcomeAt: z.number().nullable(),
  outcomeByName: z.string().nullable(),
  outcomeLate: z.boolean(),
})

/**
 * Past Shifts and their outcomes, a week at a time, newest first (#140).
 *
 * `older` is the `through` of the next page back — the newest earlier day that
 * has a Shift to show — or `null` when there is nothing older.
 */
export const history = z.object({
  shiftTypes: shiftTypeList,
  from: dayOfTheOrganisation,
  through: dayOfTheOrganisation,
  shifts: z.array(
    z.object({
      id: z.string(),
      day: dayOfTheOrganisation,
      shiftType: anyShiftType,
      startTime: z.string(),
      /** Epoch milliseconds, or null for a past Shift nobody closed. */
      closedAt: z.number().nullable(),
      closedByName: z.string().nullable(),
      /** The viewer was rostered on it, and `roster` did not remove them. */
      yours: z.boolean(),
      items: z.array(historyItem),
    }),
  ),
  older: dayOfTheOrganisation.nullable(),
})

export const SYNC_BATCH_PATHS = [
  '/items/done',
  '/items/not-done',
  '/items/drop',
  '/items/assign',
  '/items/hand',
  '/shifts/notes',
  '/observations',
  '/observations/disposition',
  '/attendance/sign-in',
  '/attendance/sign-out',
] as const

export type SyncBatchPath = (typeof SYNC_BATCH_PATHS)[number]

export const syncTopicSchema = z.enum(['shift', 'board'])

export const syncEventSchema = z.object({
  seq: z.number().int().positive(),
  topic: syncTopicSchema,
  entityId: z.string(),
  kind: z.string(),
  payload: z.unknown(),
  recordedAt: z.number().int(),
})

export type SyncEventWire = z.output<typeof syncEventSchema>

export const syncSnapshotResponse = z.discriminatedUnion('topic', [
  z.object({
    topic: z.literal('shift'),
    cursor: z.number().int().nonnegative(),
    shift: shiftChecklist,
  }),
  z.object({
    topic: z.literal('board'),
    cursor: z.number().int().nonnegative(),
    board,
  }),
])

export type SyncSnapshotResponse = z.output<typeof syncSnapshotResponse>

export const syncDeltaResponse = z.object({
  cursor: z.number().int().nonnegative(),
  events: z.array(syncEventSchema),
  hasMore: z.boolean(),
})

export type SyncDeltaResponse = z.output<typeof syncDeltaResponse>

export const syncBatchMutation = z.object({
  idempotencyKey: z.string().min(1),
  path: z.enum(SYNC_BATCH_PATHS),
  body: z.record(z.string(), z.unknown()),
})

export const syncBatchRequest = z.object({
  mutations: z.array(syncBatchMutation).max(50),
})

export const syncBatchResult = z.object({
  idempotencyKey: z.string(),
  status: z.number().int(),
  body: z.unknown(),
})

export const syncBatchResponse = z.object({
  cursor: z.number().int().nonnegative(),
  results: z.array(syncBatchResult),
})

export type SyncBatchResponse = z.output<typeof syncBatchResponse>

export const contract = {
  reads: {
    '/day': { feature: null, answers: day },
    '/me': { feature: null, answers: me },
    /** Server-composed shell chrome, navigation, and active Feature capabilities (ADR 0033). */
    '/shell': { feature: null, answers: shell },
    /** The barn's dashboard: what is happening today, composed by the server (#67). */
    '/home': { feature: null, answers: homePage },
    /** Guided Organisation Setup state derived live from domain tables (ADR 0034). */
    '/setup': { feature: null, answers: setupPage },
    '/volunteers': { feature: null, answers: people },
    /**
     * Who an Urgent Send would reach (#77). On the read-everything floor: it
     * is a count and never a contact detail, and the two carve-outs ADR 0010
     * makes from the floor are the details themselves and the audit log.
     */
    '/reach': { feature: 'urgent_sms', answers: reachReport },
    '/release-versions': { feature: 'release_required', answers: releaseVersionList },
    '/audit': { feature: null, answers: auditLog },
    '/spaces': { feature: null, answers: spaceList },
    '/horses': { feature: 'horse_records', answers: horseList },
    /** The first parameterised path — see `PathParamNames` above. */
    '/horses/:horseId': { feature: 'horse_records', answers: horseProfile },
    '/suppliers': { feature: null, answers: supplierList },
    '/products': { feature: null, answers: productList },
    /** The read-only screen of posted numbers, and the rescue's standing rules (ADR 0014). */
    '/contacts': { feature: null, answers: contactsPage },
    /** Unexpired Announcements, newest posted first — the home screen's own read (#46, ADR 0018). */
    '/announcements': { feature: null, answers: announcementList },
    /**
     * The Board. The one endpoint the barn's tablet may read, and the only one
     * whose authorization is not a person (ADR 0022).
     */
    '/board': { feature: 'board', answers: board },
    /** The recurring commitments and their Standing Rosters (ADR 0001). */
    '/shift-patterns': { feature: null, answers: shiftPatternList },
    /** The Organisation's own Shift Types, Retired ones marked — the desk's read (#135). */
    '/shift-types': { feature: null, answers: z.object({ shiftTypes: shiftTypeList }) },
    /** The schedule: every Shift from today to the end of the horizon, rosters and all. */
    '/shifts': { feature: null, answers: shiftList },
    /** One dated Shift's checklist — its own Items, the day's, and its Prep owed (ADR 0013). */
    '/shifts/:shiftId': { feature: null, answers: shiftChecklist },
    /** The numbers the rescue owns, and the decisions still owed (ADR 0015). */
    '/thresholds': { feature: 'weather', answers: thresholds },
    /** Today's Reading, whole — the hours it read as well as what they resolved to. */
    '/weather': { feature: 'weather', answers: weather },
    /** The Task catalogue (ADR 0013). */
    '/tasks': { feature: null, answers: taskList },
    /** Which Shift Type normally does which Task, and the decisions still owed (ADR 0013). */
    '/task-assignments': { feature: null, answers: taskAssignmentList },
    /** The sign-in sheet, whole, behind `roster` — the hours report is built from this (ADR 0012). */
    '/attendance': { feature: 'attendance', answers: attendanceLedger },
    /** One Attendance's own Observations — the Visit sign-out screen's own read (ADR 0014). */
    '/observations/:attendanceId': { feature: 'attendance', answers: observationList },
    /** Every Escalation, on the floor — a holder's open ones are this same read, filtered (ADR 0014). */
    '/escalations': { feature: null, answers: escalationList },
    /** Every Product's days-of-supply forecast, whole (ADR 0019, #47). */
    '/supplies': { feature: 'supplies', answers: suppliesForecast },
    /** Every Reorder, on the floor — a holder's own open ones are this same read, filtered (ADR 0019). */
    '/reorders': { feature: 'supplies', answers: reorderList },
    /**
     * History: past Shifts and their outcomes, on the floor (#140, ADR 0010).
     * `whose` is `all` or `mine`; `through` is the newest day of the page, or
     * `latest` for today. Two path segments rather than a query string, because
     * the typed client interpolates a path's params and has no query (ADR 0021).
     */
    '/history/:whose/:through': { feature: null, answers: history },
    /** Atomic snapshot + sync cursor for `/shifts/:shiftId` or `/board` (ADR 0033). */
    '/sync/snapshot': { feature: null, answers: syncSnapshotResponse },
    /** Sequential delta feed since a known cursor (ADR 0033). */
    '/sync': { feature: null, answers: syncDeltaResponse },
  },
  batches: {
    /** Replays offline-queued barn mutations sequentially with per-item idempotency (ADR 0033). */
    '/sync': { feature: null, accepts: syncBatchRequest, answers: syncBatchResponse },
  },
  streams: {
    /** Live SSE delta stream for committed shift and board changes (ADR 0033). */
    '/sync/events': { feature: null, event: syncEventSchema },
  },
  writes: {
    /**
     * One of the Organisation's Settings, switched by a holder of `grants`
     * with a reason the audit entry carries (ADR 0031). Refused while a
     * Feature that needs it is in use, or while one it needs is not, naming
     * what is in the way; it never switches anything else to make room.
     *
     * Belongs to no Feature, or switching a Feature back on would be refused
     * for the Feature being off. `neverQueued`, because a policy for everyone
     * at once is not something to land on Thursday from a pocket.
     */
    '/organisation/settings': {
      feature: null,
      accepts: z.object({
        setting: z.enum(SETTINGS),
        on: z.boolean(),
        reason: z.string().min(1).max(500),
      }),
      answers: z.object({ settings: organisationSettings }),
      neverQueued: true,
    },
    /**
     * Dismisses the post-readiness setup card on `/` (ADR 0034). Audited; the
     * Organisation can always reopen `/setup` from Admin navigation later.
     */
    '/setup/dismiss': {
      feature: null,
      accepts: z.object({ reason: z.string().max(500).nullish() }),
      answers: z.object({ dismissedAt: z.number() }),
      neverQueued: true,
    },
    /** Reopens dismissed Organisation Setup state (ADR 0034). Audited. */
    '/setup/reopen': {
      feature: null,
      accepts: z.object({ reason: z.string().max(500).nullish() }),
      answers: z.object({ dismissedAt: z.null() }),
      neverQueued: true,
    },
    /**
     * Marks an optional Organisation Setup step "Not right now" (ADR 0034).
     * Audited; prerequisite and readiness-required steps are refused (409).
     */
    '/setup/skip': {
      feature: null,
      accepts: z.object({
        stepId: z.string().min(1).max(100),
        reason: z.string().max(500).nullish(),
      }),
      answers: z.object({ skippedSteps: z.array(z.string()) }),
      neverQueued: true,
    },
    /** Clears a previously skipped optional Organisation Setup step (ADR 0034). Audited. */
    '/setup/unskip': {
      feature: null,
      accepts: z.object({
        stepId: z.string().min(1).max(100),
        reason: z.string().max(500).nullish(),
      }),
      answers: z.object({ skippedSteps: z.array(z.string()) }),
      neverQueued: true,
    },
    /**
     * Your own name and mobile, changed by you (#68, ADR 0027).
     *
     * **No `volunteerId` and no `reason`.** The subject is the actor and there
     * is no shape in which this edits somebody else; and a reason exists
     * because somebody is explaining a decision about another person, which
     * this is not.
     */
    '/me/contact-details': {
      feature: null,
      accepts: z.object({
        // Trimmed before it is measured: `min(1)` counts characters, so a name
        // of three spaces would pass it and reach the column as the empty
        // string — blanking the person across the roster, the Board and every
        // Shift screen, with no `roster` door to put it back through.
        name: z.string().trim().min(1).max(200),
      }),
      answers: z.void(),
    },
    /**
     * A code to a **new** mobile number (#78, ADR 0029).
     *
     * **The mobile left the endpoint above when it became a credential.** ADR
     * 0027 gave a Volunteer three fields — name, mobile and email — and moved
     * only the email through a verification, because only the email could lock
     * somebody out. ADR 0029 makes that true of the number too, so it takes the
     * same shape: a code to the **new** number, of a type structurally
     * unreachable from the login screen, and nothing moves until it comes back.
     *
     * `neverQueued`, like the email pair, and for a second reason besides: the
     * code is Twilio Verify's and lives ten minutes, so a request replayed from
     * a pocket on Thursday would text a stranger about nothing.
     */
    '/me/mobile/code': {
      feature: null,
      accepts: z.object({ mobile: z.string().min(1).max(60) }),
      answers: z.void(),
      neverQueued: true,
    },
    /** Moves your number, once the code proves the handset (#78, ADR 0029). */
    '/me/mobile': {
      feature: null,
      accepts: z.object({
        mobile: z.string().min(1).max(60),
        code: z.string().min(1).max(20),
      }),
      answers: z.void(),
      neverQueued: true,
    },
    /**
     * Giving the number up, with no code (#78).
     *
     * Verification exists to stop somebody being locked out by a number they
     * cannot receive at; giving one up cannot lock anybody out — the address is
     * still there and still signs them in — and asking a volunteer to prove
     * they hold a handset before they may stop giving it to us is the wrong way
     * round.
     *
     * `neverQueued` all the same: this one **is** safe to repeat, but a removal
     * replayed from a pocket days later would take away a number the volunteer
     * has since put back.
     */
    '/me/mobile/removal': {
      feature: null,
      accepts: z.object({}),
      answers: z.void(),
      neverQueued: true,
    },
    /**
     * Clearing a STOP you have already told the carrier to lift (#82, ADR
     * 0028).
     *
     * **The un-stop is an act inside the app, not a webhook.** A volunteer who
     * replied STOP can tell the *carrier* to resume — START, YES and UNSTOP are
     * keywords the campaign registers and Twilio honours — and this application
     * never finds out, because ADR 0028 deliberately owns no inbound webhook
     * and that decision stands. Without this, `volunteers.sms_stopped_at` is
     * written in one place and cleared nowhere, so somebody who did exactly what
     * the campaign told them to do to come back stays out of every count
     * permanently. `/terms` already promises this door and this is it.
     *
     * **It is not a second consent.** `sms_consent_at` is the record of the
     * volunteer agreeing, captured at invite (#77), and this neither re-asks
     * that question nor overwrites that date: somebody who never consented is
     * still unreachable afterwards.
     *
     * **It is not a way past the carrier.** Twilio remains the system of
     * record. If they have not texted START the next send still fails with
     * 21610 and `recordStop` stamps the column again — this clears *our* copy,
     * and the carrier's own answer is what decides.
     *
     * No `volunteerId`, like the rest of `/me`: the subject is the actor,
     * structurally. Queued like any other current-state edit — repeating it can
     * only find the column already clear.
     */
    '/me/sms-stop-clearance': {
      feature: 'urgent_sms',
      accepts: z.object({}),
      answers: z.void(),
    },
    /**
     * Asks for a code at a **new** sign-in address (#68, ADR 0027).
     *
     * `neverQueued`, and not on ADR 0018's *medium rather than ledger*
     * grounds — on the older one `src/server/auth/sign-in.ts` states: a code is
     * a credential exchange, and the whole of ADR 0005 is that a queued write
     * is safe to send twice. Nothing is changed by this call; the address moves
     * only when the code comes back.
     *
     * The email is loose rather than `z.email()` for the reason the sign-in
     * screen's is: a rescue's address book has addresses in it that a validator
     * would refuse and a volunteer still receives mail at.
     */
    '/me/email/code': {
      feature: null,
      accepts: z.object({ email: z.string().min(3).max(320) }),
      answers: z.void(),
      neverQueued: true,
    },
    /**
     * Moves your sign-in address, once the code proves the inbox (#68, ADR
     * 0027).
     *
     * `neverQueued` for the same reason: a code held in a retry queue is a
     * credential waiting to be replayed, and a second attempt under the same
     * key could only ever find a code already spent.
     *
     * It answers how many other sessions it ended, because a person who has
     * just changed their credential should be told that the tablet in the barn
     * is now signed out.
     */
    '/me/email': {
      feature: null,
      accepts: z.object({
        email: z.string().min(3).max(320),
        code: z.string().min(1).max(20),
      }),
      answers: z.object({ sessionsEnded: z.number() }),
      neverQueued: true,
    },
    /**
     * The Coordinator creating a Volunteer — no Account, no code, no login
     * (ADR 0008). The email is loose rather than `z.email()` for the reason the
     * sign-in screen's is: a rescue's address book has addresses in it that a
     * validator would refuse and a volunteer still receives mail at.
     */
    '/volunteers': {
      feature: null,
      accepts: z.object({
        name: z.string().min(1).max(200),
        /**
         * An address, a mobile, or both — at least one, refused in words as
         * `credential_required` when neither is given (#134, ADR 0031). A paid
         * farm hand may have a phone and no inbox they read.
         */
        email: z.string().max(320).nullish(),
        mobile: z.string().max(50).nullish(),
        /**
         * **SMS Consent, and required rather than optional** (ADR 0028, #77).
         *
         * Carriers want documented proof of opt-in, and ADR 0028 is explicit
         * that the opt-in language is *shown to the volunteer rather than
         * assumed*. A field the invite form could leave out is a field it will
         * leave out; a required boolean makes the Coordinator answer it, and
         * `false` is a real answer that costs nothing.
         */
        smsConsent: z.boolean(),
      }),
      answers: z.object({ volunteerId: z.string() }),
    },
    /**
     * Recording or withdrawing SMS Consent afterwards, under `roster` (#77).
     *
     * The invite form is where it is normally captured; this exists because
     * sixty volunteers predate the question, and because *she told me at the
     * barn to stop texting her* is a thing a Coordinator has to be able to act
     * on without waiting for the carrier to hear it.
     */
    '/volunteers/sms-consent': {
      feature: 'urgent_sms',
      accepts: z.object({ volunteerId, consented: z.boolean() }),
      answers: z.void(),
    },
    /**
     * Clearing a recorded STOP on somebody else, under `roster` (#82).
     *
     * The Coordinator's half of the pair `/me/sms-stop-clearance` describes —
     * *ask a Volunteer Coordinator* is the first thing `/terms` offers, because
     * the volunteer standing in the barn saying *I texted START, put me back on*
     * is the common case and finding their own screen is not.
     *
     * **A STOP still cannot be written from here**, and that asymmetry is the
     * point: `sms_stopped_at` is the rescue's copy of what a volunteer told the
     * carrier, and a Coordinator writing *into* it would make two different
     * facts indistinguishable. Withdrawing consent is the Coordinator's own
     * sentence and it has its own column above.
     */
    '/volunteers/sms-stop-clearance': {
      feature: 'urgent_sms',
      accepts: z.object({ volunteerId }),
      answers: z.void(),
    },
    '/volunteers/date-of-birth': {
      feature: null,
      accepts: z.object({
        volunteerId,
        dateOfBirth: dayOfTheOrganisation,
        provenance: z.enum(['photo_id', 'parent_provided']),
        reason,
      }),
      answers: z.void(),
    },
    '/volunteers/orientation': {
      feature: 'orientation_required',
      accepts: z.object({ volunteerId, orientedOn: dayOfTheOrganisation }),
      answers: z.void(),
    },
    '/volunteers/consent': {
      feature: 'consent_required',
      accepts: z.object({
        volunteerId,
        consentedOn: dayOfTheOrganisation,
        parentName: z.string().min(1).max(200),
      }),
      answers: z.void(),
    },
    '/volunteers/release': {
      feature: 'release_required',
      accepts: z.object({
        volunteerId,
        releaseVersionId: z.uuid(),
        signedOn: dayOfTheOrganisation,
        byParent: z.boolean(),
      }),
      answers: z.object({ signatureId: z.string() }),
    },
    '/volunteers/release-revocation': {
      feature: 'release_required',
      accepts: z.object({ signatureId: z.uuid(), reason }),
      answers: z.void(),
    },
    '/volunteers/removal': {
      feature: null,
      accepts: z.object({ volunteerId, reason }),
      answers: z.void(),
    },
    '/volunteers/roles': {
      feature: null,
      accepts: z.object({ volunteerId, role: z.enum(ROLES), reason }),
      answers: z.void(),
    },
    '/volunteers/role-revocation': {
      feature: null,
      accepts: z.object({ volunteerId, role: z.enum(ROLES), reason }),
      answers: z.void(),
    },
    /**
     * One endpoint for both directions, because it is one qualification with
     * one state and two endpoints would let a screen ask for *granted* and
     * *revoked* in the same breath.
     */
    '/volunteers/medication-authority': {
      feature: 'medication_authority',
      accepts: z.object({ volunteerId, granted: z.boolean(), reason }),
      answers: z.void(),
    },
    /**
     * An Orientation is a class: one date for everyone in it (#100). One key
     * for the whole batch (ADR 0020), each person the single write's effect
     * and audit entry.
     */
    '/volunteers/orientation/batch': {
      feature: 'orientation_required',
      accepts: z.object({ volunteerIds, orientedOn: dayOfTheOrganisation }),
      answers: volunteerBatchAnswer('orientation'),
    },
    /**
     * A room signing one Release Version on one day (#100). **`byParent` is
     * not sent**: the app decides it per person from their age on `signedOn`,
     * because a list mixes minors and adults and one box for all of them is
     * wrong for somebody. No date of birth is a skip, since there is then no
     * answer to decide it from.
     */
    '/volunteers/release/batch': {
      feature: 'release_required',
      accepts: z.object({
        volunteerIds,
        releaseVersionId: z.uuid(),
        signedOn: dayOfTheOrganisation,
      }),
      answers: volunteerBatchAnswer('release'),
    },
    /**
     * One Role to many people, with one reason stamped on every entry (#100).
     * **Grant only**: a bulk revocation locks twelve people out mid-week.
     */
    '/volunteers/roles/batch': {
      feature: null,
      accepts: z.object({ volunteerIds, role: z.enum(ROLES), reason }),
      answers: volunteerBatchAnswer('roles'),
    },
    /** Either direction, as the single write — a course passes or lapses for a list (#100). */
    '/volunteers/medication-authority/batch': {
      feature: 'medication_authority',
      accepts: z.object({ volunteerIds, granted: z.boolean(), reason }),
      answers: volunteerBatchAnswer('medicationAuthority'),
    },
    /**
     * **Off only.** The A2P campaign was approved on consent collected from the
     * person at invitation (ADR 0028, #76), and a Coordinator ticking forty
     * boxes *on* is exactly what carrier vetting rejects. Off in bulk is fine —
     * nobody is filtered for being taken off a list. `consented: true` does
     * not parse.
     */
    '/volunteers/sms-consent/batch': {
      feature: 'urgent_sms',
      accepts: z.object({ volunteerIds, consented: z.literal(false) }),
      answers: volunteerBatchAnswer('smsConsent'),
    },
    '/release-versions': {
      feature: 'release_required',
      accepts: z.object({
        label: z.string().min(1).max(200),
        validFrom: dayOfTheOrganisation,
        /**
         * Whether publishing this stales every signature given before
         * `validFrom`. It flags and never removes (ADR 0017).
         */
        obsoletesPrior: z.boolean(),
      }),
      answers: z.object({ releaseVersionId: z.string() }),
    },
    '/spaces': {
      feature: null,
      accepts: z.object({ kind: spaceKind, name: z.string().min(1).max(200) }),
      answers: z.object({ spaceId: z.string() }),
    },
    /**
     * Several Spaces in one act: *ten stalls in the Big Barn*, which was ten
     * trips through the form above.
     *
     * **The names are sent rather than a rule for making them**, which is what
     * keeps the list the desk previewed and the list that lands identical.
     * `src/shared/spaces.ts`'s `seriesNames` is where the numbering lives, and
     * it runs on the screen; the server takes what it produced.
     *
     * One key and one transaction for the whole run (ADR 0020), so a repeat
     * from a pocket cannot half-create a barn, and a name the rescue already
     * has under that kind is **skipped rather than refused** — a Coordinator
     * who already added Stall 1 and then asks for ten stalls means the nine
     * that are missing.
     */
    '/spaces/batch': {
      feature: null,
      accepts: z.object({
        kind: spaceKind,
        names: z.array(z.string().min(1).max(200)).min(1).max(MOST_SPACES_AT_ONCE),
      }),
      answers: z.object({
        spaceIds: z.array(z.string()),
        /** The names that already existed under this kind, in the order sent. */
        skipped: z.array(z.string()),
      }),
    },
    /**
     * A rename, a change of kind, or both — the whole of how splitting or
     * merging a joined Space happens: an edit by someone with the authority
     * to make it, never a gate sensor (ADR 0002).
     */
    '/spaces/edit': {
      feature: null,
      accepts: z.object({ spaceId, kind: spaceKind, name: z.string().min(1).max(200), reason }),
      answers: z.void(),
    },
    /** `retiredOn: null` corrects a mistaken Retirement — a date, never a delete (ADR 0002). */
    '/spaces/retirement': {
      feature: null,
      accepts: z.object({ spaceId, retiredOn: dayOfTheOrganisation.nullable(), reason }),
      answers: z.void(),
    },
    '/horses': {
      feature: 'horse_records',
      accepts: z.object({
        name: z.string().min(1).max(200),
        halterColour: z.string().max(100).nullish(),
        blanketSize: z.string().max(100).nullish(),
        height: z.string().max(50).nullish(),
        photoUrl: z.string().max(2000).nullish(),
      }),
      answers: z.object({ horseId: z.string() }),
    },
    /** A partial edit: an omitted field is unchanged, and `null` clears one that may be (ADR 0003). */
    '/horses/attributes': {
      feature: 'horse_records',
      accepts: z.object({
        horseId,
        name: z.string().min(1).max(200).optional(),
        halterColour: z.string().max(100).nullish(),
        blanketSize: z.string().max(100).nullish(),
        height: z.string().max(50).nullish(),
        photoUrl: z.string().max(2000).nullish(),
        reason,
      }),
      answers: z.void(),
    },
    /** `spaceId: null` clears the assignment for that kind (ADR 0002). */
    '/horses/space': {
      feature: 'horse_records',
      accepts: z.object({ horseId, kind: spaceKind, spaceId: spaceId.nullable() }),
      answers: z.void(),
    },
    /**
     * A herd moved in one act (#99): the single write above, repeated under
     * one key, one audit entry per horse. **Only the kinds that hold a herd** —
     * twelve horses into one stall is only ever a mistake, so `stall` does not
     * parse. Partial: a Departed horse or one not found is skipped and named,
     * while a Space that is missing or of another kind refuses the whole batch,
     * because it is the same for everyone. `spaceId: null` brings them in.
     */
    '/horses/space/batch': {
      feature: 'horse_records',
      accepts: z.object({
        horseIds: z.array(horseId).min(1).max(MOST_AT_ONCE),
        kind: z.enum(HERD_KINDS),
        spaceId: spaceId.nullable(),
      }),
      answers: z.object({
        assigned: z.array(z.string()),
        skipped: z.array(z.object({ horseId: z.string(), because: z.enum(HORSE_BATCH_SKIPS) })),
      }),
    },
    /** `departedOn: null` corrects a mistaken Departure — a date, never a delete (ADR 0002, #32). */
    '/horses/departure': {
      feature: 'horse_records',
      accepts: z.object({ horseId, departedOn: dayOfTheOrganisation.nullable(), reason }),
      answers: z.void(),
    },
    /**
     * Raises an Alert on a horse: a standing warning a volunteer reads before
     * working with it (ADR 0024). `horse_care` and nobody else — a deliberate
     * narrowing of ADR 0014, because an Alert anybody may post is a wall
     * nobody reads, and it is permanent where a Saturday's delay is not. The
     * floor's own door is the Observation, which escalates and already mails
     * this Scope's holders.
     */
    '/alerts': {
      feature: 'horse_records',
      accepts: z.object({
        horseId,
        kind: alertKind,
        // Trimmed before it is measured: a warning of three spaces is a blank
        // line at the top of a profile, and `min(1)` alone lets one through.
        text: z.string().trim().min(1).max(2000),
      }),
      answers: z.object({ alertId: z.string() }),
    },
    /** Edits an Alert's text and kind in place — current state with an audit entry (ADR 0003, 0024). */
    '/alerts/edit': {
      feature: 'horse_records',
      accepts: z.object({
        alertId,
        kind: alertKind,
        text: z.string().trim().min(1).max(2000),
      }),
      answers: z.void(),
    },
    /**
     * Ends an Alert: never a delete, and the reason is **required** rather
     * than the optional `reason` every other edit here carries (ADR 0024). The
     * audit entry answers who and when; only this answers *why the biting
     * Alert is gone*, which is the question asked six months later.
     */
    '/alerts/end': {
      feature: 'horse_records',
      accepts: z.object({ alertId, reason: z.string().trim().min(1).max(500) }),
      answers: z.void(),
    },
    '/suppliers': {
      feature: null,
      accepts: z.object({
        name: z.string().min(1).max(200),
        url: z.string().max(2000).nullish(),
        note: z.string().max(2000).nullish(),
      }),
      answers: z.object({ supplierId: z.string() }),
    },
    '/products': {
      feature: null,
      accepts: z.object({
        name: z.string().min(1).max(200),
        kind: productKind,
        supplierId: supplierId.nullish(),
        prescription: z.boolean(),
        reorderPointDays: z.number().int().positive().nullish(),
        orderingNote: z.string().max(2000).nullish(),
      }),
      answers: z.object({ productId: z.string() }),
    },
    /**
     * Retiring a Product, or correcting a mistaken Retirement with
     * `retiredOn: null` — a date and never a delete, the same act
     * `/spaces/retirement` and `/horses/departure` already are (#64).
     *
     * Refused `product_in_use` while a non-Departed horse's current Feed
     * Schedule still names it; once Retired it can be named on no new
     * schedule, no new reading and no new Reorder (`product_retired`).
     */
    '/products/retirement': {
      feature: null,
      accepts: z.object({ productId, retiredOn: dayOfTheOrganisation.nullable(), reason }),
      answers: z.void(),
    },
    /** A partial edit, the same discipline `/horses/attributes` follows (ADR 0003, ADR 0019). */
    '/products/edit': {
      feature: null,
      accepts: z.object({
        productId,
        name: z.string().min(1).max(200).optional(),
        kind: productKind.optional(),
        supplierId: supplierId.nullish(),
        prescription: z.boolean().optional(),
        reorderPointDays: z.number().int().positive().nullish(),
        orderingNote: z.string().max(2000).nullish(),
        reason,
      }),
      answers: z.void(),
    },
    /** Posts a Contact, under `roster` (ADR 0014). */
    '/contacts': {
      feature: null,
      accepts: z.object({
        name: z.string().min(1).max(200),
        number: z.string().min(1).max(50),
        hours: z.string().max(200).nullish(),
        purpose: z.string().min(1).max(500),
      }),
      answers: z.object({ contactId: z.string() }),
    },
    /** A partial edit, the same discipline `/products/edit` follows (ADR 0003). */
    '/contacts/edit': {
      feature: null,
      accepts: z.object({
        contactId,
        name: z.string().min(1).max(200).optional(),
        number: z.string().min(1).max(50).optional(),
        hours: z.string().max(200).nullish(),
        purpose: z.string().min(1).max(500).optional(),
        reason,
      }),
      answers: z.void(),
    },
    /**
     * Pins a Contact as the Boss, or unpins one, under `roster` (#141, ADR
     * 0031). Its own write because pinning unpins whoever was pinned before,
     * a second row; both are audited.
     */
    '/contacts/pin': {
      feature: null,
      accepts: z.object({ contactId, pinned: z.boolean() }),
      answers: z.void(),
    },
    /** Adds a standing rule — the Reminders panel's residue, under `roster` (ADR 0018). */
    '/standing-rules': {
      feature: null,
      accepts: z.object({ text: z.string().min(1).max(500) }),
      answers: z.object({ standingRuleId: z.string() }),
    },
    /** Edits a standing rule's text in place. */
    '/standing-rules/edit': {
      feature: null,
      accepts: z.object({ standingRuleId, text: z.string().min(1).max(500), reason }),
      answers: z.void(),
    },
    /**
     * Posts an Announcement. Any single Domain Scope, and there is no field
     * here that could name a subject — anything about one horse already has a
     * better home (ADR 0018).
     *
     * **`neverQueued`**, under ADR 0018's restated rule: an Announcement is not
     * true until it arrives, because the app is the medium here rather than the
     * ledger. An author who sees their own phone say *posted* while the wall
     * never got it is the same failure shape as two volunteers each believing
     * they have Thursday covered.
     */
    '/announcements': {
      feature: null,
      accepts: z.object({ text: z.string().min(1).max(2000), expiresOn: dayOfTheOrganisation }),
      answers: z.object({ announcementId: z.string() }),
      neverQueued: true,
    },
    /**
     * Edits an Announcement in place — by the author or any Domain Scope
     * holder, which is the same check as posting: ADR 0010 has no authorship
     * axis for this to lean on (ADR 0018).
     */
    /**
     * **The Urgent Send for an Announcement** (#77), and the amendment to ADR
     * 0018 — which said of an Announcement that *the app sends nothing about
     * it*.
     *
     * Posting still sends nothing; the wall is still a wall. What changed is
     * that a second deliberate act may put one in front of people, once.
     * `neverQueued` is untouched on all three writes: an Urgent Send is the app
     * as medium, not as ledger.
     */
    '/announcements/text': {
      feature: 'urgent_sms',
      accepts: z.object({ announcementId }),
      answers: urgentSent,
      neverQueued: true,
    },
    '/announcements/edit': {
      feature: null,
      accepts: z.object({
        announcementId,
        text: z.string().min(1).max(2000).optional(),
        expiresOn: dayOfTheOrganisation.optional(),
      }),
      answers: z.void(),
      neverQueued: true,
    },
    /**
     * Publishes a new Feed Schedule version for one horse at one Shift Type
     * (ADR 0003). An empty `lines` array is legal — it is how a horse_care
     * holder retires a schedule, as a version rather than a deletion.
     */
    '/feed-schedules': {
      feature: 'horse_records',
      accepts: z.object({
        horseId,
        shiftType,
        validFrom: dayOfTheOrganisation,
        lines: z.array(z.object({ productId, amount: z.string().min(1).max(200), route })),
      }),
      answers: z.object({ feedScheduleVersionId: z.string() }),
    },
    /**
     * A new Shift Type, at the end of the Organisation's list, under `roster`
     * (#135, ADR 0031). Pop-up is not one: it is the kind every Organisation
     * has, so it is never created.
     */
    '/shift-types': {
      feature: null,
      accepts: z.object({ name: z.string().min(1).max(60) }),
      answers: z.object({ shiftTypeId: z.string() }),
    },
    /** A rename, in place: everything already naming the type reads the new name. */
    '/shift-types/edit': {
      feature: null,
      accepts: z.object({ shiftTypeId: shiftType, name: z.string().min(1).max(60) }),
      answers: z.void(),
    },
    /** One type moved to a place in the list, the rest renumbered (#136's shape). */
    '/shift-types/position': {
      feature: null,
      accepts: z.object({ shiftTypeId: shiftType, position: z.number().int().min(1) }),
      answers: z.void(),
    },
    /**
     * Retired, never deleted — refused while a live Pattern or a current Feed
     * Schedule names it, naming which (`shift_type_in_use`).
     */
    '/shift-types/retirement': {
      feature: null,
      accepts: z.object({ shiftTypeId: shiftType }),
      answers: z.void(),
    },
    /** A recurring commitment. It generates nothing by itself (ADR 0001). */
    '/shift-patterns': {
      feature: null,
      accepts: z.object({
        weekday,
        shiftType,
        startTime: timeOfDay,
        targetHeadcount: z.number().int().positive(),
      }),
      answers: z.object({ shiftPatternId: z.string() }),
    },
    /**
     * Edits a Pattern — and, if that is the answer, the Shifts already
     * generated from it that have not happened yet.
     *
     * `applyToScheduled` is **required and never defaulted**: ADR 0001 says the
     * prompt is not optional polish, because without it the model is quietly
     * wrong in the most common editing case — a Coordinator moves a start time
     * and next Tuesday keeps the old one.
     */
    '/shift-patterns/edit': {
      feature: null,
      accepts: z.object({
        shiftPatternId: z.uuid(),
        startTime: timeOfDay.optional(),
        targetHeadcount: z.number().int().positive().optional(),
        applyToScheduled: z.boolean(),
        reason,
      }),
      answers: z.object({ scheduledTouched: z.number() }),
    },
    /**
     * A Shift Type across several weekdays at once — the rescue's actual
     * schedule is AM, Lunch and PM seven days a week, and adding it one Pattern
     * at a time is twenty-one trips through a four-field form (#69).
     *
     * One key and one transaction for the whole run (ADR 0020), the shape
     * `/spaces/batch` already holds, and a weekday that already has a **live**
     * Pattern of this Shift Type is **skipped rather than refused** — a
     * Coordinator who added Monday AM last week and then asks for the week
     * means the six that are missing. A retired one does not block: retirement
     * means *make a new one if you need one*, and un-retiring is a person's own
     * deliberate act.
     *
     * No `MOST_AT_ONCE` constant, unlike `/spaces/batch`: `weekdays` is an
     * array over a seven-value enum, so the cap is the vocabulary rather than a
     * number somebody picked.
     */
    '/shift-patterns/batch': {
      feature: null,
      accepts: z.object({
        shiftType,
        weekdays: z.array(weekday).min(1),
        startTime: timeOfDay,
        targetHeadcount: z.number().int().positive(),
      }),
      answers: z.object({
        shiftPatternIds: z.array(z.string()),
        /** The weekdays that already held a live Pattern of this Shift Type. */
        skipped: z.array(weekday),
      }),
    },
    /** Somebody onto a Standing Roster — the first door the #34 gates stand at. */
    '/shift-patterns/roster': {
      feature: null,
      accepts: z.object({
        shiftPatternId: z.uuid(),
        volunteerId,
        position: assignablePosition,
        applyToScheduled: z.boolean(),
      }),
      answers: z.object({
        scheduledTouched: z.number(),
        /**
         * How many scheduled Shifts were left alone because somebody else
         * already holds Lead on them. At most one Lead per Shift (ADR 0010),
         * so carrying a Pattern change forward has to be able to say *not
         * there* rather than quietly making a second one.
         */
        leadHeldOn: z.number(),
      }),
    },
    /**
     * Retiring a Pattern, or bringing it back. How a rescue stops a Tuesday
     * morning without deleting the Shifts it already made (ADR 0001).
     */
    '/shift-patterns/retirement': {
      feature: null,
      accepts: z.object({ shiftPatternId: z.uuid(), retired: z.boolean(), reason }),
      answers: z.void(),
    },
    '/shift-patterns/roster-removal': {
      feature: null,
      accepts: z.object({
        shiftPatternId: z.uuid(),
        volunteerId,
        applyToScheduled: z.boolean(),
        reason,
      }),
      answers: z.object({ scheduledTouched: z.number() }),
    },
    /**
     * Fills the horizon (ADR 0001). Deliberate, never at boot, and safe to run
     * twice — the second run creates nothing.
     */
    '/shifts/generation': {
      feature: null,
      accepts: z.object({}),
      answers: z.object({ created: z.number(), through: dayOfTheOrganisation }),
    },
    /** A Pop-up: a Shift with no Pattern behind it, staffed by Sign-up (ADR 0011). */
    '/shifts': {
      feature: null,
      accepts: z.object({
        day: dayOfTheOrganisation,
        startTime: timeOfDay,
        targetHeadcount: z.number().int().positive(),
        purpose: z.string().min(1).max(500),
      }),
      answers: z.object({ shiftId: z.string() }),
    },
    /**
     * *Change just Thursday* (ADR 0001, #70): one dated Shift's start time or
     * headcount, and never the Pattern behind it. Setting the start time is
     * first in ADR 0010's list of what Shift Authority carries, and `roster` is
     * the other door, for a Shift the officer is not on.
     *
     * No `applyToScheduled`, because there is nothing forward of one dated
     * Shift to apply to. A closed Shift is refused.
     *
     * `neverQueued`, by ADR 0018's rule: a start time is not true in the barn
     * until the people coming have read it — the app is the medium here, not
     * the ledger — and a move to seven o'clock that arrives at half past six
     * is worse than one refused while the Lead can still say it out loud.
     */
    '/shifts/edit': {
      feature: null,
      accepts: z.object({
        shiftId: z.uuid(),
        startTime: timeOfDay.optional(),
        targetHeadcount: z.number().int().positive().optional(),
        reason,
      }),
      answers: z.void(),
      neverQueued: true,
    },
    /** The Coordinator putting somebody on one dated Shift — the gates' second door. */
    '/shifts/roster': {
      feature: null,
      accepts: z.object({ shiftId: z.uuid(), volunteerId, position: assignablePosition }),
      answers: z.object({ rosterId: z.string() }),
    },
    '/shifts/roster-removal': {
      feature: null,
      accepts: z.object({ shiftId: z.uuid(), volunteerId, reason }),
      answers: z.void(),
    },
    /**
     * A Cover: claiming a place on a Shift you were not rostered on. It lands
     * as a volunteer and never as a Lead, and is **never refused for what the
     * volunteer lacks** (ADR 0011).
     */
    '/shifts/cover': {
      feature: null,
      accepts: z.object({ shiftId: z.uuid() }),
      answers: z.object({ rosterId: z.string() }),
      neverQueued: true,
    },
    /** A Drop: taking yourself off one dated Shift, and never off the Pattern. */
    '/shifts/drop': {
      feature: null,
      accepts: z.object({ shiftId: z.uuid(), reason }),
      answers: z.void(),
      neverQueued: true,
    },
    /**
     * An Acting Lead claim: a rostered volunteer taking charge of a Shift with
     * nobody leading it (ADR 0010). Suggested by Medication Authority then
     * tenure, and **claimable by any** — restricting it to the suggested person
     * leaves a Shift leaderless exactly when that person did not show.
     *
     * `neverQueued`, decided by **ADR 0018's restated rule** rather than by a
     * new carve-out from ADR 0005: *the app queues when it is the ledger, and
     * does not queue when it is the medium*. A tick is true whether or not the
     * app knows; a claim to be in charge of Thursday is not true until it
     * arrives, because the app is the thing doing the communicating. Two
     * volunteers each looking at their own phone and each seeing that they are
     * leading Thursday is character-for-character the Unsent failure that rule
     * was restated to catch.
     */
    '/shifts/acting-lead': {
      feature: 'leads',
      accepts: z.object({ shiftId: z.uuid() }),
      answers: z.object({ rosterId: z.string() }),
      neverQueued: true,
    },
    /**
     * Short: declared and cleared by a person, never by the app (ADR 0011).
     *
     * One endpoint and a boolean rather than two, the way retiring a Pattern
     * is: declaring and clearing are the same judgement pointed two ways.
     *
     * It **queues** like every other write, and deliberately so under the same
     * rule: here the app is the ledger. *Thursday needs more people than it has*
     * is true in the barn whether or not the app knows, the way a tick is —
     * unlike a Cover, nobody can be misled into thinking a commitment exists —
     * and ADR 0011 already accepts a stale Short as possible. So the queue is
     * transport for a fact, which is exactly where ADR 0018 leaves it.
     */
    '/shifts/short': {
      feature: null,
      accepts: z.object({ shiftId: z.uuid(), short: z.boolean() }),
      answers: z.void(),
    },
    /**
     * **The Urgent Send for a Short Shift** (#77, ADR 0028).
     *
     * A **second, deliberate act** and not a field on the write above, and the
     * split is the whole design. Declaring Short *queues*: a Shift needing
     * people is true in the barn whether or not the app knows, so the app is
     * the ledger there. A text does not: a message about Tuesday arriving on
     * Thursday is the app as medium failing, which is ADR 0018's own rule and
     * why this carries `neverQueued`.
     *
     * It answers how many it reached, because a half-delivered send has to be
     * visible rather than assumed.
     */
    '/shifts/short/text': {
      feature: 'urgent_sms',
      accepts: z.object({ shiftId: z.uuid() }),
      answers: urgentSent,
      neverQueued: true,
    },
    /**
     * The evening digest: the **one** thing this application sends about
     * staffing, to holders of `roster` (ADR 0011).
     *
     * A write with a deliberate trigger, exactly like `/weather/readings` and
     * generation: an in-process interval is a job that stops the next time the
     * container restarts and nobody notices for a fortnight. It becomes the
     * evening job's one step the day there is a scheduler.
     *
     * The counts come back rather than a bare acknowledgement, because a send
     * that failed must be visible: `sent` below `recipients` is the thing a
     * Coordinator has to be able to see (ADR 0009).
     */
    '/shifts/digest': {
      feature: null,
      accepts: z.object({}),
      answers: z.object({
        recipients: z.number(),
        sent: z.number(),
        shifts: z.number(),
      }),
    },
    /**
     * Adds a Task to the catalogue (ADR 0013). What the rescue may choose
     * among is fixed — this is the whole of it, and there is no ninth field.
     */
    '/tasks': {
      feature: null,
      accepts: z.object({
        subjectKind: taskSubjectKind,
        priority: taskPriority,
        period: taskPeriod,
        requiresMedicationAuthority: z.boolean(),
        conditionName: conditionName.nullish(),
        prepForShiftType: shiftType.nullish(),
        toleranceCount: z.number().int().positive().nullish(),
        closing: z.boolean(),
        instructionText: z.string().min(1).max(2000),
      }),
      answers: z.object({ taskId: z.string() }),
    },
    /**
     * A partial edit, the same discipline `/products/edit` follows. `subjectKind`
     * and `period` are not editable — either changes what every Item this Task
     * has already produced meant, which is bigger than a catalogue correction.
     */
    '/tasks/edit': {
      feature: null,
      accepts: z.object({
        taskId: z.uuid(),
        priority: taskPriority.optional(),
        requiresMedicationAuthority: z.boolean().optional(),
        conditionName: conditionName.nullish(),
        prepForShiftType: shiftType.nullish(),
        toleranceCount: z.number().int().positive().nullish(),
        closing: z.boolean().optional(),
        instructionText: z.string().min(1).max(2000).optional(),
        reason,
      }),
      answers: z.void(),
    },
    /**
     * Moves one Task to a place in the list, under `horse_care` like the rest
     * of the catalogue (#136, ADR 0031). Current state with an audit entry; the
     * rest renumber around it. A place past the end is the end.
     */
    '/tasks/position': {
      feature: null,
      accepts: z.object({ taskId: z.uuid(), position: z.number().int().positive() }),
      answers: z.void(),
    },
    /**
     * Publishes a Task Assignment version — which Shift Type normally does
     * one Task for one Subject (ADR 0013, ADR 0015's tri-state, reused). A
     * Subject is a horse, a Space, or the rescue: exactly the fields that
     * match the Task's own `subjectKind`, checked on the server.
     */
    '/task-assignments': {
      feature: null,
      accepts: z.object({
        taskId: z.uuid(),
        horseId: horseId.nullable(),
        spaceId: spaceId.nullable(),
        stance: taskAssignmentStance,
        /** Required by `assigned`; null for `deliberately_none`. */
        shiftType: shiftType.nullable(),
        instructionText: z.string().max(2000).nullish(),
        validFrom: dayOfTheOrganisation,
      }),
      answers: z.object({ taskAssignmentId: z.string() }),
    },
    /**
     * Materializes today's Items (ADR 0013): resolves the catalogue, the Feed
     * Schedules, the Task Assignments and the day's Reading into the Items
     * every Shift today shows on opening.
     *
     * A write with a deliberate trigger, exactly like `/shifts/generation` and
     * `/weather/readings` — never at boot, and safe to run twice: the same
     * discipline that makes generation idempotent makes this idempotent too.
     */
    '/items/materialization': {
      feature: null,
      accepts: z.object({}),
      answers: z.object({ day: dayOfTheOrganisation, created: z.number() }),
    },
    /**
     * Publishes a Threshold version — the rescue default with a null
     * `horseId`, a horse's own otherwise (ADR 0015, ADR 0003's versioned tier).
     *
     * `metric` and `provider` are optional because the kind already knows them:
     * cold is air temperature and heat is real feel, and a screen asking a
     * volunteer to restate that is a screen inviting the one answer that
     * silently re-calibrates the barn. A caller may still state them, which is
     * what a rescue recalibrating against a different provider would do.
     */
    '/thresholds': {
      feature: 'weather',
      accepts: z.object({
        horseId: horseId.nullable(),
        kind: thresholdKind,
        stance: z.enum(STANCES),
        /** Required by `overridden`; a `follows_default` row carries none. */
        value: z.number().nullish(),
        metric: metric.optional(),
        provider: weatherProvider.optional(),
        validFrom: dayOfTheOrganisation,
      }),
      answers: z.object({ thresholdVersionId: z.string() }),
    },
    /**
     * Fixes today's weather: fetches the forecast, evaluates every Condition
     * against it and records the whole thing as one Reading.
     *
     * A write rather than a read with a side effect, and a queueable one like
     * every other: it is the act the day's plan is built on. It becomes the
     * daily job's first step when there is a daily job; until then a person at
     * a desk does it, which is the same act with a different hand on it.
     */
    '/weather/readings': {
      feature: 'weather',
      accepts: z.object({}),
      answers: z.object({
        readingId: z.string(),
        provider: weatherProvider,
        stale: z.boolean(),
      }),
    },
    /**
     * Appends a weight or body-condition entry. On the floor — any signed-in
     * Volunteer, not a Domain Scope — because recording that a horse was
     * weighed today is not an edit to a care instruction (`CONTEXT.md`'s Weight).
     */
    '/measurements': {
      feature: 'horse_records',
      accepts: z.object({
        horseId,
        kind: measurementKind,
        value: z.number().positive(),
        method: measurementMethod.nullish(),
        takenOn: dayOfTheOrganisation,
      }),
      answers: z.object({ measurementId: z.string() }),
    },
    /**
     * An arrival, against a Shift or as a Visit (ADR 0012). `volunteerId` is
     * who arrived — self, or somebody else, always attributed to whoever
     * called this rather than to them.
     *
     * `shiftId` present means a Shift row: `description` and `category` are
     * ignored, and the server writes `category: 'shift'` regardless of what
     * was sent. `shiftId` absent means a Visit: both are required, and
     * `category` is never `shift`.
     *
     * Queues, like every ordinary statement about work that already happened
     * (ADR 0005, ADR 0012) — this is not a Cover or a Drop, so it carries no
     * `neverQueued`.
     */
    '/attendance/sign-in': {
      feature: 'attendance',
      accepts: z.object({
        volunteerId,
        shiftId: shiftId.nullish(),
        description: z.string().max(1000).nullish(),
        category: attendanceCategory.nullish(),
      }),
      answers: z.object({ attendanceId: z.string() }),
    },
    /**
     * A departure, resolved rather than named: the server finds the open
     * Attendance for `volunteerId` — against `shiftId` where one is given, the
     * open Visit otherwise — and closes it. **A missing sign-out is never
     * invented by the app**; this is the one thing that ever closes one, and
     * it always names who did (ADR 0012).
     *
     * `supervisingAdultId` and `supervisingAdultPhone` are captured here,
     * alongside the sign-out that already happens at this moment — the adult
     * who supervised a minor, distinct from who was merely present. Naming one
     * requires `attestationRelationship`, which the server refuses unless it
     * is `none` — MSDE's own rule, that a parent, a guardian or a relative may
     * not attest (ADR 0012, #45).
     */
    '/attendance/sign-out': {
      feature: 'attendance',
      accepts: z.object({
        volunteerId,
        shiftId: shiftId.nullish(),
        supervisingAdultId: volunteerId.nullish(),
        supervisingAdultPhone: z.string().max(30).nullish(),
        attestationRelationship: z.enum(ATTESTATION_RELATIONSHIPS).nullish(),
      }),
      answers: z.void(),
    },
    /**
     * Ticks an Item Done — the shift prep queue's write (ADR 0005, ADR 0013,
     * #42). `shiftId` is the Shift open on the phone, which is not always the
     * Item's own: a per-Day Item belongs to the day, and either Shift that
     * day may satisfy it, so this names which one the volunteer was actually
     * standing on. Any Volunteer rostered on that Shift may tick any Item it
     * shows; a Medicate Item needs Medication Authority besides, checked on
     * the server and refused explicitly rather than hidden.
     *
     * Queues like any other statement about work that already happened — it
     * carries no `neverQueued`, unlike Cover, Drop and Acting Lead, because a
     * tick is true whether or not the app knows it yet.
     */
    '/items/done': {
      feature: null,
      accepts: z.object({ shiftId: z.uuid(), itemId: z.uuid() }),
      answers: z.object({ itemOutcomeId: z.string() }),
    },
    /**
     * Drops a Discretionary Item — recorded, never silent (ADR 0013, #45).
     * Requires Shift Authority, and is refused once the Item is overdue: past
     * tolerance the only honest outcome left is Not done with a reason.
     */
    '/items/drop': {
      feature: null,
      accepts: z.object({ shiftId: z.uuid(), itemId: z.uuid(), reason }),
      answers: z.object({ itemOutcomeId: z.string() }),
    },
    /**
     * Records an Item Not done, with a required reason — available to anyone
     * rostered on the Shift, the same floor `/items/done` stands on, because
     * ADR 0013 gives Not done no Shift-Authority gate (#45). This is also how
     * a deviation from the materialized plan is recorded — "it warmed up and
     * we did not blanket" — without the plan itself ever changing mid-Shift.
     */
    '/items/not-done': {
      feature: null,
      accepts: z.object({
        shiftId: z.uuid(),
        itemId: z.uuid(),
        reason: z.string().min(1).max(1000),
      }),
      answers: z.object({ itemOutcomeId: z.string() }),
    },
    /**
     * Sets or clears who is expected to do an Item — a hint, never a gate
     * (ADR 0013, #45). Self-claim and Shift Authority naming somebody else are
     * the same write, resolved inside `assignItem`: naming yourself needs only
     * to be rostered, naming somebody else needs Shift Authority.
     */
    /**
     * Adds an Item by hand to one dated Shift (#137, ADR 0031): a catalogue
     * Task, a subject its kind allows (none for the whole Organisation), and
     * an optional note for this occurrence. The Pop-up's door widened to
     * `horse_care` as ADR 0031 says — `roster` or `horse_care`. The same Task
     * may be added twice; a closed Shift is refused.
     *
     * `neverQueued`, on `/shifts/edit`'s precedent: an instruction is not
     * true until the people doing the work can read it (ADR 0018).
     */
    '/items/hand': {
      feature: null,
      accepts: z.object({
        shiftId: z.uuid(),
        taskId: z.uuid(),
        subjectId: z.uuid().nullish(),
        note: z.string().max(500).nullish(),
      }),
      answers: z.object({ itemId: z.string() }),
      neverQueued: true,
    },
    '/items/assign': {
      feature: null,
      accepts: z.object({
        shiftId: z.uuid(),
        itemId: z.uuid(),
        volunteerId: volunteerId.nullable(),
      }),
      answers: z.void(),
    },
    /**
     * Curates a Shift Note (ADR 0013, #45): Shift Authority while the Shift
     * stands, or `horse_care` afterward — ADR 0010's amendment that lets an
     * officer add to a Shift's own record once its Lead's window has closed.
     */
    '/shifts/notes': {
      feature: null,
      accepts: z.object({
        shiftId: z.uuid(),
        text: z.string().min(1).max(2000),
        horseId: horseId.nullish(),
      }),
      answers: z.object({ shiftNoteId: z.string() }),
    },
    /**
     * Closes a Shift — the record becoming true (ADR 0013, ADR 0014, #45).
     * Requires Shift Authority, and is refused while any Open Attendance or
     * undispositioned Observation remains; the phone adds its own Unsent
     * queue to the same check before ever attempting this write, through
     * `src/shared/shift-close.ts`. Once closed, a Shift is immutable domain
     * fact — there is no reopen.
     */
    '/shifts/close': {
      feature: null,
      accepts: z.object({ shiftId: z.uuid() }),
      answers: z.object({ closedAt: z.number() }),
    },
    /**
     * Records an Observation, on ADR 0010's floor: free text with an optional
     * subject, attaching to the recorder's own open Attendance (ADR 0014).
     * `shiftId` names a Shift row; omitted, it attaches to the caller's open
     * Visit. `observerVolunteerId` is Shift Authority's own act — naming a
     * rostered volunteer as the observer instead of the caller — checked in
     * `src/server/observations/records.ts` rather than declared here, because
     * `shiftId` is nullable and so this write's `MutationAuthorization` can
     * never be Shift Authority's own type (`src/server/api/route.ts`).
     */
    '/observations': {
      feature: null,
      accepts: z.object({
        shiftId: shiftId.nullish(),
        text: z.string().min(1).max(2000),
        subjectKind: observationSubjectKind.nullish(),
        subjectId: z.uuid().nullish(),
        subjectLabel: z.string().max(200).nullish(),
        observerVolunteerId: volunteerId.nullish(),
      }),
      answers: z.object({ observationId: z.string() }),
    },
    /**
     * A Visit's own second exit at sign-out: noted, with no action — belongs
     * to the Observation's own recorder alone (ADR 0014). The first exit,
     * Escalate, is the ordinary `/escalations` write below, which
     * dispositions the Observation itself the moment it lands.
     */
    '/observations/note': {
      feature: 'attendance',
      accepts: z.object({ observationId }),
      answers: z.void(),
    },
    /**
     * A Shift's own two remaining exits, at close: noted with no action, or
     * curated into Shift Notes — Shift Authority's own act, and never the
     * recorder's alone, because "close is the only moment when the person who
     * can act on it is standing there holding the phone" (ADR 0014, #45).
     * Curating also appends the Shift Note itself, in the Lead's own words
     * where they differ from the Observation's.
     */
    '/observations/disposition': {
      feature: null,
      accepts: z.object({
        shiftId: z.uuid(),
        observationId,
        disposition: z.enum(['noted_no_action', 'curated_into_shift_notes']),
        /** Required by `curated_into_shift_notes`; ignored by `noted_no_action`. */
        noteText: z.string().max(2000).nullish(),
      }),
      answers: z.void(),
    },
    /**
     * Escalates an Observation to exactly one Domain Scope: Shift Authority
     * over the Shift it was recorded on, or a holder of `scope` adopting it
     * into their own (ADR 0014). `framing` is the escalator's own words, never
     * the Observation's — curation the app was about to lose. One Observation
     * may carry many Escalations, and they share no state with each other.
     */
    '/escalations': {
      feature: null,
      accepts: z.object({
        observationId,
        scope: z.enum(DOMAIN_SCOPES),
        framing: z.string().min(1).max(2000),
      }),
      answers: z.object({ escalationId: z.string() }),
    },
    /**
     * Appends to an Escalation's thread — ADR 0010's fourth scope-free write
     * (ADR 0014). Anyone signed in, before close and after.
     */
    '/escalations/comments': {
      feature: null,
      accepts: z.object({ escalationId, text: z.string().min(1).max(2000) }),
      answers: z.object({ commentId: z.string() }),
    },
    /**
     * Closes an Escalation: a holder of its own addressed Scope, and a note —
     * never the escalator, never the reporter, and never a reopen (ADR 0014).
     */
    '/escalations/close': {
      feature: null,
      accepts: z.object({ escalationId, note: z.string().min(1).max(2000) }),
      answers: z.void(),
    },
    /**
     * Appends a Days-of-Supply reading (ADR 0019, #47). Written by holders of
     * `supplies` from anywhere, or by Shift Authority over the Shift named in
     * `shiftId` — the person standing in the feed room. `shiftId` is optional,
     * so — the same reason `/observations` and `/escalations` check theirs
     * inside the domain function rather than declaring it — this can never be
     * `MutationAuthorization`'s Shift-Authority type (`src/server/api/route.ts`);
     * `src/server/supplies/records.ts` runs the actual check.
     */
    '/supplies/readings': {
      feature: 'supplies',
      accepts: z.object({
        productId,
        daysRemaining: z.number().nonnegative(),
        countedOn: dayOfTheOrganisation,
        shiftId: z.uuid().nullish(),
      }),
      answers: z.object({ readingId: z.string() }),
    },
    /**
     * Opens a Reorder against one Product, under `supplies` — `escalationId`
     * links it back to the Escalation it may have been created from, sharing
     * no state with it (ADR 0019).
     */
    '/reorders': {
      feature: 'supplies',
      accepts: z.object({ productId, escalationId: escalationId.nullish() }),
      answers: z.object({ reorderId: z.string() }),
    },
    /**
     * Appends to a Reorder's thread, under `supplies` — unlike the
     * Escalation's own thread, never floor-writable (ADR 0019).
     */
    '/reorders/comments': {
      feature: 'supplies',
      accepts: z.object({ reorderId, text: z.string().min(1).max(2000) }),
      answers: z.object({ commentId: z.string() }),
    },
    /** Closes a Reorder with a note, under `supplies` — there is no reopen (ADR 0019). */
    '/reorders/close': {
      feature: 'supplies',
      accepts: z.object({ reorderId, note: z.string().min(1).max(2000) }),
      answers: z.void(),
    },
    /**
     * One photograph of one panel of a rescue's paper board, turned into
     * records (ADR 0023, #59). Spec #32 said *migration is manual entry
     * starting with the first horse; no importer*; this overturns it
     * deliberately, and ADR 0023 is where the reasoning lives.
     *
     * **One endpoint, taking a declared panel.** A new panel kind later is a
     * value, not a new path — and one call per panel, so a botched grain read
     * cannot roll back the phone numbers and each payload stays small.
     *
     * **The image is base64 inside the payload**, not multipart: `ApiResponse`
     * carries no headers (ADR 0020) and a second door outside `route.ts` would
     * be the first hole in ADR 0016's fence. It is capped, refused over the cap
     * in words, and **never stored** — there is no object storage, and adding
     * it to serve a one-time act is the tail wagging the dog.
     *
     * **`neverQueued`**, keeping its idempotency key, under ADR 0018's rule as
     * ADR 0005 leaves it: this is a desk act done once on wifi, and holding
     * five megabytes in IndexedDB to retry would buy nothing and cost a second
     * paid call.
     */
    '/whiteboard-read': {
      feature: null,
      accepts: z.object({
        panel: whiteboardPanel,
        mediaType: z.enum(WHITEBOARD_IMAGE_TYPES),
        image: z.string().min(1).max(MOST_IMAGE_BASE64_CHARS),
      }),
      answers: whiteboardReport,
      neverQueued: true,
    },
  },
} as const satisfies Contract

/** The reads a contract declares, as a path type. */
export type ReadPath<C extends Contract> = keyof C['reads'] & RoutePath

/** The writes a contract declares, as a path type. */
export type WritePath<C extends Contract> = keyof C['writes'] & RoutePath

/** What a read answers, as the caller receives it. */
export type Answers<C extends Contract, P extends ReadPath<C>> = z.output<C['reads'][P]['answers']>

/** What a write answers, as the caller receives it. */
export type AnswersWrite<C extends Contract, P extends WritePath<C>> = z.output<
  C['writes'][P]['answers']
>

/** What a write takes, before its idempotency key is added (ADR 0005). */
export type Accepts<C extends Contract, P extends WritePath<C>> = z.input<C['writes'][P]['accepts']>

/** What a read's handler must answer with, or a refusal. */
export type Sends<C extends Contract, P extends ReadPath<C>> =
  z.input<C['reads'][P]['answers']> | Failure

/** What a write's handler must answer with, or a refusal. */
export type SendsWrite<C extends Contract, P extends WritePath<C>> =
  z.input<C['writes'][P]['answers']> | Failure

/** What a write's handler receives: the payload it declared, and the key. */
export type Received<C extends Contract, P extends WritePath<C>> = z.output<
  C['writes'][P]['accepts']
> & { readonly idempotencyKey: string }

type ContractBatches<C extends Contract> =
  C['batches'] extends Readonly<Record<RoutePath, BatchEndpoint>> ? C['batches'] : never

type ContractStreams<C extends Contract> =
  C['streams'] extends Readonly<Record<RoutePath, StreamEndpoint>> ? C['streams'] : never

/** The batch endpoints a contract declares, as a path type. */
export type BatchPath<C extends Contract> = keyof ContractBatches<C> & RoutePath

/** What a batch endpoint takes. */
export type AcceptsBatch<C extends Contract, P extends BatchPath<C>> = z.input<
  ContractBatches<C>[P]['accepts']
>

/** What a batch endpoint answers, as the caller receives it. */
export type AnswersBatch<C extends Contract, P extends BatchPath<C>> = z.output<
  ContractBatches<C>[P]['answers']
>

/** What a batch endpoint's handler returns, or a refusal. */
export type SendsBatch<C extends Contract, P extends BatchPath<C>> =
  z.input<ContractBatches<C>[P]['answers']> | Failure

/** What a batch handler receives. */
export type ReceivedBatch<C extends Contract, P extends BatchPath<C>> = z.output<
  ContractBatches<C>[P]['accepts']
>

/** The SSE streams a contract declares, as a path type. */
export type StreamPath<C extends Contract> = keyof ContractStreams<C> & RoutePath

/** What an SSE stream emits on `delta`. */
export type StreamEvent<C extends Contract, P extends StreamPath<C>> = z.output<
  ContractStreams<C>[P]['event']
>
