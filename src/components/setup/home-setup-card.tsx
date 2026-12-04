/**
 * Compact dismissible Organisation Setup progress card rendered on `/`
 * (`home_setup` slot) for setup-capable Officers once the Organisation is
 * operationally ready but still has incomplete active-Feature steps (ADR 0034).
 *
 * Plain Workers never see this card (`officer === null`).
 */
import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'

import { Button } from '../ui/button'

export function HomeSetupCard({
  completedCount,
  totalCount,
  pending,
  onDismiss,
}: {
  completedCount: number
  totalCount: number
  pending: boolean
  onDismiss: () => void
}) {
  return (
    <section
      aria-label="Organisation Setup progress"
      className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background p-4 sm:px-5"
    >
      <div className="min-w-0">
        <p className="m-0 font-mono text-[11px] font-medium uppercase tracking-[0.15em] text-muted-foreground">
          Organisation Setup
        </p>
        <p className="m-0 mt-1 text-base font-medium text-foreground">
          {String(completedCount)} of {String(totalCount)} setup steps complete — Finish setup
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild size="sm">
          <Link to="/setup">
            Finish setup
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onDismiss}>
          {pending ? 'Dismissing…' : 'Dismiss'}
        </Button>
      </div>
    </section>
  )
}
