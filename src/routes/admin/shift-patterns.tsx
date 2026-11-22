/**
 * The schedule, from the desk: the recurring commitments, who is normally on
 * them, and the fortnight they have generated (`CONTEXT.md`'s Shift Pattern;
 * ADR 0001).
 *
 * **The apply-to-upcoming prompt is a real question, asked every time.** ADR
 * 0001 is explicit that it is not optional polish: a Coordinator who moves
 * somebody to Tuesdays and is never asked will find next Tuesday still showing
 * the old roster. So every edit here carries the answer, and the screen says
 * which way it went.
 *
 * **Adding is bulk by default.** The rescue runs AM, Lunch and PM seven days a
 * week and only the start time and the headcount vary, so the composer is one
 * Shift Type across the days it runs on rather than one Pattern at a time —
 * twenty-one trips through a four-field form was the same schedule spelled the
 * long way. Ticking a single weekday is the old form, so nothing was lost, and
 * a day that already has a live Pattern of that Shift Type is skipped and named
 * back rather than refused (#69).
 *
 * **Generation is a button.** It must never run at boot and there is no
 * scheduler yet, so the hand that fills the horizon is the Coordinator's, and
 * pressing it twice is safe by construction.
 *
 * **A gate is shown, never enforced by hiding.** Somebody who cannot be
 * assigned still appears in the list with the reason against their name — the
 * server refuses, and a person can see why rather than wondering where a name
 * went (ADR 0017).
 *
 * **The fortnight is where a Coordinator sees what is missing**, across the
 * whole generation horizon rather than the next 48 hours, because #7 needs
 * *will this Shift have Medication Authority present* answerable while a roster
 * is being built a fortnight out (ADR 0011). Each Shift says the concrete fact —
 * *no Lead*, *nobody who can give medication* — and never the phrase *staffing
 * gap*, which is an internal term.
 *
 * **Short is one button and it is a person's**, declared and cleared from here
 * or from the Shift itself. The arithmetic beside it never sets it and never
 * takes it away: a Shift can sit marked Short after enough people have Covered,
 * because the human who declared it already weighed who might turn up.
 *
 * **The digest is a button for the same reason generation is.** It must never be
 * an in-process interval pretending to be durable, and until there is a
 * scheduler the hand that sends it is a person's.
 */
import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'

import { Actions, Choice, Empty, Field, Fields, Loading } from '../../components/forms'
import { Refusal } from '../../components/refusal'
import { Alert, AlertTitle } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { Input } from '../../components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table'
import { client } from '../../shared/api-client'
import { refusalText } from '../../shared/refusals'
import {
  ASSIGNABLE_POSITIONS,
  liveShiftTypes,
  shiftTypeLabel,
  type ShiftTypeName,
  WEEKDAY_LABEL,
  WEEKDAYS,
  type AssignablePosition,
  type Weekday,
} from '../../shared/shifts'
import type { RosterGap } from '../../shared/rostering'
import { staffingFacts } from '../../shared/staffing'
import type { Answers, contract } from '../../shared/api-contract'

export const Route = createFileRoute('/admin/shift-patterns')({
  component: ShiftPatterns,
})

type PatternList = Answers<typeof contract, '/shift-patterns'>
type Pattern = PatternList['patterns'][number]
type ScheduleList = Answers<typeof contract, '/shifts'>
type Shift = ScheduleList['shifts'][number]
type People = Answers<typeof contract, '/volunteers'>

const POSITION_LABEL: Record<AssignablePosition | 'acting_lead', string> = {
  lead: 'Lead',
  co_lead: 'Co-Lead',
  acting_lead: 'Acting Lead',
  volunteer: 'Volunteer',
}

const GAP_LABEL: Record<RosterGap, string> = {
  no_orientation: 'no orientation',
  no_current_release: 'no current release',
  no_date_of_birth: 'no date of birth',
  no_consent: 'no parental consent',
}

/**
 * What a Shift Type generally starts at and wants: whatever its live Patterns
 * most often say, so the composer opens on the Organisation's own week rather
 * than on a blank form — and for a type with no Pattern yet, a plain morning
 * for one person (#135). These were three numbers written for one barn; each
 * Organisation now names its own types, so the numbers are read off its own
 * Patterns instead. Presentation and never a rule: nothing on the server reads
 * this, and every field is overwritable.
 */
