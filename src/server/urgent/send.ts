/**
 * The Urgent Send: putting a record that already exists in front of people by
 * text (#77, ADR 0028), queued atomically through the transactional outbox so
 * Twilio calls execute outside any database transaction (ADR 0033).
 *
 * **It is a send, not a noun.** What is stored on the domain record is who
 * sent it and when (`shifts.urgent_sent_at` and `announcements.urgent_sent_at`),
 * while `outbox_sms` tracks durable delivery attempts and the rolling 24-hour
 * per-organisation cap.
 */
import type { OrgId, OrgScopedDatabase } from '../../db/for-org'
import { eq } from 'drizzle-orm'
import { enqueueSmsBatch, type OutboxSmsItem } from '../../core/outbox/sms'
import { announcements, shifts } from '../../db/schema'
import { announcementText, isReachable, shortText } from '../../shared/urgent'
import { shiftTypeLabel } from '../../shared/shifts'
import { now, type DayString } from '../../shared/time'
import type { Settings } from '../../shared/settings'
import { originOf, rescueOfOrg } from '../rescues'
import { peopleList, type Person } from '../roster/people'
import { mayCover } from '../shifts/gates'
import { settingsHere } from '../organisation/settings'
import { shiftList } from '../shifts/list'
import { smsIsConfigured } from '../sms'
import { timestampOf } from '../time'
import { recorded, refused, type Recorded } from './outcome'
import { shiftTypesIn } from '../shifts/types'

export { type Recorded, type Refusal } from './outcome'

/** How many of how many, for one prospective send. */
export interface Reach {
  readonly reachable: number
  readonly total: number
}

/** What a sender is shown before confirming, for both cases in one read. */
export interface ReachReport {
  /**
   * Whether a send from this rescue would leave at all (#113, ADR 0033): false
   * when Urgent SMS is switched off or when no Twilio sender is configured for
   * this Organisation.
   */
  readonly texts: boolean
  /** Everybody, which is the Announcement's audience. */
  readonly everyone: Reach
  /** Per Shift, which is *who could cover it* rather than everybody. */
  readonly shifts: readonly { readonly shiftId: string; readonly reach: Reach }[]
}

export async function reachFor(
  db: OrgScopedDatabase,
  orgId: OrgId,
  today: DayString,
  timeZone: string,
): Promise<ReachReport> {
  const [people, schedule, settings] = await Promise.all([
    peopleList(db, today, true),
    shiftList(db, today, timeZone),
    settingsHere(db),
  ])

  const byId = new Map(people.map((person) => [person.id, person]))
  return {
    texts: settings.urgent_sms && smsIsConfigured(orgId),
    everyone: countOf(people),
    shifts: schedule.map((shift) => ({
      shiftId: shift.id,
      reach: countOf(coverersOf(people, byId, shift, settings)),
    })),
  }
}

export interface EnqueuedUrgentSend {
  readonly batchId: string
  readonly recipients: number
  readonly unreachable: number
  readonly queued: number
  readonly refusedByCap: number
  readonly about: Record<string, unknown>
}

export async function enqueueShortText(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  about: { readonly shiftId: string; readonly today: DayString; readonly timeZone: string },
): Promise<Recorded<EnqueuedUrgentSend>> {
  if (!smsIsConfigured(orgId)) return refused('sms_not_configured')

  const [shift] = await db
    .select({
      id: shifts.id,
      day: shifts.day,
      shiftType: shifts.shiftType,
      startTime: shifts.startTime,
      declaredAt: shifts.shortDeclaredAt,
      clearedAt: shifts.shortClearedAt,
      sentAt: shifts.urgentSentAt,
    })
    .from(shifts)
    .where(eq(shifts.id, about.shiftId))
    .limit(1)
  if (shift === undefined) return refused('shift_not_found')

  const declaredAt = shift.clearedAt === null ? shift.declaredAt : null
  if (declaredAt === null) return refused('not_short')
  if (shift.sentAt !== null && shift.sentAt >= declaredAt) return refused('already_sent')

  const [people, schedule, settings, types] = await Promise.all([
    peopleList(db, about.today, true),
    shiftList(db, about.today, about.timeZone),
    settingsHere(db),
    shiftTypesIn(db),
  ])
  const byId = new Map(people.map((person) => [person.id, person]))
  const listed = schedule.find((one) => one.id === about.shiftId)
  const audience = listed === undefined ? [] : coverersOf(people, byId, listed, settings)

  await db
    .update(shifts)
    .set({ urgentSentAt: timestampOf(now()), urgentSentBy: actorVolunteerId })
    .where(eq(shifts.id, about.shiftId))

  const message = shortText(
    {
      shiftType: shiftTypeLabel(types, shift.shiftType),
      day: shift.day,
      startTime: shift.startTime.slice(0, 5),
    },
    appOrigin(orgId),
  )

  const context = { kind: 'shift_short', shiftId: shift.id }
  return recorded(await enqueueAudience(db, orgId, 'shift_short', audience, message, context))
}

