/**
 * The public page at `/`, for a visitor with no session (#75, ADR 0028).
 *
 * Full-bleed Pasture & Limestone editorial design preserving every 10DLC
 * disclosure verbatim (invite-only Volunteer Coordinator flow, exact
 * `SMS_CONSENT` wording, closed two-case SMS list, `STOP` separation, and
 * cross-links to `/privacy` and `/terms`).
 */
import { Link } from '@tanstack/react-router'
import { useState } from 'react'

import { BrandMark, CONTACT, RATES, SMS_CONSENT } from './public'
import { Button } from './ui/button'

type SmsSampleKey = 'short' | 'news' | 'optout'

const SMS_SAMPLES: Record<
  SmsSampleKey,
  {
    readonly messages: readonly { readonly outgoing: boolean; readonly text: string }[]
    readonly meta: string
  }
> = {
  short: {
    messages: [
      {
        outgoing: false,
        text: 'Caballus: Tomorrow PM Feed at 16:00 still needs a Lead and 1 volunteer. Open Caballus to cover. Reply STOP to stop.',
      },
    ],
    meta: 'Sent only to volunteers whose record allows them to cover this shift.',
  },
  news: {
    messages: [
      {
        outgoing: false,
        text: 'Caballus: Water is shut off in the Small Barn until 14:00 today. Fill buckets from the main hydrant by Stall 1. Reply STOP to stop.',
      },
    ],
    meta: 'Sent only when an officer explicitly triggers an urgent notice that will not keep.',
  },
  optout: {
    messages: [
      { outgoing: true, text: 'STOP' },
      {
        outgoing: false,
        text: 'You have been unsubscribed from Caballus Volunteer Alerts and will receive no further alert texts. Your sign-in codes still work.',
      },
    ],
    meta: 'Stopping alerts never locks you out of signing in with a six-digit code.',
  },
}

