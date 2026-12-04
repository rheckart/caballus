/**
 * Guided Organisation Setup (`/setup`, ADR 0034) at the UI seam.
 *
 * Verifies:
 * - Stage-grouped progress header and strict vocabulary (always "Organisation Setup",
 *   never "Orientation" or "Onboarding" for setup).
 * - One-tap starter Shift Type suggestions submit real user-confirmed writes
 *   via `POST /shift-types` (never pre-seeded).
 * - Inline quick forms reuse the exact existing domain endpoints (`/shift-types`,
 *   `/spaces`, `/tasks`, `/contacts`, `/contacts/pin`, `/standing-rules`,
 *   `/volunteers`, `/organisation/settings`) and refresh setup state live.
 * - Blocked prerequisites stay visible, disabled, and explained (ADR 0011).
 * - Optional steps offer "Not right now" / "Undo skip"; non-skippable steps do not.
 * - Deep links carry `?from=setup`, including Dry Run (`/shifts/:shiftId?from=setup`).
 * - `?feature=<featureId>` filters and highlights steps (including shared `products`).
 * - Plain Worker 403 shows refusal with zero setup chrome.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FARM_SHAPE, RESCUE_SHAPE, type Settings } from '../shared/settings'
import { FARM_STARTER_SHIFT_TYPES } from '../shared/setup'
import { answeredNothing, refused, stubApi } from '../test/api-stub'
import { renderRoutes } from '../test/route-harness'
import { Route } from './setup'

afterEach(() => {
  vi.unstubAllGlobals()
})

const component = Route.options.component

function renderSetup(at = '/setup') {
  if (component === undefined) throw new Error('The /setup route has no component.')
  return renderRoutes(
    [
      { path: '/setup', component },
      { path: '/', component: () => <p>Home destination</p> },
      { path: '/admin/whiteboard-read', component: () => <p>Whiteboard destination</p> },
      { path: '/admin/shift-patterns', component: () => <p>Shift patterns destination</p> },
      { path: '/admin/shift-types', component: () => <p>Shift types destination</p> },
      { path: '/admin/spaces', component: () => <p>Spaces destination</p> },
      { path: '/admin/tasks', component: () => <p>Tasks destination</p> },
      { path: '/admin/contacts', component: () => <p>Contacts destination</p> },
      { path: '/admin/volunteers', component: () => <p>Volunteers destination</p> },
      { path: '/admin/products', component: () => <p>Products destination</p> },
      { path: '/admin/settings', component: () => <p>Settings destination</p> },
      { path: '/supplies', component: () => <p>Supplies destination</p> },
      { path: '/shifts/$shiftId', component: () => <p>Shift work surface</p> },
    ],
    at,
  )
}

interface StepOverride {
  id: string
  stage: 'how_you_work' | 'basics' | 'people_and_schedule' | 'dry_run'
  title: string
  description?: string
  owner?: string
  owners?: readonly string[]
  requiredScopes?: readonly string[]
  canAct?: boolean
  mode?: 'inline' | 'deep_link'
  to?: string
  skippable?: boolean
  requiredForReadiness?: boolean
  status?: 'complete' | 'skipped' | 'blocked' | 'available'
  completed?: boolean
  skipped?: boolean
  blocked?: boolean
  blockedReasons?: readonly string[]
  dependsOn?: readonly { stepId: string; reason: string }[]
  summary?: string | null
}

function makeStep(input: StepOverride) {
  const owner = input.owner ?? 'core'
  return {
    id: input.id,
    stage: input.stage,
    title: input.title,
    description: input.description ?? `${input.title} description.`,
    owner,
    owners: input.owners ?? [owner],
    requiredScopes: input.requiredScopes ?? ['roster'],
    canAct: input.canAct ?? true,
    mode: input.mode ?? 'inline',
    to: input.to ?? '/admin/settings',
    skippable: input.skippable ?? true,
    requiredForReadiness: input.requiredForReadiness ?? false,
    status: input.status ?? 'available',
    completed: input.completed ?? false,
    skipped: input.skipped ?? false,
    blocked: input.blocked ?? false,
    blockedReasons: input.blockedReasons ?? [],
    dependsOn: input.dependsOn ?? [],
    summary: input.summary ?? null,
  }
}

function setupPayload(overrides: Record<string, unknown> = {}) {
  const settings: Settings = (overrides.settings as Settings | undefined) ?? FARM_SHAPE
  return {
    today: '2026-08-18',
    organisation: 'Meadowbrook Farm',
    timeZone: 'America/New_York',
    settings,
    activeFeatures: [],
    allowedWhiteboardPanels: ['hay', 'contacts', 'rules'],
    allowedTaskSubjects: ['space', 'rescue'],
    isOperationallyReady: false,
    shouldRedirectToSetup: true,
    showSetupCard: false,
    hasClosedShift: false,
    dismissedAt: null,
    dismissedBy: null,
    skippedSteps: [],
    completedCount: 1,
    skippedCount: 0,
    totalCount: 7,
    remainingSteps: [],
    nextUpcomingShiftId: null,
    starterShiftTypeSuggestions: FARM_STARTER_SHIFT_TYPES,
    environment: {
      hasBarnCoordinates: false,
      boardTokenConfigured: false,
      smsSenderConfigured: false,
      reachableWorkerCount: 0,
      activeWorkerCount: 1,
    },
    stages: [
      {
        id: 'how_you_work',
        title: '1. How you work',
        steps: [
          makeStep({
            id: 'organisation_details',
            stage: 'how_you_work',
            title: 'Review Organisation details, timezone & active Features',
            requiredScopes: ['grants'],
            mode: 'inline',
            to: '/admin/settings',
            skippable: true,
            status: 'complete',
            completed: true,
            summary: 'Active Features reviewed',
          }),
        ],
      },
      {
        id: 'basics',
        title: '2. Basics',
        steps: [
          makeStep({
            id: 'whiteboard_read',
            stage: 'basics',
            title: 'Read the whiteboard',
            requiredScopes: ['horse_care', 'roster'],
            mode: 'deep_link',
            to: '/admin/whiteboard-read',
            skippable: true,
            status: 'available',
          }),
          makeStep({
            id: 'shift_types',
            stage: 'basics',
            title: 'Name your Shift Types',
            requiredScopes: ['roster'],
            mode: 'inline',
            to: '/admin/shift-types',
            skippable: false,
            requiredForReadiness: true,
            status: 'available',
            summary: 'No Shift Types named yet',
          }),
          makeStep({
            id: 'spaces',
            stage: 'basics',
            title: 'Add Spaces',
            requiredScopes: ['horse_care'],
            mode: 'inline',
            to: '/admin/spaces',
            skippable: true,
            status: 'available',
          }),
          makeStep({
            id: 'tasks',
            stage: 'basics',
            title: 'Create Tasks / Chores',
            requiredScopes: ['horse_care'],
            mode: 'inline',
            to: '/admin/tasks',
            skippable: false,
            requiredForReadiness: true,
            status: 'available',
          }),
          makeStep({
            id: 'contacts_and_rules',
            stage: 'basics',
            title: 'Add Contacts & pin the Boss + Standing Rules',
            requiredScopes: ['roster'],
            mode: 'inline',
            to: '/admin/contacts',
            skippable: true,
            status: 'available',
          }),
        ],
      },
      {
        id: 'people_and_schedule',
        title: '3. People & schedule',
        steps: [
          makeStep({
            id: 'workers',
            stage: 'people_and_schedule',
            title: 'Add Workers',
            requiredScopes: ['roster'],
            mode: 'inline',
            to: '/admin/volunteers',
            skippable: true,
            status: 'available',
          }),
          makeStep({
            id: 'shift_patterns',
            stage: 'people_and_schedule',
            title: 'Create first Shift Pattern & generate Shifts',
            requiredScopes: ['roster'],
            mode: 'deep_link',
            to: '/admin/shift-patterns',
            skippable: false,
            requiredForReadiness: true,
            status: 'blocked',
            blocked: true,
            blockedReasons: ['Name at least one Shift Type first'],
            dependsOn: [{ stepId: 'shift_types', reason: 'Name at least one Shift Type first' }],
          }),
        ],
      },
      {
        id: 'dry_run',
        title: '4. Dry run',
        steps: [
          makeStep({
            id: 'dry_run_shift',
            stage: 'dry_run',
            title: 'Preview your first Shift Work Surface',
            requiredScopes: ['roster', 'horse_care', 'grants'],
            mode: 'deep_link',
            to: '/shifts',
            skippable: true,
            status: 'blocked',
            blocked: true,
            blockedReasons: ['Create a Shift Pattern and generate Shifts first'],
            dependsOn: [
              {
                stepId: 'shift_patterns',
                reason: 'Create a Shift Pattern and generate Shifts first',
              },
            ],
          }),
        ],
      },
    ],
    ...overrides,
  }
}

describe('the Organisation Setup screen (/setup)', () => {
  it('renders all four stages, progress header, and never calls setup Orientation or Onboarding', async () => {
    stubApi({
      '/setup': setupPayload(),
      '/shift-types': { shiftTypes: [] },
    })
    renderSetup()

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Organisation Setup' }),
    ).toBeTruthy()
    expect(screen.getByText('1 of 7 setup steps complete')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '1. How you work' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '2. Basics' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '3. People & schedule' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '4. Dry run' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/onboarding/i)
    expect(document.body.textContent).not.toMatch(/orientation/i)
  })

  it('offers one-tap starter Shift Type chips that submit real user-confirmed writes via POST /shift-types', async () => {
    const user = userEvent.setup()
    const posted: unknown[] = []
    let shiftTypes: { id: string; name: string; position: number; retired: boolean }[] = []

    stubApi({
      '/setup': () =>
        setupPayload({
          completedCount: shiftTypes.length > 0 ? 2 : 1,
        }),
      '/shift-types': (init: RequestInit) => {
        if (init.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { name: string }
          posted.push(body)
          shiftTypes = [...shiftTypes, { id: 'st-1', name: body.name, position: 1, retired: false }]
          return { shiftTypeId: 'st-1' }
        }
        return { shiftTypes }
      },
    })
    renderSetup()

    // No writes happen before the Officer explicitly taps a starter suggestion.
    const chip = await screen.findByRole('button', { name: /Add .Morning Chores./i })
    expect(posted).toHaveLength(0)

    await user.click(chip)

    await waitFor(() => {
      expect(posted).toHaveLength(1)
    })
    expect(posted[0]).toMatchObject({ name: 'Morning Chores' })
    expect(await screen.findByText('2 of 7 setup steps complete')).toBeTruthy()
  })

  it('keeps prerequisite-blocked steps visible, disabled, and explained, and omits skip on non-skippable steps', async () => {
    stubApi({
      '/setup': setupPayload(),
      '/shift-types': { shiftTypes: [] },
    })
    renderSetup()

    await screen.findByText('Create first Shift Pattern & generate Shifts')
    const patternsCard = document.querySelector('[data-step-id="shift_patterns"]') as HTMLElement
    expect(patternsCard).not.toBeNull()
    expect(within(patternsCard).getByText('Name at least one Shift Type first')).toBeTruthy()
    expect(within(patternsCard).getByRole('button', { name: 'Open' })).toHaveProperty(
      'disabled',
      true,
    )
    expect(within(patternsCard).queryByRole('button', { name: 'Not right now' })).toBeNull()

    const shiftTypesCard = document.querySelector('[data-step-id="shift_types"]') as HTMLElement
    expect(within(shiftTypesCard).queryByRole('button', { name: 'Not right now' })).toBeNull()
  })

  it('lets an Officer skip and undo-skip an optional step via /setup/skip and /setup/unskip', async () => {
    const user = userEvent.setup()
    let skipped = false
    const skipPosts: unknown[] = []
    const unskipPosts: unknown[] = []

    stubApi({
      '/setup': () => {
        const base = setupPayload()
        return {
          ...base,
          skippedSteps: skipped ? ['spaces'] : [],
          skippedCount: skipped ? 1 : 0,
          stages: base.stages.map((stage) => ({
            ...stage,
            steps: stage.steps.map((step) =>
              step.id === 'spaces'
                ? { ...step, skipped, status: skipped ? 'skipped' : 'available' }
                : step,
            ),
          })),
        }
      },
      '/shift-types': { shiftTypes: [] },
      '/setup/skip': (init: RequestInit) => {
        skipPosts.push(JSON.parse(String(init.body)))
        skipped = true
        return { skippedSteps: ['spaces'] }
      },
      '/setup/unskip': (init: RequestInit) => {
        unskipPosts.push(JSON.parse(String(init.body)))
        skipped = false
        return { skippedSteps: [] }
      },
    })
    renderSetup()

    await screen.findByText('Add Spaces')
    const spacesCard = document.querySelector('[data-step-id="spaces"]') as HTMLElement
    await user.click(within(spacesCard).getByRole('button', { name: 'Not right now' }))

    await waitFor(() => {
      expect(skipPosts).toHaveLength(1)
    })
    expect(skipPosts[0]).toMatchObject({ stepId: 'spaces' })

    const undoButton = await within(spacesCard).findByRole('button', { name: 'Undo skip' })
    await user.click(undoButton)

    await waitFor(() => {
      expect(unskipPosts).toHaveLength(1)
    })
    expect(unskipPosts[0]).toMatchObject({ stepId: 'spaces' })
  })

  it('submits inline Contacts + Boss pin and Standing Rule through the exact domain endpoints', async () => {
    const user = userEvent.setup()
    const contactPosts: unknown[] = []
    const pinPosts: unknown[] = []
    const rulePosts: unknown[] = []

    stubApi({
      '/setup': setupPayload(),
      '/shift-types': { shiftTypes: [] },
      '/contacts': (init: RequestInit) => {
        if (init.method === 'POST') {
          contactPosts.push(JSON.parse(String(init.body)))
          return { contactId: 'c-1' }
        }
        return { contacts: [], standingRules: [] }
      },
      '/contacts/pin': (init: RequestInit) => {
        pinPosts.push(JSON.parse(String(init.body)))
        return answeredNothing()
      },
      '/standing-rules': (init: RequestInit) => {
        rulePosts.push(JSON.parse(String(init.body)))
        return { standingRuleId: 'r-1' }
      },
    })
    renderSetup()

    await screen.findByText('Add Contacts & pin the Boss + Standing Rules')
    const contactsCard = document.querySelector(
      '[data-step-id="contacts_and_rules"]',
    ) as HTMLElement
    await user.click(within(contactsCard).getByRole('button', { name: 'Set up here' }))

    await user.type(within(contactsCard).getByLabelText('Name'), 'Dr. Patel')
    await user.type(within(contactsCard).getByLabelText('Number'), '555-0199')
    await user.type(within(contactsCard).getByLabelText('What it is for'), 'Barn owner')
    await user.click(within(contactsCard).getByRole('checkbox'))
    await user.click(within(contactsCard).getByRole('button', { name: 'Add contact' }))

    await waitFor(() => {
      expect(contactPosts).toHaveLength(1)
      expect(pinPosts).toHaveLength(1)
    })
    expect(contactPosts[0]).toMatchObject({ name: 'Dr. Patel', number: '555-0199' })
    expect(pinPosts[0]).toMatchObject({ contactId: 'c-1', pinned: true })

    await user.type(
      within(contactsCard).getByLabelText('Standing rule'),
      'Close the north gate behind you.',
    )
    await user.click(within(contactsCard).getByRole('button', { name: 'Add standing rule' }))

    await waitFor(() => {
      expect(rulePosts).toHaveLength(1)
    })
    expect(rulePosts[0]).toMatchObject({ text: 'Close the north gate behind you.' })
  })

  it('adds ?from=setup on deep links including Dry Run /shifts/:shiftId and supports dismiss/reopen when ready', async () => {
    const user = userEvent.setup()
    let dismissedAt: number | null = null

    stubApi({
      '/setup': () =>
        setupPayload({
          isOperationallyReady: true,
          shouldRedirectToSetup: false,
          showSetupCard: dismissedAt === null,
          dismissedAt,
          completedCount: 5,
          totalCount: 7,
          nextUpcomingShiftId: 'shift-42',
          stages: [
            {
              id: 'basics',
              title: '2. Basics',
              steps: [
                makeStep({
                  id: 'whiteboard_read',
                  stage: 'basics',
                  title: 'Read the whiteboard',
                  mode: 'deep_link',
                  to: '/admin/whiteboard-read',
                  status: 'available',
                }),
              ],
            },
            {
              id: 'dry_run',
              title: '4. Dry run',
              steps: [
                makeStep({
                  id: 'dry_run_shift',
                  stage: 'dry_run',
                  title: 'Preview your first Shift Work Surface',
                  mode: 'deep_link',
                  to: '/shifts/shift-42',
                  status: 'available',
                }),
              ],
            },
          ],
        }),
      '/setup/dismiss': () => {
        dismissedAt = 1_768_366_800_000
        return { dismissedAt }
      },
      '/setup/reopen': () => {
        dismissedAt = null
        return { dismissedAt: null }
      },
    })
    renderSetup()

    const whiteboardLink = await screen.findByRole('link', { name: 'Read the whiteboard' })
    expect(whiteboardLink.getAttribute('href')).toBe('/admin/whiteboard-read?from=setup')

    const dryRunLink = screen.getByRole('link', { name: 'Preview Shift Work Surface' })
    expect(dryRunLink.getAttribute('href')).toBe('/shifts/shift-42?from=setup')

    expect(screen.getByRole('link', { name: 'Go to Home' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Dismiss setup card' }))
    expect(await screen.findByRole('button', { name: 'Show setup card on Home' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Show setup card on Home' }))
    expect(await screen.findByRole('button', { name: 'Dismiss setup card' })).toBeTruthy()
  })

  it('filters and highlights steps for ?feature=supplies including shared products prerequisite', async () => {
    stubApi({
      '/setup': setupPayload({
        settings: { ...RESCUE_SHAPE },
        activeFeatures: ['horse_records', 'supplies'],
        stages: [
          {
            id: 'basics',
            title: '2. Basics',
            steps: [
              makeStep({
                id: 'shift_types',
                stage: 'basics',
                title: 'Name your Shift Types',
                owner: 'core',
                owners: ['core'],
                status: 'complete',
                completed: true,
              }),
              makeStep({
                id: 'products',
                stage: 'basics',
                title: 'Catalogue Products',
                owner: 'horse_records',
                owners: ['horse_records', 'supplies'],
                mode: 'deep_link',
                to: '/admin/products',
                skippable: false,
                status: 'available',
              }),
              makeStep({
                id: 'starting_supplies',
                stage: 'basics',
                title: 'Record starting Days-of-Supply readings',
                owner: 'supplies',
                owners: ['supplies'],
                mode: 'deep_link',
                to: '/supplies',
                status: 'blocked',
                blocked: true,
                blockedReasons: ['Catalogue a Product first'],
                dependsOn: [{ stepId: 'products', reason: 'Catalogue a Product first' }],
              }),
            ],
          },
        ],
      }),
    })
    renderSetup('/setup?feature=supplies')

    expect(await screen.findByText('Showing setup steps for Supplies')).toBeTruthy()
    expect(screen.getByText('Catalogue Products')).toBeTruthy()
    expect(screen.getByText('Record starting Days-of-Supply readings')).toBeTruthy()
    // Unrelated core step is filtered out while ?feature=supplies is active.
    expect(screen.queryByText('Name your Shift Types')).toBeNull()
    expect(screen.getByRole('link', { name: 'Show all setup steps' })).toBeTruthy()
  })

  it('shows a calm refusal and zero setup chrome when a plain Worker receives 403', async () => {
    stubApi({ '/setup': refused('not_authorized', 403) })
    renderSetup()

    expect(await screen.findByText('You do not hold the scope that act needs.')).toBeTruthy()
    expect(screen.queryByText(/setup steps complete/i)).toBeNull()
    expect(screen.getByRole('link', { name: 'Go to Home' })).toBeTruthy()
  })

  it('submits inline Spaces, Tasks, and Workers forms through existing /spaces, /tasks, and /volunteers endpoints', async () => {
    const user = userEvent.setup()
    const spacePosts: unknown[] = []
    const taskPosts: unknown[] = []
    const workerPosts: unknown[] = []

    stubApi({
      '/setup': setupPayload({
        settings: { ...FARM_SHAPE, urgent_sms: true },
        activeFeatures: ['urgent_sms'],
      }),
      '/shift-types': { shiftTypes: [] },
      '/spaces': (init: RequestInit) => {
        spacePosts.push(JSON.parse(String(init.body)))
        return { spaceId: 'sp-1' }
      },
      '/tasks': (init: RequestInit) => {
        taskPosts.push(JSON.parse(String(init.body)))
        return { taskId: 't-1' }
      },
      '/volunteers': (init: RequestInit) => {
        workerPosts.push(JSON.parse(String(init.body)))
        return { volunteerId: 'v-1' }
      },
    })
    renderSetup()

    await screen.findByText('Add Spaces')

    // Spaces inline form
    const spacesCard = document.querySelector('[data-step-id="spaces"]') as HTMLElement
    await user.click(within(spacesCard).getByRole('button', { name: 'Set up here' }))
    await user.type(within(spacesCard).getByLabelText('Space name'), 'North Barn')
    await user.click(within(spacesCard).getByRole('button', { name: 'Add Space' }))
    await waitFor(() => {
      expect(spacePosts).toHaveLength(1)
    })
    expect(spacePosts[0]).toMatchObject({ kind: 'stall', name: 'North Barn' })

    // Tasks inline form
    const tasksCard = document.querySelector('[data-step-id="tasks"]') as HTMLElement
    await user.click(within(tasksCard).getByRole('button', { name: 'Set up here' }))
    await user.type(within(tasksCard).getByLabelText('Instruction'), 'Check water troughs')
    await user.click(within(tasksCard).getByRole('button', { name: 'Add Task' }))
    await waitFor(() => {
      expect(taskPosts).toHaveLength(1)
    })
    expect(taskPosts[0]).toMatchObject({
      subjectKind: 'rescue',
      priority: 'essential',
      period: 'shift',
      instructionText: 'Check water troughs',
    })

    // Workers inline form (SMS consent starts unticked when urgent_sms is on)
    const workersCard = document.querySelector('[data-step-id="workers"]') as HTMLElement
    await user.click(within(workersCard).getByRole('button', { name: 'Set up here' }))
    const consentBox = within(workersCard).getByRole('checkbox')
    expect(consentBox.getAttribute('aria-checked')).toBe('false')
    await user.type(within(workersCard).getByLabelText('Name'), 'Sam Carter')
    await user.type(within(workersCard).getByLabelText(/Email address/i), 'sam@farm.test')
    await user.click(within(workersCard).getByRole('button', { name: 'Add Worker' }))
    await waitFor(() => {
      expect(workerPosts).toHaveLength(1)
    })
    expect(workerPosts[0]).toMatchObject({
      name: 'Sam Carter',
      email: 'sam@farm.test',
      mobile: null,
      smsConsent: false,
    })
  })
})
