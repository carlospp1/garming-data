import { describe, expect, it } from 'vitest'
import { walkingCalories } from '../src/metrics'

describe('calories of walking', () => {
    it('are the estimate of the sync, not the active calories of Garmin', () => {
        expect(walkingCalories({ calories_active: 593, calories_walking: 504.4 })).toBe(504.4)
    })

    it('are unknown for a day without the estimate', () => {
        expect(walkingCalories({ calories_active: 593 })).toBeNull()
        expect(walkingCalories({})).toBeNull()
    })
})

describe('the numbers of the profile', async () => {
    const { ageOn, kcalPer1000Steps, measuredStride, restingCalories, strideFromHeight } = await import('../src/metrics')
    const profile = { sex: 'male' as const, height_cm: 172, weight_kg: 92.4 }

    it('match the estimate of the sync', () => {
        expect(strideFromHeight(profile)).toBeCloseTo(0.7138, 4)
        expect(Math.round(kcalPer1000Steps(profile))).toBe(33)
        // the sync: walking_calories(15294, 92.4, 172, True) == 504.4
        expect(Math.round(kcalPer1000Steps(profile) * 15.294 * 10) / 10).toBe(504.4)
    })

    it('age on a date, and resting calories (Mifflin-St Jeor)', () => {
        expect(ageOn('1996-12-04', '2026-12-03')).toBe(29)
        expect(ageOn('1996-12-03', '2026-12-03')).toBe(30)
        expect(Math.round(restingCalories(profile, 30))).toBe(1854) // 924 + 1.075 - 150 + 5
    })

    it('the stride Garmin measured: its distance over its steps', () => {
        const day = (total: number, distance_m: number) => ({ date: '2026-12-01', total, goal: 0, distance_m, summary: {} })
        expect(measuredStride([day(8170, 6394), day(11801, 9247)])).toBeCloseTo(0.7832, 3)
        expect(measuredStride([day(0, 0)])).toBeNull()
    })
})
