/**
 * Opening a Shift, at the UI seam: the real route component, the real typed
 * client, and only `fetch` stubbed (#32's testing decisions, #41, #42).
 *
 * The claims under test are the ticket's: the checklist groups per horse and
 * per Space, horse cards sort in stall order, blanks render as blanks (a
 * Shift whose day nothing has materialized shows that fact rather than an
 * empty list), an undecided Task Assignment reads as an unanswered question
 * rather than as no work, and a tick lands optimistically, shows Unsent while
 * it cannot reach the server, and reads Done only once the server has
 * confirmed it — never both at once (#42).
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_BASE } from '../shared/api-client'
import { answeredNothing, stubApi } from '../test/api-stub'
import { renderRoutes } from '../test/route-harness'
import { ShiftChecklist } from './shifts.$shiftId'
import { RESCUE_SHAPE } from '../shared/settings'
import { RESCUE_TYPES } from '../test/shift-types'

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderAt(shiftId: string) {
  return renderRoutes(
    [{ path: '/shifts/$shiftId', component: ShiftChecklist }],
    `/shifts/${shiftId}`,
  )
}

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: 'item-1',
    kind: 'feed',
    subjectKind: 'horse',
    horseId: 'apollo',
    horseName: 'Apollo',
    horseStallName: null,
    spaceId: null,
    spaceName: null,
    priority: 'essential',
    requiresMedicationAuthority: false,
    instructionText: 'Feed per the current Feed Schedule.',
    assignedShiftType: null,
    assignmentUndecided: false,
    prepForShiftType: null,
    closing: false,
    conditionName: null,
    done: false,
    doneAt: null,
    doneByName: null,
    outcome: null,
    outcomeReason: null,
    outcomeAt: null,
    outcomeByName: null,
    outcomeLate: false,
    overdue: false,
    assignedToVolunteerId: null,
    assignedToVolunteerName: null,
    taskPosition: null,
    note: null,
    addedByName: null,
    ...overrides,
  }
}

function checklistBody(overrides: Record<string, unknown> = {}) {
  return {
    shiftId: 'shift-1',
    day: '2026-08-18',
    shiftType: 'feed_am',
    startTime: '06:30',
    targetHeadcount: 3,
    materialized: true,
    items: [],
    prepOwed: [],
    closedAt: null,
    openAttendanceCount: 0,
    undispositionedObservationCount: 0,
    shiftNotes: [],
    alerts: [],
    boss: null,
    shiftTypes: RESCUE_TYPES,
    ...overrides,
  }
}

/**
 * The other half of the network seam: a `fetch` stub that can answer one path
 * with something other than a flat 200 — a rejection for the "offline" tests,
 * or a status this file chooses — which `stubApi` deliberately cannot (#42).
 */
function stubApiWith(
  reads: Record<string, unknown>,
  overrides: Record<string, () => Promise<Response>> = {},
) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request) => {
      const requested = input instanceof Request ? input.url : String(input)
      const path = new URL(requested, 'http://barn.invalid').pathname.slice(API_BASE.length)

      const override = overrides[path]
      if (override !== undefined) return override()

      const handler = reads[path]
      if (handler === undefined) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'not_found' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
        )
      }
      const body = typeof handler === 'function' ? (handler as () => unknown)() : handler
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    }),
  )
}

function jsonResponse(body: unknown, status: number): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  )
}

