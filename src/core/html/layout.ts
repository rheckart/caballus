/**
 * Field Signal SSR document layout for server-rendered Core desk routes
 * (ADR 0033).
 */
import type { ShellNavigationGroup } from '../modules/host'
import { html, joinHtml, type SafeHtml } from './escape'

export function renderDeskDocument(options: {
  readonly title: string
  readonly organisation: string
  readonly groups: readonly ShellNavigationGroup[]
  readonly currentPath: string
  readonly body: SafeHtml
}): SafeHtml {
  const nav = joinHtml(
    options.groups.map(
      (group) => html`
        <section class="mb-4" aria-label="${group.name}">
          <h2 class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            ${group.name}
          </h2>
          <ul class="m-0 list-none p-0">
            ${group.destinations.map((dest) => {
              const current = dest.to === options.currentPath ? 'page' : 'false'
              return html`<li class="mb-1">
                <a
                  href="/desk${dest.to === '/' ? '' : dest.to}"
                  aria-current="${current}"
                  class="block rounded-md px-2 py-1 text-sm text-foreground hover:bg-secondary"
                >
                  ${dest.label}
                </a>
              </li>`
            })}
          </ul>
        </section>
      `,
    ),
  )

  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${options.title} — ${options.organisation}</title>
      </head>
      <body class="bg-background text-foreground font-sans">
        <div class="mx-auto flex min-h-dvh max-w-6xl gap-6 p-4 sm:p-6">
          <aside
            class="w-56 shrink-0 border-r border-border pr-4"
            aria-label="Caballus desk navigation"
          >
            <div class="mb-4 text-base font-semibold text-foreground">${options.organisation}</div>
            ${nav}
          </aside>
          <main class="min-w-0 flex-1">${options.body}</main>
        </div>
      </body>
    </html>`
}
