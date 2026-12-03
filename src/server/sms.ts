/**
 * The one door out for anything this application texts a person (ADR 0028).
 *
 * It is the shape `src/server/email.ts` already holds, and deliberately so: an
 * injectable transport, a kill switch when configuration is missing, a refusal
 * rather than a silent drop, and a daily cap. A second sender would be a second
 * place to put all four, and the second one is reliably the one nobody audits.
 *
 * **What goes through here is an Urgent Send and nothing else** — a Shift
 * declared Short, and an Announcement whose news will not keep. ADR 0028 is
 * emphatic that the list is closed: the evening digest, Escalations, Drops and
 * sign-in codes all stay on email, on ADR 0004's own rule that a fact never
 * travels by both channels. A channel that carries everything means nothing,
 * which is exactly how the Facebook group failed.
 *
 * **A sign-in code does not come through here.** ADR 0029 puts login on Twilio
 * **Verify**, which is a separate service from the messaging campaign by
 * construction — so a volunteer who replied STOP to a staffing text can still
 * sign in, and this module's kill switch and cap cannot lock the roster out of
 * the application. `src/server/auth/verify.ts` is that path.
 *
 * **The one message here that is not an Urgent Send is the notice to a number
 * somebody has just moved off** (#78). It is addressed to one person about
 * their own credential rather than broadcast to the roster, and the person who
 * can no longer sign in at that handset is the one who most needs telling —
 * so it goes, and it is written down here rather than left to be discovered.
 *
 * **Only a rescue registered for this sender may send through it** (#113, ADR
 * 0030). The one Twilio sender is registered — brand, campaign, number — for
 * the rescue that existed before a second one did, and a second rescue texting
 * through it would put its volunteers under that rescue's consent and its STOP.
 * So the rescue's `RESCUES` entry has to say `"sms": true`, and for any rescue
 * without it every send is refused in the same words the kill switch uses —
 * the Urgent Send and the mobile-change notice alike. Sign-in by text is not a
 * send and never comes through here (ADR 0029). #114 replaces the boolean with
 * a sender per rescue.
 *
 * **Twilio, and the reason is not price** (ADR 0028): sent.dm is cheaper on the
 * platform fee and loses on being a second vendor, since Verify is Twilio's.
 * The vendor is behind this module either way, so being wrong about it costs a
 * day rather than a redesign.
 */
import type { OrgId } from '../db/for-org'
import { elapsed, now, type Instant } from '../shared/time'
import { log } from './observability'
import { isSmsSenderConfig, rescueOfOrg, smsSenderOfOrg, type SmsSenderConfig } from './rescues'

export interface OutgoingText {
  /** E.164, as `src/shared/mobile.ts` normalises it. */
  readonly to: string
  readonly text: string
}

/**
 * Where a message actually goes. Injectable so that no test makes a paid call,
 * and so an Urgent Send's own tests can read what was sent the way a volunteer
 * reads it off a handset — the same seam `setEmailTransport` already is.
 */
export type SmsTransport = (message: OutgoingText) => Promise<void>

/**
 * The cap ADR 0028 sets, and the number is argued rather than round: **two full
 * sends to sixty people**. That is well clear of a normal week — the Urgent
 * Send is two cases and a deliberate second act on each — and well under the
 * carrier's own thousand a day for a Sole Proprietor brand.
 *
 * Tripping it means something is wrong, which is the property a cap is for. A
 * swallowed failure here is a Shift nobody knew was short.
 */
export const DAILY_CAP = 120

const WINDOW_MILLIS = 24 * 60 * 60 * 1000

/**
 * Nothing was sent, and the caller has to answer for it.
 *
 * A send that quietly does nothing is worse here than anywhere else in the
 * application: whoever pressed the button believes sixty people were told, and
 * that belief is the exact failure ADR 0028 exists to fix.
 */
export class TextNotSentError extends Error {
  constructor(readonly because: string) {
    super(`Nothing was sent: ${because}`)
    this.name = 'TextNotSentError'
  }
}

let transport: SmsTransport | null | undefined
let sentByOrg = new Map<string, Instant[]>()
const orgTransports = new Map<
  string,
  { readonly cacheKey: string; readonly sender: SmsTransport }
>()

/**
 * Overrides the transport, or turns sending off entirely with `null`.
 *
 * `null` is the kill switch, reachable from configuration through the Twilio
 * credentials being unset and from a running process through this.
 * `undefined` — the initial state — means fall back to the Organisation's own
 * Twilio sender in `RESCUES` (or legacy `TWILIO_*` when `sms: true`).
 */
export function setSmsTransport(replacement: SmsTransport | null | undefined): void {
  transport = replacement
  if (replacement === undefined) orgTransports.clear()
}

/**
 * The kill switch's own words, for an organisation that may not text as much as
 * for a box with no Twilio configured: from the sender's chair the two are the
 * same fact — nothing will leave — and the screen already says so in one sentence.
 */
