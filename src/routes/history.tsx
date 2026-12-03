/**
 * History: past Shifts and their outcomes, newest first (#140, ADR 0031).
 *
 * The Boss checking the pigs were fed and a Worker looking back at their own
 * week read the same record, so this is one screen with a _Mine_ filter rather
 * than two. Each Shift opens to its checklist as it closed — every Item, its
 * outcome, who recorded it, and whether it was recorded late. One read a week
 * at a time (`/history/:whose/:through`), never one call per Shift.
 *
 * Not the Timeline (#74): that is about one horse, and this is about the work.
 */
import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'

import { Empty, Loading } from '../components/forms'
import { Refusal } from '../components/refusal'
import { Alert, AlertTitle } from '../components/ui/alert'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { client } from '../shared/api-client'
import type { Answers, contract } from '../shared/api-contract'
import type { ItemOutcome } from '../shared/item-outcomes'
import { refusalText } from '../shared/refusals'
import { shiftTypeLabel, type ShiftTypeName } from '../shared/shifts'

export const Route = createFileRoute('/history')({
  component: History,
})

type Page = Answers<typeof contract, '/history/:whose/:through'>
type PastShift = Page['shifts'][number]
type PastItem = PastShift['items'][number]
type Whose = 'all' | 'mine'

const OUTCOME_TEXT: Readonly<Record<ItemOutcome, string>> = {
  done: 'Done',
  dropped: 'Dropped',
  not_done: 'Not done',
}

function History() {
  const [whose, setWhose] = useState<Whose>('all')
  const [shifts, setShifts] = useState<PastShift[] | null>(null)
  const [older, setOlder] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [types, setTypes] = useState<readonly ShiftTypeName[]>([])

  useEffect(() => {
    let current = true
    setShifts(null)
    setProblem(null)
    client
      .get('/history/:whose/:through', { whose, through: 'latest' })
      .then((page) => {
        if (!current) return
        setTypes(page.shiftTypes)
        setShifts(page.shifts)
        setOlder(page.older)
      })
      .catch((error: unknown) => {
        if (current) setProblem(refusalText(error))
      })
    return () => {
      current = false
    }
  }, [whose])

  function loadOlder() {
    if (older === null) return
    setLoadingOlder(true)
    client
      .get('/history/:whose/:through', { whose, through: older })
      .then((page) => {
        setTypes(page.shiftTypes)
        setShifts((shown) => [...(shown ?? []), ...page.shifts])
        setOlder(page.older)
      })
      .catch((error: unknown) => {
        setProblem(refusalText(error))
      })
      .finally(() => {
        setLoadingOlder(false)
      })
  }

  return (
    <main>
      <h1 className="text-foreground">History</h1>

      <p className="mb-4 max-w-[68ch] text-base leading-relaxed text-muted-foreground">
        Past shifts, newest first. Open one to see every item as it was left: what was recorded, by
        whom, and whether it was recorded after the shift closed.
      </p>

      <div className="mb-4 flex gap-2" role="group" aria-label="Whose shifts">
        {(['all', 'mine'] as const).map((choice) => (
          <Button
            key={choice}
            variant={whose === choice ? 'default' : 'outline'}
            aria-pressed={whose === choice}
            onClick={() => {
              setWhose(choice)
            }}
          >
            {choice === 'all' ? 'All shifts' : 'Mine'}
          </Button>
        ))}
      </div>

      {problem !== null && (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}

      {shifts === null ? (
        problem === null && <Loading what="history" />
      ) : shifts.length === 0 && older === null ? (
        <Empty>
          {whose === 'mine' ? 'You have not been on a past shift yet.' : 'No shift is past yet.'}
        </Empty>
      ) : (
        <ul className="m-0 grid list-none gap-3 p-0">
          {shifts.map((shift) => (
            <li key={shift.id}>
              <PastShiftCard shift={shift} types={types} />
            </li>
          ))}
        </ul>
      )}

      {older !== null && shifts !== null && (
        <div className="mt-4">
          <Button variant="outline" onClick={loadOlder} disabled={loadingOlder}>
            {loadingOlder ? 'Loading…' : 'Older'}
          </Button>
        </div>
      )}
    </main>
  )
}

function PastShiftCard({ shift, types }: { shift: PastShift; types: readonly ShiftTypeName[] }) {
  const recorded = shift.items.filter((item) => item.outcome !== null).length
  return (
    <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer font-medium text-foreground">
        {shift.day} · {shiftTypeLabel(types, shift.shiftType)} · {shift.startTime}
        <span className="ml-2 text-sm font-normal text-muted-foreground">
          {recorded} of {shift.items.length} recorded
          {shift.closedAt === null
            ? ' · never closed'
            : shift.closedByName === null
              ? ' · closed'
              : ` · closed by ${shift.closedByName}`}
        </span>
        {shift.yours && (
          <Badge variant="blue" className="ml-2">
            You were on it
          </Badge>
        )}
      </summary>
      {shift.items.length === 0 ? (
        <p className="m-0 mt-2 text-sm text-muted-foreground">This shift had no checklist.</p>
      ) : (
        <ul className="m-0 mt-3 grid list-none gap-2 p-0">
          {shift.items.map((item) => (
            <li key={item.id} className="text-sm">
              <PastItemLine item={item} />
            </li>
          ))}
        </ul>
      )}
    </details>
  )
}

function subjectOf(item: PastItem): string | null {
  if (item.subjectKind === 'horse') return item.horseName
  if (item.subjectKind === 'space') return item.spaceName
  return null
}

function PastItemLine({ item }: { item: PastItem }) {
  const subject = subjectOf(item)
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 text-foreground">
        <span>
          {subject === null ? '' : `${subject}: `}
          {item.instructionText}
        </span>
        <Badge
          variant={item.outcome === 'done' ? 'green' : item.outcome === null ? 'outline' : 'orange'}
        >
          {item.outcome === null ? 'Nothing recorded' : OUTCOME_TEXT[item.outcome]}
        </Badge>
        {item.outcomeLate && <Badge variant="outline">Recorded late</Badge>}
      </div>
      {item.note !== null && <p className="m-0 text-muted-foreground">{item.note}</p>}
      {item.outcomeByName !== null && (
        <p className="m-0 text-muted-foreground">
          {OUTCOME_TEXT[item.outcome ?? 'done']} by {item.outcomeByName}
          {item.outcomeReason === null ? '' : ` — ${item.outcomeReason}`}
        </p>
      )}
    </div>
  )
}