describe('opening a Shift', () => {
  it('shows a Shift whose day nothing has materialized as unfixed, not as empty', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({ materialized: false }),
    })
    renderAt('shift-1')

    expect(await screen.findByText('The checklist has not been fixed for today yet.')).toBeTruthy()
  })

  it('puts the pinned Contact at the top with Call and Text handed to the phone (#141)', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        boss: {
          id: 'boss',
          name: 'Mike',
          number: '+14105550100',
          hours: 'Until 8pm',
          purpose: 'The Boss',
          pinned: true,
        },
      }),
    })
    renderAt('shift-1')

    const call = await screen.findByRole('link', { name: 'Call Mike' })
    expect(call.getAttribute('href')).toBe('tel:+14105550100')
    expect(screen.getByRole('link', { name: 'Text Mike' }).getAttribute('href')).toBe(
      'sms:+14105550100',
    )
    expect(screen.getByText('Until 8pm')).toBeTruthy()
  })

  it('shows no Contact at all when nobody is pinned', async () => {
    stubApi({ '/shifts/shift-1': checklistBody({ items: [item()] }) })
    renderAt('shift-1')

    await screen.findByRole('heading', { name: 'Apollo' })
    expect(screen.queryByRole('link', { name: /^Call / })).toBeNull()
  })

  it('groups Items per horse', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        items: [
          item(),
          item({
            id: 'item-2',
            kind: 'medicate',
            instructionText: 'Medicate per the current Feed Schedule.',
            requiresMedicationAuthority: true,
          }),
        ],
      }),
    })
    renderAt('shift-1')

    expect(await screen.findByRole('heading', { name: 'Apollo' })).toBeTruthy()
    expect(screen.getByText(/Feed per the current Feed Schedule\./)).toBeTruthy()
    expect(screen.getByText(/needs Medication Authority/)).toBeTruthy()
  })

  it("shows a hand-added Item's note beneath the Task's instruction (#137)", async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        items: [
          item({
            id: 'dar-1',
            kind: 'task',
            subjectKind: 'rescue',
            horseId: null,
            horseName: null,
            instructionText: 'Local DAR.',
            note: '14 Mill Lane',
            addedByName: 'Mike',
          }),
        ],
      }),
    })
    renderAt('shift-1')

    expect(await screen.findByText('14 Mill Lane')).toBeTruthy()
    expect(screen.getByText(/Local DAR\./)).toBeTruthy()
    expect(screen.getByText('Added by hand by Mike')).toBeTruthy()
  })

  it("puts a horse's standing Alerts above her work, in full (ADR 0024)", async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        items: [item()],
        alerts: [
          {
            id: 'alert-1',
            horseId: 'apollo',
            kind: 'prohibition',
            text: 'No treats by hand — she bites.',
            raisedBy: 'priya-1',
            raisedByName: 'Priya Chandra',
            raisedAt: 1_755_000_000_000,
            endedAt: null,
            endedBy: null,
            endedByName: null,
            endingReason: null,
          },
        ],
      }),
    })
    renderAt('shift-1')

    const warnings = await screen.findByRole('list', { name: 'Alerts — Apollo' })
    expect(warnings.textContent).toContain('No treats by hand — she bites.')
    // Above the work, not beside it: a volunteer who reads the card and not
    // the warning has already walked into the stall.
    const card = await screen.findByRole('heading', { name: 'Apollo' })
    expect(card.nextElementSibling).toBe(warnings)
  })

  it('shows no Alert block at all on a horse that carries none', async () => {
    stubApi({ '/shifts/shift-1': checklistBody({ items: [item()] }) })
    renderAt('shift-1')

    await screen.findByRole('heading', { name: 'Apollo' })
    // A card that says *no alerts* on every horse teaches a volunteer to skip
    // the place the words appear.
    expect(screen.queryByRole('list', { name: 'Alerts — Apollo' })).toBeNull()
  })

  it('groups Items per Space', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        items: [
          item({
            id: 'item-3',
            kind: 'task',
            subjectKind: 'space',
            horseId: null,
            horseName: null,
            spaceId: 'field-c',
            spaceName: 'Field C',
            instructionText: 'Muck the stalls.',
          }),
        ],
      }),
    })
    renderAt('shift-1')

    expect(await screen.findByRole('heading', { name: 'Field C' })).toBeTruthy()
    expect(screen.getByText(/Muck the stalls\./)).toBeTruthy()
  })

  it('renders an undecided Task Assignment as an unanswered question, not as no work', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        items: [
          item({
            id: 'item-4',
            kind: 'task',
            subjectKind: 'space',
            horseId: null,
            horseName: null,
            spaceId: 'field-d',
            spaceName: 'Field D',
            instructionText: 'Muck the stalls.',
            assignmentUndecided: true,
          }),
        ],
      }),
    })
    renderAt('shift-1')

    expect(await screen.findByText(/not yet decided which Shift normally does this/)).toBeTruthy()
  })

  it('shows the Prep this Shift is owed', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        shiftType: 'lunch',
        prepOwed: [
          item({
            id: 'prep-1',
            instructionText: 'Soak for lunch.',
            prepForShiftType: 'lunch',
          }),
        ],
      }),
    })
    renderAt('shift-1')

    expect(await screen.findByRole('heading', { name: 'Prep owed to this Shift' })).toBeTruthy()
    expect(screen.getByText(/Soak for lunch\./)).toBeTruthy()
    // Read-only: it belongs to an earlier Shift and is never tickable from here (ADR 0013).
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('puts horse cards in stall order, "10" after "9"', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        items: [
          item({ id: 'blue', horseId: 'blue', horseName: 'Blue', horseStallName: '10' }),
          item({ id: 'nora', horseId: 'nora', horseName: 'Nora', horseStallName: '9' }),
        ],
      }),
    })
    renderAt('shift-1')

    const headings = await screen.findAllByRole('heading', { level: 2 })
    // Shift Notes (#45) and the start time (#70) carry their own headings —
    // this asserts the horse cards' own order among whatever else the screen
    // puts on the page.
    const names = headings
      .map((heading) => heading.textContent)
      .filter((text) => text !== 'Shift Notes' && text !== 'When it starts')
    expect(names).toEqual(['Nora', 'Blue'])
  })

  it('ticks an Item Done: lands optimistically, and reads Done only once the server confirms it', async () => {
    // Toggled by the POST handler rather than by a call count on the read: a
    // Shift re-read for reasons of its own (the queue settling with nothing
    // to send, say) must not be mistaken for the server confirming a tick.
    let posted = false
    stubApi({
      '/shifts/shift-1': () =>
        checklistBody({
          items: [item({ done: posted, doneByName: posted ? 'Priya Chandra' : null })],
        }),
      '/items/done': () => {
        posted = true
        return { itemOutcomeId: 'outcome-1' }
      },
    })
    renderAt('shift-1')

    const checkbox = await screen.findByRole('checkbox')
    expect((checkbox as HTMLInputElement).checked).toBe(false)

    fireEvent.click(checkbox)

    await waitFor(() => {
      expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    })
    expect(await screen.findByText(/Done — Priya Chandra/)).toBeTruthy()
  })

  it('shows a tick as Unsent while it cannot reach the server, and never as Done', async () => {
    stubApiWith(
      {
        '/shifts/shift-1': checklistBody({ items: [item()] }),
      },
      { '/items/done': () => Promise.reject(new TypeError('network unreachable')) },
    )
    renderAt('shift-1')

    const checkbox = await screen.findByRole('checkbox')
    fireEvent.click(checkbox)

    expect(await screen.findByText('Unsent')).toBeTruthy()
    expect(screen.queryByText(/^Done/)).toBeNull()
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
  })

  it('refuses a Medicate Item explicitly when the actor holds no Medication Authority', async () => {
    stubApiWith(
      {
        '/shifts/shift-1': checklistBody({
          items: [
            item({
              id: 'medicate-1',
              kind: 'medicate',
              requiresMedicationAuthority: true,
              instructionText: 'Give 1g Bute.',
            }),
          ],
        }),
      },
      {
        '/items/done': () => jsonResponse({ error: 'medication_authority_required' }, 409),
      },
    )
    renderAt('shift-1')

    const checkbox = await screen.findByRole('checkbox')
    fireEvent.click(checkbox)

    expect(await screen.findByText(/Medication Authority/)).toBeTruthy()
    // Denied rather than left hanging: the checkbox goes back to untouched,
    // since a fresh tap is a genuine new attempt under a fresh key.
    await waitFor(() => {
      expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    })
  })
})

