/**
 * Serves the production build.
 *
 * `vite build` emits a fetch handler rather than a listening server, so this is
 * the twelve lines that put it on a port — the container of ADR 0006 runs
 * exactly this. Migrations are not run here: ADR 0007 makes them an explicit
 * one-shot deploy step, because a boot that can hang on a lock is a boot on the
 * critical path of a 6am restart while a Lead waits for the medication list.
 *
 * `/health` is answered here rather than by the application, and deliberately.
 * ADR 0016 requires every endpoint the application serves to be declared in
 * `src/shared/api-contract.ts` with an authorization, and there is no public
 * one — inventing it would widen ADR 0010's two axes for an operations probe
 * that is not a domain read at all. Answering ahead of the handler also means
 * the check still answers when the handler itself is the thing that is broken,
 * which is the hour a health check exists for.
 *
 * And `dist/client` is served here too, because **nothing else serves it**. The
 * build emits the browser's half beside the server's and the server bundle does
 * not read it, so without these thirty lines every stylesheet, every script,
 * `manifest.webmanifest` and `sw.js` answer 404 while the HTML answers 200 — an
 * application that renders as unstyled text and installs as nothing. It went
 * unnoticed because `npm run dev` has Vite serving them and the smoke test only
 * ever asked for a page.
 */
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { setTimeout as setShutdownTimer } from 'node:timers'
import { fileURLToPath } from 'node:url'

import { serve } from '@hono/node-server'

import handler from '../dist/server/server.js'

import { backupFreshness, readBackupState } from './backup-freshness.mjs'
import { checkSqliteHealth } from './sqlite-health.mjs'

const port = Number(process.env.PORT ?? 3000)

/** The browser's half of the build, which this process is the only server of. */
const clientRoot = fileURLToPath(new URL('../dist/client', import.meta.url))

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
}

/**
 * The file at that path, or nothing — in which case the request belongs to the
 * application handler, which is where every route lives.
 */
async function staticFile(pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // A malformed escape is not a path, and is nobody's file.
    return undefined
  }

  // Resolved and then checked against the root rather than scanned for `..`:
  // a prefix test is the one form of this that cannot be spelled around.
  const path = resolve(clientRoot, `.${decoded}`)
  if (path !== clientRoot && !path.startsWith(clientRoot + sep)) return undefined

  const found = await stat(path).catch(() => undefined)
  if (found === undefined || !found.isFile()) return undefined

  const body = await readFile(path)
  return new Response(body, {
    headers: {
      'content-type': CONTENT_TYPES[extname(path)] ?? 'application/octet-stream',
      'content-length': String(body.byteLength),
      // `/assets/` is Vite's content-hashed output — the bytes at a given hash
      // never change, which is the same reason `public/sw.js` caches it first
      // (#48). Everything else is a stable name whose contents move, `sw.js`
      // above all, where a cached copy is a shell that cannot be updated.
      'cache-control': decoded.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    },
  })
}

/**
 * Probes SQLite readiness under `CABALLUS_DATA_DIR` (or `DATA_DIR`): verifies
 * every provisioned `<dataDir>/orgs/*.db` answers `SELECT 1` and has
 * `_migrations` applied, or `:memory:` SQLite answers when no org database is
 * provisioned yet.
 */
async function databaseAnswers() {
  try {
    await checkSqliteHealth()
    return 'ok'
  } catch (error) {
    // Unauthenticated, so it says up or down and never why (ADR 0006). The
    // reason goes to stdout, where the operator can already grep for it.
    process.stdout.write(
      `${JSON.stringify({ level: 'error', event: 'health.failed', message: String(error) })}\n`,
    )
    return 'down'
  }
}

/**
 * The backup half, when this process is told where `deploy/backup.sh` writes
 * its Litestream replication and restore-verification stamps — which the
 * production compose file does, and a laptop and CI do not, because neither
 * runs backups for a check to find missing.
 */
async function backupsIfWatched() {
  const dir = process.env.BACKUP_STATE_DIR
  if (dir === undefined || dir === '') return undefined
  return backupFreshness({ ...(await readBackupState(dir)), now: Date.now() })
}

/**
 * ADR 0006 / ADR 0033: proves the application, its SQLite org databases, and
 * that Litestream replication and last night's restore verification succeeded.
 * A stale backup or restore check is a 503 like a dead database, because that
 * is what the monitor sees; the deploy and the container's own healthcheck read
 * `database` out of the body instead, so a broken backup does not roll back a
 * working image.
 */
async function health() {
  const database = await databaseAnswers()
  const backups = await backupsIfWatched()
  const healthy =
    database === 'ok' &&
    (backups === undefined || (backups.backup === 'ok' && backups.restoreCheck === 'ok'))
  return new Response(JSON.stringify({ status: healthy ? 'ok' : 'down', database, ...backups }), {
    status: healthy ? 200 : 503,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

const server = serve(
  {
    // Every argument is forwarded, not just the request: what the adapter
    // hands a fetch handler beyond it is the adapter's business, and dropping
    // it here would be a silent difference between this and calling the
    // handler directly.
    fetch: async (request, ...rest) => {
      const { pathname } = new URL(request.url)
      if (pathname === '/health') return health()

      // A file is looked for only on the methods that can have one. A POST to
      // a path that happens to name an asset is a route, or a 405 from the
      // handler, and never a file.
      if (request.method === 'GET' || request.method === 'HEAD') {
        const file = await staticFile(pathname)
        if (file !== undefined) return file
      }

      return handler.fetch(request, ...rest)
    },
    port,
  },
  (info) => {
    process.stdout.write(
      `${JSON.stringify({ level: 'info', event: 'listening', port: info.port })}\n`,
    )
  },
)

let shuttingDown = false
function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  process.stdout.write(`${JSON.stringify({ level: 'info', event: 'shutting_down', signal })}\n`)
  setShutdownTimer(() => {
    process.exit(0)
  }, 5000).unref()
  server.close(() => {
    process.exit(0)
  })
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
