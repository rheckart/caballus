/**
 * History at the UI seam (#140): past Shifts newest first, each opening to its
 * Items with their outcome and who recorded it, a _Mine_ filter, and paging.
 */
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { stubApi } from '../test/api-stub'
import { renderRoutes } from '../test/route-harness'
import { Route } from './history'

afterEach(() => {
  vi.unstubAllGlobals()
})

const component = Route.options.component

function renderHistory() {
  if (component === undefined) throw new Error('The route has no component.')
  return renderRoutes([{ path: '/history', component }], '/history')
}

const item = {
  kind: 'task',
  subjectKind: 'rescue',
  horseName: null,
  horseStallName: null,
  spaceName: null,
  note: null,
  addedByName: null,
  taskPosition: 1,
  outcomeReason: null,
  outcomeAt: 1_790_000_000_000,
  outcomeLate: false,
}

const pastShift = (id: string, day: string, yours: boolean, items: unknown[]) => ({
  id,
  day,
  shiftType: 'feed_am',
  startTime: '07:00',
  closedAt: 1_790_000_000_000,
  closedByName: 'Mike',
  yours,
  items,
})

describe('History', () => {
  it('lists past Shifts with each Item, its outcome and who recorded it', async () => {
    const user = userEvent.setup()
    stubApi({
      '/history/all/latest': {
        from: '2026-11-15',
        through: '2026-11-21',
        older: null,
        shifts: [
          pastShift('s1', '2026-11-18', true, [
            {
              ...item,
              id: 'i1',
              instructionText: 'Feed pigs',
              outcome: 'done',
              outcomeByName: 'Mike',
            },
            {
              ...item,
              id: 'i2',
              instructionText: 'Local DAR',
              note: '12 Mill Road',
              outcome: null,
              outcomeAt: null,
              outcomeByName: null,
            },
          ]),
        ],
      },
    })
    renderHistory()

    await user.click(await screen.findByText(/2026-11-18/))

    expect(screen.getByText('Feed pigs')).toBeTruthy()
    expect(screen.getByText('Done by Mike')).toBeTruthy()
    expect(screen.getByText('12 Mill Road')).toBeTruthy()
    expect(screen.getByText('Nothing recorded')).toBeTruthy()
  })

  it('narrows to Mine, and loads an older page', async () => {
    const user = userEvent.setup()
    stubApi({
      '/history/all/latest': { from: '2026-11-15', through: '2026-11-21', older: null, shifts: [] },
      '/history/mine/latest': {
        from: '2026-11-15',
        through: '2026-11-21',
        older: '2026-10-22',
        shifts: [pastShift('s1', '2026-11-18', true, [])],
      },
      '/history/mine/2026-10-22': {
        from: '2026-10-16',
        through: '2026-10-22',
        older: null,
        shifts: [pastShift('s0', '2026-10-22', true, [])],
      },
    })
    renderHistory()

    expect(await screen.findByText('No shift is past yet.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Mine' }))
    expect(await screen.findByText(/2026-11-18/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Older' }))

    expect(await screen.findByText(/2026-10-22/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Older' })).toBeNull()
  })
})
