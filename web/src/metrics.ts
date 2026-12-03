import type { DayBrief, Profile, Summary } from './api'
import type { IconName } from './components/Icon'
import { dec, duration, int, km } from './lib/format'

/** Intensity minutes as Garmin counts them for its goal: the vigorous ones count double. */
export function intensityMinutes(summary: Summary): number | null {
    const { intensity_moderate: moderate, intensity_vigorous: vigorous } = summary
    if (moderate === undefined && vigorous === undefined) return null
    return (moderate ?? 0) + 2 * (vigorous ?? 0)
}

/**
 * The calories of walking, estimated by the sync from the steps (without those of workouts), the weight and the
 * height: Garmin does not give them apart. Null when unknown (no profile in Garmin, or synced before).
 */
export function walkingCalories(summary: Summary): number | null {
    return summary.calories_walking ?? null
}

// ------------------------------------------------------------------ calories of walking (as the sync estimates them)

/** Step length per cm of height (sync/garmin_sync/garmin.py walking_calories) */
export const STRIDE_FACTOR = { male: 0.415, female: 0.413 } as const
/** ACSM, walking on the flat: 0.1 ml of oxygen per kg and meter over resting, 5 kcal per liter */
export const KCAL_PER_KG_M = 0.0005

/** Meters per step estimated from the height. */
export const strideFromHeight = (profile: Profile) => (profile.height_cm / 100) * STRIDE_FACTOR[profile.sex]

/** Calories of walking 1.000 steps of `stride` meters. */
export const kcalPer1000Steps = (profile: Profile, stride = strideFromHeight(profile)) => KCAL_PER_KG_M * profile.weight_kg * stride * 1000

/** Meters per step Garmin measured (its distance over its steps) in the last days with both; null without data. */
export function measuredStride(days: DayBrief[], last = 14): number | null {
    const useful = days.filter((day) => day.total && day.distance_m).slice(-last)
    const steps = useful.reduce((total, day) => total + (day.total ?? 0), 0)
    return steps > 1000 ? useful.reduce((total, day) => total + (day.distance_m ?? 0), 0) / steps : null
}

/** "≈ 504 kcal caminando" for the tooltips of the steps; null when unknown. */
export const kcalDetail = (kcal: number | null | undefined) => (kcal === null || kcal === undefined ? null : `≈ ${int(kcal)} kcal caminando`)

/** Whole years on `today` (Y-m-d). */
export function ageOn(birth: string, today: string): number {
    const years = Number(today.slice(0, 4)) - Number(birth.slice(0, 4))
    return today.slice(5) < birth.slice(5) ? years - 1 : years
}

/** Calories at rest in a day (Mifflin-St Jeor): where the age counts. */
export function restingCalories(profile: Profile, age: number): number {
    return 10 * profile.weight_kg + 6.25 * profile.height_cm - 5 * age + (profile.sex === 'male' ? 5 : -161)
}

/** Garmin's bands of the stress level (0-100). */
export function stressBand(value: number): string {
    if (value <= 25) return 'en reposo'
    if (value <= 50) return 'bajo'
    if (value <= 75) return 'medio'
    return 'alto'
}

export interface Metric {
    key: string
    label: string
    icon: IconName
    /** bars: amounts that add up (per day); line: levels */
    kind: 'bar' | 'line'
    /** the per-day mean of a period; for amounts also its total */
    total: boolean
    value: (day: DayBrief) => number | null
    format: (value: number) => string
    /** the daily goal line, when the metric has one */
    goal?: (days: DayBrief[]) => number | null
}

const lastGoal = (pick: (day: DayBrief) => number | null | undefined) => (days: DayBrief[]) => {
    for (let index = days.length - 1; index >= 0; index--) {
        const goal = pick(days[index])
        if (goal) return goal
    }
    return null
}

/** What the history can show, in the order of its chips. */
export const METRICS: Metric[] = [
    {
        key: 'steps',
        label: 'Pasos',
        icon: 'footprints',
        kind: 'bar',
        total: true,
        value: (day) => day.total,
        format: (value) => `${int(value)} pasos`,
        goal: lastGoal((day) => day.goal),
    },
    {
        key: 'calories',
        label: 'Calorías caminando',
        icon: 'flame',
        kind: 'bar',
        total: true,
        value: (day) => walkingCalories(day.summary),
        format: (value) => `${int(value)} kcal`,
    },
    {
        key: 'distance',
        label: 'Distancia',
        icon: 'route',
        kind: 'bar',
        total: true,
        value: (day) => (day.distance_m === null ? null : day.distance_m),
        format: (value) => `${km(value)} km`,
    },
    {
        key: 'floors',
        label: 'Pisos',
        icon: 'mountain',
        kind: 'bar',
        total: true,
        value: (day) => (day.summary.floors === undefined ? null : Math.floor(day.summary.floors)),
        format: (value) => `${int(value)} pisos`,
        goal: lastGoal((day) => day.summary.floors_goal),
    },
    {
        key: 'intensity',
        label: 'Minutos de intensidad',
        icon: 'zap',
        kind: 'bar',
        total: true,
        value: (day) => intensityMinutes(day.summary),
        format: (value) => `${int(value)} min`,
    },
    {
        key: 'sleep',
        label: 'Sueño',
        icon: 'moon',
        kind: 'bar',
        total: false,
        // In hours: the axis steps by whole hours
        value: (day) => (day.summary.sleep_seconds ? day.summary.sleep_seconds / 3600 : null),
        format: (value) => duration(value * 3600),
    },
    {
        key: 'hr',
        label: 'FC en reposo',
        icon: 'heart',
        kind: 'line',
        total: false,
        value: (day) => day.summary.hr_resting ?? null,
        format: (value) => `${int(value)} ppm`,
    },
    {
        key: 'stress',
        label: 'Estrés medio',
        icon: 'activity',
        kind: 'line',
        total: false,
        value: (day) => day.summary.stress_avg ?? null,
        format: (value) => `${int(value)} (${stressBand(value)})`,
    },
    {
        key: 'battery',
        label: 'Body Battery máx.',
        icon: 'battery',
        kind: 'line',
        total: false,
        value: (day) => day.summary.bb_high ?? null,
        format: (value) => `${int(value)} / 100`,
    },
]

/** Written over a mark: the number in full (16.879, not 16,9K), in hours or km where seconds or meters say little. */
export function valueLabel(metric: Metric, value: number): string {
    if (metric.key === 'distance') return `${dec(value / 1000)} km`
    if (metric.key === 'sleep') return `${dec(value)} h`
    return int(value)
}

/** For the axis of a metric: its unit only where the number alone says little. */
export function axisValue(metric: Metric, value: number): string {
    if (metric.key === 'distance') return `${dec(value / 1000)} km`
    if (metric.key === 'sleep') return `${dec(value)} h`
    return Math.abs(value) >= 10_000 ? `${dec(value / 1000)}K` : int(value)
}