function genericPattern(
  patterns: readonly Pattern[],
  shiftType: string,
): { startTime: string; targetHeadcount: number } {
  const live = patterns.filter((pattern) => !pattern.retired && pattern.shiftType === shiftType)
  const commonest = <T,>(values: readonly T[]): T | undefined => {
    const counts = new Map<T, number>()
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    return [...counts].sort((left, right) => right[1] - left[1])[0]?.[0]
  }
  return {
    startTime: commonest(live.map((pattern) => pattern.startTime)) ?? '07:00',
    targetHeadcount: commonest(live.map((pattern) => pattern.targetHeadcount)) ?? 1,
  }
}

/** *Monday*, *Monday and Tuesday*, *Monday, Tuesday and Wednesday*. */
function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`
}

/** A card section, now that a `<section>` is no longer one by element rule. */
const CARD = 'mb-4 rounded-lg border border-border bg-background p-4 sm:p-6'

/** The composer surface an *add one of these* form gets inside a card. */
const COMPOSER = 'mt-4 rounded-md border border-border bg-card p-4'

/** A checkbox label sits beside its control, not above it. */
const CHECK_LABEL = 'm-0 flex min-h-11 items-center gap-2 text-sm font-medium text-foreground'

function ShiftPatterns() {
  const [patterns, setPatterns] = useState<PatternList | null>(null)
  const [schedule, setSchedule] = useState<ScheduleList | null>(null)
  const [people, setPeople] = useState<People | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Whether Lead and Co-Lead are offered at all (ADR 0031). Today's shape
  // until `/me` answers, and on its own read so a slow one never holds up the
  // schedule: the server takes any position either way.
  const [usesLeads, setUsesLeads] = useState(true)

  useEffect(() => {
    let current = true
    client
      .get('/me')
      .then((me) => {
        if (current) setUsesLeads(me.settings.leads)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [])

  const load = useCallback(async () => {
    const [listedPatterns, listedShifts, listedPeople] = await Promise.all([
      client.get('/shift-patterns'),
      client.get('/shifts'),
      client.get('/volunteers'),
    ])
    setPatterns(listedPatterns)
    setSchedule(listedShifts)
    setPeople(listedPeople)
  }, [])

  useEffect(() => {
    void load().catch((error: unknown) => {
      setProblem(refusalText(error))
    })
  }, [load])

  const act = useCallback(
    async (
      work: () => Promise<unknown>,
      saying?: (answer: unknown) => string,
    ): Promise<boolean> => {
      setProblem(null)
      setSaid(null)
      setBusy(true)
      try {
        const answer = await work()
        if (saying !== undefined) setSaid(saying(answer))
        await load()
        return true
      } catch (error: unknown) {
        setProblem(refusalText(error))
        return false
      } finally {
        setBusy(false)
      }
    },
    [load],
  )

  if (patterns === null || schedule === null) {
    return (
      <main>
        <h1 className="text-foreground">Shifts</h1>
        {problem === null ? (
          <Loading what="the fortnight" />
        ) : (
          <Alert variant="destructive">
            <AlertTitle>
              <Refusal>{problem}</Refusal>
            </AlertTitle>
          </Alert>
        )}
      </main>
    )
  }

  return (
    <main>
      <h1 className="text-foreground">Shifts</h1>

      {problem !== null && (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}
      {said !== null && (
        <p
          role="status"
          className="mb-3 rounded-md border border-border bg-secondary px-4 py-3 text-sm"
        >
          {said}
        </p>
      )}

      <section className={CARD}>
        <h2 className="mt-0">The fortnight</h2>
        <p>
          Shifts are generated two weeks ahead, copying each Pattern’s roster and start time as they
          stand at that moment. Running this twice creates nothing twice.
        </p>
        <div className="mb-4 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              void act(
                () => client.post('/shifts/generation', {}),
                (answer) => {
                  const { created, through } = answer as { created: number; through: string }
                  return created === 0
                    ? `Nothing to generate; the horizon is full through ${through}.`
                    : `Generated ${String(created)} Shift${created === 1 ? '' : 's'} through ${through}.`
                },
              )
            }}
          >
            Generate the horizon
          </Button>

          {/* The one thing the app sends about staffing, on a deliberate press.
              The counts come back so a send that failed is visible rather than
              assumed — with email as the only channel, a swallowed failure is a
              Coordinator who thinks the roster was told (ADR 0009, ADR 0011). */}
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              void act(
                () => client.post('/shifts/digest', {}),
                (answer) => {
                  const { recipients, sent, shifts } = answer as {
                    recipients: number
                    sent: number
                    shifts: number
                  }
                  return `Sent to ${String(sent)} of ${String(recipients)}, covering ${String(shifts)} shift${shifts === 1 ? '' : 's'}.`
                },
              )
            }}
          >
            Send the evening digest
          </Button>
        </div>

        {schedule.shifts.length === 0 ? (
          <p>No Shifts yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Day</TableHead>
                <TableHead scope="col">Shift</TableHead>
                <TableHead scope="col">Starts</TableHead>
                <TableHead scope="col">On it</TableHead>
                <TableHead scope="col">Missing</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {schedule.shifts.map((shift) => (
                <TableRow key={shift.id}>
                  <th scope="row" className="px-4 py-3 text-left align-top text-sm font-medium">
                    {shift.day}
                  </th>
                  <TableCell>
                    {shiftTypeLabel(schedule.shiftTypes, shift.shiftType)}
                    {shift.staffingMode === 'sign_up' && <em> — open to sign-up</em>}
                    {shift.purpose !== null && <span> — {shift.purpose}</span>}
                  </TableCell>
                  <TableCell>
                    {/* *Change just Thursday* (ADR 0001, #70): this one Shift,
                        never the Pattern — that is the card below, with its
                        own apply-to-upcoming prompt. Keyed on what the server
                        holds so a change re-opens on the new numbers. */}
                    <form
                      key={`${shift.startTime}-${shift.targetHeadcount}`}
                      className="flex flex-wrap items-center gap-2"
                      onSubmit={(event: FormEvent<HTMLFormElement>) => {
                        event.preventDefault()
                        const data = new FormData(event.currentTarget)
                        void act(() =>
                          client.post('/shifts/edit', {
                            shiftId: shift.id,
                            startTime: String(data.get('startTime') ?? ''),
                            targetHeadcount: Number(data.get('targetHeadcount') ?? ''),
                          }),
                        )
                      }}
                    >
                      <Input
                        aria-label={`Starts, ${shiftTypeLabel(schedule.shiftTypes, shift.shiftType)} on ${shift.day}`}
                        name="startTime"
                        type="time"
                        required
                        defaultValue={shift.startTime}
                      />
                      <Input
                        aria-label={`People wanted, ${shiftTypeLabel(schedule.shiftTypes, shift.shiftType)} on ${shift.day}`}
                        name="targetHeadcount"
                        type="number"
                        inputMode="numeric"
                        min="1"
                        required
                        defaultValue={shift.targetHeadcount}
                      />
                      <Button type="submit" variant="outline" size="sm" disabled={busy}>
                        Change this Shift
                      </Button>
                    </form>
                  </TableCell>
                  <TableCell>
                    {shift.roster.filter((member) => member.endedAs === null).length === 0 ? (
                      // Nobody at all, said out loud: a Shift nobody can staff
                      // is still a Shift and still needs doing (ADR 0001).
                      <em>nobody yet</em>
                    ) : (
                      <ul className="m-0 list-disc pl-5">
                        {shift.roster.map((member) => (
                          <li key={member.volunteerId} className="mb-1 last:mb-0">
                            {member.name} — {POSITION_LABEL[member.position]}
                            {member.origin === 'cover' && <span> (covering)</span>}
                            {member.endedAs !== null && (
                              <em>
                                {' '}
                                — {member.endedAs}
                                {member.endedReason !== null && `: ${member.endedReason}`}
                              </em>
                            )}
                            {member.endedAs === null && member.gaps.length > 0 && (
                              <strong>
                                {' '}
                                — {member.gaps.map((gap) => GAP_LABEL[gap]).join(', ')}
                              </strong>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </TableCell>
                  <TableCell>
                    <WhatIsMissing shift={shift} />
                    {/* Declaring and clearing are the same judgement pointed
                        two ways, so one button whose label changes. Never
                        disabled by the arithmetic beside it: Short is fewer
                        people than the Essential Work needs, and the app does
                        not know what that is (ADR 0011). */}
                    <div className="mt-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          void act(() =>
                            client.post('/shifts/short', {
                              shiftId: shift.id,
                              short: shift.short === null,
                            }),
                          )
                        }}
                      >
                        {shift.short === null ? 'Call it short' : 'Clear short'}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section className={CARD}>
        <h2 className="mt-0">A Pop-up</h2>
        <p>An ad-hoc Shift, staffed by sign-up: hosing horses down in heat, a welfare check.</p>
        <form
          className={COMPOSER}
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            void act(() =>
              client.post('/shifts', {
                day: data.get('day') as PatternList['today'],
                startTime: String(data.get('startTime') ?? ''),
                targetHeadcount: Number(data.get('targetHeadcount') ?? ''),
                purpose: String(data.get('purpose') ?? ''),
              }),
            ).then((landed) => {
              if (landed) form.reset()
            })
          }}
        >
          <Fields>
            <Field label="Day" htmlFor="popup-day">
              <Input id="popup-day" name="day" type="date" required defaultValue={patterns.today} />
            </Field>
            <Field label="Starts" htmlFor="popup-start">
              <Input id="popup-start" name="startTime" type="time" required defaultValue="13:00" />
            </Field>
            <Field label="People wanted" htmlFor="popup-headcount">
              <Input
                id="popup-headcount"
                name="targetHeadcount"
                type="number"
                inputMode="numeric"
                min="1"
                required
                defaultValue="2"
              />
            </Field>
            <div className="sm:col-span-2">
              <Field
                label="What it is for"
                htmlFor="popup-purpose"
                hint="This is what a volunteer reads when deciding to sign up."
              >
                <Input
                  id="popup-purpose"
                  name="purpose"
                  required
                  maxLength={500}
                  aria-describedby="popup-purpose-hint"
                />
              </Field>
            </div>
          </Fields>
          <Actions>
            <Button type="submit">Call a Pop-up</Button>
          </Actions>
        </form>
      </section>

      <section className={CARD}>
        <h2 className="mt-0">The Patterns</h2>
        {patterns.patterns.length === 0 && (
          <Empty>
            No Patterns yet. A Pattern is the recurring commitment the fortnight is filled from.
          </Empty>
        )}
        {patterns.patterns.map((pattern) => (
          <PatternCard
            key={pattern.id}
            pattern={pattern}
            types={patterns.shiftTypes}
            people={people}
            usesLeads={usesLeads}
            act={act}
          />
        ))}

        <AddPatterns
          act={act}
          busy={busy}
          types={patterns.shiftTypes}
          patterns={patterns.patterns}
        />
      </section>
    </main>
  )
}

/**
 * One Shift Type across the days it runs on, in one act (#69).
 *
 * This replaces the single-add form rather than sitting beside it: ticking one
 * weekday **is** the old form, and two ways to make a Pattern is one way too
 * many. The rescue's real schedule is AM, Lunch and PM seven days a week, so
 * the composer that matters is *this Shift Type, on these days* — three passes
 * instead of twenty-one.
 *
 * **The ticks survive a submit.** That is the flow the screen is for: tick the
 * week once, then AM, submit, Lunch, submit, PM, submit. Pressing it twice is
 * safe by construction — a weekday already held is skipped and named — so
 * there is nothing for a reset to protect.
 */
function AddPatterns({
  act,
  busy,
  types,
  patterns,
}: {
  act: (work: () => Promise<unknown>, saying?: (answer: unknown) => string) => Promise<boolean>
  busy: boolean
  /** The Organisation's own Shift Types, in its order (#135). */
  types: readonly ShiftTypeName[]
  patterns: readonly Pattern[]
}) {
  const offered = liveShiftTypes(types)
  const first = offered[0]?.id ?? ''
  const [shiftType, setShiftType] = useState<string>(first)
  const [weekdays, setWeekdays] = useState<readonly Weekday[]>([])
  const [startTime, setStartTime] = useState(genericPattern(patterns, first).startTime)
  const [targetHeadcount, setTargetHeadcount] = useState(
    String(genericPattern(patterns, first).targetHeadcount),
  )

  const chose = (chosen: string) => {
    setShiftType(chosen)
    // The generic times the rescue actually runs, so picking Lunch does not
    // mean retyping 12:00 and 1 every time. Overwritable, and overwriting is
    // the point — what varies between a weekday and a Saturday is exactly
    // this, and a Pattern's own *Change it* form is where that is refined.
    setStartTime(genericPattern(patterns, chosen).startTime)
    setTargetHeadcount(String(genericPattern(patterns, chosen).targetHeadcount))
  }

  return (
    <form
      className={COMPOSER}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        void act(
          () =>
            client.post('/shift-patterns/batch', {
              shiftType,
              weekdays: [...weekdays],
              startTime,
              targetHeadcount: Number(targetHeadcount),
            }),
          (answer) => {
            const { shiftPatternIds, skipped } = answer as {
              shiftPatternIds: string[]
              skipped: Weekday[]
            }
            const added =
              shiftPatternIds.length === 0
                ? 'Added nothing.'
                : `Added ${String(shiftPatternIds.length)} Pattern${
                    shiftPatternIds.length === 1 ? '' : 's'
                  }.`
            // The skipped days are said by name rather than counted: *2
            // skipped* leaves a Coordinator counting ticks to work out which
            // two, and the whole reason to skip is that they already have one.
            if (skipped.length === 0) return added
            return `${added} ${listed(skipped.map((weekday) => WEEKDAY_LABEL[weekday]))} already ${
              skipped.length === 1 ? 'has' : 'have'
            } a ${shiftTypeLabel(types, shiftType)} Pattern.`
          },
        )
      }}
    >
      <h3 className="m-0 mb-1 text-base font-semibold text-foreground">Add Patterns</h3>
      <p className="mt-0 text-sm text-muted-foreground">
        One Shift Type across the days it runs on. A day that already has one is left alone.
      </p>
      <Choice
        legend="Shift"
        name="shiftType"
        value={shiftType}
        onChange={chose}
        options={offered.map((type) => ({ value: type.id, label: type.name }))}
      />
      <fieldset className="mt-3 min-w-0 border-0 p-0">
        <legend className="mb-1 block p-0 text-sm font-medium text-foreground">Days</legend>
        <div className="flex flex-wrap gap-x-4">
          {WEEKDAYS.map((weekday) => (
            <label key={weekday} htmlFor={`add-${weekday}`} className={CHECK_LABEL}>
              <Checkbox
                id={`add-${weekday}`}
                checked={weekdays.includes(weekday)}
                onCheckedChange={(checked) => {
                  setWeekdays((held) =>
                    checked === true
                      ? // Kept in WEEKDAYS order rather than tick order, so the
                        // request and anything reading it back run Monday first.
                        WEEKDAYS.filter((day) => day === weekday || held.includes(day))
                      : held.filter((day) => day !== weekday),
                  )
                }}
              />
              {WEEKDAY_LABEL[weekday]}
            </label>
          ))}
        </div>
      </fieldset>
      <Fields>
        <Field label="Starts" htmlFor="add-start">
          <Input
            id="add-start"
            type="time"
            required
            value={startTime}
            onChange={(event) => {
              setStartTime(event.target.value)
            }}
          />
        </Field>
        <Field label="People wanted" htmlFor="add-headcount">
          <Input
            id="add-headcount"
            type="number"
            inputMode="numeric"
            min="1"
            required
            value={targetHeadcount}
            onChange={(event) => {
              setTargetHeadcount(event.target.value)
            }}
          />
        </Field>
      </Fields>
      <Actions>
        {/* Disabled with no day ticked because the request would be refused by
            the contract rather than by anything a person could read. */}
        <Button type="submit" disabled={busy || weekdays.length === 0}>
          Add
        </Button>
      </Actions>
    </form>
  )
}

/**
 * What a Shift is missing, in words — `staffingFacts`, the same derivation the
 * phone and the digest read, so the desk and the barn cannot describe Thursday
 * differently.
 *
 * The desk sees the whole fortnight, with no proximity rule: ADR 0011 computes
 * the gaps "across the full two-week generation horizon for holders of
 * `roster`", because #7 needs *will this Shift have Medication Authority
 * present* answerable while a roster is being built a fortnight out. The
 * phone's 48-hour window is the other half of that same sentence.
 */
function WhatIsMissing({ shift }: { shift: Shift }) {
  const facts = staffingFacts(shift)

  return (
    <>
      {facts.length === 0 ? <span>nothing</span> : <strong>{facts.join(', ')}</strong>}
      {/* A person's call, said as one. The app neither declares Short nor
          withdraws it, and a Coordinator reading this row needs to know which
          of the two things on it a human decided (ADR 0011). */}
      {shift.short !== null && <em> — called short by a person</em>}
    </>
  )
}

function PatternCard({
  pattern,
  types,
  people,
  usesLeads,
  act,
}: {
  pattern: Pattern
  types: readonly ShiftTypeName[]
  people: People | null
  usesLeads: boolean
  act: (work: () => Promise<unknown>, saying?: (answer: unknown) => string) => Promise<boolean>
}) {
  /** Radix's Select cannot carry an empty-string item, so unpicked is ''. */
  const [who, setWho] = useState('')
  const [applyOnRoster, setApplyOnRoster] = useState(false)
  const [applyOnEdit, setApplyOnEdit] = useState(false)

  const scheduled = (answer: unknown) => {
    const { scheduledTouched, leadHeldOn = 0 } = answer as {
      scheduledTouched: number
      leadHeldOn?: number
    }
    const changed =
      scheduledTouched === 0
        ? 'Changed the Pattern. The Shifts already scheduled keep what they were generated with.'
        : `Changed the Pattern, and ${String(scheduledTouched)} scheduled Shift${
            scheduledTouched === 1 ? '' : 's'
          }.`
    // At most one Lead per Shift (ADR 0010), so this is the case where a
    // Pattern change deliberately did not reach a Shift — said out loud rather
    // than left as a number that quietly did not add up.
    return leadHeldOn === 0
      ? changed
      : `${changed} ${String(leadHeldOn)} already ${
          leadHeldOn === 1 ? 'has' : 'have'
        } a Lead and were left alone.`
  }

  const onIt = new Set(pattern.roster.map((member) => member.volunteerId))

  return (
    <article className="mb-3 rounded-md border border-border bg-background p-4">
      <h3 className="mt-0">
        {WEEKDAY_LABEL[pattern.weekday]} {shiftTypeLabel(types, pattern.shiftType)} at{' '}
        {pattern.startTime}
        {pattern.retired && <em> — retired</em>}
      </h3>
      <p className="flex flex-wrap items-center gap-2">
        <span>{pattern.targetHeadcount} people wanted.</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void act(() =>
              client.post('/shift-patterns/retirement', {
                shiftPatternId: pattern.id,
                retired: !pattern.retired,
              }),
            )
          }}
        >
          {pattern.retired ? 'Bring it back' : 'Retire it'}
        </Button>
      </p>
      {pattern.retired && (
        <p>
          <em>
            Generating nothing from here on. The Shifts it already made still stand — take them one
            at a time if they should not happen.
          </em>
        </p>
      )}

      <ul className="m-0 mb-4 list-none overflow-hidden rounded-md border border-border p-0">
        {pattern.roster.length === 0 && (
          <li className="m-0 border-b border-border bg-background px-4 py-2 last:border-b-0">
            <em>Nobody on the standing roster.</em>
          </li>
        )}
        {pattern.roster.map((member) => (
          <li
            key={member.volunteerId}
            className="m-0 flex items-center justify-between gap-4 border-b border-border bg-background px-4 py-2 last:border-b-0"
          >
            <span>
              {member.name} &mdash; {POSITION_LABEL[member.position]}
              {member.gaps.map((gap) => (
                <Badge key={gap} variant="orange" className="ml-2">
                  {GAP_LABEL[gap]}
                </Badge>
              ))}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="flex-none"
              onClick={() => {
                void act(
                  () =>
                    client.post('/shift-patterns/roster-removal', {
                      shiftPatternId: pattern.id,
                      volunteerId: member.volunteerId,
                      applyToScheduled: window.confirm(
                        `Take ${member.name} off the Shifts already scheduled too?`,
                      ),
                    }),
                  scheduled,
                )
              }}
            >
              Take off
            </Button>
          </li>
        ))}
      </ul>

      <form
        className="mt-4"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          const form = event.currentTarget
          const data = new FormData(form)
          // The native select's `required` used to stop this submit; the
          // picker's placeholder carries no value, so an unpicked form still
          // posts nothing.
          if (who === '') return
          void act(
            () =>
              client.post('/shift-patterns/roster', {
                shiftPatternId: pattern.id,
                volunteerId: who,
                // Where the Organisation does not use Leads there is no choice
                // to make: everybody rostered carries Shift Authority (ADR 0031).
                position: (data.get('position') ?? 'volunteer') as AssignablePosition,
                // ADR 0001's prompt, asked rather than assumed. A default
                // either way would be the app deciding what the Coordinator
                // meant about next Tuesday.
                applyToScheduled: applyOnRoster,
              }),
            scheduled,
          ).then((landed) => {
            if (landed) {
              form.reset()
              setWho('')
              setApplyOnRoster(false)
            }
          })
        }}
      >
        <h4 className="mt-0">Put somebody on</h4>
        <Fields>
          <Field label="Volunteer" htmlFor={`who-${pattern.id}`}>
            <Select value={who} onValueChange={setWho}>
              <SelectTrigger id={`who-${pattern.id}`} aria-label="Volunteer">
                <SelectValue placeholder="Choose somebody" />
              </SelectTrigger>
              <SelectContent>
                {(people?.people ?? [])
                  .filter((person) => !onIt.has(person.id))
                  .map((person) => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.name}
                      {person.rosterable
                        ? ''
                        : ` — ${person.gaps.map((gap) => GAP_LABEL[gap]).join(', ')}`}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </Field>
          {usesLeads && (
            <div className="min-w-0">
              <Choice
                legend="Position"
                name="position"
                defaultValue="volunteer"
                options={ASSIGNABLE_POSITIONS.map((position) => ({
                  value: position,
                  label: POSITION_LABEL[position],
                }))}
              />
            </div>
          )}
          <div className="sm:col-span-2">
            <label htmlFor={`apply-${pattern.id}`} className={CHECK_LABEL}>
              <Checkbox
                id={`apply-${pattern.id}`}
                checked={applyOnRoster}
                onCheckedChange={(checked) => {
                  setApplyOnRoster(checked === true)
                }}
              />
              Also put them on the Shifts already scheduled
            </label>
          </div>
        </Fields>
        <Actions>
          <Button type="submit">Put on the standing roster</Button>
        </Actions>
      </form>

      <form
        className="mt-4"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          const form = event.currentTarget
          const data = new FormData(form)
          void act(
            () =>
              client.post('/shift-patterns/edit', {
                shiftPatternId: pattern.id,
                startTime: String(data.get('startTime') ?? ''),
                targetHeadcount: Number(data.get('targetHeadcount') ?? ''),
                applyToScheduled: applyOnEdit,
              }),
            scheduled,
          )
        }}
      >
        <h4 className="mt-0">Change it</h4>
        <Fields>
          <Field label="Starts" htmlFor={`start-${pattern.id}`}>
            <Input
              id={`start-${pattern.id}`}
              name="startTime"
              type="time"
              required
              defaultValue={pattern.startTime}
            />
          </Field>
          <Field label="People wanted" htmlFor={`headcount-${pattern.id}`}>
            <Input
              id={`headcount-${pattern.id}`}
              name="targetHeadcount"
              type="number"
              inputMode="numeric"
              min="1"
              required
              defaultValue={pattern.targetHeadcount}
            />
          </Field>
          {/* ADR 0001's prompt, asked rather than assumed: without it the app
              is quietly wrong in the most common editing case. */}
          <div className="sm:col-span-2">
            <label htmlFor={`apply-edit-${pattern.id}`} className={CHECK_LABEL}>
              <Checkbox
                id={`apply-edit-${pattern.id}`}
                checked={applyOnEdit}
                onCheckedChange={(checked) => {
                  setApplyOnEdit(checked === true)
                }}
              />
              Also change the Shifts already scheduled
            </label>
          </div>
        </Fields>
        <Actions>
          <Button type="submit">Change the Pattern</Button>
        </Actions>
      </form>
    </article>
  )
}
