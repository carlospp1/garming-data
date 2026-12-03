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
