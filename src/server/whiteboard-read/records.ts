/**
 * The Whiteboard Read itself: a photograph of one panel becomes records
 * (ADR 0023, #59).
 *
 * It writes through the same `createSpaces`, `createHorse`, `createProduct`,
 * `publishFeedSchedule`, `createContact` and `createStandingRule` the desk
 * screens call, in the transaction `mutation` opened — so every record it
 * creates carries the audit entry those already write, authored by whoever
 * pressed the button, with the reason *read from the whiteboard photograph*.
 * That is the durable trail, and it is why there is no import log: a fifth
 * hand-rolled table to remember an import that already left one is what ADR
 * 0019 warned about.
 *
 * **Three rules make it safe, and they are all here rather than in prose.**
 *
 * *Additive only.* A name already held is skipped and named back, exactly as
 * `/spaces/batch` does. A horse already held is skipped **whole** — its Feed
 * Schedule is not republished — so a second run cannot overwrite a correction
 * somebody made after the first.
 *
 * *Partial writes are the point.* Nine horses read out of ten writes nine, in
 * one transaction, and reports the tenth. All-or-nothing means one smudged
 * cell costs the whole board.
 *
 * *The fence is the panel.* Anything outside `PANEL_RECORDS` is reported as
 * could-not-place rather than written, which is what stands between a
 * hallucinated horse on a photograph of the phone numbers and a horse record
 * created by somebody holding only `roster`.
 */
import { inArray } from 'drizzle-orm'
import type { z } from 'zod'

import type { OrgId, OrgScopedDatabase } from '../../db/for-org'
import { contacts, horses, products, spaces, standingRules } from '../../db/schema'
import type { DomainScope } from '../../shared/domain-scopes'
import type { ShiftTypeName } from '../../shared/shifts'
import { liveShiftTypes } from '../../shared/shifts'
import { shiftTypesIn } from '../shifts/types'
import type { ProductKind } from '../../shared/products'
import type { SpaceKind } from '../../shared/spaces'
import type { DayString } from '../../shared/time'
import {
  PANEL_RECORDS,
  RECORD_LABEL,
  readContact,
  readHorse,
  readLine,
  readSpace,
  readStandingRule,
  sameName,
  scopesForPanel,
  type WhiteboardPanel,
  type WhiteboardRecord,
} from '../../shared/whiteboard'
import { createContact, createStandingRule } from '../contacts/records'
import { settingsHere } from '../organisation/settings'
import { publishFeedSchedule } from '../horses/feed-schedules'
import { assignHorseSpace, createHorse, createSpaces } from '../horses/records'
import { createProduct } from '../products/records'
import { ReadingFailed, whiteboardReader, type Photograph, type WhiteboardReading } from './model'

/** What a Whiteboard Read refuses with. Its own union, the way weather's is its own. */
export type Refusal =
  | 'horse_records_not_used'
  /** Nobody has given this deployment a model key; it fails closed rather than obscurely. */
  | 'whiteboard_reader_not_set'
  /** The model did not answer, or declined. Nothing is written. */
  | 'whiteboard_unreadable'
  /** The caller does not hold every Domain Scope this panel writes into. */
  | 'not_authorized_for_panel'

export type Recorded<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly because: Refusal }

export interface WhiteboardReport {
  readonly created: readonly { record: WhiteboardRecord; name: string; id: string }[]
  readonly skipped: readonly { record: WhiteboardRecord; name: string }[]
  readonly blank: readonly string[]
  readonly couldNotPlace: readonly string[]
  readonly check: readonly string[]
}

/** Who is asking, as `RequestContext`'s own `Actor` already carries them. */
export interface Reader {
  readonly volunteerId: string
  readonly domainScopes: readonly DomainScope[]
}

/** What every audit entry this act writes says, and the whole of the trail it leaves. */
const REASON = 'read from the whiteboard photograph'

