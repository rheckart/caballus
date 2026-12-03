/**
 * Native per-Organisation authentication and sessions (ADR 0008, ADR 0009, ADR 0033).
 *
 * Replaces Better Auth with direct Drizzle queries scoped inside each
 * Organisation's own SQLite file (`forOrg(orgId)`): 6-digit SHA-256 OTP codes
 * (5 minutes, 5 attempts) and DB-backed `httpOnly` session rows carried in an
 * HMAC-SHA-256 signed host-only cookie (`better-auth.session_token` in dev,
 * `__Secure-better-auth.session_token` in production — keeping existing live
 * cookies intact across cutover).
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'

import { forOrg, type OrgId, type OrgScopedDatabase } from '../../db/for-org'
import { sessions, verifications } from '../../db/schema'
import { sqliteNow, sqliteNowOffsetMs } from '../../db/sqlite-time'
import { instant, now } from '../../shared/time'
import type { OutgoingEmail } from '../email'

/** Six digits, five minutes, five attempts (ADR 0008, ADR 0009). */
export const CODE_LENGTH = 6
export const CODE_EXPIRES_IN_SECONDS = 5 * 60
export const CODE_ALLOWED_ATTEMPTS = 5

/**
 * Longest cookie lifetime RFC 6265bis permits cleanly, refreshed on use once
 * a day has elapsed so active barn volunteers stay signed in (ADR 0004, ADR 0008).
 */
export const SESSION_EXPIRES_IN_SECONDS = 365 * 24 * 60 * 60
export const SESSION_REFRESH_AFTER_SECONDS = 24 * 60 * 60

export const DEV_SESSION_COOKIE_NAME = 'better-auth.session_token'
export const PROD_SESSION_COOKIE_NAME = '__Secure-better-auth.session_token'

/** Email body and lock-screen subject for sign-in OTP delivery. */
export function codeEmail(email: string, otp: string): OutgoingEmail {
  return {
    to: email,
    subject: `${otp} is your Caballus code`,
    text: [
      `${otp} is your code for Caballus.`,
      '',
      'It works for the next five minutes and only once.',
      'If you did not ask to sign in, nothing has happened and you can ignore this.',
    ].join('\n'),
  }
}

/** Distinct notice when changing an existing sign-in address (ADR 0027). */
export function emailChangeCodeEmail(email: string, otp: string): OutgoingEmail {
  return {
    to: email,
    subject: `${otp} confirms your new Caballus address`,
    text: [
      `${otp} is your code for changing your Caballus sign-in address to ${email}.`,
      '',
      'It works for the next five minutes and only once.',
      'Until you enter it, nothing has changed and you still sign in with your old address.',
      'If you did not ask for this, ignore it — and tell a coordinator, because somebody',
      'else may be signed in as you.',
    ].join('\n'),
  }
}

/** Security alert mailed to the prior address after a committed email change (ADR 0027). */
export function emailChangedNotice(oldEmail: string, newEmail: string): OutgoingEmail {
  return {
    to: oldEmail,
    subject: 'Your Caballus sign-in address was changed',
    text: [
      `The address you sign in to Caballus with has been changed to ${newEmail}.`,
      '',
      `${oldEmail} no longer signs in, and every other device that was signed in has been`,
      'signed out.',
      '',
      'If this was not you, tell a coordinator now: they can revoke the account that made',
      'the change, which stops it being used while somebody sorts it out.',
    ].join('\n'),
  }
}

/** Hashes a 6-digit OTP at rest using SHA-256 base64url. */
export async function hashCode(otp: string): Promise<string> {
  return Promise.resolve(createHash('sha256').update(otp).digest('base64url'))
}

/** Generates a uniformly random `CODE_LENGTH`-digit decimal code. */
export function mintCode(): string {
  let code = ''
  for (let digit = 0; digit < CODE_LENGTH; digit += 1) code += String(randomInt(10))
  return code
}

/** Constant-time check comparing a candidate OTP against a stored SHA-256 digest. */
export async function codeMatches(otp: string, stored: string): Promise<boolean> {
  const offered = Buffer.from(await hashCode(otp))
  const held = Buffer.from(stored)
  if (offered.length !== held.length) return false
  return timingSafeEqual(offered, held)
}