describe('closing a Shift (#45)', () => {
  it('records Not done, with a reason, on any Item', async () => {
    stubApiWith(
      { '/shifts/shift-1': checklistBody({ items: [item()] }) },
      { '/items/not-done': () => jsonResponse({ itemOutcomeId: 'outcome-1' }, 201) },
    )
    renderAt('shift-1')

    fireEvent.click(await screen.findByText('Not done'))
    fireEvent.change(screen.getByLabelText(/Why/), { target: { value: 'It warmed up.' } })
    // Shift Notes carries its own "Save" too — this Item's own form is the
    // second one on the page, the Notes section rendering first.
    fireEvent.click(screen.getAllByText('Save')[1] ?? screen.getByText('Save'))

    await waitFor(() => {
      expect(screen.queryByText('Not done')).toBeTruthy()
    })
  })

  it('offers Drop on Discretionary work', async () => {
    stubApiWith(
      {
        '/shifts/shift-1': checklistBody({
          items: [item({ priority: 'discretionary' })],
        }),
      },
      { '/items/drop': () => jsonResponse({ itemOutcomeId: 'outcome-1' }, 201) },
    )
    renderAt('shift-1')

    expect(await screen.findByText('Drop')).toBeTruthy()
  })

  it('withdraws Drop once the Item is overdue', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        items: [item({ priority: 'discretionary', overdue: true })],
      }),
    })
    renderAt('shift-1')

    await screen.findByText(/overdue: Drop is withdrawn/)
    expect(screen.queryByText('Drop')).toBeNull()
  })

  it('lists the concrete blockers and refuses to close until they clear', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({
        openAttendanceCount: 1,
        undispositionedObservationCount: 2,
      }),
    })
    renderAt('shift-1')

    expect(await screen.findByText(/Somebody still signed in \(1\)/)).toBeTruthy()
    expect(screen.getByText(/A report with no decision yet \(2\)/)).toBeTruthy()
    expect(screen.queryByText('Close Shift')).toBeNull()
  })

  it('offers reporting from the Shift, and no signed-in blocker, without Attendance (ADR 0031)', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({ openAttendanceCount: 1 }),
      '/me': {
        volunteerId: 'mike',
        name: 'Mike',
        email: 'mike@farm.test',
        mobile: null,
        smsConsentAt: null,
        smsStoppedAt: null,
        domainScopes: [],
        settings: { ...RESCUE_SHAPE, attendance: false },
      },
    })
    renderAt('shift-1')

    expect(await screen.findByRole('heading', { name: 'Report something' })).toBeTruthy()
    expect(screen.queryByText(/Somebody still signed in/)).toBeNull()
  })

  it('closes the Shift once nothing blocks it', async () => {
    let closed = false
    stubApiWith(
      {
        '/shifts/shift-1': () => checklistBody({ closedAt: closed ? 1_700_000_000_000 : null }),
      },
      {
        '/shifts/close': () => {
          closed = true
          return jsonResponse({ closedAt: 1_700_000_000_000 }, 200)
        },
      },
    )
    renderAt('shift-1')

    fireEvent.click(await screen.findByText('Close Shift'))

    expect(await screen.findByText('Closed.')).toBeTruthy()
  })

  it('says the Shift is already closed when somebody else closed it first (#97)', async () => {
    stubApiWith(
      { '/shifts/shift-1': checklistBody() },
      { '/shifts/close': () => jsonResponse({ error: 'shift_already_closed' }, 409) },
    )
    renderAt('shift-1')

    fireEvent.click(await screen.findByText('Close Shift'))

    expect(await screen.findByText(/This Shift is already closed/)).toBeTruthy()
    // The sentence it used to borrow, about a record nobody closing a Shift has open.
    expect(screen.queryByText(/escalation/i)).toBeNull()
  })

  it('shows Shift Notes and lets Shift Authority add one', async () => {
    let noted = false
    stubApiWith(
      {
        '/shifts/shift-1': () =>
          checklistBody({
            shiftNotes: noted
              ? [
                  {
                    id: 'note-1',
                    day: '2026-08-18',
                    text: 'Dawson is off his feed.',
                    horseId: null,
                    horseName: null,
                    authoredBy: 'lead-1',
                    authoredByName: 'Lead Lucy',
                    authoredAt: 1_700_000_000_000,
                    postClose: false,
                  },
                ]
              : [],
          }),
      },
      {
        '/shifts/notes': () => {
          noted = true
          return jsonResponse({ shiftNoteId: 'note-1' }, 201)
        },
      },
    )
    renderAt('shift-1')

    expect(await screen.findByText('Nothing left for today or yesterday.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Add a note:'), {
      target: { value: 'Dawson is off his feed.' },
    })
    fireEvent.click(screen.getByText('Save'))

    expect(await screen.findByText(/Dawson is off his feed\./)).toBeTruthy()
  })
})