export async function recordWhiteboardRead(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actor: Reader,
  input: Photograph,
  today: DayString,
): Promise<Recorded<WhiteboardReport>> {
  // The Scopes the panel writes into, all of them — no new Scope and no new
  // axis (ADR 0010, ADR 0023). Resolved here rather than declared on the route
  // because which Scopes are needed depends on the payload's own `panel`, the
  // same data-dependent check `escalateObservation` and `recordSuppliesReading`
  // already resolve inside themselves.
  const needed = scopesForPanel(input.panel)
  if (!needed.every((scope) => actor.domainScopes.includes(scope))) {
    return { ok: false, because: 'not_authorized_for_panel' }
  }

  // This write reaches `createHorse` and `publishFeedSchedule` without passing
  // through `mutation`'s Feature gate — the route belongs to no Feature,
  // because three of its four panels write nothing about a horse — so the one
  // panel that does is refused here, before the paid call (ADR 0031, #132).
  if (
    PANEL_RECORDS[input.panel].some((record) => record === 'horse' || record === 'feed_schedule')
  ) {
    if (!(await settingsHere(db)).horse_records) {
      return { ok: false, because: 'horse_records_not_used' }
    }
  }

  const reader = whiteboardReader()
  if (reader === null) return { ok: false, because: 'whiteboard_reader_not_set' }

  // The Organisation's own Shift Types, still open for new work — what a
  // panel's feed columns are read against (#135, ADR 0023). A column naming
  // none of them is could-not-place, never a type invented to hold it.
  const types = liveShiftTypes(await shiftTypesIn(db))

  let reading: WhiteboardReading
  try {
    reading = await reader(input, types)
  } catch (error: unknown) {
    if (!(error instanceof ReadingFailed)) throw error
    return { ok: false, because: 'whiteboard_unreadable' }
  }

  return {
    ok: true,
    value: await write(db, orgId, actor.volunteerId, input.panel, reading, today, types),
  }
}

/** The report as it is built up, before it is frozen into the answer. */
interface Sheet {
  readonly created: { record: WhiteboardRecord; name: string; id: string }[]
  readonly skipped: { record: WhiteboardRecord; name: string }[]
  readonly blank: string[]
  readonly couldNotPlace: string[]
  readonly check: string[]
}

async function write(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  panel: WhiteboardPanel,
  reading: WhiteboardReading,
  today: DayString,
  types: readonly ShiftTypeName[],
): Promise<WhiteboardReport> {
  const sheet: Sheet = {
    created: [],
    skipped: [],
    blank: [...reading.blank],
    couldNotPlace: [...reading.couldNotPlace],
    check: [],
  }
  const writes = PANEL_RECORDS[panel]
  const mayWrite = (record: WhiteboardRecord): boolean => writes.includes(record)

  // Every horse this panel could read, parsed once — then its feed lines
  // parsed one at a time, so an unreadable cell in one column costs that cell
  // rather than the horse it was written beside (ADR 0023).
  const parsedHorses = mayWrite('horse')
    ? parseEach(named(reading.horses, sheet), readHorse, 'horse', sheet).map((horse) =>
        withParsedLines(horse, sheet, types),
      )
    : []

  // The stall column *is* the stall list, so a Space named on a row counts as
  // much as one in the Spaces array — a grid panel that listed neither would
  // place nobody. Taken from **every** row rather than only the named ones,
  // because a stall is real whether or not a horse stands in it: that is the
  // whole of why `7 OPEN` keeps its row on the Board (ADR 0002).
  const spaceIds = mayWrite('space')
    ? await writeSpaces(
        db,
        orgId,
        actorVolunteerId,
        parseEach(
          [...reading.spaces, ...reading.horses.flatMap((row) => row.spaces)],
          readSpace,
          'space',
          sheet,
        ),
        sheet,
      )
    : new Map<string, string>()

  const productIds = mayWrite('product')
    ? await writeProducts(db, orgId, actorVolunteerId, parsedHorses, sheet)
    : new Map<string, string>()

  if (mayWrite('horse')) {
    await writeHorses(db, orgId, actorVolunteerId, {
      parsedHorses,
      spaceIds,
      productIds,
      panel,
      today,
      sheet,
    })
  }

  if (mayWrite('contact')) {
    await writeContacts(
      db,
      orgId,
      actorVolunteerId,
      parseEach(reading.contacts, readContact, 'contact', sheet),
      sheet,
    )
  }

  if (mayWrite('standing_rule')) {
    await writeStandingRules(
      db,
      orgId,
      actorVolunteerId,
      parseEach(reading.standingRules, readStandingRule, 'standing_rule', sheet),
      sheet,
    )
  }

  // Whatever the model returned that this panel does not write. Named rather
  // than dropped: a grid read that answered with phone numbers is a fact the
  // person who pressed the button should hear about.
  for (const record of ['space', 'horse', 'contact', 'standing_rule'] as const) {
    if (mayWrite(record)) continue
    const count = countOf(reading, record)
    if (count > 0) {
      sheet.couldNotPlace.push(
        `${String(count)} ${RECORD_LABEL[record]} reading(s) came back, which this panel does not write.`,
      )
    }
  }

  return sheet
}