function signingSecret(): string {
  const configured = process.env.SESSION_SECRET || process.env.BETTER_AUTH_SECRET
  if (configured === undefined || configured === '') {
    throw new Error('BETTER_AUTH_SECRET is not set')
  }
  return configured
}

export function isSecureDeployment(): boolean {
  return process.env.NODE_ENV === 'production'
}

/** Host-only session cookie name and attributes (ADR 0030, ADR 0033). */
export function sessionCookieSpec(useSecureCookies = isSecureDeployment()): {
  readonly name: string
  readonly attributes: {
    readonly httpOnly: true
    readonly sameSite: 'lax'
    readonly path: '/'
    readonly maxAge: number
    readonly secure?: true
  }
} {
  return {
    name: useSecureCookies ? PROD_SESSION_COOKIE_NAME : DEV_SESSION_COOKIE_NAME,
    attributes: {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_EXPIRES_IN_SECONDS,
      ...(useSecureCookies ? { secure: true } : {}),
    },
  }
}

/** Signs `token` using the same `<token>.<base64Hmac>` wire encoding as Better Auth. */
export function signSessionToken(token: string, key = signingSecret()): string {
  const signature = createHmac('sha256', key).update(token).digest('base64')
  return encodeURIComponent(`${token}.${signature}`)
}

/** Verifies a signed cookie value and returns the raw session token, or `null`. */
export function verifySignedSessionCookie(rawValue: string, key = signingSecret()): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(rawValue)
  } catch {
    return null
  }
  const splitAt = decoded.lastIndexOf('.')
  if (splitAt <= 0) return null
  const token = decoded.slice(0, splitAt)
  const signature = decoded.slice(splitAt + 1)
  if (signature.length !== 44 || !signature.endsWith('=')) return null

  const expected = createHmac('sha256', key).update(token).digest('base64')
  const actualBuf = Buffer.from(signature, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (actualBuf.length !== expectedBuf.length) return null
  return timingSafeEqual(actualBuf, expectedBuf) ? token : null
}