describe('changing just this Shift (#70)', () => {
  it("sends this Shift's new start time and headcount, and opens on what the server holds", async () => {
    const posted: unknown[] = []
    stubApi({
      '/shifts/shift-1': () =>
        checklistBody(posted.length > 0 ? { startTime: '07:00', targetHeadcount: 4 } : {}),
      '/shifts/edit': (init: RequestInit) => {
        posted.push(JSON.parse(String(init.body)) as unknown)
        return answeredNothing()
      },
    })
    renderAt('shift-1')

    expect(await screen.findByText('Starts at 06:30, 3 people wanted.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Starts'), { target: { value: '07:00' } })
    fireEvent.change(screen.getByLabelText('People wanted'), { target: { value: '4' } })
    fireEvent.click(screen.getByText('Change this Shift'))

    // Read back from the server rather than from what was typed.
    expect(await screen.findByText('Starts at 07:00, 4 people wanted.')).toBeTruthy()
    expect(posted).toEqual([
      expect.objectContaining({ shiftId: 'shift-1', startTime: '07:00', targetHeadcount: 4 }),
    ])
  })

  it('says why in words when the server refuses', async () => {
    stubApiWith(
      { '/shifts/shift-1': () => checklistBody() },
      { '/shifts/edit': () => jsonResponse({ error: 'shift_has_closed' }, 409) },
    )
    renderAt('shift-1')

    fireEvent.click(await screen.findByText('Change this Shift'))

    expect(await screen.findByText(/start time and headcount stay what was planned/)).toBeTruthy()
  })

  it('offers nothing to change once the Shift has closed', async () => {
    stubApi({ '/shifts/shift-1': checklistBody({ closedAt: 1_700_000_000_000 }) })
    renderAt('shift-1')

    expect(await screen.findByText('Starts at 06:30, 3 people wanted.')).toBeTruthy()
    expect(screen.queryByText('Change this Shift')).toBeNull()
  })
})

