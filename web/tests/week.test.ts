import { describe, expect, it } from 'vitest'
import type { DayBrief, WeekSummary } from '../src/api'
import { oldestWeek, pastWeek, shiftDate } from '../src/components/WeekSection'

const day = (date: string, total: number): DayBrief => ({ date, total, goal: 10_000, distance_m: 0, summary: {} })
// 26 days: Sunday 8/11 to Thursday 3/12
const history = Array.from({ length: 26 }, (_, index) => day(shiftDate('2026-11-08', index), 1_000 * (index + 1)))
const current: WeekSummary = { start: '2026-11-30', end: '2026-12-06', today: '2026-12-03', goal: 70_000, total: 0, days: [] }

describe('weeks before', () => {
    it('crosses months and years', () => {
        expect(shiftDate('2026-12-03', -7)).toBe('2026-11-26')
        expect(shiftDate('2026-01-02', -5)).toBe('2025-12-28')
    })

    it('the week before: Monday to Sunday, with its total and every day over', () => {
        const week = pastWeek(current, history, 1)
        expect([week.start, week.end, week.today]).toEqual(['2026-11-23', '2026-11-29', '2026-11-29'])
        expect(week.days.map((item) => item.total)).toEqual([16_000, 17_000, 18_000, 19_000, 20_000, 21_000, 22_000])
        expect(week.total).toBe(133_000)
        expect(week.goal).toBe(70_000)
    })

    it('a week the history covers only in part keeps its missing days empty', () => {
        const week = pastWeek(current, history, 4) // 2/11 - 8/11: only Sunday 8/11
        expect(week.days.map((item) => item.total)).toEqual([null, null, null, null, null, null, 1_000])
        expect(week.total).toBe(1_000)
    })

    it('goes back to the oldest week with any day', () => {
        expect(oldestWeek(current, history)).toBe(4)
        expect(oldestWeek(current, [])).toBe(0)
    })
})

describe('weeks of the history', async () => {
    const { completeWeeks } = await import('../src/components/WeeksSection')

    it('only the weeks over and whole, oldest first', () => {
        // history: Sunday 8/11 to Thursday 3/12; whole weeks: 9-15, 16-22 and 23-29 nov
        expect(completeWeeks(history, current).map((week) => week.start)).toEqual(['2026-11-09', '2026-11-16', '2026-11-23'])
        expect(completeWeeks(history, current)[2].total).toBe(133_000)
    })
})
