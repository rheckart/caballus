/**
 * Core server-rendered desk surface (ADR 0033): Hono sub-router serving
 * Core desk views composed purely from `ActiveModulePipeline` and named slots
 * (`renderSlot`), with zero static or dynamic dependencies on `src/features/*`.
 */
import { Hono } from 'hono'

import type { DomainScope } from '../../shared/domain-scopes'
import { PANEL_LABEL } from '../../shared/whiteboard'
import type { ActiveModulePipeline } from '../modules/host'
import type { SlotRenderContext } from '../modules/types'
import { html, joinHtml, type SafeHtml } from './escape'
import { renderDeskDocument } from './layout'
import { renderSlot } from './slots'

export interface DeskState {
  readonly organisation: string
  readonly pipeline: ActiveModulePipeline
  readonly scopes: readonly DomainScope[]
  readonly data?: Readonly<Record<string, unknown>>
}

export type DeskResolver = (request: Request) => DeskState | Promise<DeskState>

const SUBJECT_LABEL: Readonly<Record<string, string>> = {
  horse: 'a horse',
  space: 'a Space',
  rescue: 'the rescue',
}

function respondHtml(page: SafeHtml, status = 200): Response {
  return new Response(page.html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}

export function buildDeskApp(resolve: DeskResolver): Hono {
  const app = new Hono()

  async function renderScreen(
    request: Request,
    path: string,
    title: string,
    buildBody: (state: DeskState, ctx: SlotRenderContext) => SafeHtml,
  ): Promise<Response> {
    const state = await resolve(request)
    const ctx: SlotRenderContext = {
      settings: state.pipeline.orgSettings,
      scopes: state.scopes,
      data: state.data ?? {},
    }
    const groups = state.pipeline.navigationFor(state.scopes)
    const document = renderDeskDocument({
      title,
      organisation: state.organisation,
      groups,
      currentPath: path,
      body: buildBody(state, ctx),
    })
    return respondHtml(document)
  }

  app.get('/', (c) =>
    renderScreen(
      c.req.raw,
      '/',
      'Home',
      ({ pipeline }, ctx) => html`
        <h1 class="text-foreground">Home</h1>
        <section class="mb-4 rounded-lg border border-border p-4" data-slot="home_warnings">
          ${renderSlot(pipeline, 'home_warnings', ctx)}
        </section>
        <section class="mb-4 rounded-lg border border-border p-4" data-slot="setup_wizard_steps">
          <h2 class="mt-0 text-base font-semibold">Organisation Setup</h2>
          ${renderSlot(pipeline, 'setup_wizard_steps', ctx)}
        </section>
      `,
    ),
  )

  app.get('/shifts', (c) =>
    renderScreen(
      c.req.raw,
      '/shifts',
      'Shifts',
      ({ pipeline }, ctx) => html`
        <h1 class="text-foreground">Shifts</h1>
        <div data-slot="shift_roster_badges">
          ${renderSlot(pipeline, 'shift_roster_badges', ctx)}
        </div>
        <div data-slot="shift_checklist_badges">
          ${renderSlot(pipeline, 'shift_checklist_badges', ctx)}
        </div>
        <div data-slot="shift_close_blockers">
          ${renderSlot(pipeline, 'shift_close_blockers', ctx)}
        </div>
      `,
    ),
  )

  app.get('/admin/volunteers', (c) =>
    renderScreen(
      c.req.raw,
      '/admin/volunteers',
      'Volunteers',
      ({ pipeline }, ctx) => html`
        <h1 class="text-foreground">Volunteers</h1>
        <p class="text-sm text-muted-foreground">
          Active KPIs: ${pipeline.volunteerKpis.join(', ')}. Tabs:
          ${pipeline.volunteerTabs.join(', ')}.
        </p>
        <div data-slot="volunteer_table_columns">
          ${renderSlot(pipeline, 'volunteer_table_columns', ctx)}
        </div>
        <div data-slot="volunteer_detail_sections">
          ${renderSlot(pipeline, 'volunteer_detail_sections', ctx)}
        </div>
      `,
    ),
  )

  app.get('/admin/tasks', (c) =>
    renderScreen(c.req.raw, '/admin/tasks', 'Tasks', ({ pipeline }, ctx) => {
      const options = joinHtml(
        pipeline.allowedTaskSubjects.map(
          (kind) => html`<option value="${kind}">${SUBJECT_LABEL[kind] ?? kind}</option>`,
        ),
      )
      return html`
        <h1 class="text-foreground">Tasks</h1>
        <label class="block text-sm font-medium">
          About
          <select name="subjectKind">
            ${options}
          </select>
        </label>
        <div data-slot="task_subject_options">
          ${renderSlot(pipeline, 'task_subject_options', ctx)}
        </div>
      `
    }),
  )

  app.get('/admin/whiteboard-read', (c) =>
    renderScreen(
      c.req.raw,
      '/admin/whiteboard-read',
      'Read the whiteboard',
      ({ pipeline }, ctx) => {
        const options = joinHtml(
          pipeline.allowedWhiteboardPanels.map(
            (panel) => html`<option value="${panel}">${PANEL_LABEL[panel]}</option>`,
          ),
        )
        return html`
          <h1 class="text-foreground">Read the whiteboard</h1>
          <label class="block text-sm font-medium">
            Panel
            <select name="panel">
              ${options}
            </select>
          </label>
          <div data-slot="whiteboard_panel_options">
            ${renderSlot(pipeline, 'whiteboard_panel_options', ctx)}
          </div>
        `
      },
    ),
  )

  app.get('/admin/thresholds', async (c) => {
    const state = await resolve(c.req.raw)
    if (!state.pipeline.evaluatesWeatherConditions) {
      return respondHtml(html`<p>Feature not used by this organisation.</p>`, 404)
    }
    const ctx: SlotRenderContext = {
      settings: state.pipeline.orgSettings,
      scopes: state.scopes,
      data: state.data ?? {},
    }
    return respondHtml(
      renderDeskDocument({
        title: 'Thresholds',
        organisation: state.organisation,
        groups: state.pipeline.navigationFor(state.scopes),
        currentPath: '/admin/thresholds',
        body: html`
          <h1 class="text-foreground">Thresholds</h1>
          <section class="mb-4 rounded-lg border border-border p-4">
            <h2 class="mt-0 text-base font-semibold">Organisation numbers</h2>
          </section>
          <div data-slot="threshold_sections">
            ${renderSlot(state.pipeline, 'threshold_sections', ctx)}
          </div>
        `,
      }),
    )
  })

  return app
}
