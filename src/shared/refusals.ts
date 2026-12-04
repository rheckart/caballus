/**
 * What a refusal from the API says out loud.
 *
 * One table rather than one per screen. Every one of these sentences is a thing
 * a Coordinator will repeat on the phone, and three copies of *we could not
 * reach the app* is three chances for one of them to be the vague one — which
 * is the failure the login screen already wrote itself against: the message
 * names what to do about it, and never only what went wrong.
 *
 * The **fallback is the interesting case**. An `ApiError` the server named is a
 * refusal; anything else is the request not arriving at all, which in this
 * application is usually the connection rather than the app, and saying so is
 * the difference between a volunteer retrying and a volunteer concluding the
 * thing is broken.
 */
import { ApiError } from './api-client'
import { FEATURE_LIST, featureNames, notUsedSentence, type Feature } from './settings'

const REFUSALS: Record<string, string> = {
  not_authorized: 'You do not hold the scope that act needs.',
  email_taken: 'Somebody at the rescue already has that address.',
  mobile_taken: 'Somebody at the rescue already has that number.',
  mobile_invalid:
    'That is not a mobile number we can read. Ten digits, or a + and the country code.',
  mobile_unchanged: 'That is already your number — nothing to change.',
  sms_not_sent: 'The code could not be texted. Your number has not changed. Try again in a minute.',
  // One sentence for two facts that are the same from the sender's chair
  // (#113): a box with no Twilio configured, and a rescue the one Twilio
  // sender is not registered for. Either way nothing will leave, and email
  // still does.
  sms_not_configured: 'Texting is not set up for this rescue, so no text can be sent.',
  already_sent: 'This has already been texted out. Nobody is told twice.',
  announcement_expired: 'That announcement has expired, so there is no news left to send.',
  date_of_birth_not_established:
    'Record a date of birth first — the ID is sighted at the same desk.',
  already_oriented: 'An orientation is already recorded, and it never lapses.',
  not_a_minor: 'That volunteer is 18 or over, so a consent would gate nothing.',
  self_recorded: 'A release is never self-recorded — somebody else has to hold the paper.',
  already_revoked: 'That signature is already revoked.',
  self_granted: 'Nobody grants themselves a role.',
  last_grants_holder:
    'That is the last person who can confer a role. Give somebody else an officer role first.',
  not_held: 'They do not hold that.',
  volunteer_not_found: 'That volunteer is not here any more.',
  email_unchanged: 'That is already your address — nothing to change.',
  email_not_sent:
    'The code could not be sent. Your address has not changed. Try again in a minute.',
  no_code: 'That code has expired or was already used. Ask for a new one.',
  too_many_codes: 'That address has been sent too many codes. Try again in an hour.',
  wrong_code: 'That code is not right. Check the message and try again.',
  account_not_claimed: 'You have never signed in, so there is no address to move yet.',
  release_version_not_found: 'That release version is gone.',
  signature_not_found: 'That signature is gone.',
  horse_not_found: 'That horse is not here any more.',
  alert_not_found: 'That alert is gone.',
  alert_already_ended: 'That alert has already been ended. Raise a new one if it is true again.',
  space_not_found: 'That Space is gone.',
  space_kind_mismatch: "That Space isn't the right kind for this assignment.",
  space_occupied: 'A horse still holds that Space. Clear it first.',
  product_not_found: 'That Product is gone.',
  product_in_use: "A horse's current Feed Schedule still names that Product. Take it off first.",
  product_retired: 'That Product is Retired. Bring it back first if the rescue buys it again.',
  threshold_value_required: 'Give the number, or put the horse on the rescue’s number instead.',
  threshold_not_per_horse: 'That number is one answer for the whole barn, not a per-horse one.',
  coordinates_not_set:
    'Nobody has told this deployment where the barn is. Run bootstrap with --barn.',
  forecast_unavailable:
    'No weather service answered and there is no earlier forecast for today to fall back on. Try again shortly.',
  pattern_not_found: 'That shift pattern is gone.',
  shift_not_found: 'That shift is gone.',
  not_rosterable:
    'They cannot be put on a roster yet — the orientation, release, date of birth or consent is missing.',
  no_account: 'You need to have signed in to the app before you can cover a shift.',
  no_orientation: 'An orientation is recorded before anyone takes a shift. Ask the coordinator.',
  lead_already_held: 'Somebody already holds Lead here. Take them off first, or use Co-Lead.',
  already_led: 'Somebody is already leading this shift.',
  already_rostered: 'They are already on this shift.',
  not_rostered: 'They are not on this shift.',
  shift_is_over: 'That shift is over.',
  shift_has_closed: 'This shift has closed, so its start time and headcount stay what was planned.',
  already_short:
    'Somebody has already called this shift short. Clear it first if that has changed.',
  not_short: 'Nobody has called this shift short.',
  description_required: 'Say what the work was — a Visit needs a job in your own words.',
  category_invalid: 'Pick a category for the visit.',
  already_signed_in: 'Already signed in and not yet signed out.',
  not_signed_in: 'Nothing open to sign out of.',
  announcement_not_found: 'That announcement is gone.',
  contact_not_found: 'That contact is gone.',
  standing_rule_not_found: 'That rule is gone.',
  text_required: 'Say what you saw.',
  framing_required: 'Say it in your own words before sending it on.',
  note_required: 'A closing note is required.',
  subject_kind_invalid: 'Pick a subject from the list.',
  subject_id_required: 'Pick which one.',
  subject_label_required: 'Say what record you mean.',
  subject_not_found: 'That is gone.',
  attendance_not_found: 'Sign in first — there is nothing open to attach this to.',
  shift_required:
    'Record it from the Shift you are on — without sign-in, a report belongs to a Shift.',
  recorder_not_rostered: 'You are not on this Shift, so there is nothing to attach this to.',
  on_behalf_requires_shift: 'Naming somebody else only works on a Shift, never a Visit.',
  not_shift_authority: 'You need to be leading this Shift to record on somebody else’s behalf.',
  observer_not_rostered: 'They are not on this Shift.',
  observation_not_found: 'That observation is gone.',
  already_dispositioned: 'That is already dispositioned.',
  not_the_recorder: 'Only the person who recorded it may note it with no action.',
  not_authorized_to_escalate:
    'You need Shift Authority here, or to hold the Scope you are escalating to.',
  escalation_not_found: 'That escalation is gone.',
  whiteboard_reader_not_set:
    'Nobody has told this deployment how to read a whiteboard. Set OPENROUTER_API_KEY.',
  whiteboard_unreadable:
    'The photograph could not be read. Nothing was created. Try a straighter, brighter shot of the panel.',
  not_authorized_for_panel:
    'You do not hold every scope that panel writes into. The horse grid needs horse care; the phone numbers need roster.',
  // One per record rather than one `already_closed` for all three (#97): a
  // shared code has one sentence, and it named an escalation to a Lead closing
  // a Shift.
  escalation_already_closed: 'That escalation is already closed. Reload to see its closing note.',
  shift_already_closed: 'This Shift is already closed. Reload to see what was recorded.',
  reorder_already_closed: 'That reorder is already closed. Reload to see its closing note.',
  not_the_addressed_scope: 'Only a holder of the Scope this was sent to may close it.',
  observations_undispositioned:
    'Every Observation on this Visit needs a decision — Escalate, or note with no action — before signing out.',
  not_discretionary: 'Essential work cannot be Dropped — record it Not done, with a reason.',
  overdue_drop_withdrawn: 'This has gone too long undone to Drop. Record Not done, with a reason.',
  reason_required: 'Say why, in a few words.',
  volunteer_not_rostered: 'They are not on this Shift.',
  close_blocked: 'This Shift still has Unsent work, an Open Attendance, or an undecided report.',
  shift_closed: 'This Shift has closed — only an officer holding horse_care may still add a note.',
  note_text_required: 'Say what to put in the note.',
  not_on_this_shift: 'That report was not recorded on this Shift.',
  relative_may_not_attest: 'A parent, guardian or relative may not attest for this volunteer.',
  attestation_relationship_required: 'Say whether the Supervising Adult is a relative.',
  subject_kind_mismatch: 'That Task is about a different kind of subject. Pick one it covers.',
  task_not_found: 'That Task is gone.',
  last_credential:
    'That number is the only way you sign in. Add an email address first, then you can remove it.',
  credential_required: 'Give an email address or a mobile number — they sign in with one of them.',
  email_required_for_role:
    'They have no email address, and a role is reached by email. Add their address first.',
  pop_up_authors_its_own: 'A Pop-up writes its own list. Add work to a scheduled Shift instead.',
  setting_unchanged: 'That Setting is already that way — nothing to change.',
  shift_type_not_found: 'That Shift type is not one this organisation has.',
  shift_type_retired: 'That Shift type is Retired. Use one still in use, or add a new one.',
  name_required: 'Give it a name.',
  setup_step_not_found: 'That setup step is not active for this organisation.',
  setup_step_not_skippable:
    'This step is required or needed by another active step, so it cannot be skipped.',
}

