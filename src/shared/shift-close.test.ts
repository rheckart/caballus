import { describe, expect, it } from 'vitest'

import { closeBlockers, mayClose, type CloseBlockerCounts } from './shift-close'

const USES_ATTENDANCE = { attendance: true }

const clear: CloseBlockerCounts = {
  unsentCount: 0,
  openAttendanceCount: 0,
  undispositionedObservationCount: 0,
}

describe('closeBlockers', () => {
  it('lists nothing when every count is zero', () => {
    expect(closeBlockers(clear, USES_ATTENDANCE)).toEqual([])
  })

  it('names each nonzero count, in the order the close screen states them', () => {
    expect(
      closeBlockers(
        { unsentCount: 2, openAttendanceCount: 1, undispositionedObservationCount: 3 },
        USES_ATTENDANCE,
      ),
    ).toEqual([
      { kind: 'unsent_work', count: 2 },
      { kind: 'open_attendance', count: 1 },
      { kind: 'undispositioned_observation', count: 3 },
    ])
  })

  it('leaves out a blocker whose count is zero', () => {
    expect(closeBlockers({ ...clear, openAttendanceCount: 1 }, USES_ATTENDANCE)).toEqual([
      { kind: 'open_attendance', count: 1 },
    ])
  })
})

describe('without Attendance (ADR 0031)', () => {
  it('counts no Open Attendance, and still counts reports and Unsent work', () => {
    expect(
      closeBlockers(
        { unsentCount: 1, openAttendanceCount: 2, undispositionedObservationCount: 3 },
        { attendance: false },
      ),
    ).toEqual([
      { kind: 'unsent_work', count: 1 },
      { kind: 'undispositioned_observation', count: 3 },
    ])
    expect(mayClose({ ...clear, openAttendanceCount: 4 }, { attendance: false })).toBe(true)
  })
})

describe('mayClose', () => {
  it('is true only with no blockers', () => {
    expect(mayClose(clear, USES_ATTENDANCE)).toBe(true)
    expect(mayClose({ ...clear, unsentCount: 1 }, USES_ATTENDANCE)).toBe(false)
    expect(mayClose({ ...clear, openAttendanceCount: 1 }, USES_ATTENDANCE)).toBe(false)
    expect(mayClose({ ...clear, undispositionedObservationCount: 1 }, USES_ATTENDANCE)).toBe(false)
  })
})
