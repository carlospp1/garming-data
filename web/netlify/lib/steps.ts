/**
 * Steps sent by the sync of the PC: validated field by field before saving (nothing else gets into the store).
 */

export interface Interval {
    start: string
    steps: number
}

/**
 * The daily summary of Garmin (SUMMARY_FIELDS of sync/garmin_sync/garmin.py): each key with its highest valid value.
 * A value out of its range, or a key not listed here, is left out; the steps of the day are kept.
 */
export const SUMMARY_LIMITS = {
    calories_active: 20_000,
    calories_total: 30_000,
    calories_resting: 10_000,
    calories_workouts: 20_000, // the active ones of the recorded workouts (walks not counted)
    calories_walking: 20_000, // estimated by the sync from the steps, weight and height
    floors: 1_000,
    floors_goal: 1_000,
    intensity_moderate: 1_440,
    intensity_vigorous: 1_440,
    intensity_goal: 10_080, // per week
    hr_resting: 300,
    hr_min: 300,
    hr_max: 300,
    hr_resting_7d: 300,
    stress_avg: 100,
    bb_high: 100,
    bb_low: 100,
    bb_now: 100,
    bb_wake: 100,
    bb_charged: 100,
    bb_drained: 100,
    sleep_seconds: 86_400,
    spo2_avg: 100,
    spo2_low: 100,
    respiration_avg: 100,
    active_seconds: 86_400,
    highly_active_seconds: 86_400,
    sedentary_seconds: 86_400,
} as const

export type SummaryKey = keyof typeof SUMMARY_LIMITS
export type Summary = Partial<Record<SummaryKey, number>>

export interface DayRecord {
    date: string
    total: number
    goal: number
    distance_m: number
    intervals: Interval[]
    summary?: Summary
    synced_at?: string
}

export class ValidationError extends Error {}

/** The body of the user in Garmin's profile: what the calories of walking are estimated with. */
export interface Profile {
    sex: 'male' | 'female'
    height_cm: number
    weight_kg: number
    /** Y-m-d */
    birth_date?: string
    vo2max?: number
    /** heart rate at the lactate threshold */
    lt_hr?: number
}

const inRange = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

/** The profile when it is valid (each field in its range); null otherwise. Optional fields out of range are left out. */
export function parseProfile(value: unknown): Profile | null {
    const item = value as Record<string, unknown> | null
    if (!item || typeof item !== 'object') return null
    if ((item.sex !== 'male' && item.sex !== 'female') || !inRange(item.height_cm, 100, 250) || !inRange(item.weight_kg, 20, 400)) return null
    const profile: Profile = { sex: item.sex, height_cm: Math.round(item.height_cm * 10) / 10, weight_kg: Math.round(item.weight_kg * 10) / 10 }
    if (typeof item.birth_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.birth_date) && item.birth_date >= '1900-01-01') profile.birth_date = item.birth_date
    if (inRange(item.vo2max, 10, 100)) profile.vo2max = Math.round(item.vo2max)
    if (inRange(item.lt_hr, 60, 250)) profile.lt_hr = Math.round(item.lt_hr)
    return profile
}

function parseSummary(value: unknown): Summary {
    if (value === undefined || value === null) return {}
    if (typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('summary no válido')

    const summary: Summary = {}
    for (const [key, max] of Object.entries(SUMMARY_LIMITS) as [SummaryKey, number][]) {
        const item = (value as Record<string, unknown>)[key]
        if (typeof item === 'number' && Number.isFinite(item) && item >= 0 && item <= max) summary[key] = Math.round(item * 10) / 10
    }
    return summary
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
export const MAX_DAYS_PER_SYNC = 31
const MAX_INTERVALS = 24 * 4

function integer(value: unknown, field: string, max: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
        throw new ValidationError(`${field} no válido`)
    }
    return value
}

function validDate(value: unknown): string {
    if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
        throw new ValidationError('date no válido')
    }
    return value
}

export function parseIngest(body: unknown): DayRecord[] {
    const days = (body as { days?: unknown })?.days
    if (!Array.isArray(days) || days.length === 0 || days.length > MAX_DAYS_PER_SYNC) {
        throw new ValidationError(`days: entre 1 y ${MAX_DAYS_PER_SYNC}`)
    }

    return days.map((day: any) => {
        if (!day || typeof day !== 'object') throw new ValidationError('día no válido')

        const intervals = day.intervals ?? []
        if (!Array.isArray(intervals) || intervals.length > MAX_INTERVALS) throw new ValidationError('intervals no válido')

        const distance = day.distance_m
        if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0 || distance > 1_000_000) {
            throw new ValidationError('distance_m no válido')
        }

        return {
            date: validDate(day.date),
            total: integer(day.total, 'total', 1_000_000),
            goal: integer(day.goal, 'goal', 1_000_000),
            distance_m: Math.round(distance),
            intervals: intervals.map((item: any) => {
                if (!item || typeof item.start !== 'string' || !TIME.test(item.start)) throw new ValidationError('interval.start no válido')
                return { start: item.start, steps: integer(item.steps, 'interval.steps', 100_000) }
            }),
            summary: parseSummary(day.summary),
        }
    })
}

/** The dates of the `days` days that end at `last` (Y-m-d), oldest first. */
export function datesEndingAt(last: string, days: number): string[] {
    const end = Date.parse(`${last}T00:00:00Z`)
    return Array.from({ length: days }, (_, index) => new Date(end - (days - 1 - index) * 86_400_000).toISOString().slice(0, 10))
}

/** Monday to Sunday of the week of `date` (Y-m-d). */
export function weekDates(date: string): string[] {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay() // 0 Sunday … 6 Saturday
    const monday = Date.parse(`${date}T00:00:00Z`) - ((day + 6) % 7) * 86_400_000
    return Array.from({ length: 7 }, (_, index) => new Date(monday + index * 86_400_000).toISOString().slice(0, 10))
}
