/**
 * Signing in: a six-digit code to an address or mobile number the Organisation
 * already knows, and a session row lasting until revoked (ADR 0008, 0009, 0029, 0033).
 */
import { eq } from 'drizzle-orm'

import { forOrg, type OrgId } from '../../db/for-org'
import { volunteerAccounts } from '../../db/schema'
import { looksLikeMobile, normaliseMobile } from '../../shared/mobile'
import { sendEmail } from '../email'
import { log } from '../observability'
import {
  codeEmail,
  endSessionFromRequest,
  issueOtpIn,
  mintSession,
  signInOtpIdentifier,
  verifyOtpIn,
} from './auth'
import { askedTooOften } from './code-budget'
import { checkVerification, sendVerification } from './verify'
import {
  claimAccount,
  hasLeftTheRescue,
  hasLeftTheRescueByMobile,
  normaliseEmail,
  volunteerByEmail,
  volunteerByMobile,
  type Volunteer,
} from './volunteers'

export type Refusal =
  | 'unrecognised-email'
  | 'unrecognised-mobile'
  | 'volunteer-removed'
  | 'account-revoked'
  | 'wrong-code'
  | 'email-not-sent'
  | 'sms-not-sent'
  | 'too-many-codes'

export { CODES_PER_ADDRESS, forgetCodeRequestsForTest } from './code-budget'

export type CodeRequested =
  { readonly sent: true } | { readonly sent: false; readonly because: Refusal }

/** Sends a sign-in code over email or Twilio Verify SMS. */
export async function requestCode(orgId: OrgId, identifier: string): Promise<CodeRequested> {
  if (looksLikeMobile(identifier)) return requestCodeByMobile(orgId, identifier)

  const refused = await gate(orgId, identifier)
  if (refused !== null) {
    log('warn', 'sign_in_refused', { stage: 'request_code', because: refused })
    return { sent: false, because: refused }
  }

  const email = normaliseEmail(identifier)
  if (askedTooOften(email)) {
    log('warn', 'sign_in_refused', { stage: 'request_code', because: 'too-many-codes' })
    return { sent: false, because: 'too-many-codes' }
  }

  const volunteer = await volunteerByEmail(orgId, email)
  if (volunteer === null) {
    throw new Error('The volunteer that passed the sign-in gate is no longer there')
  }

  try {
    const otp = await forOrg(orgId).run((db) => issueOtpIn(db, signInOtpIdentifier(volunteer.id)))
    await sendEmail(codeEmail(volunteer.email, otp))
  } catch {
    log('error', 'sign_in_refused', { stage: 'request_code', because: 'email-not-sent' })
    return { sent: false, because: 'email-not-sent' }
  }

  return { sent: true }
}

export type SignedIn =
  | { readonly signedIn: true; readonly volunteerId: string; readonly headers: Headers }
  | { readonly signedIn: false; readonly because: Refusal }

/** Exchanges a code for a per-Organisation session. */
export async function submitCode(
  orgId: OrgId,
  identifier: string,
  code: string,
): Promise<SignedIn> {
  if (looksLikeMobile(identifier)) return submitCodeByMobile(orgId, identifier, code)

  const refused = await gate(orgId, identifier)
  if (refused !== null) {
    log('warn', 'sign_in_refused', { stage: 'submit_code', because: refused })
    return { signedIn: false, because: refused }
  }

  const volunteer = await volunteerByEmail(orgId, normaliseEmail(identifier))
  if (volunteer === null) {
    throw new Error('The volunteer that passed the sign-in gate is no longer there')
  }

  const verified = await forOrg(orgId).run((db) =>
    verifyOtpIn(db, signInOtpIdentifier(volunteer.id), code),
  )
  if (verified !== 'ok') {
    log('warn', 'sign_in_refused', { stage: 'submit_code', because: 'wrong-code' })
    return { signedIn: false, because: 'wrong-code' }
  }

  await claimAccount(orgId, volunteer.id)
  const minted = await mintSession(orgId, volunteer.id)

  log('info', 'signed_in', { volunteerId: volunteer.id, orgId })
  return { signedIn: true, volunteerId: volunteer.id, headers: minted.headers }
}

