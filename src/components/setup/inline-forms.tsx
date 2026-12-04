/**
 * Compact inline forms for Organisation Setup (`/setup`, ADR 0034).
 *
 * Every form here submits through the exact same typed `client.post` endpoints
 * as `/admin/*` — zero duplicate business logic, validation, or write paths.
 * Starter Shift Type suggestions are explicit one-tap buttons that submit real,
 * user-confirmed records; nothing is pre-seeded automatically.
 */
import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'

import {
  Actions,
  Choice,
  Field,
  Fields,
  SaveButton,
  Saved,
  Sheet,
  WideField,
  useSaving,
} from '../forms'
import { SMS_CONSENT } from '../public'
import { Refusal } from '../refusal'
import { Alert, AlertTitle } from '../ui/alert'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'
import { SHELL_REFRESH_EVENT } from '../../routes/__root'
import { client } from '../../shared/api-client'
import type { Answers, contract } from '../../shared/api-contract'
import {
  TASK_PERIODS,
  TASK_PRIORITIES,
  TASK_SUBJECT_KINDS,
  type TaskSubjectKind,
} from '../../shared/materialization'
import { refusalText } from '../../shared/refusals'
import {
  blockedBy,
  FEATURE_LIST,
  FEATURE_NAMES,
  FEATURES,
  featureNames,
  SETTING_TEXT,
  type Setting,
  type Settings,
} from '../../shared/settings'
import type { ShiftTypeName } from '../../shared/shifts'
import type { StarterShiftTypeSuggestion } from '../../shared/setup'
import {
  DEFAULT_PREFIX,
  LETTERED_KINDS,
  MOST_SPACES_AT_ONCE,
  NAME_SERIES_STYLES,
  SPACE_KINDS,
  seriesNames,
  type NameSeriesStyle,
  type SpaceKind,
} from '../../shared/spaces'

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function blockedSettingSentence(setting: Setting, settings: Settings): string | null {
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

/**
 * Stage 1 inline step: review Organisation name, timezone, and active Features,
 * switching any Setting directly through `/organisation/settings` with an
 * audited reason (ADR 0031, ADR 0034).
 */
export function OrganisationDetailsInlineForm({
  organisation,
  timeZone,
  settings,
  onMutated,
}: {
  organisation: string
  timeZone: string
  settings: Settings
  onMutated: () => Promise<void>
}) {
  const [changing, setChanging] = useState<Setting | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const { pending, saved, save } = useSaving()

  function commit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (changing === null) return
    const data = new FormData(event.currentTarget)
    setProblem(null)
    void save(async () => {
      try {
        await client.post('/organisation/settings', {
          setting: changing,
          on: !settings[changing],
          reason: String(data.get('reason') ?? ''),
        })
        setChanging(null)
        window.dispatchEvent(new CustomEvent(SHELL_REFRESH_EVENT))
        await onMutated()
      } catch (error: unknown) {
        setProblem(refusalText(error))
        throw error
      }
    }).catch(() => undefined)
  }

  return (
    <div className="space-y-4">
      <dl className="m-0 grid grid-cols-1 gap-3 rounded-md border border-border bg-secondary/40 p-3 sm:grid-cols-2">
        <div>
          <dt className="font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Organisation
          </dt>
          <dd className="m-0 mt-0.5 text-sm font-medium text-foreground">{organisation}</dd>
        </div>
        <div>
          <dt className="font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Timezone
          </dt>
          <dd className="m-0 mt-0.5 font-mono text-sm text-foreground">{timeZone}</dd>
        </div>
      </dl>

      {problem !== null && (
        <Alert variant="destructive">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}

      <div className="grid gap-2">
        {FEATURE_LIST.map((feature) => (
          <div key={feature} className="rounded-md border border-border bg-background p-3">
            <p className="m-0 mb-2 text-sm font-semibold text-foreground">
              {capitalise(FEATURE_NAMES[feature])}
            </p>
            <ul className="m-0 grid list-none gap-2 p-0">
              {FEATURES[feature].settings.map((setting) => {
                const blocked = blockedSettingSentence(setting, settings)
                const on = settings[setting]
                return (
                  <li key={setting} className="flex flex-wrap items-start justify-between gap-2">
                    <div className="max-w-[54ch]">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                        {SETTING_TEXT[setting].name}
                        <Badge variant={on ? 'green' : 'outline'}>{on ? 'On' : 'Off'}</Badge>
                      </div>
                      <p className="m-0 mt-0.5 text-xs text-muted-foreground">
                        {SETTING_TEXT[setting].on}
                      </p>
                      {blocked !== null && (
                        <p
                          className="m-0 mt-0.5 text-xs text-foreground"
                          id={`setup-blocked-${setting}`}
                        >
                          {blocked}
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={blocked !== null}
                      aria-describedby={blocked === null ? undefined : `setup-blocked-${setting}`}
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
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Saved saved={saved} />
        <Link to="/admin/settings" search={{ from: 'setup' }} className="text-sm">
          Open full Settings screen
        </Link>
      </div>

      {changing !== null && (
        <Sheet
          title={`${settings[changing] ? 'Switch off' : 'Switch on'} ${SETTING_TEXT[changing].name}`}
          description="This applies to everybody at once. Say why — the reason goes in the audit log."
          onClose={() => {
            setChanging(null)
          }}
        >
          <form onSubmit={commit}>
            <Fields>
              <WideField label="Reason" htmlFor="setup-setting-reason">
                <Textarea
                  id="setup-setting-reason"
                  name="reason"
                  required
                  maxLength={500}
                  autoFocus
                />
              </WideField>
            </Fields>
            <Actions>
              <SaveButton pending={pending} pendingLabel="Saving…">
                {settings[changing] ? 'Switch off' : 'Switch on'}
              </SaveButton>
            </Actions>
          </form>
        </Sheet>
      )}
    </div>
  )
}

/**
 * Stage 2 inline step: name Shift Types via `/shift-types`.
 * When none exist yet, offers explicit one-tap starter suggestion chips that
 * submit real, user-confirmed Shift Types — never pre-seeded dummy records.
 */
export function ShiftTypesInlineForm({
  starterSuggestions,
  onMutated,
}: {
  starterSuggestions: readonly StarterShiftTypeSuggestion[]
  onMutated: () => Promise<void>
}) {
  const [types, setTypes] = useState<readonly ShiftTypeName[] | null>(null)
  const [name, setName] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const { pending, saved, save } = useSaving()

  const load = useCallback(async () => {
    const answered = await client.get('/shift-types')
    setTypes(answered.shiftTypes)
  }, [])

  useEffect(() => {
    void load().catch((error: unknown) => {
      setProblem(refusalText(error))
    })
  }, [load])

  const liveTypes = useMemo(() => (types ?? []).filter((each) => !each.retired), [types])

  const createShiftType = useCallback(
    async (shiftTypeName: string) => {
      setProblem(null)
      await save(async () => {
        try {
          await client.post('/shift-types', { name: shiftTypeName })
          await load()
          await onMutated()
        } catch (error: unknown) {
          setProblem(refusalText(error))
          throw error
        }
      }).catch(() => undefined)
    },
    [load, onMutated, save],
  )

  return (
    <div className="space-y-4">
      {problem !== null && (
        <Alert variant="destructive">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}

      {liveTypes.length > 0 && (
        <div>
          <p className="m-0 mb-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            In use
          </p>
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {liveTypes.map((each) => (
              <li
                key={each.id}
                className="rounded-md border border-border bg-secondary/40 px-3 py-1 text-sm font-medium text-foreground"
              >
                {each.name}
              </li>
            ))}
          </ul>
        </div>
      )}

      {liveTypes.length === 0 && starterSuggestions.length > 0 && (
        <div className="rounded-md border border-border bg-secondary/40 p-3">
          <p className="m-0 mb-2 text-sm font-medium text-foreground">
            Starter suggestions — tap any to add it now
          </p>
          <div className="grid gap-2 sm:grid-cols-3">
            {starterSuggestions.map((suggestion) => (
              <div
                key={suggestion.name}
                className="flex flex-col justify-between gap-2 rounded-md border border-border bg-background p-2.5"
              >
                <div>
                  <p className="m-0 text-sm font-medium text-foreground">{suggestion.name}</p>
                  <p className="m-0 mt-0.5 text-xs text-muted-foreground">
                    {suggestion.description}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    void createShiftType(suggestion.name)
                  }}
                >
                  Add &ldquo;{suggestion.name}&rdquo;
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      <form
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          const trimmed = name.trim()
          if (trimmed === '') return
          void createShiftType(trimmed).then(() => {
            setName('')
          })
        }}
      >
        <Fields>
          <WideField
            label="Shift type name"
            htmlFor="setup-shift-type-name"
            hint="What this organisation calls a Shift — for example, Morning Chores, Feed AM, or Evening Feed."
          >
            <Input
              id="setup-shift-type-name"
              name="name"
              value={name}
              onChange={(event) => {
                setName(event.target.value)
              }}
              required
              maxLength={60}
              placeholder="Morning Chores"
              aria-describedby="setup-shift-type-name-hint"
            />
          </WideField>
        </Fields>
        <Actions>
          <SaveButton pending={pending} pendingLabel="Adding…">
            Add Shift type
          </SaveButton>
          <Saved saved={saved} what="Added" />
          <Link to="/admin/shift-types" search={{ from: 'setup' }} className="ml-auto text-sm">
            Manage all Shift types
          </Link>
        </Actions>
      </form>
    </div>
  )
}

const SPACE_KIND_LABEL: Record<SpaceKind, string> = {
  stall: 'Stall',
  pasture: 'Pasture',
  paddock: 'Paddock',
  barn: 'Barn',
}

const SPACE_KIND_OPTIONS = SPACE_KINDS.map((kind) => ({
  value: kind,
  label: SPACE_KIND_LABEL[kind],
}))

/**
 * Stage 2 inline step: add one Space (`/spaces`) or a numbered/lettered run
 * (`/spaces/batch`) directly inside `/setup`.
 */
export function SpacesInlineForm({ onMutated }: { onMutated: () => Promise<void> }) {
  const [mode, setMode] = useState<'one' | 'several'>('one')
  const [kind, setKind] = useState<SpaceKind>('stall')
  const [singleName, setSingleName] = useState('')
  const [style, setStyle] = useState<NameSeriesStyle>('numbers')
  const [prefix, setPrefix] = useState(DEFAULT_PREFIX.stall)
  const [from, setFrom] = useState('1')
  const [count, setCount] = useState('6')
  const [problem, setProblem] = useState<string | null>(null)
  const { pending, saved, save } = useSaving()

  const previewNames = useMemo(
    () =>
      seriesNames({
        prefix,
        style,
        from: Number(from) || 1,
        count: Number(count) || 0,
      }),
    [prefix, style, from, count],
  )

  return (
    <div className="space-y-3">
      {problem !== null && (
        <Alert variant="destructive">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}

      <Choice
        legend="How many"
        name="setup-spaces-mode"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'one', label: 'Add one Space' },
          { value: 'several', label: 'Add several at once' },
        ]}
      />

      {mode === 'one' ? (
        <form
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault()
            setProblem(null)
            void save(async () => {
              try {
                await client.post('/spaces', { kind, name: singleName })
                setSingleName('')
                await onMutated()
              } catch (error: unknown) {
                setProblem(refusalText(error))
                throw error
              }
            }).catch(() => undefined)
          }}
        >
          <Fields>
            <Field
              label="Space name"
              htmlFor="setup-space-name"
              hint="What the barn calls it — e.g. Stall 1, Pasture A, Main Barn."
            >
              <Input
                id="setup-space-name"
                name="name"
                value={singleName}
                onChange={(event) => {
                  setSingleName(event.target.value)
                }}
                required
                maxLength={200}
                placeholder="Stall 1"
                aria-describedby="setup-space-name-hint"
              />
            </Field>
            <div className="min-w-0">
              <Choice
                legend="Kind"
                name="setup-space-kind"
                value={kind}
                onChange={setKind}
                options={SPACE_KIND_OPTIONS}
              />
            </div>
          </Fields>
          <Actions>
            <SaveButton pending={pending} pendingLabel="Adding…">
              Add Space
            </SaveButton>
            <Saved saved={saved} what="Added" />
            <Link to="/admin/spaces" search={{ from: 'setup' }} className="ml-auto text-sm">
              Manage all Spaces
            </Link>
          </Actions>
        </form>
      ) : (
        <form
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault()
            if (previewNames.length === 0) return
            setProblem(null)
            void save(async () => {
              try {
                await client.post('/spaces/batch', { kind, names: [...previewNames] })
                await onMutated()
              } catch (error: unknown) {
                setProblem(refusalText(error))
                throw error
              }
            }).catch(() => undefined)
          }}
        >
          <Fields>
            <div className="sm:col-span-2">
              <Choice
                legend="Kind"
                name="setup-batch-space-kind"
                value={kind}
                onChange={(next) => {
                  setKind(next)
                  setPrefix(DEFAULT_PREFIX[next])
                  setStyle(LETTERED_KINDS.includes(next) ? 'letters' : 'numbers')
                }}
                options={SPACE_KIND_OPTIONS}
              />
            </div>
            <Field label="How many" htmlFor="setup-spaces-count">
              <Input
                id="setup-spaces-count"
                type="number"
                inputMode="numeric"
                min={1}
                max={MOST_SPACES_AT_ONCE}
                value={count}
                onChange={(event) => {
                  setCount(event.target.value)
                }}
              />
            </Field>
            <Field label="Prefix" htmlFor="setup-spaces-prefix">
              <Input
                id="setup-spaces-prefix"
                value={prefix}
                maxLength={180}
                onChange={(event) => {
                  setPrefix(event.target.value)
                }}
              />
            </Field>
            <div className="min-w-0">
              <Choice
                legend="Numbered"
                name="setup-spaces-style"
                value={style}
                onChange={setStyle}
                options={NAME_SERIES_STYLES.map((each) => ({
                  value: each,
                  label: each === 'numbers' ? '1, 2, 3' : 'A, B, C',
                }))}
              />
            </div>
            <Field label="Starting at" htmlFor="setup-spaces-from">
              <Input
                id="setup-spaces-from"
                type="number"
                inputMode="numeric"
                min={1}
                value={from}
                onChange={(event) => {
                  setFrom(event.target.value)
                }}
              />
            </Field>
          </Fields>
          {previewNames.length > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              Preview: {previewNames.slice(0, 8).join(', ')}
              {previewNames.length > 8 ? ` … (${String(previewNames.length)} total)` : ''}
            </p>
          )}
          <Actions>
            <SaveButton pending={pending} pendingLabel="Adding…">
              {previewNames.length === 1
                ? 'Add 1 Space'
                : `Add ${String(previewNames.length)} Spaces`}
            </SaveButton>
            <Saved saved={saved} what="Added" />
            <Link to="/admin/spaces" search={{ from: 'setup' }} className="ml-auto text-sm">
              Manage all Spaces
            </Link>
          </Actions>
        </form>
      )}
    </div>
  )
}

const SUBJECT_KIND_LABEL: Record<TaskSubjectKind, string> = {
  horse: 'A horse',
  space: 'A Space',
  rescue: 'The whole organisation',
}

const PRIORITY_LABEL: Record<'essential' | 'discretionary', string> = {
  essential: 'Essential',
  discretionary: 'Discretionary',
}

const PERIOD_LABEL: Record<'shift' | 'day', string> = {
  shift: 'Per Shift',
  day: 'Per day',
}

/**
 * Stage 2 inline step: add a Task to the catalogue via `/tasks`, respecting
 * active `allowedTaskSubjects` and `medication_authority` Setting.
 */
export function TasksInlineForm({
  allowedTaskSubjects,
  settings,
  onMutated,
}: {
  allowedTaskSubjects: readonly TaskSubjectKind[]
  settings: Settings
  onMutated: () => Promise<void>
}) {
  const defaultSubject: TaskSubjectKind = allowedTaskSubjects.includes('rescue')
    ? 'rescue'
    : (allowedTaskSubjects[0] ?? 'rescue')
  const [instructionText, setInstructionText] = useState('')
  const [subjectKind, setSubjectKind] = useState<TaskSubjectKind>(defaultSubject)
  const [priority, setPriority] = useState<'essential' | 'discretionary'>('essential')
  const [period, setPeriod] = useState<'shift' | 'day'>('shift')
  const [requiresMedicationAuthority, setRequiresMedicationAuthority] = useState(false)
  const [closing, setClosing] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const { pending, saved, save } = useSaving()

  const effectiveSubject = allowedTaskSubjects.includes(subjectKind) ? subjectKind : defaultSubject

  return (
    <form
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        setProblem(null)
        void save(async () => {
          try {
            await client.post('/tasks', {
              subjectKind: effectiveSubject,
              priority,
              period,
              requiresMedicationAuthority: settings.medication_authority
                ? requiresMedicationAuthority
                : false,
              closing,
              instructionText,
            })
            setInstructionText('')
            setRequiresMedicationAuthority(false)
            setClosing(false)
            await onMutated()
          } catch (error: unknown) {
            setProblem(refusalText(error))
            throw error
          }
        }).catch(() => undefined)
      }}
    >
      {problem !== null && (
        <Alert variant="destructive" className="mb-3">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}
      <Fields>
        <WideField label="Instruction" htmlFor="setup-task-instruction">
          <Input
            id="setup-task-instruction"
            name="instructionText"
            value={instructionText}
            onChange={(event) => {
              setInstructionText(event.target.value)
            }}
            required
            maxLength={2000}
            placeholder="Check water troughs and fill as needed."
          />
        </WideField>
        <div className="sm:col-span-2">
          <Choice
            legend="Applies to"
            name="setup-task-subject"
            value={effectiveSubject}
            onChange={setSubjectKind}
            options={TASK_SUBJECT_KINDS.filter((kind) => allowedTaskSubjects.includes(kind)).map(
              (kind) => ({
                value: kind,
                label: SUBJECT_KIND_LABEL[kind],
              }),
            )}
          />
        </div>
        <div className="min-w-0">
          <Choice
            legend="Priority"
            name="setup-task-priority"
            value={priority}
            onChange={setPriority}
            options={TASK_PRIORITIES.map((value) => ({
              value,
              label: PRIORITY_LABEL[value],
            }))}
          />
        </div>
        <div className="min-w-0">
          <Choice
            legend="Period"
            name="setup-task-period"
            value={period}
            onChange={setPeriod}
            options={TASK_PERIODS.map((value) => ({
              value,
              label: PERIOD_LABEL[value],
            }))}
          />
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1 sm:col-span-2">
          {settings.medication_authority && (
            <label className="mt-3 flex min-h-11 items-center gap-2 text-sm font-medium text-foreground">
              <Checkbox
                checked={requiresMedicationAuthority}
                onCheckedChange={(checked) => {
                  setRequiresMedicationAuthority(checked === true)
                }}
              />
              Needs Medication Authority
            </label>
          )}
          <label className="mt-3 flex min-h-11 items-center gap-2 text-sm font-medium text-foreground">
            <Checkbox
              checked={closing}
              onCheckedChange={(checked) => {
                setClosing(checked === true)
              }}
            />
            Closing checklist
          </label>
        </div>
      </Fields>
      <Actions>
        <SaveButton pending={pending} pendingLabel="Adding…">
          Add Task
        </SaveButton>
        <Saved saved={saved} what="Added" />
        <Link to="/admin/tasks" search={{ from: 'setup' }} className="ml-auto text-sm">
          Open Tasks &amp; Assignments
        </Link>
      </Actions>
    </form>
  )
}

type ContactsPage = Answers<typeof contract, '/contacts'>

/**
 * Stage 2 inline step: add a Contact (optionally pinning as the Boss via
 * `/contacts/pin`) and add Standing Rules via `/standing-rules`.
 */
export function ContactsAndRulesInlineForm({ onMutated }: { onMutated: () => Promise<void> }) {
  const [contactsPage, setContactsPage] = useState<ContactsPage | null>(null)
  const [contactName, setContactName] = useState('')
  const [contactNumber, setContactNumber] = useState('')
  const [contactHours, setContactHours] = useState('')
  const [contactPurpose, setContactPurpose] = useState('')
  const [pinAsBoss, setPinAsBoss] = useState(false)
  const [ruleText, setRuleText] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const contactSaving = useSaving()
  const ruleSaving = useSaving()

  const load = useCallback(async () => {
    setContactsPage(await client.get('/contacts'))
  }, [])

  useEffect(() => {
    void load().catch(() => undefined)
  }, [load])

  return (
    <div className="space-y-5">
      {problem !== null && (
        <Alert variant="destructive">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}

      {contactsPage !== null && contactsPage.contacts.length > 0 && (
        <div>
          <p className="m-0 mb-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Posted contacts
          </p>
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {contactsPage.contacts.map((contact) => (
              <li
                key={contact.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary/40 px-3 py-2 text-sm"
              >
                <span>
                  <strong className="font-medium text-foreground">{contact.name}</strong> —{' '}
                  {contact.number} ({contact.purpose})
                  {contact.pinned && (
                    <Badge variant="blue" className="ml-2">
                      The Boss
                    </Badge>
                  )}
                </span>
                {!contact.pinned && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={contactSaving.pending}
                    onClick={() => {
                      setProblem(null)
                      void contactSaving
                        .save(async () => {
                          try {
                            await client.post('/contacts/pin', {
                              contactId: contact.id,
                              pinned: true,
                            })
                            await load()
                            await onMutated()
                          } catch (error: unknown) {
                            setProblem(refusalText(error))
                            throw error
                          }
                        })
                        .catch(() => undefined)
                    }}
                  >
                    Pin as the Boss
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <form
        className="rounded-md border border-border bg-background p-3"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          setProblem(null)
          void contactSaving
            .save(async () => {
              try {
                const created = await client.post('/contacts', {
                  name: contactName,
                  number: contactNumber,
                  hours: contactHours.trim() || null,
                  purpose: contactPurpose,
                })
                if (pinAsBoss) {
                  await client.post('/contacts/pin', {
                    contactId: created.contactId,
                    pinned: true,
                  })
                }
                setContactName('')
                setContactNumber('')
                setContactHours('')
                setContactPurpose('')
                setPinAsBoss(false)
                await load()
                await onMutated()
              } catch (error: unknown) {
                setProblem(refusalText(error))
                throw error
              }
            })
            .catch(() => undefined)
        }}
      >
        <p className="m-0 mb-2 text-sm font-semibold text-foreground">Add a posted contact</p>
        <Fields>
          <Field label="Name" htmlFor="setup-contact-name">
            <Input
              id="setup-contact-name"
              name="name"
              value={contactName}
              onChange={(event) => {
                setContactName(event.target.value)
              }}
              required
              maxLength={200}
              placeholder="Equine Clinic"
            />
          </Field>
          <Field label="Number" htmlFor="setup-contact-number">
            <Input
              id="setup-contact-number"
              name="number"
              type="tel"
              inputMode="tel"
              value={contactNumber}
              onChange={(event) => {
                setContactNumber(event.target.value)
              }}
              required
              maxLength={50}
              placeholder="555-0100"
            />
          </Field>
          <Field label="Hours" htmlFor="setup-contact-hours" optional>
            <Input
              id="setup-contact-hours"
              name="hours"
              value={contactHours}
              onChange={(event) => {
                setContactHours(event.target.value)
              }}
              maxLength={200}
              placeholder="24/7 emergency line"
            />
          </Field>
          <Field label="What it is for" htmlFor="setup-contact-purpose">
            <Input
              id="setup-contact-purpose"
              name="purpose"
              value={contactPurpose}
              onChange={(event) => {
                setContactPurpose(event.target.value)
              }}
              required
              maxLength={500}
              placeholder="Veterinary emergencies"
            />
          </Field>
          <div className="sm:col-span-2">
            <label className="mt-2 flex min-h-11 items-center gap-2 text-sm font-medium text-foreground">
              <Checkbox
                checked={pinAsBoss}
                onCheckedChange={(checked) => {
                  setPinAsBoss(checked === true)
                }}
              />
              Pin as the Boss (shown at the top of every Shift with Call &amp; Text)
            </label>
          </div>
        </Fields>
        <Actions>
          <SaveButton pending={contactSaving.pending} pendingLabel="Adding…">
            Add contact
          </SaveButton>
          <Saved saved={contactSaving.saved} what="Added" />
        </Actions>
      </form>

      <form
        className="rounded-md border border-border bg-background p-3"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          setProblem(null)
          void ruleSaving
            .save(async () => {
              try {
                await client.post('/standing-rules', { text: ruleText })
                setRuleText('')
                await load()
                await onMutated()
              } catch (error: unknown) {
                setProblem(refusalText(error))
                throw error
              }
            })
            .catch(() => undefined)
        }}
      >
        <p className="m-0 mb-2 text-sm font-semibold text-foreground">Add a standing rule</p>
        <Fields>
          <WideField label="Standing rule" htmlFor="setup-standing-rule">
            <Input
              id="setup-standing-rule"
              name="text"
              value={ruleText}
              onChange={(event) => {
                setRuleText(event.target.value)
              }}
              required
              maxLength={500}
              placeholder="Latch every pasture gate behind you."
            />
          </WideField>
        </Fields>
        <Actions>
          <SaveButton pending={ruleSaving.pending} pendingLabel="Adding…">
            Add standing rule
          </SaveButton>
          <Saved saved={ruleSaving.saved} what="Added" />
          <Link to="/admin/contacts" search={{ from: 'setup' }} className="ml-auto text-sm">
            Manage all Contacts &amp; Rules
          </Link>
        </Actions>
      </form>
    </div>
  )
}

/**
 * Stage 3 inline step: add a Worker via `/volunteers`, carrying the verbatim
 * `SMS_CONSENT` disclosure when `urgent_sms` is enabled (unticked by default).
 */
export function WorkersInlineForm({
  settings,
  onMutated,
}: {
  settings: Settings
  onMutated: () => Promise<void>
}) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [mobile, setMobile] = useState('')
  const [smsConsent, setSmsConsent] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const { pending, saved, save } = useSaving()

  return (
    <form
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        setProblem(null)
        void save(async () => {
          try {
            await client.post('/volunteers', {
              name,
              email: email.trim() || null,
              mobile: mobile.trim() || null,
              smsConsent: settings.urgent_sms ? smsConsent : false,
            })
            setName('')
            setEmail('')
            setMobile('')
            setSmsConsent(false)
            await onMutated()
          } catch (error: unknown) {
            setProblem(refusalText(error))
            throw error
          }
        }).catch(() => undefined)
      }}
    >
      {problem !== null && (
        <Alert variant="destructive" className="mb-3">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}
      <Fields>
        <Field label="Name" htmlFor="setup-worker-name">
          <Input
            id="setup-worker-name"
            name="name"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
            required
            maxLength={200}
            placeholder="Alex Rivera"
          />
        </Field>
        <Field
          label="Email address"
          htmlFor="setup-worker-email"
          hint="Provide an email address, a mobile number, or both."
        >
          <Input
            id="setup-worker-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="off"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value)
            }}
            maxLength={320}
            aria-describedby="setup-worker-email-hint"
          />
        </Field>
        <Field label="Mobile" htmlFor="setup-worker-mobile" optional>
          <Input
            id="setup-worker-mobile"
            name="mobile"
            type="tel"
            inputMode="tel"
            value={mobile}
            onChange={(event) => {
              setMobile(event.target.value)
            }}
            maxLength={50}
          />
        </Field>
        {settings.urgent_sms && (
          <WideField label="Texting consent" htmlFor="setup-worker-sms-consent">
            <label
              htmlFor="setup-worker-sms-consent"
              className="m-0 flex min-h-11 items-start gap-2 text-sm font-medium text-foreground"
            >
              <Checkbox
                id="setup-worker-sms-consent"
                className="mt-2.5"
                checked={smsConsent}
                onCheckedChange={(checked) => {
                  setSmsConsent(checked === true)
                }}
              />
              <span className="py-2.5 font-normal">
                You read them this, word for word, and they said yes.
              </span>
            </label>
            <blockquote className="m-0 mt-1 border-l-2 border-border pl-4 text-xs text-muted-foreground">
              {SMS_CONSENT}
            </blockquote>
          </WideField>
        )}
      </Fields>
      <Actions>
        <SaveButton pending={pending} pendingLabel="Adding…">
          Add Worker
        </SaveButton>
        <Saved saved={saved} what="Added" />
        <Link to="/admin/volunteers" search={{ from: 'setup' }} className="ml-auto text-sm">
          Open full Workers screen
        </Link>
      </Actions>
    </form>
  )
}