function countOf(reading: WhiteboardReading, record: WhiteboardRecord): number {
  if (record === 'space') return reading.spaces.length
  if (record === 'horse') return reading.horses.length
  if (record === 'contact') return reading.contacts.length
  return reading.standingRules.length
}

/**
 * The rows the board actually named, and a blank for each one it did not.
 *
 * A grid has a row per stall and a stall's name cell can be empty — a whole
 * panel may carry no names at all. A row with no name is **not a horse**: it is
 * a cell somebody has to go and look at, which is the same answer an illegible
 * cell gets. Reported here rather than left to `readHorse` so the sentence says
 * something useful instead of quoting JSON at somebody.
 */
function named(rows: WhiteboardReading['horses'], sheet: Sheet): unknown[] {
  const kept: unknown[] = []
  for (const [at, row] of rows.entries()) {
    if (row.name !== null && row.name.trim() !== '') {
      kept.push(row)
      continue
    }
    const where = row.spaces.map((space) => `${space.kind} ${space.name}`).join(', ')
    sheet.blank.push(
      where === ''
        ? `Row ${String(at + 1)} of the grid names no horse.`
        : `The row for ${where} names no horse.`,
    )
  }
  return kept
}

/**
 * Parses each element on its own, moving what does not parse to
 * could-not-place rather than coercing it (ADR 0023).
 */
function parseEach<T>(
  rows: readonly unknown[],
  schema: z.ZodType<T>,
  record: WhiteboardRecord,
  sheet: Sheet,
): T[] {
  const kept: T[] = []
  for (const row of rows) {
    const parsed = schema.safeParse(row)
    if (parsed.success) kept.push(parsed.data)
    else sheet.couldNotPlace.push(`A ${RECORD_LABEL[record]} reading did not parse: ${brief(row)}`)
  }
  return kept
}

