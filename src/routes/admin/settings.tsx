/**
 * The Organisation's Settings, grouped into Features (ADR 0031).
 *
 * A desk Destination under `grants`, because a Setting is a standing policy for
 * everybody at once and the person who may change one is the person who may
 * confer a Role. Every change asks for a reason before it commits, and the
 * audit entry carries it: a gate switched off around one person is what the
 * audit log is for, and it can only show that if the reason was written down.
 *
 * A control a dependency blocks is **disabled and explained** rather than
 * hidden or left to the server to refuse — ADR 0011's rule for controls, kept
 * by ADR 0026 — so _horse records cannot go off while the Board is on_ is read
 * before anybody tries it. The server refuses the same thing on its own.
 */
import { Link, createFileRoute } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'

import {
  Actions,
  Field,
  Fields,
  Loading,
  SaveButton,
  Sheet,
  useSaving,
} from '../../components/forms'
import { Refusal } from '../../components/refusal'
import { Alert, AlertTitle } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Textarea } from '../../components/ui/textarea'
import { client } from '../../shared/api-client'
import type { Answers, contract } from '../../shared/api-contract'
import { refusalText } from '../../shared/refusals'
import { SHELL_REFRESH_EVENT } from '../__root'
import {
  blockedBy,
  FEATURE_LIST,
  FEATURE_NAMES,
  FEATURES,
  featureNames,
  featureOf,
  isInUse,
  SETTING_TEXT,
  type Feature,
  type Setting,
  type Settings,
} from '../../shared/settings'

export const Route = createFileRoute('/admin/settings')({
  component: OrganisationSettings,
})

