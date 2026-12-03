/**
 * Phase 0 smoke test for Litestream v0.5 dynamic multi-DB replication (`dir`,
 * `pattern`, `watch: true`, `meta-dir`) and point-in-time recovery against an
 * S3-compatible endpoint (MEGA S4 Montreal by default, or an ephemeral local
 * MinIO container with `--local-minio`).
 *
 * Isolates every test artifact under `--prefix` (default `smoke-test/<uuid>`)
 * and purges that prefix via `rclone` on exit so live `orgs/` backups are
 * never touched.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'

const DEFAULT_ENDPOINT = 'https://s3.ca-central-1.s4.mega.io'
const DEFAULT_REGION = 'ca-central-1'
const DEFAULT_BUCKET = 'caballus-db-backup'
const LITESTREAM_IMAGE = 'litestream/litestream:0.5'
const LOCAL_S3_IMAGE = 'rustfs/rustfs:latest'

function parseArgs(argv) {
  const options = {
    accessKeyFile: null,
    secretKeyFile: null,
    endpoint: DEFAULT_ENDPOINT,
    region: DEFAULT_REGION,
    bucket: DEFAULT_BUCKET,
    prefix: `smoke-test/${randomUUID()}`,
    localMinio: false,
    keepPrefix: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    switch (arg) {
      case '--access-key-file':
        options.accessKeyFile = argv[++i] ?? null
        break
      case '--secret-key-file':
        options.secretKeyFile = argv[++i] ?? null
        break
      case '--endpoint':
        options.endpoint = argv[++i] ?? DEFAULT_ENDPOINT
        break
      case '--region':
        options.region = argv[++i] ?? DEFAULT_REGION
        break
      case '--bucket':
        options.bucket = argv[++i] ?? DEFAULT_BUCKET
        break
      case '--prefix':
        options.prefix = argv[++i] ?? options.prefix
        break
      case '--local-minio':
      case '--local-s3':
        options.localMinio = true
        break
      case '--keep-prefix':
        options.keepPrefix = true
        break
      default:
        throw new Error(`Unknown option: ${arg}`)
    }
  }
  return options
}

function readSecret(filePath, envName) {
  if (filePath !== null) {
    return readFileSync(filePath, 'utf8').trim()
  }
  return (process.env[envName] ?? '').trim()
}

function runDocker(args, env = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
  if (result.status !== 0) {
    throw new Error(
      `docker ${args.join(' ')} failed (${String(result.status)}):\n${result.stderr || result.stdout}`,
    )
  }
  return result.stdout.trim()
}

function runRclone(args, s3, extraEnv = {}) {
  return execFileSync('rclone', args, {
    encoding: 'utf8',
    env: {
      ...process.env,
      RCLONE_CONFIG_SMOKE_TYPE: 's3',
      RCLONE_CONFIG_SMOKE_PROVIDER: s3.provider,
      RCLONE_CONFIG_SMOKE_REGION: s3.region,
      RCLONE_CONFIG_SMOKE_ENDPOINT: s3.endpoint,
      RCLONE_CONFIG_SMOKE_ACCESS_KEY_ID: s3.accessKeyId,
      RCLONE_CONFIG_SMOKE_SECRET_ACCESS_KEY: s3.secretAccessKey,
      RCLONE_CONFIG_SMOKE_FORCE_PATH_STYLE: 'true',
      RCLONE_CONFIG_SMOKE_NO_CHECK_BUCKET: 'true',
      ...extraEnv,
    },
  })
}

function createOrgDb(dbPath, rows) {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL
      );
    `)
    const stmt = db.prepare('INSERT INTO records (id, label) VALUES (?, ?)')
    for (const [id, label] of rows) {
      stmt.run(id, label)
    }
  } finally {
    db.close()
  }
}

function insertRows(dbPath, rows) {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA busy_timeout = 5000;')
    const stmt = db.prepare('INSERT INTO records (id, label) VALUES (?, ?)')
    for (const [id, label] of rows) {
      stmt.run(id, label)
    }
  } finally {
    db.close()
  }
}

function readAndCheckDb(dbPath) {
  const db = new DatabaseSync(dbPath)
  try {
    const check = db.prepare('PRAGMA integrity_check').get()
    if (check.integrity_check !== 'ok') {
      throw new Error(
        `PRAGMA integrity_check failed on ${dbPath}: ${String(check.integrity_check)}`,
      )
    }
    const rows = db.prepare('SELECT id, label FROM records ORDER BY id').all()
    return rows.map((row) => String(row.id))
  } finally {
    db.close()
  }
}

function sameIds(actual, expected) {
  return (
    actual.length === expected.length && actual.every((value, index) => value === expected[index])
  )
}

function userFlag() {
  return typeof process.getuid === 'function' && typeof process.getgid === 'function'
    ? ['--user', `${String(process.getuid())}:${String(process.getgid())}`]
    : []
}

async function waitFor(label, timeoutMs, check) {
  const deadline = Number(process.hrtime.bigint() / 1_000_000n) + timeoutMs
  let lastError = null
  for (;;) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    const nowMs = Number(process.hrtime.bigint() / 1_000_000n)
    if (nowMs >= deadline) {
      throw new Error(
        `Timed out waiting for ${label}${lastError instanceof Error ? `: ${lastError.message}` : ''}`,
      )
    }
    await sleep(400)
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const workDir = mkdtempSync(join(tmpdir(), 'caballus-litestream-smoke-'))
  const orgsDir = join(workDir, 'orgs')
  const metaDir = join(workDir, 'meta')
  const restoreDir = join(workDir, 'restore')
  mkdirSync(orgsDir, { recursive: true })
  mkdirSync(metaDir, { recursive: true })
  mkdirSync(restoreDir, { recursive: true })

  let minioContainer = null
  let minioNetwork = null
  let litestreamContainer = null
  let rcloneTarget = null

  try {
    let containerEndpoint = options.endpoint
    let hostEndpoint = options.endpoint
    let region = options.region
    let provider = 'Mega'
    let accessKeyId = readSecret(options.accessKeyFile, 'S4_ACCESS_KEY_ID')
    let secretAccessKey = readSecret(options.secretKeyFile, 'S4_SECRET_ACCESS_KEY')

    if (options.localMinio) {
      provider = 'Minio'
      region = 'us-east-1'
      accessKeyId = 'minioadmin'
      secretAccessKey = 'minioadmin'
      minioNetwork = `litestream-smoke-net-${randomUUID().slice(0, 8)}`
      minioContainer = `litestream-smoke-s3-${randomUUID().slice(0, 8)}`
      runDocker(['network', 'create', minioNetwork])
      runDocker([
        'run',
        '-d',
        '--name',
        minioContainer,
        '--network',
        minioNetwork,
        '-p',
        '127.0.0.1::9000',
        '-e',
        `RUSTFS_ACCESS_KEY=${accessKeyId}`,
        '-e',
        `RUSTFS_SECRET_KEY=${secretAccessKey}`,
        LOCAL_S3_IMAGE,
      ])
      const mapped = runDocker(['port', minioContainer, '9000/tcp'])
      const hostPort = mapped.split(':').pop()?.trim()
      if (!hostPort) throw new Error(`Failed to resolve local S3 mapped port from "${mapped}"`)
      hostEndpoint = `http://127.0.0.1:${hostPort}`
      containerEndpoint = `http://${minioContainer}:9000`

      const probeS3 = {
        provider,
        region,
        endpoint: hostEndpoint,
        accessKeyId,
        secretAccessKey,
      }
      await waitFor('local S3 readiness', 20_000, () => {
        runRclone(['lsd', 'smoke:'], probeS3, { RCLONE_CONFIG_SMOKE_NO_CHECK_BUCKET: 'false' })
        return true
      })
      runRclone(['mkdir', `smoke:${options.bucket}`], probeS3, {
        RCLONE_CONFIG_SMOKE_NO_CHECK_BUCKET: 'false',
      })
      await waitFor(`local S3 bucket ${options.bucket}`, 10_000, () => {
        const buckets = runRclone(['lsd', 'smoke:'], probeS3, {
          RCLONE_CONFIG_SMOKE_NO_CHECK_BUCKET: 'false',
        })
        return buckets.includes(options.bucket)
      })
    } else if (accessKeyId === '' || secretAccessKey === '') {
      throw new Error(
        'MEGA S4 credentials missing. Pass --access-key-file/--secret-key-file, set S4_ACCESS_KEY_ID/S4_SECRET_ACCESS_KEY, or use --local-s3.',
      )
    }

    const s3DockerEnv = {
      S4_ACCESS_KEY_ID: accessKeyId,
      S4_SECRET_ACCESS_KEY: secretAccessKey,
    }

    rcloneTarget = {
      provider,
      region,
      endpoint: hostEndpoint,
      accessKeyId,
      secretAccessKey,
      remotePrefix: `smoke:${options.bucket}/${options.prefix}`,
    }

    const version = runDocker(['run', '--rm', LITESTREAM_IMAGE, 'version'])
    console.log(`Litestream image version: ${version}`)

    const configPath = join(workDir, 'litestream.yml')
    writeFileSync(
      configPath,
      [
        'access-key-id: ${S4_ACCESS_KEY_ID}',
        'secret-access-key: ${S4_SECRET_ACCESS_KEY}',
        'dbs:',
        '  - dir: /data/orgs',
        '    pattern: "*.db"',
        '    watch: true',
        '    meta-dir: /data/litestream-meta',
        '    replica:',
        '      type: s3',
        `      region: ${region}`,
        `      endpoint: ${containerEndpoint}`,
        `      bucket: ${options.bucket}`,
        `      path: ${options.prefix}`,
        '      force-path-style: true',
        '',
      ].join('\n'),
      'utf8',
    )

    const orgADb = join(orgsDir, 'org-a.db')
    createOrgDb(orgADb, [
      ['row-1', 'morning hay'],
      ['row-2', 'water pasture'],
    ])

    litestreamContainer = `litestream-smoke-app-${randomUUID().slice(0, 8)}`
    const networkArgs = minioNetwork ? ['--network', minioNetwork] : []
    runDocker(
      [
        'run',
        '-d',
        '--name',
        litestreamContainer,
        ...userFlag(),
        ...networkArgs,
        '-e',
        'S4_ACCESS_KEY_ID',
        '-e',
        'S4_SECRET_ACCESS_KEY',
        '-v',
        `${orgsDir}:/data/orgs`,
        '-v',
        `${metaDir}:/data/litestream-meta`,
        '-v',
        `${configPath}:/etc/litestream.yml:ro`,
        LITESTREAM_IMAGE,
        'replicate',
        '-config',
        '/etc/litestream.yml',
      ],
      s3DockerEnv,
    )

    // Wait until org-a LTX frames land remotely before capturing T1.
    await waitFor('org-a initial S3 replication', 30_000, () => {
      const files = runRclone(['lsf', '-R', `${rcloneTarget.remotePrefix}/org-a.db`], rcloneTarget)
      return files.trim().length > 0
    })
    await sleep(1500)
    const timestampT1 = new Date().toISOString()
    console.log(`Captured PITR timestamp T1=${timestampT1}`)
    await sleep(1500)

    const drConfigA = join(workDir, 'litestream-dr-a.yml')
    writeFileSync(
      drConfigA,
      [
        'access-key-id: ${S4_ACCESS_KEY_ID}',
        'secret-access-key: ${S4_SECRET_ACCESS_KEY}',
        'dbs:',
        '  - path: /restore/org-a.db',
        '    replica:',
        '      type: s3',
        `      region: ${region}`,
        `      endpoint: ${containerEndpoint}`,
        `      bucket: ${options.bucket}`,
        `      path: ${options.prefix}/org-a.db`,
        '      force-path-style: true',
        '',
      ].join('\n'),
      'utf8',
    )

    insertRows(orgADb, [['row-3', 'evening feed']])
    await waitFor('org-a post-T1 LTX upload', 20_000, () => {
      const ltxList = runDocker(
        [
          'run',
          '--rm',
          ...userFlag(),
          ...networkArgs,
          '-e',
          'S4_ACCESS_KEY_ID',
          '-e',
          'S4_SECRET_ACCESS_KEY',
          '-v',
          `${drConfigA}:/etc/litestream-dr-a.yml:ro`,
          LITESTREAM_IMAGE,
          'ltx',
          '-config',
          '/etc/litestream-dr-a.yml',
          '-level',
          'all',
          '/restore/org-a.db',
        ],
        s3DockerEnv,
      )
      const lines = ltxList
        .trim()
        .split('\n')
        .filter((line) => line.length > 0 && !line.startsWith('min_txid'))
      return lines.length >= 2
    })
    await sleep(1500)

    // Dynamically drop org-b.db while Litestream stays running (tests watch: true).
    const orgBDb = join(orgsDir, 'org-b.db')
    createOrgDb(orgBDb, [['org-b-1', 'farm chores']])
    await waitFor('org-b dynamic watch replication', 30_000, () => {
      const files = runRclone(['lsf', '-R', `${rcloneTarget.remotePrefix}/org-b.db`], rcloneTarget)
      return files.trim().length > 0
    })

    runDocker(['stop', '-t', '10', litestreamContainer])
    runDocker(['rm', litestreamContainer])
    litestreamContainer = null

    // Restore org-a (latest) with zero local org-a file mounted.
    runDocker(
      [
        'run',
        '--rm',
        ...userFlag(),
        ...networkArgs,
        '-e',
        'S4_ACCESS_KEY_ID',
        '-e',
        'S4_SECRET_ACCESS_KEY',
        '-v',
        `${restoreDir}:/restore`,
        '-v',
        `${drConfigA}:/etc/litestream-dr-a.yml:ro`,
        LITESTREAM_IMAGE,
        'restore',
        '-config',
        '/etc/litestream-dr-a.yml',
        '-o',
        '/restore/org-a-latest.db',
        '/restore/org-a.db',
      ],
      s3DockerEnv,
    )
    const idsLatestA = readAndCheckDb(join(restoreDir, 'org-a-latest.db'))
    if (!sameIds(idsLatestA, ['row-1', 'row-2', 'row-3'])) {
      throw new Error(`Unexpected org-a-latest rows: ${JSON.stringify(idsLatestA)}`)
    }
    console.log(`PASS org-a latest restore: ${JSON.stringify(idsLatestA)}`)

    runDocker(
      [
        'run',
        '--rm',
        ...userFlag(),
        ...networkArgs,
        '-e',
        'S4_ACCESS_KEY_ID',
        '-e',
        'S4_SECRET_ACCESS_KEY',
        '-v',
        `${restoreDir}:/restore`,
        '-v',
        `${drConfigA}:/etc/litestream-dr-a.yml:ro`,
        LITESTREAM_IMAGE,
        'restore',
        '-config',
        '/etc/litestream-dr-a.yml',
        '-timestamp',
        timestampT1,
        '-o',
        '/restore/org-a-pitr.db',
        '/restore/org-a.db',
      ],
      s3DockerEnv,
    )
    const idsPitrA = readAndCheckDb(join(restoreDir, 'org-a-pitr.db'))
    if (!sameIds(idsPitrA, ['row-1', 'row-2'])) {
      throw new Error(`Unexpected org-a PITR rows at ${timestampT1}: ${JSON.stringify(idsPitrA)}`)
    }
    console.log(`PASS org-a PITR restore (-timestamp ${timestampT1}): ${JSON.stringify(idsPitrA)}`)

    // Restore org-b from an empty /data/orgs simulation using a disaster-recovery config entry
    // pointing directly at org-b's remote replica path (proves zero local state needed).
    const drConfigPath = join(workDir, 'litestream-dr.yml')
    writeFileSync(
      drConfigPath,
      [
        'access-key-id: ${S4_ACCESS_KEY_ID}',
        'secret-access-key: ${S4_SECRET_ACCESS_KEY}',
        'dbs:',
        '  - path: /restore/org-b-from-cold.db',
        '    replica:',
        '      type: s3',
        `      region: ${region}`,
        `      endpoint: ${containerEndpoint}`,
        `      bucket: ${options.bucket}`,
        `      path: ${options.prefix}/org-b.db`,
        '      force-path-style: true',
        '',
      ].join('\n'),
      'utf8',
    )
    runDocker(
      [
        'run',
        '--rm',
        ...userFlag(),
        ...networkArgs,
        '-e',
        'S4_ACCESS_KEY_ID',
        '-e',
        'S4_SECRET_ACCESS_KEY',
        '-v',
        `${restoreDir}:/restore`,
        '-v',
        `${drConfigPath}:/etc/litestream-dr.yml:ro`,
        LITESTREAM_IMAGE,
        'restore',
        '-config',
        '/etc/litestream-dr.yml',
        '-o',
        '/restore/org-b-from-cold.db',
        '/restore/org-b-from-cold.db',
      ],
      s3DockerEnv,
    )
    const idsColdB = readAndCheckDb(join(restoreDir, 'org-b-from-cold.db'))
    if (!sameIds(idsColdB, ['org-b-1'])) {
      throw new Error(`Unexpected org-b cold restore rows: ${JSON.stringify(idsColdB)}`)
    }
    console.log(`PASS org-b dynamic watch + cold restore: ${JSON.stringify(idsColdB)}`)

    console.log(
      `Litestream Phase 0 smoke test PASSED (${provider} @ ${hostEndpoint}, prefix=${options.prefix})`,
    )
  } catch (error) {
    if (litestreamContainer !== null) {
      const logs = spawnSync('docker', ['logs', litestreamContainer], { encoding: 'utf8' })
      console.error('Litestream container logs:\n', logs.stdout, logs.stderr)
    }
    throw error
  } finally {
    if (litestreamContainer !== null) {
      spawnSync('docker', ['rm', '-f', litestreamContainer], { stdio: 'ignore' })
    }
    if (rcloneTarget !== null && !options.keepPrefix) {
      try {
        runRclone(['purge', rcloneTarget.remotePrefix], rcloneTarget)
      } catch (error) {
        console.error('Warning: failed to purge smoke-test prefix:', error)
      }
    }
    if (minioContainer !== null) {
      spawnSync('docker', ['rm', '-f', minioContainer], { stdio: 'ignore' })
    }
    if (minioNetwork !== null) {
      spawnSync('docker', ['network', 'rm', minioNetwork], { stdio: 'ignore' })
    }
    rmSync(workDir, { recursive: true, force: true })
  }
}

await main()