/** Ends only the session on `request` within `orgId`. */
export async function signOut(orgId: OrgId, request: Request): Promise<Headers> {
  return endSessionFromRequest(orgId, request)
}

async function requestCodeByMobile(orgId: OrgId, rawMobile: string): Promise<CodeRequested> {
  const refused = await mobileGate(orgId, rawMobile)
  if (refused !== null) {
    log('warn', 'sign_in_refused', { stage: 'request_code', because: refused })
    return { sent: false, because: refused }
  }

  const mobile = normaliseMobile(rawMobile) ?? ''
  if (askedTooOften(mobile)) {
    log('warn', 'sign_in_refused', { stage: 'request_code', because: 'too-many-codes' })
    return { sent: false, because: 'too-many-codes' }
  }

  try {
    await sendVerification(mobile, 'sign-in')
  } catch {
    log('error', 'sign_in_refused', { stage: 'request_code', because: 'sms-not-sent' })
    return { sent: false, because: 'sms-not-sent' }
  }

  return { sent: true }
}

async function submitCodeByMobile(
  orgId: OrgId,
  rawMobile: string,
  code: string,
): Promise<SignedIn> {
  const refused = await mobileGate(orgId, rawMobile)
  if (refused !== null) {
    log('warn', 'sign_in_refused', { stage: 'submit_code', because: refused })
    return { signedIn: false, because: refused }
  }

  const mobile = normaliseMobile(rawMobile) ?? ''
  let approved: boolean
  try {
    approved = await checkVerification(mobile, code, 'sign-in')
  } catch {
    log('error', 'sign_in_refused', { stage: 'submit_code', because: 'sms-not-sent' })
    return { signedIn: false, because: 'sms-not-sent' }
  }
  if (!approved) {
    log('warn', 'sign_in_refused', { stage: 'submit_code', because: 'wrong-code' })
    return { signedIn: false, because: 'wrong-code' }
  }

  const volunteer = await volunteerByMobile(orgId, mobile)
  if (volunteer === null) {
    throw new Error('The volunteer that passed the sign-in gate is no longer there')
  }

  await claimAccount(orgId, volunteer.id)
  const minted = await mintSession(orgId, volunteer.id)

  log('info', 'signed_in', { volunteerId: volunteer.id, orgId, channel: 'sms' })
  return { signedIn: true, volunteerId: volunteer.id, headers: minted.headers }
}

async function mobileGate(orgId: OrgId, rawMobile: string): Promise<Refusal | null> {
  const volunteer = await volunteerByMobile(orgId, rawMobile)
  if (volunteer === null) {
    return (await hasLeftTheRescueByMobile(orgId, rawMobile))
      ? 'volunteer-removed'
      : 'unrecognised-mobile'
  }
  return (await revoked(orgId, volunteer)) ? 'account-revoked' : null
}

async function gate(orgId: OrgId, rawEmail: string): Promise<Refusal | null> {
  const volunteer = await volunteerByEmail(orgId, rawEmail)
  if (volunteer === null) {
    return (await hasLeftTheRescue(orgId, rawEmail)) ? 'volunteer-removed' : 'unrecognised-email'
  }
  return (await revoked(orgId, volunteer)) ? 'account-revoked' : null
}

async function revoked(orgId: OrgId, volunteer: Volunteer): Promise<boolean> {
  const [claimed] = await forOrg(orgId).run((db) =>
    db
      .select({ revokedAt: volunteerAccounts.revokedAt })
      .from(volunteerAccounts)
      .where(eq(volunteerAccounts.volunteerId, volunteer.id))
      .limit(1),
  )
  return claimed !== undefined && claimed.revokedAt !== null
}
