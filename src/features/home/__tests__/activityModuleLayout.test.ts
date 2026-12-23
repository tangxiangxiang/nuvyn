import { describe, expect, it } from 'vitest'
import { allocateActivityModuleHeights } from '../activityModuleLayout'

const rows = (count: number, height: number) => Array.from({ length: count }, (_, i) => (i + 1) * height)

describe('adaptive activity module heights', () => {
  it('keeps empty and short content natural', () => {
    expect(allocateActivityModuleHeights([], 400)).toEqual([])
    expect(allocateActivityModuleHeights([[32], [58, 116]], 400)).toEqual([32, 116])
  })
  it('lets a busy module use all remaining complete-row space', () => {
    expect(allocateActivityModuleHeights([rows(16, 58)], 430)).toEqual([406])
    expect(allocateActivityModuleHeights([[32], rows(16, 58)], 432)).toEqual([32, 348])
  })
  it('shares leftover space between busy modules without stretching the small ones', () => {
    const [small, notes, ledger] = allocateActivityModuleHeights([[32], rows(20, 32), rows(30, 58)], 450)
    expect(small).toBe(32)
    expect(notes).toBeGreaterThan(96)
    expect(ledger).toBeGreaterThanOrEqual(174)
    expect(notes! + ledger! + small!).toBeLessThanOrEqual(450)
    expect(450 - notes! - ledger! - small!).toBeLessThan(32)
  })
  it('preserves reasonable minimum content when the outer container must scroll', () => {
    expect(allocateActivityModuleHeights([rows(16, 30), rows(16, 58), [32]], 100)).toEqual([90, 174, 32])
  })
  it('supports variable row heights and appended records without changing a saturated allocation', () => {
    expect(allocateActivityModuleHeights([[32, 78, 133, 167, 200], [58, 116, 174, 232]], 341)).toEqual([167, 174])
    expect(allocateActivityModuleHeights([[32, 78, 133, 167, 200, 232], [58, 116, 174, 232, 290]], 341)).toEqual([167, 174])
  })
})
