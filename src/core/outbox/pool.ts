/**
 * Bounded-concurrency runner for draining transactional outbox rows outside
 * database transactions without unbounded fan-out sockets (ADR 0033).
 */
export const OUTBOX_CONCURRENCY = 10

export async function runBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return
  const workers = Math.min(Math.max(1, limit), items.length)
  let nextIndex = 0

  async function next(): Promise<void> {
    while (nextIndex < items.length) {
      const current = items[nextIndex]
      nextIndex += 1
      if (current !== undefined) {
        await worker(current)
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => next()))
}
