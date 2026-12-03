/**
 * The Shift Types desk at the UI seam (#135): the Organisation's own types in
 * its order, a new one posted as typed, and a refused retirement saying which
 * Pattern still names the type.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { stubApi } from '../../test/api-stub'
import { renderRoutes } from '../../test/route-harness'
import { Route } from './shift-types'

afterEach(() => {
  vi.unstubAllGlobals()
})

const component = Route.options.component

function renderDesk() {
  if (component === undefined) throw new Error('The route has no component.')
  return renderRoutes([{ path: '/admin/shift-types', component }], '/admin/shift-types')
}

const job = { id: 'job', name: 'Job', position: 1, retired: false }

describe('the Shift types desk', () => {
  it('lists the Organisation’s own types, Retired ones marked', async () => {
    stubApi({
      '/shift-types': {
        shiftTypes: [job, { id: 'old', name: 'Night check', position: 2, retired: true }],
      },
    })
    renderDesk()

    expect(await screen.findByText('Job')).toBeTruthy()
    expect(screen.getByText('Retired')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retire Night check' })).toBeNull()
  })

  it('adds a type as typed', async () => {
    const user = userEvent.setup()
    const posted: unknown[] = []
    stubApi({
      '/shift-types': (init: RequestInit) => {
        if (init.method === 'POST') {
          posted.push(JSON.parse(String(init.body)))
          return { shiftTypeId: 'job' }
        }
        return { shiftTypes: posted.length === 0 ? [] : [job] }
      },
    })
    renderDesk()

    await user.click(await screen.findByRole('button', { name: 'Add a Shift type' }))
    await user.type(await screen.findByLabelText('Name'), 'Job')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() => {
      expect(posted).toHaveLength(1)
    })
    expect(posted[0]).toMatchObject({ name: 'Job' })
    expect(await screen.findByText('Job')).toBeTruthy()
  })

  it('says which Pattern stands in the way of retiring one', async () => {
    const user = userEvent.setup()
    stubApi({
      '/shift-types': { shiftTypes: [job] },
      '/shift-types/retirement': () =>
        new Response(
          JSON.stringify({ error: 'shift_type_in_use', patterns: ['Tuesday Job'], horses: [] }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
    })
    renderDesk()

    await user.click(await screen.findByRole('button', { name: 'Retire Job' }))

    expect(
      await screen.findByText(
        'Still in use by Tuesday Job. Move those to another Shift type first.',
      ),
    ).toBeTruthy()
  })
})