export function Landing() {
  const [smsSample, setSmsSample] = useState<SmsSampleKey>('short')
  const activeSample = SMS_SAMPLES[smsSample]

  return (
    <div className="min-h-dvh bg-card text-foreground">
      {/* Borderless top header bleeding seamlessly over the morning barn hero */}
      <header className="absolute inset-x-0 top-0 z-30 bg-gradient-to-b from-brand-navy-deep/75 to-transparent text-on-dark">
        <div className="mx-auto flex h-17 max-w-[1180px] items-center justify-between gap-4 px-4 sm:px-6">
          <span className="inline-flex items-center gap-2.5 font-display text-xl font-bold tracking-tight text-on-dark">
            <BrandMark inverted />
            <span>Caballus</span>
          </span>
          <nav className="flex items-center gap-1 sm:gap-2" aria-label="Public navigation">
            <Link
              to="/privacy"
              className="rounded-sm px-2.5 py-2 text-sm font-medium text-on-dark/90 hover:bg-on-dark/15 hover:text-on-dark hover:no-underline"
            >
              Privacy
            </Link>
            <Link
              to="/terms"
              className="rounded-sm px-2.5 py-2 text-sm font-medium text-on-dark/90 hover:bg-on-dark/15 hover:text-on-dark hover:no-underline"
            >
              Terms
            </Link>
          </nav>
        </div>
      </header>

      <main className="m-0 max-w-none p-0">
        {/* Full-bleed photographic hero bleeding to y = 0 */}
        <section
          aria-label="Caballus"
          className="relative flex min-h-[540px] items-end overflow-hidden bg-brand-navy-deep text-on-dark sm:min-h-[680px] lg:min-h-[760px]"
        >
          <img
            src="/images/hero-barn.jpg"
            alt="A dark bay horse looking over a weathered green stall half-door toward misty pasture"
            className="absolute inset-0 size-full object-cover object-[62%_38%]"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-r from-brand-navy-deep/90 via-brand-navy-deep/60 to-transparent"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-brand-navy-deep/85 via-transparent to-brand-navy-deep/35"
          />

          <div className="relative z-10 mx-auto w-full max-w-[1180px] px-4 pb-12 pt-28 sm:px-6 sm:pb-18 sm:pt-36">
            <h1 className="m-0 max-w-[13ch] font-display text-[2.75rem] font-bold leading-[0.96] tracking-[-0.04em] text-on-dark sm:text-[4.25rem] lg:text-[5.5rem]">
              Daily care for every horse in the barn.
            </h1>
            <p className="m-0 mt-5 max-w-[44ch] text-base leading-relaxed text-on-dark-muted">
              Operations for a horse rescue. Built for a volunteer working a shift in a barn, on a
              phone, outdoors, on poor signal.
            </p>
            <div className="mt-8">
              <Button asChild size="lg" className="min-h-13 px-6 text-base font-semibold">
                <Link to="/login">Sign in</Link>
              </Button>
            </div>
          </div>
        </section>

        {/* Asymmetric editorial overview */}
        <section className="bg-background py-14 sm:py-22">
          <div className="mx-auto grid max-w-[1180px] grid-cols-1 items-start gap-10 px-4 sm:px-6 lg:grid-cols-[1.08fr_0.92fr] lg:gap-14">
            <div>
              <h2 className="mt-0">Everything a shift relies on, in one place</h2>
              <p className="max-w-[60ch] text-muted-foreground">
                Caballus holds a rescue&rsquo;s horses and its shift roster in one place: each
                horse&rsquo;s record and feeding, the checklist a shift works through, who was there
                and for how long, and the reports a volunteer raises when something needs an
                officer&rsquo;s attention.
              </p>

              <ul className="m-0 mt-7 list-none divide-y divide-border border-y border-border p-0">
                <li className="py-4.5">
                  <h3 className="m-0 mb-1">Horse care and feeding</h3>
                  <p className="m-0 text-muted-foreground">
                    Each horse&rsquo;s standing alerts, current feed schedule, medications, and
                    history stay beside their stall and pasture.
                  </p>
                </li>
                <li className="py-4.5">
                  <h3 className="m-0 mb-1">Shift checklists that work on poor signal</h3>
                  <p className="m-0 text-muted-foreground">
                    Volunteers tick off feeding, medication, and barn tasks in stall order, even
                    when mobile reception drops inside the aisle.
                  </p>
                </li>
                <li className="py-4.5">
                  <h3 className="m-0 mb-1">Roster, attendance, and officer reports</h3>
                  <p className="m-0 text-muted-foreground">
                    See who was on shift and for how long, pick up open shifts that need cover, and
                    raise reports directly to the right officer.
                  </p>
                </li>
              </ul>
            </div>

            <figure className="m-0">
              <img
                src="/images/barn-aisle.jpg"
                alt="A clean horse rescue barn aisle with dark green stall doors, blue buckets, and morning light from the pasture"
                className="aspect-[3/2] w-full rounded-lg object-cover"
              />
              <figcaption className="mt-3.5 max-w-[52ch] text-sm text-muted-foreground">
                Designed to read clearly in morning glare, with controls sized for work gloves on a
                phone screen.
              </figcaption>
            </figure>
          </div>
        </section>

        {/* Full-bleed Deep Hunter Pine consent stage */}
        <section className="bg-brand-navy py-14 text-on-dark sm:py-22">
          <div className="mx-auto grid max-w-[1180px] grid-cols-1 items-start gap-10 px-4 sm:px-6 lg:grid-cols-[0.95fr_1.05fr] lg:gap-14">
            <div>
              <h2 className="mt-0 text-on-dark">You cannot sign yourself up</h2>
              <p className="max-w-[58ch] text-on-dark-muted">
                There is no public sign-up, and there never has been. A{' '}
                <strong className="text-on-dark">Volunteer Coordinator</strong> at the rescue
                creates your record from your name, your email address and, if you give one, your
                mobile number, and that is the moment you are asked whether Caballus may text you.
                Your answer is recorded against your record with the date you gave it.
              </p>
              <p className="max-w-[58ch] text-on-dark-muted">
                Nothing is agreed on your behalf: the box beside those words starts empty, a
                coordinator ticks it only if you say yes, and a no is recorded as readily as a yes.
                What we do with your number is the{' '}
                <Link to="/privacy" className="text-brand-purple-300 hover:text-on-dark">
                  privacy policy
                </Link>
                , and the rest of it is the{' '}
                <Link to="/terms" className="text-brand-purple-300 hover:text-on-dark">
                  terms
                </Link>
                .
              </p>
              <p className="m-0 max-w-[58ch] text-on-dark-muted">
                You then sign in with a six-digit code sent to you. Nobody without a record can get
                in.
              </p>
            </div>

            <div className="rounded-lg border-l-3 border-brand-purple-300 bg-brand-navy-mid p-6 sm:p-8">
              <p className="m-0 mb-3 text-sm text-on-dark-muted">
                These are the words you are read, and you answer yes or no to them:
              </p>
              <blockquote className="m-0 text-base leading-relaxed text-on-dark">
                {SMS_CONSENT}
              </blockquote>
            </div>
          </div>
        </section>

        {/* Interactive SMS alert preview & closed two-case rule */}
        <section className="bg-background py-14 sm:py-22">
          <div className="mx-auto grid max-w-[1180px] grid-cols-1 items-start gap-10 px-4 sm:px-6 lg:grid-cols-[1fr_0.95fr] lg:gap-14">
            <div>
              <h2 className="mt-0">What we send by text</h2>
              <p className="m-0">Two things, and nothing else, ever:</p>
              <ul className="m-0 mt-5 list-none divide-y divide-border border-y border-border p-0">
                <li className="py-3.5">
                  A <strong>shift you could work is short of people</strong>, so that somebody who
                  is free can pick it up.
                </li>
                <li className="py-3.5">
                  <strong>Rescue news that will not keep</strong> until you next open the app.
                </li>
              </ul>
              <p className="m-0 mt-5 text-sm text-muted-foreground">
                Everything else the app has to say — the daily staffing summary, reports raised on a
                shift, and your sign-in code — goes by email. A real emergency is a phone call, and
                this is not one.
              </p>
              <p className="m-0 mt-3 text-sm text-muted-foreground">
                Message frequency varies and is low; there is a hard limit on how many the app will
                send in a day. {RATES}
              </p>
            </div>

            <div>
              <div
                role="tablist"
                aria-label="Sample text messages"
                className="grid w-full grid-cols-3 rounded-md border border-border bg-secondary p-1"
              >
                {(
                  [
                    ['short', 'Short shift'],
                    ['news', 'Rescue news'],
                    ['optout', 'Opting out'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={smsSample === key}
                    onClick={() => {
                      setSmsSample(key)
                    }}
                    className={
                      smsSample === key
                        ? 'min-h-10 rounded-sm bg-background px-3 text-sm font-semibold text-foreground shadow-xs transition-colors'
                        : 'min-h-10 rounded-sm px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground'
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div
                aria-live="polite"
                className="mt-4 rounded-lg border border-border bg-card p-5 sm:p-6"
              >
                <div className="flex items-baseline justify-between border-b border-border pb-3 text-sm">
                  <strong className="font-semibold text-foreground">
                    Caballus Volunteer Alerts
                  </strong>
                  <span className="text-muted-foreground">SMS</span>
                </div>
                <div className="mt-4 flex flex-col gap-3">
                  {activeSample.messages.map((message, index) => (
                    <div
                      key={index}
                      className={
                        message.outgoing
                          ? 'self-end rounded-xl rounded-br-xs bg-brand-navy px-4 py-3 text-base text-on-dark'
                          : 'max-w-[92%] rounded-xl rounded-bl-xs border border-border bg-background px-4 py-3 text-base text-foreground'
                      }
                    >
                      {message.text}
                    </div>
                  ))}
                </div>
                <p className="m-0 mt-4 border-t border-border pt-3.5 text-sm text-muted-foreground">
                  {activeSample.meta}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* How to stop & Getting in touch */}
        <section className="py-14 sm:py-20">
          <div className="mx-auto grid max-w-[1180px] grid-cols-1 gap-10 px-4 sm:px-6 lg:grid-cols-2 lg:gap-14">
            <div>
              <h2 className="mt-0">How to stop</h2>
              <p className="m-0">
                Reply <strong>STOP</strong> to any text from us and the texts stop. Signing in still
                works: your sign-in code is not part of this, so stopping the texts never locks you
                out of the app.
              </p>
              <p className="m-0 mt-3 text-muted-foreground">
                A Volunteer Coordinator can also take your number off your record, and you can
                change or remove it yourself once you are signed in.
              </p>
            </div>

            <div>
              <h2 className="mt-0">Getting in touch</h2>
              <p className="m-0">
                Write to <a href={`mailto:${CONTACT}`}>{CONTACT}</a> about the messages, about your
                record, or about anything else here.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-brand-navy-deep py-10 text-on-dark-muted">
        <div className="mx-auto flex max-w-[1180px] flex-wrap items-center justify-between gap-4 px-4 text-sm sm:px-6">
          <span className="font-display font-semibold text-on-dark">Caballus</span>
          <nav
            className="flex flex-wrap items-center gap-5"
            aria-label="The rest of the public pages"
          >
            <Link to="/privacy" className="text-on-dark-muted hover:text-on-dark">
              Privacy policy
            </Link>
            <Link to="/terms" className="text-on-dark-muted hover:text-on-dark">
              Terms and conditions
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}
