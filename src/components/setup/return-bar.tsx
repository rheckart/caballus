/**
 * Slim `?from=setup` return bar rendered in the application shell whenever an
 * Officer follows a deep link out of `/setup` into a multi-part screen
 * (`/admin/whiteboard-read`, `/admin/horses`, `/admin/shift-patterns`,
 * `/admin/thresholds`, `/admin/products`, `/admin/release-versions`,
 * `/supplies`, `/shifts/:shiftId`, etc.) — ADR 0034 Section 4.
 */
import { Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useState } from 'react'

import { client } from '../../shared/api-client'

interface SetupProgress {
  readonly completedCount: number
  readonly totalCount: number
}

export function SetupReturnBar({ path }: { path: string }) {
  const [progress, setProgress] = useState<SetupProgress | null>(null)

  useEffect(() => {
    let current = true
    client
      .get('/setup')
      .then((answered) => {
        if (!current) return
        setProgress({
          completedCount: answered.completedCount,
          totalCount: answered.totalCount,
        })
      })
      .catch(() => {
        // Keep the return link usable even if the progress read fails.
      })
    return () => {
      current = false
    }
  }, [path])

  return (
    <div
      role="region"
      aria-label="Organisation Setup"
      className="flex items-center justify-between gap-3 border-b border-border bg-accent px-4 py-2 text-sm text-accent-foreground print:hidden"
    >
      <Link
        to="/setup"
        className="inline-flex min-h-9 items-center gap-2 font-medium text-accent-foreground hover:no-underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        <span>
          {progress === null
            ? 'Back to Setup'
            : `Back to Setup — ${String(progress.completedCount)} of ${String(progress.totalCount)} done`}
        </span>
      </Link>
    </div>
  )
}
