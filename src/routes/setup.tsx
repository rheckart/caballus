/**
 * Guided Organisation Setup (`/setup`, ADR 0034).
 *
 * Vocabulary (CONTEXT.md + ADR 0034): this capability is always **Organisation
 * Setup** (`/setup`), never "Orientation" (a rescue intake event for a Worker).
 *
 * Step completion is derived live from real domain tables on every read.
 * Compact foundational steps render inline forms that submit through the exact
 * same typed `client.post` endpoints as `/admin/*`; multi-part screens open via
 * deep links carrying `?from=setup` so the slim return bar brings the Officer
 * straight back here. Unmet prerequisites stay visible, disabled, and explained
 * (ADR 0011). Plain Workers are refused by the server (403) and never see
 * `/setup` in navigation (ADR 0026).
 */
import { Link, createFileRoute, useRouterState } from '@tanstack/react-router'
import { CheckCircle2, Home as HomeIcon, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { Loading } from '../components/forms'
import { Refusal } from '../components/refusal'
import { SetupStepCard, type SetupStep } from '../components/setup/step-card'
import { Alert, AlertTitle } from '../components/ui/alert'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { ApiError, client } from '../shared/api-client'
import type { Answers, contract } from '../shared/api-contract'
import { refusalText } from '../shared/refusals'
import { FEATURE_LIST, FEATURE_NAMES, type Feature } from '../shared/settings'

function parseFeatureParam(value: unknown): Feature | undefined {
  if (typeof value !== 'string') return undefined
  return (FEATURE_LIST as readonly string[]).includes(value) ? (value as Feature) : undefined
}

export const Route = createFileRoute('/setup')({
  validateSearch: (search: Record<string, unknown>): { feature?: Feature } => {
    const feature = parseFeatureParam(search.feature)
    return feature === undefined ? {} : { feature }
  },
  component: OrganisationSetup,
})

type SetupPage = Answers<typeof contract, '/setup'>

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function OrganisationSetup() {
  const searchStr = useRouterState({ select: (state) => state.location.searchStr })
  const featureFilter = useMemo(
    () => parseFeatureParam(new URLSearchParams(searchStr).get('feature')),
    [searchStr],
  )

  const [page, setPage] = useState<SetupPage | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const answered = await client.get('/setup')
    setForbidden(false)
    setPage(answered)
  }, [])

  useEffect(() => {
    let current = true
    void load().catch((error: unknown) => {
      if (!current) return
      if (error instanceof ApiError && error.status === 403) {
        setForbidden(true)
        return
      }
      setProblem(refusalText(error))
    })
    return () => {
      current = false
    }
  }, [load])

  const act = useCallback(
    async (work: () => Promise<unknown>) => {
      setProblem(null)
      setBusy(true)
      try {
        await work()
        await load()
      } catch (error: unknown) {
        setProblem(refusalText(error))
      } finally {
        setBusy(false)
      }
    },
    [load],
  )

  const visibleStages = useMemo(() => {
    if (page === null) return []
    if (featureFilter === undefined) return page.stages

    const allSteps = page.stages.flatMap((stage) => stage.steps)
    const directIds = new Set(
      allSteps.filter((step) => step.owners.includes(featureFilter)).map((step) => step.id),
    )
    // Include any unmet prerequisite step a selected Feature step depends on so
    // the Officer can see and satisfy the blocker without leaving the view.
    const relevantIds = new Set(directIds)
    for (const step of allSteps) {
      if (!directIds.has(step.id)) continue
      for (const dependency of step.dependsOn) {
        const prereq = allSteps.find((candidate) => candidate.id === dependency.stepId)
        if (prereq !== undefined && !prereq.completed) {
          relevantIds.add(prereq.id)
        }
      }
    }

    return page.stages
      .map((stage) => ({
        ...stage,
        steps: stage.steps.filter((step) => relevantIds.has(step.id)),
      }))
      .filter((stage) => stage.steps.length > 0)
  }, [page, featureFilter])

  const firstDefaultExpandedId = useMemo(() => {
    const visibleSteps: SetupStep[] = visibleStages.flatMap((stage) => stage.steps)
    const firstOpenInline = visibleSteps.find(
      (step) =>
        step.mode === 'inline' && !step.completed && !step.skipped && !step.blocked && step.canAct,
    )
    return firstOpenInline?.id ?? null
  }, [visibleStages])

  if (forbidden) {
    return (
      <main>
        <h1 className="text-foreground">Organisation Setup</h1>
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>
            <Refusal>You do not hold the scope that act needs.</Refusal>
          </AlertTitle>
        </Alert>
        <Button asChild variant="outline">
          <Link to="/">
            <HomeIcon aria-hidden="true" />
            Go to Home
          </Link>
        </Button>
      </main>
    )
  }

  const progressPercent =
    page === null || page.totalCount === 0
      ? 0
      : Math.min(100, Math.round((page.completedCount / page.totalCount) * 100))

  const selectedFeatureAllDone =
    featureFilter !== undefined &&
    page !== null &&
    page.stages
      .flatMap((stage) => stage.steps)
      .filter((step) => step.owners.includes(featureFilter))
      .every((step) => step.completed || step.skipped)

  return (
    <main>
      <div className="mb-6 mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="m-0 mb-1 font-mono text-xs font-medium uppercase tracking-[0.15em] text-muted-foreground">
            {page === null ? 'Organisation Setup' : `${page.organisation} · ${page.timeZone}`}
          </p>
          <h1 className="m-0 text-foreground">Organisation Setup</h1>
        </div>

        {page !== null && page.isOperationallyReady && (
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild>
              <Link to="/">
                <HomeIcon aria-hidden="true" />
                Go to Home
              </Link>
            </Button>
            {page.dismissedAt === null ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  void act(() => client.post('/setup/dismiss', {}))
                }}
              >
                Dismiss setup card
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  void act(() => client.post('/setup/reopen', {}))
                }}
              >
                Show setup card on Home
              </Button>
            )}
          </div>
        )}
      </div>

      {problem !== null && (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}

      {page === null ? (
        <Loading what="Organisation Setup" />
      ) : (
        <>
          <section
            aria-label="Setup progress"
            className="mb-6 rounded-lg border border-border bg-background p-4 sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {page.isOperationallyReady ? (
                  <Badge variant="green">
                    <CheckCircle2 aria-hidden="true" />
                    Ready for shifts
                  </Badge>
                ) : (
                  <Badge variant="orange">Setup in progress</Badge>
                )}
                <span className="font-mono text-sm font-medium text-foreground">
                  {String(page.completedCount)} of {String(page.totalCount)} setup steps complete
                </span>
                {page.skippedCount > 0 && (
                  <span className="font-mono text-xs text-muted-foreground">
                    ({String(page.skippedCount)} skipped)
                  </span>
                )}
              </div>
              <span className="font-mono text-xs text-muted-foreground">
                {String(progressPercent)}%
              </span>
            </div>

            <div
              className="mt-3 h-2 w-full overflow-hidden rounded-full bg-secondary"
              role="progressbar"
              aria-valuenow={page.completedCount}
              aria-valuemin={0}
              aria-valuemax={page.totalCount}
              aria-label="Organisation Setup completion"
            >
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${String(progressPercent)}%` }}
              />
            </div>

            <p className="m-0 mt-3 max-w-[68ch] text-sm text-muted-foreground">
              {page.isOperationallyReady
                ? 'Your barn has everything needed to run shifts. Finish any remaining optional steps at your own pace, or return to Home.'
                : 'Complete the required steps below — at least one Shift Type, work to do, and your first Shift Pattern — to open your daily barn dashboard. Every Admin screen stays open in the sidebar.'}
            </p>
          </section>

          {featureFilter !== undefined && (
            <div
              role="region"
              aria-label="Feature setup filter"
              className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-accent px-4 py-3 text-sm text-accent-foreground"
            >
              <div>
                <p className="m-0 font-medium">
                  Showing setup steps for {capitalise(FEATURE_NAMES[featureFilter])}
                </p>
                {selectedFeatureAllDone && (
                  <p className="m-0 mt-0.5 text-xs">
                    All setup steps for {FEATURE_NAMES[featureFilter]} are complete.
                  </p>
                )}
              </div>
              <Button asChild variant="outline" size="sm">
                <Link to="/setup">
                  <X aria-hidden="true" />
                  Show all setup steps
                </Link>
              </Button>
            </div>
          )}

          {visibleStages.length === 0 ? (
            <section className="rounded-lg border border-border bg-background p-5 text-sm text-muted-foreground">
              <p className="m-0">
                No setup steps are active for that Feature right now.{' '}
                <Link to="/setup">Show all setup steps</Link>.
              </p>
            </section>
          ) : (
            <div className="space-y-8">
              {visibleStages.map((stage) => {
                const stageDone = stage.steps.filter((step) => step.completed).length
                return (
                  <section key={stage.id} aria-labelledby={`stage-${stage.id}`}>
                    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                      <h2 id={`stage-${stage.id}`} className="m-0 text-foreground">
                        {stage.title}
                      </h2>
                      <span className="font-mono text-xs text-muted-foreground">
                        {String(stageDone)} of {String(stage.steps.length)} done
                      </span>
                    </div>
                    <div className="grid gap-3">
                      {stage.steps.map((step) => (
                        <SetupStepCard
                          key={step.id}
                          step={step}
                          page={page}
                          defaultExpanded={step.id === firstDefaultExpandedId}
                          highlighted={
                            featureFilter !== undefined && step.owners.includes(featureFilter)
                          }
                          busy={busy}
                          onMutated={load}
                          onSkip={(stepId) => {
                            void act(() => client.post('/setup/skip', { stepId }))
                          }}
                          onUnskip={(stepId) => {
                            void act(() => client.post('/setup/unskip', { stepId }))
                          }}
                        />
                      ))}
                    </div>
                  </section>
                )
              })}
            </div>
          )}
        </>
      )}
    </main>
  )
}