/** Why a control is disabled, in words, or `null` when nothing blocks it. */
export function blockedSentence(setting: Setting, settings: Settings): string | null {
  const on = !settings[setting]
  const blocked = blockedBy(setting, on, settings)
  if (blocked.neededBy.length > 0) {
    const verb = blocked.neededBy.length === 1 ? 'needs' : 'need'
    return `${capitalise(featureNames(blocked.neededBy))} ${verb} this. Switch that off first.`
  }
  if (blocked.needs.length > 0) {
    return `This needs ${featureNames(blocked.needs)}. Switch that on first.`
  }
  return null
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

type SetupPage = Answers<typeof contract, '/setup'>

function incompleteFeatureSteps(setup: SetupPage | null, feature: Feature): number {
  if (setup === null) return 0
  return setup.stages
    .flatMap((stage) => stage.steps)
    .filter((step) => step.owners.includes(feature) && !step.completed && !step.skipped).length
}

function OrganisationSettings() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [setup, setSetup] = useState<SetupPage | null>(null)
  const [justEnabled, setJustEnabled] = useState<Feature | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [changing, setChanging] = useState<Setting | null>(null)
  const { pending, save } = useSaving()

  const load = useCallback(async () => {
    const [me, setupState] = await Promise.all([
      client.get('/me'),
      client.get('/setup').catch(() => null),
    ])
    setSettings(me.settings)
    setSetup(setupState)
  }, [])

  useEffect(() => {
    void load().catch((error: unknown) => {
      setProblem(refusalText(error))
    })
  }, [load])

  function commit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (changing === null || settings === null) return
    const data = new FormData(event.currentTarget)
    const turningOn = !settings[changing]
    const toggledFeature = featureOf(changing)
    setProblem(null)
    void save(() =>
      client
        .post('/organisation/settings', {
          setting: changing,
          on: turningOn,
          reason: String(data.get('reason') ?? ''),
        })
        .then(async (answered) => {
          setSettings(answered.settings)
          setChanging(null)
          window.dispatchEvent(new CustomEvent(SHELL_REFRESH_EVENT))
          const refreshedSetup = await client.get('/setup').catch(() => null)
          setSetup(refreshedSetup)
          setJustEnabled(
            turningOn && isInUse(toggledFeature, answered.settings) ? toggledFeature : null,
          )
        })
        .catch((error: unknown) => {
          setProblem(refusalText(error))
        }),
    )
  }

  return (
    <main>
      <h1 className="text-foreground">Settings</h1>

      {problem !== null && (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}

      {justEnabled !== null && incompleteFeatureSteps(setup, justEnabled) > 0 && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-accent px-4 py-3 text-sm text-accent-foreground"
        >
          <p className="m-0 font-medium">
            {capitalise(FEATURE_NAMES[justEnabled])} is now on and has setup steps waiting.
          </p>
          <Button asChild size="sm">
            <Link to="/setup" search={{ feature: justEnabled }}>
              Set up {FEATURE_NAMES[justEnabled]}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </div>
      )}

      <p className="mb-5 max-w-[68ch] text-base leading-relaxed text-muted-foreground">
        What this organisation uses. A Feature switched off takes its screens with it and stops
        gating the work it gated; nothing recorded under it is deleted. Switching a gate back on
        flags the people who now fail it and takes nobody off anything. Every change is in the audit
        log with your reason.
      </p>

      {settings === null ? (
        <Loading what="settings" />
      ) : (
        <div className="grid gap-4">
          {FEATURE_LIST.map((feature) => {
            const active = isInUse(feature, settings)
            const incompleteCount = active ? incompleteFeatureSteps(setup, feature) : 0
            return (
              <section
                key={feature}
                aria-labelledby={`feature-${feature}`}
                className="rounded-md border border-border p-4"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 id={`feature-${feature}`} className="m-0 text-foreground">
                    {capitalise(FEATURE_NAMES[feature])}
                  </h2>
                  {active && incompleteCount > 0 && (
                    <Button asChild variant="outline" size="sm">
                      <Link to="/setup" search={{ feature }}>
                        Set up {FEATURE_NAMES[feature]}
                        <ArrowRight aria-hidden="true" />
                      </Link>
                    </Button>
                  )}
                </div>
                <ul className="m-0 grid list-none gap-3 p-0">
                  {FEATURES[feature].settings.map((setting) => {
                    const blocked = blockedSentence(setting, settings)
                    const on = settings[setting]
                    return (
                      <li
                        key={setting}
                        className="flex flex-wrap items-start justify-between gap-3"
                      >
                        <div className="max-w-[60ch]">
                          <div className="flex items-center gap-2 font-medium text-foreground">
                            {SETTING_TEXT[setting].name}
                            <Badge variant={on ? 'green' : 'outline'}>{on ? 'On' : 'Off'}</Badge>
                          </div>
                          <p className="m-0 mt-1 text-sm text-muted-foreground">
                            {SETTING_TEXT[setting].on}
                          </p>
                          {blocked !== null && (
                            <p
                              className="m-0 mt-1 text-sm text-foreground"
                              id={`blocked-${setting}`}
                            >
                              {blocked}
                            </p>
                          )}
                        </div>
                        <Button
                          variant="outline"
                          disabled={blocked !== null}
                          aria-describedby={blocked === null ? undefined : `blocked-${setting}`}
                          onClick={() => {
                            setProblem(null)
                            setChanging(setting)
                          }}
                        >
                          {on ? 'Switch off' : 'Switch on'} {SETTING_TEXT[setting].name}
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
        </div>
      )}

      {changing !== null && settings !== null && (
        <Sheet
          title={`${settings[changing] ? 'Switch off' : 'Switch on'} ${SETTING_TEXT[changing].name}`}
          description="This applies to everybody at once. Say why — the reason goes in the audit log."
          onClose={() => {
            setChanging(null)
          }}
        >
          <form onSubmit={commit}>
            <Fields>
              <Field label="Reason" htmlFor="reason">
                <Textarea id="reason" name="reason" required maxLength={500} autoFocus />
              </Field>
            </Fields>
            <Actions>
              <SaveButton pending={pending} pendingLabel="Saving…">
                {settings[changing] ? 'Switch off' : 'Switch on'}
              </SaveButton>
            </Actions>
          </form>
        </Sheet>
      )}
    </main>
  )
}