/** Enough of an unparseable reading to go and look at the board with, and no more. */
function brief(row: unknown): string {
  const text = JSON.stringify(row) ?? 'nothing'
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

/** `kind name` — a Space's identity is its name *under its kind*, as `/spaces/batch` has it. */
function spaceKey(kind: SpaceKind, name: string): string {
  return `${kind} ${name.trim()}`
}

async function writeSpaces(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  wanted: readonly { kind: SpaceKind; name: string }[],
  sheet: Sheet,
): Promise<Map<string, string>> {
  const byKind = new Map<SpaceKind, string[]>()
  for (const space of wanted) {
    const held = byKind.get(space.kind) ?? []
    if (!held.includes(space.name.trim())) held.push(space.name.trim())
    byKind.set(space.kind, held)
  }

  // Read first and compare case-insensitively — `createSpaces` matches names
  // exactly, which is right for a desk screen previewing what it will make and
  // wrong for handwriting, where `Small Barn` and `SMALL BARN` are one Space.
  const alreadyHeld = await db.select({ kind: spaces.kind, name: spaces.name }).from(spaces)
  const heldByKind = new Map<string, Set<string>>()
  for (const row of alreadyHeld) {
    heldByKind.set(row.kind, (heldByKind.get(row.kind) ?? new Set()).add(sameName(row.name)))
  }

  for (const [kind, all] of byKind) {
    const held = heldByKind.get(kind) ?? new Set<string>()
    const names: string[] = []
    for (const name of all) {
      if (held.has(sameName(name))) {
        sheet.skipped.push({ record: 'space', name: spaceKey(kind, name) })
        continue
      }
      held.add(sameName(name))
      names.push(name)
    }
    if (names.length === 0) continue

    const outcome = await createSpaces(db, orgId, actorVolunteerId, { kind, names, reason: REASON })
    if (!outcome.ok) continue
    // The kind, not the word *Space*: the screen already badges the record
    // kind, and stall 7 and pasture 7 are two Spaces that would otherwise read
    // identically in the report and collide as list keys.
    for (const space of outcome.value.created) {
      sheet.created.push({ record: 'space', name: spaceKey(kind, space.name), id: space.id })
    }
    for (const name of outcome.value.skipped) {
      sheet.skipped.push({ record: 'space', name: spaceKey(kind, name) })
    }
  }

  // Read back after creating, so the map carries the Spaces that already
  // existed as well as the ones this run made — a horse whose stall was
  // already on file still gets placed in it.
  const kinds = [...byKind.keys()]
  if (kinds.length === 0) return new Map()
  const rows = await db
    .select({ id: spaces.id, kind: spaces.kind, name: spaces.name })
    .from(spaces)
    .where(inArray(spaces.kind, kinds))
  return new Map(rows.map((row) => [sameName(`${row.kind} ${row.name}`), row.id]))
}

type ParsedLine = ReturnType<typeof readLine.parse>
/** A feeding whose column was found among the Organisation's own types, by id and by name. */
type ParsedFeeding = { shiftType: string; label: string; lines: ParsedLine[] }
type ParsedHorse = Omit<ReturnType<typeof readHorse.parse>, 'feedings'> & {
  feedings: ParsedFeeding[]
}

/**
 * One horse's feed lines, parsed individually.
 *
 * A line that does not parse is named and dropped; the horse, its Space
 * assignments and its other lines all still land. `readHorse` leaves the lines
 * `unknown` precisely so that this can be the granularity.
 */
function withParsedLines(
  horse: ReturnType<typeof readHorse.parse>,
  sheet: Sheet,
  types: readonly ShiftTypeName[],
): ParsedHorse {
  return {
    ...horse,
    feedings: horse.feedings.flatMap((feeding) => {
      // The model is handed the ids and the names; a board says `AM`, so the
      // name is matched as loosely as a Product's is.
      const type =
        types.find((one) => one.id === feeding.shiftType) ??
        types.find((one) => sameName(one.name) === sameName(feeding.shiftType))
      if (type === undefined) {
        sheet.couldNotPlace.push(
          `${horse.name}'s “${feeding.shiftType}” column names no Shift Type this organisation has.`,
        )
        return []
      }
      return [
        {
          shiftType: type.id,
          label: type.name,
          lines: feeding.lines.flatMap((line) => {
            const parsed = readLine.safeParse(line)
            if (parsed.success) return [parsed.data]
            sheet.couldNotPlace.push(
              `A line on ${horse.name}'s ${type.name} did not parse: ${brief(line)}`,
            )
            return []
          }),
        },
      ]
    }),
  }
}

async function writeProducts(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  parsedHorses: readonly ParsedHorse[],
  sheet: Sheet,
): Promise<Map<string, string>> {
  const wanted = new Map<string, { kind: ProductKind; prescription: boolean }>()
  for (const horse of parsedHorses) {
    for (const feeding of horse.feedings) {
      for (const line of feeding.lines) {
        const name = line.productName.trim()
        if (![...wanted.keys()].some((held) => sameName(held) === sameName(name))) {
          wanted.set(name, { kind: line.productKind, prescription: line.prescription })
        }
      }
    }
  }
  if (wanted.size === 0) return new Map()

  // Every Product, not just the names asked for: the match is case-insensitive
  // and a `where name in (…)` could only ever find the exact spellings.
  const existing = await db
    .select({ id: products.id, name: products.name, retiredOn: products.retiredOn })
    .from(products)
  const ids = new Map(existing.map((row) => [sameName(row.name), row.id]))
  const retired = new Set(
    existing.filter((row) => row.retiredOn !== null).map((row) => sameName(row.name)),
  )

  for (const [name, about] of wanted) {
    if (ids.has(sameName(name))) {
      sheet.skipped.push({ record: 'product', name })
      // A Retired Product is still already-held, so it is skipped rather than
      // created a second time — additive-only never means duplicate (#64). But
      // the report says so, because a board still listing it otherwise reads
      // as a Product that silently never appeared.
      if (retired.has(sameName(name))) {
        sheet.check.push(
          `${name} is on the board and is Retired. Nothing was written for it, and no feed schedule naming it can be published.`,
        )
      }
      continue
    }
    // A Topical is never a prescription, whatever the model proposed (#58).
    const prescription = about.kind === 'topical' ? false : about.prescription
    const outcome = await createProduct(db, orgId, actorVolunteerId, {
      name,
      kind: about.kind,
      prescription,
      reason: REASON,
    })
    if (!outcome.ok) {
      sheet.couldNotPlace.push(`The Product ${name} could not be created.`)
      continue
    }
    ids.set(sameName(name), outcome.value.id)
    sheet.created.push({ record: 'product', name, id: outcome.value.id })
    // `prescription` is required on `/products` and no board says it, so every
    // created medication is named for a `horse_care` holder to check.
    if (about.kind === 'medication') {
      sheet.check.push(
        `${name} was read as a medication and recorded as ${prescription ? 'needing' : 'not needing'} a prescription. Check it.`,
      )
    }
  }

  return ids
}

async function writeHorses(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  about: {
    parsedHorses: readonly ParsedHorse[]
    spaceIds: Map<string, string>
    productIds: Map<string, string>
    panel: WhiteboardPanel
    today: DayString
    sheet: Sheet
  },
): Promise<void> {
  const { parsedHorses, spaceIds, productIds, panel, today, sheet } = about
  const names = parsedHorses.map((horse) => horse.name.trim())
  const existing = names.length === 0 ? [] : await db.select({ name: horses.name }).from(horses)
  const held = new Set(existing.map((row) => sameName(row.name)))

  for (const horse of parsedHorses) {
    const name = horse.name.trim()
    // Skipped **whole**, feed lines and all: this act never edits an existing
    // record, so a second run cannot overwrite a correction (ADR 0023).
    if (held.has(sameName(name))) {
      sheet.skipped.push({ record: 'horse', name })
      continue
    }
    held.add(sameName(name))

    const created = await createHorse(db, orgId, actorVolunteerId, {
      name,
      halterColour: horse.halterColour,
      blanketSize: horse.blanketSize,
      height: horse.height,
      reason: REASON,
    })
    if (!created.ok) {
      sheet.couldNotPlace.push(`The horse ${name} could not be created.`)
      continue
    }
    const horseId = created.value.id
    sheet.created.push({ record: 'horse', name, id: horseId })

    for (const place of horse.spaces) {
      const spaceId = spaceIds.get(sameName(spaceKey(place.kind, place.name)))
      if (spaceId === undefined) {
        sheet.couldNotPlace.push(`${name}'s ${place.kind} “${place.name}” is not a Space here.`)
        continue
      }
      await assignHorseSpace(db, orgId, actorVolunteerId, {
        horseId,
        kind: place.kind,
        spaceId,
        reason: REASON,
      })
    }

    if (!PANEL_RECORDS[panel].includes('feed_schedule')) continue
    await writeFeedSchedules(db, orgId, actorVolunteerId, {
      horseId,
      horseName: name,
      horse,
      productIds,
      today,
      sheet,
    })
  }
}

async function writeFeedSchedules(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  about: {
    horseId: string
    horseName: string
    horse: ParsedHorse
    productIds: Map<string, string>
    today: DayString
    sheet: Sheet
  },
): Promise<void> {
  const { horseId, horseName, horse, productIds, today, sheet } = about

  // Grouped first, because a Shift Type is **one** Feed Schedule and the board
  // splits it across columns: AM GRAIN and AM MEDICAL are two cells of the
  // same feeding. Publishing one version per cell would leave two versions of
  // `feed_am` valid from the same day, created in the same transaction and so
  // tying on `created_at` — and the current-schedule read breaks that tie by
  // ordering, so one column's lines would silently vanish while the report
  // claimed both had landed.
  const byShiftType = new Map<ParsedFeeding['shiftType'], ParsedLine[]>()
  const labels = new Map(horse.feedings.map((feeding) => [feeding.shiftType, feeding.label]))
  for (const feeding of horse.feedings) {
    byShiftType.set(feeding.shiftType, [
      ...(byShiftType.get(feeding.shiftType) ?? []),
      ...feeding.lines,
    ])
  }

  for (const [shiftType, read] of byShiftType) {
    const label = labels.get(shiftType) ?? shiftType
    const lines: { productId: string; amount: string; route: ParsedLine['route'] }[] = []
    for (const line of read) {
      const productId = productIds.get(sameName(line.productName))
      if (productId === undefined) {
        sheet.couldNotPlace.push(
          `${horseName}'s ${label} line “${line.productName}” has no Product.`,
        )
        continue
      }
      // A cell that named a Product and no quantity — `fly spray` on its own —
      // is a blank amount, and a blank is shown as a blank rather than filled
      // in. The Product above is still created, so Days of Supply can count
      // it; only the schedule line is dropped (ADR 0023).
      const amount = line.amount.trim()
      if (amount === '') {
        sheet.blank.push(`${horseName}'s ${label} cell says “${line.productName}” with no amount.`)
        continue
      }
      // Otherwise free text, so `2 cups Senior` and the board's own `2 wells`
      // land as written and nothing here divides a sack (ADR 0019).
      lines.push({ productId, amount, route: line.route })
    }
    if (lines.length === 0) continue

    const published = await publishFeedSchedule(db, orgId, actorVolunteerId, {
      horseId,
      shiftType,
      validFrom: today,
      lines,
    })
    if (!published.ok) {
      // The whole (horse, Shift Type) schedule is left standing rather than
      // republished without the offending line: a schedule quietly missing a
      // Product is a worse record than the one already there (#64).
      sheet.couldNotPlace.push(
        published.because === 'product_retired'
          ? `${horseName}'s ${label} feed schedule names a Retired Product and was not published.`
          : `${horseName}'s ${label} feed schedule could not be published.`,
      )
      continue
    }
    sheet.created.push({
      record: 'feed_schedule',
      name: `${horseName} — ${label}`,
      id: published.value.id,
    })
  }
}

async function writeContacts(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  parsed: readonly ReturnType<typeof readContact.parse>[],
  sheet: Sheet,
): Promise<void> {
  const names = parsed.map((contact) => contact.name.trim())
  const existing = names.length === 0 ? [] : await db.select({ name: contacts.name }).from(contacts)
  const held = new Set(existing.map((row) => sameName(row.name)))

  for (const contact of parsed) {
    const name = contact.name.trim()
    if (held.has(sameName(name))) {
      sheet.skipped.push({ record: 'contact', name })
      continue
    }
    held.add(sameName(name))
    const created = await createContact(db, orgId, actorVolunteerId, {
      ...contact,
      name,
      reason: REASON,
    })
    if (!created.ok) {
      sheet.couldNotPlace.push(`The contact ${name} could not be created.`)
      continue
    }
    sheet.created.push({ record: 'contact', name, id: created.value.id })
  }
}

async function writeStandingRules(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  parsed: readonly { text: string }[],
  sheet: Sheet,
): Promise<void> {
  // A standing rule has no name, so its own text is its identity: the residue
  // bucket lands verbatim, with no interpretation, and a second run of the
  // same panel recognises the same sentence.
  const existing = await db.select({ text: standingRules.text }).from(standingRules)
  const held = new Set(existing.map((row) => sameName(row.text)))

  for (const rule of parsed) {
    const text = rule.text.trim()
    if (held.has(sameName(text))) {
      sheet.skipped.push({ record: 'standing_rule', name: text })
      continue
    }
    held.add(sameName(text))
    const created = await createStandingRule(db, orgId, actorVolunteerId, { text, reason: REASON })
    if (!created.ok) {
      sheet.couldNotPlace.push(`The standing rule “${text}” could not be created.`)
      continue
    }
    sheet.created.push({ record: 'standing_rule', name: text, id: created.value.id })
  }
}
