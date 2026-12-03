/**
 * The Organisation's own Shift Types (#135, ADR 0031).
 *
 * Feed AM, Feed PM and Lunch were one barn's words written into a constant; a
 * farm's day may be one morning _Job_. Holders of `roster` name them here —
 * the Scope a Pattern is edited under, because a type is what a Pattern
 * recurs as. A rename changes the word in place, so every Shift already
 * standing reads the new one; the order set here is the order the Board's
 * columns, the Feed Schedules and every picker list them in.
 *
 * Retired and never deleted. Retiring is refused while a live Pattern or a
 * horse's current Feed Schedule names the type, and the refusal says which —
 * the server decides, and this screen shows what it said.
 *
 * Pop-up is not here: it is the kind every Organisation has, defined by how
 * it is staffed rather than by its name.
 */
import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'

import {
  Actions,
  AddButton,
  Empty,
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
import { Input } from '../../components/ui/input'
import { client } from '../../shared/api-client'
import { refusalText } from '../../shared/refusals'
import type { ShiftTypeName } from '../../shared/shifts'

export const Route = createFileRoute('/admin/shift-types')({
  component: ShiftTypes,
})

/** Which sheet is open: a new type, or renaming one. */
type Editing = { readonly kind: 'new' } | { readonly kind: 'rename'; readonly type: ShiftTypeName }

function ShiftTypes() {
  const [types, setTypes] = useState<readonly ShiftTypeName[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const { pending, save } = useSaving()

  const load = useCallback(async () => {
    const answered = await client.get('/shift-types')
    setTypes(answered.shiftTypes)
  }, [])

  useEffect(() => {
    void load().catch((error: unknown) => {
      setProblem(refusalText(error))
    })
  }, [load])

  /** One act, then a fresh read — the server's list is the only order there is. */
  function act(work: () => Promise<unknown>): void {
    setProblem(null)
    void save(() =>
      work()
        .then(load)
        .catch((error: unknown) => {
          setProblem(refusalText(error))
        }),
    )
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (editing === null) return
    const name = String(new FormData(event.currentTarget).get('name') ?? '')
    const write =
      editing.kind === 'new'
        ? () => client.post('/shift-types', { name })
        : () => client.post('/shift-types/edit', { shiftTypeId: editing.type.id, name })
    act(async () => {
      await write()
      setEditing(null)
    })
  }

  const live = types?.filter((type) => !type.retired) ?? []

  return (
    <main>
      <h1 className="text-foreground">Shift types</h1>

      {problem !== null && (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>
            <Refusal>{problem}</Refusal>
          </AlertTitle>
        </Alert>
      )}

      <p className="mb-5 max-w-[68ch] text-base leading-relaxed text-muted-foreground">
        The kinds of Shift this organisation runs, in the order its day happens in. A Pattern recurs
        as one of these, and a horse&apos;s Feed Schedule is written for one. Renaming changes the
        word everywhere at once. A type is retired, never deleted, and only once no Pattern or Feed
        Schedule still names it. A Pop-up is not one of these — every organisation has it.
      </p>

      <div className="mb-3 mt-6 flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 text-foreground">In use, in order</h2>
        <AddButton
          onClick={() => {
            setEditing({ kind: 'new' })
          }}
        >
          Add a Shift type
        </AddButton>
      </div>

      {types === null ? (
        <Loading what="Shift types" />
      ) : types.length === 0 ? (
        <Empty>No Shift types yet. Add the first one — a morning Job, say.</Empty>
      ) : (
        <ol className="m-0 grid list-none gap-2 p-0">
          {types.map((type) => {
            const at = live.findIndex((each) => each.id === type.id)
            return (
              <li
                key={type.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-4 py-3"
              >
                <span className="flex items-center gap-2 font-medium text-foreground">
                  {type.name}
                  {type.retired && <Badge variant="outline">Retired</Badge>}
                </span>
                {!type.retired && (
                  <span className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending || at === 0}
                      aria-label={`Move ${type.name} earlier`}
                      onClick={() => {
                        act(() =>
                          client.post('/shift-types/position', {
                            shiftTypeId: type.id,
                            position: type.position - 1,
                          }),
                        )
                      }}
                    >
                      Earlier
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending || at === live.length - 1}
                      aria-label={`Move ${type.name} later`}
                      onClick={() => {
                        act(() =>
                          client.post('/shift-types/position', {
                            shiftTypeId: type.id,
                            position: type.position + 1,
                          }),
                        )
                      }}
                    >
                      Later
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditing({ kind: 'rename', type })
                      }}
                    >
                      Rename {type.name}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => {
                        act(() => client.post('/shift-types/retirement', { shiftTypeId: type.id }))
                      }}
                    >
                      Retire {type.name}
                    </Button>
                  </span>
                )}
              </li>
            )
          })}
        </ol>
      )}

      {editing !== null && (
        <Sheet
          title={editing.kind === 'new' ? 'Add a Shift type' : `Rename ${editing.type.name}`}
          description={
            editing.kind === 'new'
              ? 'It goes at the end of the list; move it from there.'
              : 'Every Shift, Pattern and Feed Schedule naming it reads the new name.'
          }
          onClose={() => {
            setEditing(null)
          }}
        >
          <form onSubmit={submit}>
            <Fields>
              <Field label="Name" htmlFor="shift-type-name">
                <Input
                  id="shift-type-name"
                  name="name"
                  required
                  maxLength={60}
                  autoFocus
                  defaultValue={editing.kind === 'rename' ? editing.type.name : ''}
                />
              </Field>
            </Fields>
            <Actions>
              <SaveButton pending={pending} pendingLabel="Saving…">
                {editing.kind === 'new' ? 'Add' : 'Rename'}
              </SaveButton>
            </Actions>
          </form>
        </Sheet>
      )}
    </main>
  )
}
