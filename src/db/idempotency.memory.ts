/**
 * The same contract, in a Map, for the tests of the wrapper that calls it.
 *
 * It proves nothing about dedupe. Dedupe is a primary key in Postgres holding
 * under two simultaneous inserts, and ADR 0007 is explicit that a fake proves
 * nothing about database behaviour — that is what `idempotency.test.ts` is
 * for, against a real one. What this is for is the layer above: that the
 * wrapper refuses a reused key, logs a replay, and hands back the first
 * response. Those are decisions in `route.ts` and they should not need a
 * container to exercise.
 *
 * A handler that reaches for the database through this gets an error rather
 * than a stub that agrees with it.
 */
import { now, type Instant } from '../shared/time'
import type { Answered, Attempt, Idempotency, Outcome, Work } from './idempotency'
import type { OrgId, OrgScopedDatabase } from './for-org'

/** A row, as this store keeps one. */
interface Recorded {
  readonly fingerprint: string
  readonly route: string
  readonly answered: Answered
  readonly recordedAt: Instant
}

/** There is no transaction here, so there is nothing to hand a handler. */
const noDatabase = new Proxy(
  {},
  {
    get() {
      throw new Error('The in-memory idempotency store has no database behind it')
    },
  },
) as OrgScopedDatabase

export function memoryIdempotency(): Idempotency {
  const keys = new Map<string, Recorded>()

  return {
    async once(attempt: Attempt, work: Work): Promise<Outcome> {
      // A colon, not the space this once looked like: both halves are UUIDs, so
      // the separator only has to be one they cannot contain (#29).
      const id = `${attempt.orgId}:${attempt.key}`
      const first = keys.get(id)

      if (first !== undefined) {
        if (first.fingerprint !== attempt.fingerprint) {
          return { kind: 'reused', firstRoute: first.route, recordedAt: first.recordedAt }
        }
        return { kind: 'replayed', recordedAt: first.recordedAt, answered: first.answered }
      }

      const answered = await work(noDatabase)
      // Recorded only once the work returned, which is how a transaction that
      // rolled back behaves: a handler that throws leaves no key behind.
      keys.set(id, {
        fingerprint: attempt.fingerprint,
        route: attempt.route,
        answered,
        recordedAt: now(),
      })

      return { kind: 'performed', answered }
    },

    async updateAnswer(orgId: OrgId, key: string, answered: Answered): Promise<void> {
      const id = `${orgId}:${key}`
      const first = keys.get(id)
      if (first !== undefined) {
        keys.set(id, { ...first, answered })
      }
    },
  }
}