/**
 * The three refusals about Features carry the Features they are about, so
 * their sentence is composed rather than looked up: _this organisation does
 * not use Supplies_ is one sentence per Feature, and _the Board needs horse
 * records_ names whatever is actually in the way (ADR 0031).
 */
function featureSentence(named: string, body: Record<string, unknown>): string | null {
  const one = (value: unknown): value is Feature =>
    typeof value === 'string' && (FEATURE_LIST as readonly string[]).includes(value)
  const many = (value: unknown): readonly Feature[] =>
    Array.isArray(value) ? value.filter(one) : []

  switch (named) {
    case 'feature_not_used':
      return one(body.feature) ? notUsedSentence(body.feature) : null
    case 'feature_needed': {
      const by = many(body.by)
      if (by.length === 0) return null
      const verb = by.length === 1 ? 'needs' : 'need'
      return `${capitalise(featureNames(by))} still ${verb} this. Switch that off first.`
    }
    case 'feature_needs': {
      const needs = many(body.needs)
      return needs.length === 0 ? null : `This needs ${featureNames(needs)}. Switch that on first.`
    }
    case 'shift_type_in_use': {
      // Named rather than counted, so the desk says which Pattern and which
      // horse to move first (#135).
      const named = [
        ...words(body.patterns),
        ...words(body.horses).map((horse) => `${horse}'s Feed Schedule`),
      ]
      return named.length === 0
        ? null
        : `Still in use by ${named.join(', ')}. Move those to another Shift type first.`
    }
    default:
      return null
  }
}

