import type { DayBrief, Summary } from './api'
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