function serializeCookie(
  name: string,
  value: string,
  options: { readonly maxAge: number; readonly secure?: boolean },
): string {
  const parts = [
    `${name}=${value}`,
    'Path=/',
    `Max-Age=${String(options.maxAge)}`,
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (options.secure === true) parts.push('Secure')
  return parts.join('; ')
}

function parseCookies(headerValue: string | null): Map<string, string> {
  const parsed = new Map<string, string>()
  if (headerValue === null || headerValue === '') return parsed
  for (const part of headerValue.split(';')) {
    const eqAt = part.indexOf('=')
    if (eqAt <= 0) continue
    const key = part.slice(0, eqAt).trim()
    const val = part.slice(eqAt + 1).trim()
    if (key !== '') parsed.set(key, val)
  }
  return parsed
}

/** Extracts and verifies the session token carried in `headers`. */
export function sessionTokenFromHeaders(headers: Headers): string | null {
  const cookies = parseCookies(headers.get('cookie'))
  const spec = sessionCookieSpec()
  const raw = cookies.get(spec.name)
  if (raw === undefined || raw === '') return null
  return verifySignedSessionCookie(raw)
}

function sessionSetCookieHeaders(token: string): Headers {
  const spec = sessionCookieSpec()
  const headers = new Headers()
  headers.append(
    'set-cookie',
    serializeCookie(spec.name, signSessionToken(token), {
      maxAge: spec.attributes.maxAge,
      secure: spec.attributes.secure === true,
    }),
  )
  return headers
}

function clearSessionHeaders(): Headers {
  const secure = isSecureDeployment()
  const headers = new Headers()
  headers.append(
    'set-cookie',
    serializeCookie(sessionCookieSpec(secure).name, '', { maxAge: 0, secure }),
  )
  return headers
}

/** Canonical verification key for a Volunteer's email sign-in OTP. */
export function signInOtpIdentifier(volunteerId: string): string {
  return `sign-in-otp-${volunteerId}`
}

function splitAtLastColon(value: string): readonly [string, string] {
  const at = value.lastIndexOf(':')
  return at === -1 ? [value, ''] : [value.slice(0, at), value.slice(at + 1)]
}

/**
 * Replaces any prior OTP for `identifier`, stores a hashed 6-digit code with a
 * 5-minute TTL, and returns the plaintext code for delivery.
 */
export async function issueOtpIn(db: OrgScopedDatabase, identifier: string): Promise<string> {
  await db.delete(verifications).where(eq(verifications.identifier, identifier))
  const otp = mintCode()
  await db.insert(verifications).values({
    id: uuidv7(),
    identifier,
    value: `${await hashCode(otp)}:0`,
    expiresAt: sqliteNowOffsetMs(CODE_EXPIRES_IN_SECONDS * 1000),
  })
  return otp
}

/**
 * Atomically consumes and verifies a stored `<sha256_b64url>:<attempts>` OTP row,
 * enforcing expiry and the 5-attempt lockout cap.
 */
export async function verifyOtpIn(
  db: OrgScopedDatabase,
  identifier: string,
  rawCode: string,
): Promise<'ok' | 'no_code' | 'wrong_code'> {
  const [held] = await db
    .delete(verifications)
    .where(eq(verifications.identifier, identifier))
    .returning({ value: verifications.value, expiresAt: verifications.expiresAt })

  if (held === undefined || instant(held.expiresAt.getTime()) <= now()) return 'no_code'

  const [stored, attempts] = splitAtLastColon(held.value)
  if (await codeMatches(rawCode.trim(), stored)) return 'ok'

  const spent = Number.parseInt(attempts, 10) + 1
  if (spent < CODE_ALLOWED_ATTEMPTS) {
    await db.insert(verifications).values({
      id: uuidv7(),
      identifier,
      value: `${stored}:${String(spent)}`,
      expiresAt: held.expiresAt,
    })
  }
  return 'wrong_code'
}

/** Creates a durable year-long session row for `volunteerId` and builds its `Set-Cookie`. */
export async function mintSession(
  orgId: OrgId,
  volunteerId: string,
): Promise<{ readonly token: string; readonly headers: Headers }> {
  // Touch secret before writing so missing signing config fails loudly.
  signingSecret()
  const token = randomBytes(32).toString('base64url')
  await forOrg(orgId).run((db) =>
    db.insert(sessions).values({
      id: uuidv7(),
      token,
      volunteerId,
      expiresAt: sqliteNowOffsetMs(SESSION_EXPIRES_IN_SECONDS * 1000),
    }),
  )
  return { token, headers: sessionSetCookieHeaders(token) }
}

/**
 * Resolves the active session row for `request`, pruning expired rows and
 * extending stale ones (> 24h since issue/refresh).
 */
export async function readSession(
  orgId: OrgId,
  request: Request,
): Promise<{ readonly volunteerId: string; readonly token: string } | null> {
  const token = sessionTokenFromHeaders(request.headers)
  if (token === null) return null

  return forOrg(orgId).run(async (db) => {
    const [row] = await db
      .select({
        id: sessions.id,
        volunteerId: sessions.volunteerId,
        token: sessions.token,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .where(eq(sessions.token, token))
      .limit(1)

    if (row === undefined) return null

    const current = now()
    if (row.expiresAt.getTime() <= current) {
      await db.delete(sessions).where(eq(sessions.id, row.id))
      return null
    }

    const issuedAtApproxMs = row.expiresAt.getTime() - SESSION_EXPIRES_IN_SECONDS * 1000
    if (issuedAtApproxMs + SESSION_REFRESH_AFTER_SECONDS * 1000 <= current) {
      await db
        .update(sessions)
        .set({
          expiresAt: sqliteNowOffsetMs(SESSION_EXPIRES_IN_SECONDS * 1000),
          updatedAt: sqliteNow,
        })
        .where(eq(sessions.id, row.id))
    }

    return { volunteerId: row.volunteerId, token: row.token }
  })
}

/** Ends only the session named by `request`'s cookie and returns cookie-clearing headers. */
export async function endSessionFromRequest(orgId: OrgId, request: Request): Promise<Headers> {
  const token = sessionTokenFromHeaders(request.headers)
  if (token !== null) {
    await forOrg(orgId).run((db) => db.delete(sessions).where(eq(sessions.token, token)))
  }
  return clearSessionHeaders()
}

/** Deletes all session rows held by `volunteerId` inside `db` and returns how many ended. */
export async function deleteAllVolunteerSessionsIn(
  db: OrgScopedDatabase,
  volunteerId: string,
): Promise<number> {
  const deleted = await db
    .delete(sessions)
    .where(eq(sessions.volunteerId, volunteerId))
    .returning({ id: sessions.id })
  return deleted.length
}
