/**
 * One step card inside Guided Organisation Setup (`/setup`, ADR 0034).
 *
 * Enforces ADR 0011's disabled-and-explained rule: steps with unmet
 * prerequisites remain visible, disabled, and annotated with why. Optional
 * steps offer "Not right now" / "Undo skip"; prerequisite and
 * readiness-required steps (`skippable: false`) never offer a skip action.
 */
import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Lock,
  SkipForward,
} from 'lucide-react'
import { useState } from 'react'

import {
  ContactsAndRulesInlineForm,
  OrganisationDetailsInlineForm,
  ShiftTypesInlineForm,
  SpacesInlineForm,
  TasksInlineForm,
  WorkersInlineForm,
} from './inline-forms'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import type { Answers, contract } from '../../shared/api-contract'
import { FEATURE_NAMES, type Feature } from '../../shared/settings'

type SetupPage = Answers<typeof contract, '/setup'>
export type SetupStep = SetupPage['stages'][number]['steps'][number]

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function deepLinkLabel(step: SetupStep): string {
  if (step.id === 'dry_run_shift') {
    return 'Preview Shift Work Surface'
  }
  if (step.id === 'whiteboard_read') {
    return 'Read the whiteboard'
  }
  return step.completed ? 'Review' : 'Open'
}

function statusBadge(step: SetupStep) {
  if (step.status === 'complete') {
    return (
      <Badge variant="green">
        <CheckCircle2 aria-hidden="true" />
        Complete
      </Badge>
    )
  }
  if (step.status === 'skipped') {
    return (
      <Badge variant="outline">
        <SkipForward aria-hidden="true" />
        Skipped
      </Badge>
    )
  }
  if (step.status === 'blocked') {
    return (
      <Badge variant="orange">
        <Lock aria-hidden="true" />
        Locked
      </Badge>
    )
  }
  if (step.requiredForReadiness) {
    return <Badge variant="orange">Required</Badge>
  }
  return (
    <Badge variant="default">
      <Circle aria-hidden="true" />
      Optional
    </Badge>
  )
}

/**
 * Splits a dynamic `step.to` path into a TanStack Router `<Link>` target with
 * `?from=setup` preserved so the slim return bar appears on deep-linked screens.
 */
function StepDeepLink({
  step,
  disabled,
  describedBy,
}: {
  step: SetupStep
  disabled: boolean
  describedBy?: string
}) {
  const label = deepLinkLabel(step)

  if (disabled) {
    return (
      <Button type="button" variant="outline" size="sm" disabled aria-describedby={describedBy}>
        {label}
        <ArrowRight aria-hidden="true" />
      </Button>
    )
  }

  const shiftMatch = /^\/shifts\/([^/]+)$/.exec(step.to)
  if (shiftMatch !== null && shiftMatch[1] !== undefined) {
    return (
      <Button asChild variant={step.completed ? 'outline' : 'default'} size="sm">
        <Link to="/shifts/$shiftId" params={{ shiftId: shiftMatch[1] }} search={{ from: 'setup' }}>
          {label}
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    )
  }

  return (
    <Button asChild variant={step.completed ? 'outline' : 'default'} size="sm">
      <Link to={step.to as '/'} search={{ from: 'setup' }}>
        {label}
        <ArrowRight aria-hidden="true" />
      </Link>
    </Button>
  )
}