const NOT_CONFIGURED = 'no sms transport is configured'

/** Whether this organisation's `RESCUES` entry enables Urgent SMS. */
function mayText(orgId: OrgId): boolean {
  const rescue = rescueOfOrg(orgId)
  if (rescue === null) return false
  return rescue.sms === true || isSmsSenderConfig(rescue.sms)
}

/** Empties the cap windows and cached transports. For tests, which start clean. */
export function forgetTextsForTest(): void {
  sentByOrg = new Map<string, Instant[]>()
  orgTransports.clear()
}

function resolveTransport(orgId: OrgId): SmsTransport | null {
  if (!mayText(orgId)) return null
  return transport === undefined ? twilioFor(orgId) : transport
}

/**
 * Whether there is a transport configured for `orgId`.
 *
 * Asked **before** a fan-out rather than discovered sixty times inside one.
 */
export function smsIsConfigured(orgId: OrgId): boolean {
  return resolveTransport(orgId) !== null
}

export async function sendText(
  orgId: OrgId,
  message: OutgoingText,
  options: { readonly skipInMemoryCap?: boolean } = {},
): Promise<void> {
  const sender = resolveTransport(orgId)
  if (sender === null) {
    throw new TextNotSentError(NOT_CONFIGURED)
  }

  const at = now()
  let timestamps: Instant[] | undefined
  if (!options.skipInMemoryCap) {
    // A rolling twenty-four hours per Organisation rather than process-wide or
    // by calendar day (ADR 0007, ADR 0033).
    timestamps = (sentByOrg.get(orgId) ?? []).filter(
      (earlier) => elapsed(earlier, at) < WINDOW_MILLIS,
    )
    if (timestamps.length >= DAILY_CAP) {
      sentByOrg.set(orgId, timestamps)
      throw new TextNotSentError(`the cap of ${String(DAILY_CAP)} in twenty-four hours is spent`)
    }
    // Claimed before the send so concurrent fan-outs share one count.
    timestamps.push(at)
    sentByOrg.set(orgId, timestamps)
  }

  try {
    await sender(message)
  } catch (cause) {
    // Given back on failure: a send that never left must not spend the cap.
    if (timestamps !== undefined) {
      const spent = timestamps.indexOf(at)
      if (spent !== -1) timestamps.splice(spent, 1)
    }
    throw new TextNotSentError(cause instanceof Error ? cause.message : String(cause))
  }

  // The number, and never the body. `log` redacts the number on the way out
  // (ADR 0007), so what survives is the count — *how much did this process
  // send* — which is the cap's question and the kill switch's.
  log('info', 'sms_sent', { to: message.to })
}

/**
 * How Twilio says a number has opted out.
 *
 * The carrier is the system of record for STOP and legally has to be: Twilio
 * blocks the message itself and answers this. Recognising it here is what lets
 * `recordStop` above the fan-out write the fact down, so the next reachable
 * count is right rather than promising somebody who will never receive it.
 */
export const UNSUBSCRIBED = 21610

/** Whether this failure was a STOP rather than anything else going wrong. */
export function wasUnsubscribed(cause: unknown): boolean {
  return cause instanceof TextNotSentError && cause.because.includes(String(UNSUBSCRIBED))
}

function twilioFor(orgId: OrgId): SmsTransport | null {
  const config = smsSenderOfOrg(orgId)
  if (config === null) return null
  const cacheKey = `${config.accountSid}:${config.authToken}:${config.fromNumber ?? ''}:${config.messagingServiceSid ?? ''}`
  const cached = orgTransports.get(orgId)
  if (cached !== undefined && cached.cacheKey === cacheKey) return cached.sender
  const sender = messagesApi(config)
  orgTransports.set(orgId, { cacheKey, sender })
  return sender
}

function messagesApi(sender: SmsSenderConfig): SmsTransport {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sender.accountSid)}/Messages.json`
  const authorization = `Basic ${Buffer.from(`${sender.accountSid}:${sender.authToken}`).toString('base64')}`

  return async (message) => {
    const form = new URLSearchParams({ To: message.to, Body: message.text })
    if (sender.messagingServiceSid !== undefined) {
      form.set('MessagingServiceSid', sender.messagingServiceSid)
    } else if (sender.fromNumber !== undefined) {
      form.set('From', sender.fromNumber)
    }
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form,
    })
    if (response.ok) return

    // Twilio's own error code, carried into the message rather than parsed into
    // a type: `wasUnsubscribed` is the one code anything reads, and a second
    // reader would be the point to give this a shape.
    const body: unknown = await response.json().catch(() => undefined)
    const code = (body as { code?: unknown } | undefined)?.code
    const said = (body as { message?: unknown } | undefined)?.message
    throw new Error(
      `Twilio answered ${String(response.status)}${
        typeof code === 'number' ? ` (${String(code)})` : ''
      }: ${typeof said === 'string' ? said : 'no reason given'}`,
    )
  }
}