function words(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** What a failed call says when the server never answered at all. */
export const UNREACHABLE = 'We could not reach the app. Check the connection and try again.'

/**
 * What a 401 says. The server already separates the two — 401 is *nobody is
 * signed in*, 403 is *this person may not* (`src/server/api/authorization.ts`)
 * — and both used to arrive here as `not_authorized`, so a volunteer whose
 * session had ended was told they lacked a Domain Scope. That sentence sends
 * somebody to a Coordinator for a permission they already hold; this one sends
 * them to the sign-in screen, which is where the problem actually is.
 */
export const SIGNED_OUT = 'You have been signed out. Sign in again to carry on.'

/**
 * What a 401 says **to the barn's tablet**, which is nobody (ADR 0022).
 *
 * The Board authenticates as the barn with a kiosk token and resolves to no
 * `Actor`, so a 401 there is a token the server no longer accepts and not a
 * session that ended. Telling a wall-mounted screen with no keyboard to sign in
 * again is an instruction nobody standing in front of it can follow — this one
 * names the thing somebody at a desk can actually fix.
 */
export const BOARD_NOT_LINKED = 'This board is no longer linked. Re-enter the barn code.'

/** The sentence for a refusal this screen learns of without a request failing. */
export function refusalSentence(named: string): string {
  return REFUSALS[named] ?? named
}

export function refusalText(error: unknown): string {
  if (!(error instanceof ApiError)) return UNREACHABLE
  if (error.status === 401) return SIGNED_OUT

  const body = (error.body ?? {}) as Record<string, unknown>
  const named = body.error
  if (typeof named !== 'string') return UNREACHABLE
  const composed = featureSentence(named, body)
  if (composed !== null) return composed
  // A refusal this build has no sentence for is still a refusal, and showing
  // its name beats showing the connection message for something the server
  // plainly answered.
  return REFUSALS[named] ?? named
}