export function SetupStepCard({
  step,
  page,
  defaultExpanded,
  highlighted,
  busy,
  onMutated,
  onSkip,
  onUnskip,
}: {
  step: SetupStep
  page: SetupPage
  defaultExpanded: boolean
  highlighted: boolean
  busy: boolean
  onMutated: () => Promise<void>
  onSkip: (stepId: string) => void
  onUnskip: (stepId: string) => void
}) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const featureOwners = step.owners.filter((owner): owner is Feature => owner !== 'core')
  const blockedId = step.blocked ? `step-blocked-${step.id}` : undefined
  const scopeId = !step.canAct ? `step-scope-${step.id}` : undefined
  const describedBy = [blockedId, scopeId].filter(Boolean).join(' ') || undefined
  const actionDisabled = step.blocked || !step.canAct

  const renderInlineForm = () => {
    switch (step.id) {
      case 'organisation_details':
        return (
          <OrganisationDetailsInlineForm
            organisation={page.organisation}
            timeZone={page.timeZone}
            settings={page.settings}
            onMutated={onMutated}
          />
        )
      case 'shift_types':
        return (
          <ShiftTypesInlineForm
            starterSuggestions={page.starterShiftTypeSuggestions}
            onMutated={onMutated}
          />
        )
      case 'spaces':
        return <SpacesInlineForm onMutated={onMutated} />
      case 'tasks':
        return (
          <TasksInlineForm
            allowedTaskSubjects={page.allowedTaskSubjects}
            settings={page.settings}
            onMutated={onMutated}
          />
        )
      case 'contacts_and_rules':
        return <ContactsAndRulesInlineForm onMutated={onMutated} />
      case 'workers':
        return <WorkersInlineForm settings={page.settings} onMutated={onMutated} />
      default:
        return null
    }
  }

  return (
    <article
      data-step-id={step.id}
      data-step-status={step.status}
      data-highlighted={highlighted ? 'true' : undefined}
      className={
        highlighted
          ? 'rounded-lg border-2 border-primary bg-background p-4 sm:p-5'
          : step.status === 'blocked'
            ? 'rounded-lg border border-border bg-secondary/40 p-4 sm:p-5'
            : 'rounded-lg border border-border bg-background p-4 sm:p-5'
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            {statusBadge(step)}
            {featureOwners.map((feature) => (
              <Badge key={feature} variant="blue">
                {capitalise(FEATURE_NAMES[feature])}
              </Badge>
            ))}
            {highlighted && <Badge variant="purple">Selected feature</Badge>}
          </div>
          <h3 className="m-0 text-base font-semibold text-foreground">{step.title}</h3>
          <p className="m-0 mt-1 max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
            {step.description}
          </p>
          {step.summary !== null && (
            <p className="m-0 mt-1.5 font-mono text-xs text-foreground">{step.summary}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {step.mode === 'inline' ? (
            <Button
              type="button"
              variant={expanded ? 'outline' : step.completed ? 'outline' : 'default'}
              size="sm"
              disabled={actionDisabled}
              aria-expanded={expanded}
              aria-describedby={describedBy}
              onClick={() => {
                setExpanded((open) => !open)
              }}
            >
              {expanded ? (
                <>
                  Hide form
                  <ChevronUp aria-hidden="true" />
                </>
              ) : (
                <>
                  {step.completed ? 'Edit or add more' : 'Set up here'}
                  <ChevronDown aria-hidden="true" />
                </>
              )}
            </Button>
          ) : (
            <StepDeepLink step={step} disabled={actionDisabled} describedBy={describedBy} />
          )}

          {step.skippable && step.canAct && !step.completed && !step.skipped && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                onSkip(step.id)
              }}
            >
              Not right now
            </Button>
          )}

          {step.skippable && step.canAct && step.skipped && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                onUnskip(step.id)
              }}
            >
              Undo skip
            </Button>
          )}
        </div>
      </div>

      {step.blocked && step.blockedReasons.length > 0 && (
        <div
          id={blockedId}
          className="mt-3 rounded-md bg-card-tint-peach px-3 py-2 text-sm text-brand-orange-deep dark:border dark:border-card-tint-peach/40 dark:bg-transparent dark:text-card-tint-peach"
        >
          {step.blockedReasons.map((reason) => (
            <p key={reason} className="m-0">
              {reason}
            </p>
          ))}
        </div>
      )}

      {!step.canAct && (
        <p id={scopeId} className="m-0 mt-3 text-xs text-muted-foreground">
          Needs {step.requiredScopes.join(' or ')} Domain Scope to edit.
        </p>
      )}

      {step.mode === 'inline' && expanded && !actionDisabled && (
        <div className="mt-4 border-t border-border pt-4">{renderInlineForm()}</div>
      )}
    </article>
  )
}
