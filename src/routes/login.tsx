/**
 * Signing in, on a phone, outdoors, with gloves on.
 *
 * Two steps and one field each: the email address or mobile number your
 * Volunteer Coordinator placed on your record, then the six-digit code sent
 * there (ADR 0008, ADR 0009, ADR 0029).
 */
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'

import { BrandMark } from '../components/public'
import { Alert, AlertTitle } from '../components/ui/alert'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { requestSignInCode, submitSignInCode } from '../server/auth/login'
import { looksLikeMobile } from '../shared/mobile'

export const Route = createFileRoute('/login')({
  component: Login,
})

type Step =
  | { readonly name: 'address' }
  | { readonly name: 'code'; readonly identifier: string; readonly byText: boolean }

const REFUSALS: Record<string, string> = {
  'unrecognised-email':
    'We do not have that address. Check it for a typo, or ask a coordinator to add you.',
  'unrecognised-mobile':
    'We do not have that number. Check it for a typo, or ask a coordinator to add it.',
  'volunteer-removed': 'That belongs to somebody who has left the rescue.',
  'account-revoked': 'That account has been switched off. A coordinator can turn it back on.',
  'wrong-code': 'That code is wrong or has expired. Ask for a new one.',
  'email-not-sent': 'We could not send the email. Nothing has arrived. Please tell the operator.',
  'sms-not-sent':
    'We could not send the text. Nothing has arrived. Try your email address, or tell the operator.',
  'too-many-codes': 'That is a lot of codes. Wait an hour, or check the ones already sent to you.',
}

const UNREACHABLE = 'We could not reach the app. Check your signal and try again.'

function refusalText(because: string): string {
  return REFUSALS[because] ?? 'That did not work. Please try again.'
}

const LABEL = 'mb-2 block text-sm font-semibold text-foreground'

function Login() {
  const router = useRouter()
  const [step, setStep] = useState<Step>({ name: 'address' })
  const [problem, setProblem] = useState<string | null>(null)
  const [working, setWorking] = useState(false)

  async function askForCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const identifier = new FormData(event.currentTarget).get('identifier')
    if (typeof identifier !== 'string') return

    setWorking(true)
    setProblem(null)
    try {
      const asked = await requestSignInCode({ data: { identifier } })
      if (asked.sent) {
        setStep({ name: 'code', identifier, byText: looksLikeMobile(identifier) })
      } else {
        setProblem(refusalText(asked.because))
      }
    } catch {
      setProblem(UNREACHABLE)
    } finally {
      setWorking(false)
    }
  }

  async function sendCode(event: FormEvent<HTMLFormElement>, identifier: string) {
    event.preventDefault()
    const code = new FormData(event.currentTarget).get('code')
    if (typeof code !== 'string') return

    setWorking(true)
    setProblem(null)
    try {
      const answered = await submitSignInCode({ data: { identifier, code } })
      const body = (await answered.json()) as { signedIn: boolean; because?: string }
      if (body.signedIn) {
        await router.invalidate()
        window.location.assign('/')
      } else {
        setProblem(refusalText(body.because ?? ''))
      }
    } catch {
      setProblem(UNREACHABLE)
    } finally {
      setWorking(false)
    }
  }

  return (
    <main className="m-0 grid min-h-dvh max-w-none grid-cols-1 bg-background p-0 lg:grid-cols-[1.05fr_0.95fr]">
      {/* Barn aisle photography column */}
      <div className="relative min-h-56 overflow-hidden bg-brand-navy-deep lg:min-h-dvh">
        <img
          src="/images/barn-aisle.jpg"
          alt="Early morning light inside the barn aisle"
          className="absolute inset-0 size-full object-cover"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-brand-navy-deep/80 via-brand-navy-deep/20 to-brand-navy-deep/30"
        />
        <div className="relative z-10 flex h-full flex-col justify-between p-6 sm:p-9">
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 font-display text-xl font-bold tracking-tight text-on-dark hover:no-underline"
          >
            <BrandMark inverted />
            <span>Caballus</span>
          </Link>
          <div className="hidden max-w-[44ch] lg:block">
            <h2 className="m-0 mb-2 text-on-dark">Built for the barn aisle</h2>
            <p className="m-0 text-sm text-on-dark-muted">
              Sign in with the email address or mobile number your Volunteer Coordinator placed on
              your record. No password to remember.
            </p>
          </div>
        </div>
      </div>

      {/* Focused sign-in pane */}
      <div className="flex flex-col justify-center px-5 py-10 sm:px-10 lg:px-14">
        <div className="mx-auto w-full max-w-[420px]">
          <h1 className="m-0 mb-2 text-3xl sm:text-4xl">Caballus</h1>
          <p className="m-0 mb-6 text-base text-muted-foreground">
            {step.name === 'address'
              ? 'Enter your email address or mobile number to receive a six-digit sign-in code.'
              : `We ${step.byText ? 'texted' : 'sent'} a six-digit code to ${step.identifier}. It works for a few minutes.`}
          </p>

          {step.name === 'address' ? (
            <form onSubmit={askForCode}>
              <label htmlFor="identifier" className={LABEL}>
                Your email address or mobile number
              </label>
              <Input
                id="identifier"
                name="identifier"
                type="text"
                autoComplete="username"
                autoFocus
                required
                className="h-13 px-4 text-base"
              />
              <Button type="submit" size="lg" className="mt-4 w-full" disabled={working}>
                {working ? 'Sending…' : 'Send me a code'}
              </Button>
            </form>
          ) : (
            <form onSubmit={(event) => void sendCode(event, step.identifier)}>
              <label htmlFor="code" className={LABEL}>
                The code
              </label>
              <Input
                id="code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                autoFocus
                required
                className="h-13 px-4 text-center text-2xl font-semibold tracking-[0.22em]"
              />
              <Button type="submit" size="lg" className="mt-4 w-full" disabled={working}>
                {working ? 'Checking…' : 'Sign in'}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="mt-2.5 w-full"
                onClick={() => {
                  setProblem(null)
                  setStep({ name: 'address' })
                }}
              >
                Use something else
              </Button>
            </form>
          )}

          {problem !== null && (
            <Alert variant="destructive" className="mt-5">
              <AlertTitle>{problem}</AlertTitle>
            </Alert>
          )}
        </div>
      </div>
    </main>
  )
}
