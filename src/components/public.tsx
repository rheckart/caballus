/**
 * Shared frame and verbatim 10DLC disclosures for the three public pages a
 * visitor with no session can read (`/` Landing, `/privacy`, `/terms`; #75,
 * #80, ADR 0028).
 */
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'

/** Who to write to for questions about messages, records, or legal terms. */
export const CONTACT = 'rob@heckart.me'

/** When these documents last changed, in words rather than a live `Date`. */
export const LAST_UPDATED = '28 August 2026'

export const SECTION = 'mb-6 border-b border-border pb-6 last:border-b-0'
export const LEAD = 'm-0 max-w-[54ch] text-base text-on-dark-muted'

/**
 * The carrier's own required sentence about mobile numbers, quoted verbatim.
 */
export const NO_SHARING =
  'No mobile information will be shared with third parties or affiliates for marketing or promotional purposes. All other categories exclude text messaging originator opt-in data and consent; this information will not be shared with any third parties.'

/** The disclosure that has to appear wherever the messages are described. */
export const RATES = 'Message and data rates may apply.'

/**
 * The exact words a volunteer agrees to, quoted verbatim across the Volunteer
 * Coordinator form (`src/routes/admin/volunteers.tsx`), `/` (`landing.tsx`),
 * and the campaign registration (`docs/deploy.md`).
 */
export const SMS_CONSENT = `Caballus will text you when a shift you could work is short, or when there is rescue news that will not keep. Message frequency varies. ${RATES} Reply STOP to stop and HELP for help. Your sign-in codes are separate, and STOP never stops those.`

/** Crisp horseshoe-arc brand glyph shared by the public header and app shell. */
export function BrandMark({ inverted = false }: Readonly<{ inverted?: boolean }>) {
  return (
    <span
      className={
        inverted
          ? 'grid size-7.5 flex-none place-items-center rounded-sm bg-on-dark text-brand-navy'
          : 'grid size-7.5 flex-none place-items-center rounded-sm bg-brand-navy text-on-dark'
      }
      aria-hidden="true"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M18 6a8 8 0 1 0 0 12" />
        <path d="M15 9.5a3.5 3.5 0 1 0 0 5" />
      </svg>
    </span>
  )
}

/**
 * A legal document page: clean top bar, crisp editorial header with last-updated
 * date, structured document sections, and a hunter-pine footer linking every
 * public page.
 */
export function LegalPage({
  title,
  lead,
  children,
}: Readonly<{ title: string; lead: string; children: ReactNode }>) {
  return (
    <div className="min-h-dvh bg-card text-foreground">
      <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-sm">
        <div className="mx-auto flex h-17 max-w-[1180px] items-center justify-between gap-4 px-4 sm:px-6">
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 font-display text-xl font-bold tracking-tight text-foreground hover:no-underline"
          >
            <BrandMark />
            <span>Caballus</span>
          </Link>
          <nav className="flex items-center gap-1 sm:gap-2" aria-label="Public pages">
            <Link
              to="/privacy"
              className="rounded-sm px-2.5 py-2 text-sm font-medium text-muted-foreground hover:bg-secondary hover:text-foreground hover:no-underline"
            >
              Privacy
            </Link>
            <Link
              to="/terms"
              className="rounded-sm px-2.5 py-2 text-sm font-medium text-muted-foreground hover:bg-secondary hover:text-foreground hover:no-underline"
            >
              Terms
            </Link>
            <Link
              to="/login"
              className="ml-1 inline-flex h-9 items-center rounded-sm bg-primary px-3.5 text-sm font-semibold text-primary-foreground hover:bg-primary-pressed hover:no-underline"
            >
              Sign in
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-[820px] px-4 py-10 sm:px-6 sm:py-14">
        <header className="mb-10 border-b border-border pb-7">
          <h1 className="m-0 mb-3 text-3xl text-foreground sm:text-5xl">{title}</h1>
          <p className="m-0 max-w-[58ch] text-base text-muted-foreground">{lead}</p>
          <p className="m-0 mt-3 text-sm text-muted-foreground">Last updated {LAST_UPDATED}.</p>
        </header>

        <div className="space-y-2">{children}</div>
      </main>

      <footer className="bg-brand-navy-deep py-10 text-on-dark-muted">
        <div className="mx-auto flex max-w-[1180px] flex-wrap items-center justify-between gap-4 px-4 text-sm sm:px-6">
          <span className="font-display font-semibold text-on-dark">Caballus</span>
          <nav
            className="flex flex-wrap items-center gap-5"
            aria-label="The rest of the public pages"
          >
            <Link to="/" className="text-on-dark-muted hover:text-on-dark">
              About Caballus
            </Link>
            <Link to="/privacy" className="text-on-dark-muted hover:text-on-dark">
              Privacy policy
            </Link>
            <Link to="/terms" className="text-on-dark-muted hover:text-on-dark">
              Terms and conditions
            </Link>
            <a href={`mailto:${CONTACT}`} className="text-on-dark hover:underline">
              {CONTACT}
            </a>
          </nav>
        </div>
      </footer>
    </div>
  )
}