export async function enqueueAnnouncementText(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  about: { readonly announcementId: string; readonly today: DayString },
): Promise<Recorded<EnqueuedUrgentSend>> {
  if (!smsIsConfigured(orgId)) return refused('sms_not_configured')

  const [posted] = await db
    .select({
      id: announcements.id,
      text: announcements.text,
      expiresOn: announcements.expiresOn,
      sentAt: announcements.urgentSentAt,
    })
    .from(announcements)
    .where(eq(announcements.id, about.announcementId))
    .limit(1)
  if (posted === undefined) return refused('announcement_not_found')
  if (posted.sentAt !== null) return refused('already_sent')
  if (posted.expiresOn < about.today) return refused('announcement_expired')

  const people = await peopleList(db, about.today, true)

  await db
    .update(announcements)
    .set({ urgentSentAt: timestampOf(now()), urgentSentBy: actorVolunteerId })
    .where(eq(announcements.id, about.announcementId))

  const context = { kind: 'announcement', announcementId: posted.id }
  return recorded(
    await enqueueAudience(
      db,
      orgId,
      'announcement',
      people,
      announcementText(posted.text, appOrigin(orgId)),
      context,
    ),
  )
}

async function enqueueAudience(
  db: OrgScopedDatabase,
  orgId: OrgId,
  kind: string,
  audience: readonly Person[],
  message: string,
  about: Record<string, unknown>,
): Promise<EnqueuedUrgentSend> {
  const reachable = audience.filter(canBeReached)
  const items: OutboxSmsItem[] = []
  for (const person of reachable) {
    const to = person.behindRoster?.mobile
    if (to === undefined || to === null) continue
    items.push({ kind, volunteerId: person.id, recipient: to, body: message })
  }

  const batch = await enqueueSmsBatch(db, orgId, items, { about })
  return {
    batchId: batch.batchId,
    recipients: items.length,
    unreachable: audience.length - reachable.length,
    queued: batch.queued,
    refusedByCap: batch.refusedByCap,
    about,
  }
}

function appOrigin(orgId: OrgId): string | null {
  const rescue = rescueOfOrg(orgId)
  return rescue === null ? null : originOf(rescue)
}

/** How many were meant to get it, and how many did. */
export interface Sent {
  readonly recipients: number
  readonly sent: number
  /** Everybody who could not be reached at all — no number, no consent, a STOP. */
  readonly unreachable: number
}

function reachabilityOf(person: Person) {
  const behind = person.behindRoster
  if (behind === null) return null
  return {
    mobile: behind.mobile,
    smsConsentAt: behind.smsConsentAt,
    smsStoppedAt: behind.smsStoppedAt,
  }
}

function canBeReached(person: Person): boolean {
  const facts = reachabilityOf(person)
  return facts !== null && isReachable(facts)
}

function countOf(audience: readonly Person[]): Reach {
  return { reachable: audience.filter(canBeReached).length, total: audience.length }
}

function coverersOf(
  people: readonly Person[],
  byId: ReadonlyMap<string, Person>,
  shift: {
    readonly roster: readonly {
      readonly volunteerId: string
      readonly endedAs: string | null
    }[]
  },
  settings: Settings,
): readonly Person[] {
  const standing = new Set(
    shift.roster.filter((row) => row.endedAs === null).map((row) => row.volunteerId),
  )
  return people.filter(
    (person) => !standing.has(person.id) && mayCover(byId, person.id, settings).ok,
  )
}
