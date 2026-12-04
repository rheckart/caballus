/**
 * The Settings desk at the UI seam (ADR 0031, #127): every Feature and its
 * Settings, a control a dependency blocks disabled and explained, and a change
 * that asks for a reason before it commits.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FARM_SHAPE, RESCUE_SHAPE } from '../../shared/settings'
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
  return renderRoutes(
    [
      { path: '/admin/settings', component },
      { path: '/setup', component: () => <p>Setup destination</p> },
    ],
    '/admin/settings',
  )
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

  it('links directly to /setup?feature=<featureId> when an active Feature has incomplete setup steps or is newly enabled', async () => {
    const user = userEvent.setup()
    let currentSettings = { ...FARM_SHAPE, weather: true }

    const setupResponse = () => ({
      today: '2026-08-18',
      organisation: 'Meadowbrook Farm',
      timeZone: 'America/New_York',
      settings: currentSettings,
      activeFeatures: Object.entries(currentSettings)
        .filter(([, on]) => on)
        .map(([key]) => key),
      allowedWhiteboardPanels: ['hay', 'contacts', 'rules'],
      allowedTaskSubjects: ['space', 'rescue'],
      isOperationallyReady: true,
      shouldRedirectToSetup: false,
      showSetupCard: false,
      hasClosedShift: true,
      dismissedAt: null,
      dismissedBy: null,
      skippedSteps: [],
      completedCount: 4,
      skippedCount: 0,
      totalCount: 6,
      remainingSteps: [],
      nextUpcomingShiftId: null,
      starterShiftTypeSuggestions: [],
      environment: {
        hasBarnCoordinates: false,
        boardTokenConfigured: false,
        smsSenderConfigured: false,
        reachableWorkerCount: 0,
        activeWorkerCount: 2,
      },
      stages: [
        {
          id: 'basics',
          title: '2. Basics',
          steps: [
            {
              id: 'weather_thresholds',
              stage: 'basics',
              title: 'Place barn & set Condition Thresholds',
              description: 'Set weather thresholds.',
              owner: 'weather',
              owners: ['weather'],
              requiredScopes: ['horse_care'],
              canAct: true,
              mode: 'deep_link',
              to: '/admin/thresholds',
              skippable: true,
              requiredForReadiness: false,
              status: 'available',
              completed: false,
              skipped: false,
              blocked: false,
              blockedReasons: [],
              dependsOn: [],
              summary: null,
            },
            ...(currentSettings.supplies
              ? [
                  {
                    id: 'products',
                    stage: 'basics',
                    title: 'Catalogue Products',
                    description: 'Catalogue products.',
                    owner: 'supplies',
                    owners: ['supplies'],
                    requiredScopes: ['supplies'],
                    canAct: true,
                    mode: 'deep_link',
                    to: '/admin/products',
                    skippable: false,
                    requiredForReadiness: false,
                    status: 'available',
                    completed: false,
                    skipped: false,
                    blocked: false,
                    blockedReasons: [],
                    dependsOn: [],
                    summary: null,
                  },
                ]
              : []),
          ],
        },
      ],
    })

    stubApi({
      '/me': () => me(currentSettings),
      '/setup': setupResponse,
      '/organisation/settings': () => {
        currentSettings = { ...currentSettings, supplies: true }
        return { settings: currentSettings }
      },
    })
    renderDesk()

    // Active Weather with incomplete setup steps shows direct link.
    const weatherLink = await screen.findByRole('link', { name: 'Set up Weather' })
    expect(weatherLink.getAttribute('href')).toBe('/setup?feature=weather')
    // Disabled Supplies has no setup link yet.
    expect(screen.queryByRole('link', { name: 'Set up Supplies' })).toBeNull()

    // Enabling Supplies on an established Organisation surfaces direct link to /setup?feature=supplies.
    await user.click(screen.getByRole('button', { name: 'Switch on Supplies' }))
    await user.type(await screen.findByLabelText('Reason'), 'Starting feed inventory tracking.')
    await user.click(screen.getByRole('button', { name: 'Switch on' }))

    const suppliesLinks = await screen.findAllByRole('link', { name: 'Set up Supplies' })
    expect(suppliesLinks.length).toBeGreaterThan(0)
    expect(suppliesLinks[0]?.getAttribute('href')).toBe('/setup?feature=supplies')
  })
})
