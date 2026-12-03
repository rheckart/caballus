/**
 * The Settings desk at the UI seam (ADR 0031, #127): every Feature and its
 * Settings, a control a dependency blocks disabled and explained, and a change
 * that asks for a reason before it commits.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { RESCUE_SHAPE } from '../../shared/settings'
import { stubApi } from '../../test/api-stub'
import { renderRoutes } from '../../test/route-harness'
import { SHELL_REFRESH_EVENT } from '../__root'
import { Route } from './settings'

afterEach(() => {
  vi.unstubAllGlobals()
})

const component = Route.options.component

function renderDesk() {
  if (component === undefined) throw new Error('The route has no component.')
  return renderRoutes([{ path: '/admin/settings', component }], '/admin/settings')
}

const me = (settings = RESCUE_SHAPE) => ({
  volunteerId: 'mike',
  name: 'Mike',
  email: 'mike@farm.test',
  mobile: null,
  smsConsentAt: null,
  smsStoppedAt: null,
  domainScopes: ['grants'],
  settings,
})

describe('the settings desk', () => {
  it('lists every Feature, and explains why horse records cannot go off under the Board', async () => {
    stubApi({ '/me': me() })
    renderDesk()

    const horseRecords = await screen.findByRole('button', { name: 'Switch off Horse records' })
    expect(horseRecords).toHaveProperty('disabled', true)
    expect(
      screen.getByText('Medication Authority and the Board need this. Switch that off first.'),
    ).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Compliance' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Switch off Orientation required' })).toHaveProperty(
      'disabled',
      false,
    )
  })

  it('asks for a reason, then posts the change', async () => {
    const user = userEvent.setup()
    const posted: unknown[] = []
    stubApi({
      '/me': me(),
      '/organisation/settings': (init: RequestInit) => {
        posted.push(JSON.parse(String(init.body)))
        return { settings: { ...RESCUE_SHAPE, supplies: false } }
      },
    })
    renderDesk()

    await user.click(await screen.findByRole('button', { name: 'Switch off Supplies' }))
    await user.type(await screen.findByLabelText('Reason'), 'Nobody counts the feed here.')
    await user.click(screen.getByRole('button', { name: 'Switch off' }))

    await waitFor(() => {
      expect(posted).toHaveLength(1)
    })
    expect(posted[0]).toMatchObject({
      setting: 'supplies',
      on: false,
      reason: 'Nobody counts the feed here.',
    })
    expect(await screen.findByRole('button', { name: 'Switch on Supplies' })).toBeTruthy()
  })

  it('dispatches SHELL_REFRESH_EVENT after saving a setting change', async () => {
    const user = userEvent.setup()
    stubApi({
      '/me': me(),
      '/organisation/settings': () => ({
        settings: { ...RESCUE_SHAPE, supplies: false },
      }),
    })
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent')
    try {
      renderDesk()

      await user.click(await screen.findByRole('button', { name: 'Switch off Supplies' }))
      await user.type(await screen.findByLabelText('Reason'), 'Switching off supplies.')
      await user.click(screen.getByRole('button', { name: 'Switch off' }))

      expect(await screen.findByRole('button', { name: 'Switch on Supplies' })).toBeTruthy()
      expect(
        dispatchSpy.mock.calls.some(
          ([event]) => event instanceof CustomEvent && event.type === SHELL_REFRESH_EVENT,
        ),
      ).toBe(true)
    } finally {
      dispatchSpy.mockRestore()
    }
  })
})
