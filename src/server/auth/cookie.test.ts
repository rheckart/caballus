/**
 * The session cookie name, attributes, and HMAC-SHA-256 wire format remain
 * identical across the native auth cutover (ADR 0030, ADR 0033).
 */
import { createHmac } from 'node:crypto'

import { afterEach, describe, expect, it } from 'vitest'

import {
  DEV_SESSION_COOKIE_NAME,
  PROD_SESSION_COOKIE_NAME,
  sessionCookieSpec,
  sessionTokenFromHeaders,
  signSessionToken,
  verifySignedSessionCookie,
} from './auth'

const TEST_SECRET = '0123456789abcdef0123456789abcdef'

describe('native session cookies and wire signatures', () => {
  const originalSecret = process.env.BETTER_AUTH_SECRET
  const originalNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.BETTER_AUTH_SECRET
    } else {
      process.env.BETTER_AUTH_SECRET = originalSecret
    }
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV
    } else {
      process.env.NODE_ENV = originalNodeEnv
    }
  })

  it('uses the preserved host-only cookie names and attributes', () => {
    const dev = sessionCookieSpec(false)
    expect(dev.name).toBe(DEV_SESSION_COOKIE_NAME)
    expect(dev.attributes).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' })
    expect(dev.attributes).not.toHaveProperty('secure')
    expect(dev.attributes).not.toHaveProperty('domain')

    const prod = sessionCookieSpec(true)
    expect(prod.name).toBe(PROD_SESSION_COOKIE_NAME)
    expect(prod.attributes).toMatchObject({
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    })
    expect(prod.attributes).not.toHaveProperty('domain')
  })

  it('signs and verifies the exact HMAC-SHA-256 base64 wire format', () => {
    const token = 'tok_example_session_value'
    const signed = signSessionToken(token, TEST_SECRET)
    const sig = createHmac('sha256', TEST_SECRET).update(token).digest('base64')
    expect(signed).toBe(encodeURIComponent(`${token}.${sig}`))

    expect(verifySignedSessionCookie(signed, TEST_SECRET)).toBe(token)
    expect(verifySignedSessionCookie(signed, 'wrong-secret')).toBeNull()
    expect(verifySignedSessionCookie(`${signed.slice(0, -4)}AAAA`, TEST_SECRET)).toBeNull()
    expect(verifySignedSessionCookie('not-even-signed', TEST_SECRET)).toBeNull()
  })

  it('does not accept the insecure dev cookie name when NODE_ENV=production', () => {
    process.env.BETTER_AUTH_SECRET = TEST_SECRET
    process.env.NODE_ENV = 'production'

    const signed = signSessionToken('prod-token', TEST_SECRET)
    const downgradeAttempt = new Headers({ cookie: `${DEV_SESSION_COOKIE_NAME}=${signed}` })
    expect(sessionTokenFromHeaders(downgradeAttempt)).toBeNull()

    const validProd = new Headers({ cookie: `${PROD_SESSION_COOKIE_NAME}=${signed}` })
    expect(sessionTokenFromHeaders(validProd)).toBe('prod-token')
  })
})