describe('AddByHand feature gating', () => {
  it('filters horse tasks out of AddByHand and skips fetching /horses when horse_records is off', async () => {
    stubApi({
      '/shifts/shift-1': checklistBody({ materialized: true, closedAt: null }),
      '/me': {
        volunteerId: 'mike',
        name: 'Mike',
        email: 'mike@farm.test',
        mobile: null,
        smsConsentAt: null,
        smsStoppedAt: null,
        domainScopes: ['roster'],
        settings: { ...RESCUE_SHAPE, horse_records: false },
      },
      '/tasks': {
        tasks: [
          {
            id: 'hooves',
            subjectKind: 'horse',
            priority: 'essential',
            period: 'day',
            requiresMedicationAuthority: false,
            conditionName: null,
            prepForShiftType: null,
            toleranceCount: null,
            closing: false,
            instructionText: 'Check hooves.',
            position: 1,
          },
          {
            id: 'sweep',
            subjectKind: 'rescue',
            priority: 'essential',
            period: 'day',
            requiresMedicationAuthority: false,
            conditionName: null,
            prepForShiftType: null,
            toleranceCount: null,
            closing: false,
            instructionText: 'Sweep.',
            position: 2,
          },
        ],
      },
      '/spaces': { spaces: [] },
    })
    renderAt('shift-1')

    expect(await screen.findByRole('option', { name: 'Sweep.' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'Check hooves.' })).toBeNull()

    const requestedUrls = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input)))
    expect(requestedUrls.some((url) => /\/horses(?:\?|$)/.test(url))).toBe(false)
  })
})
