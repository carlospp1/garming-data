export interface Interval {
    start: string
    steps: number
}

/** Daily summary of Garmin (SUMMARY_LIMITS of netlify/lib/steps.ts): a missing key is a value Garmin did not have. */
export interface Summary {
    calories_active?: number
    calories_total?: number
    calories_resting?: number
    /** active calories of the recorded workouts (gym, running, bike...), walks not counted; part of calories_active */
    calories_workouts?: number
    /** estimated by the sync: the walking steps (without those of workouts), the weight and the height */
    calories_walking?: number
    floors?: number
    floors_goal?: number
    intensity_moderate?: number
    intensity_vigorous?: number
    /** per week */
    intensity_goal?: number
    hr_resting?: number
    hr_min?: number
    hr_max?: number
    hr_resting_7d?: number
    stress_avg?: number
    bb_high?: number
    bb_low?: number
    bb_now?: number
    bb_wake?: number
    bb_charged?: number
    bb_drained?: number
    sleep_seconds?: number
    spo2_avg?: number
    spo2_low?: number
    respiration_avg?: number
    active_seconds?: number
    highly_active_seconds?: number
    sedentary_seconds?: number
}

/** The body of the user in Garmin's profile (parseProfile of netlify/lib/steps.ts) */
export interface Profile {
    sex: 'male' | 'female'
    height_cm: number
    weight_kg: number
    birth_date?: string
    vo2max?: number
    lt_hr?: number
}

export interface HistoryProgress {
    filled: number
    total: number
    pending: boolean
}

/** A day without its 15-minute intervals; total null: no data that day. */
export interface DayBrief {
    date: string
    total: number | null
    goal: number | null
    distance_m: number | null
    summary: Summary
}

export interface DayFull {
    date: string
    total: number
    goal: number
    distance_m: number
    intervals: Interval[]
    summary: Summary
    synced_at?: string
}

export interface WeekSummary {
    /** Monday */
    start: string
    /** Sunday */
    end: string
    /** The latest day synced */
    today: string
    goal: number
    total: number
    /** Monday to Sunday; total null: without data or still to come */
    days: DayBrief[]
}

export interface StepsResponse {
    /** The latest day synced (today on the Garmin timezone) and the one before it */
    today: DayFull | null
    previous: DayFull | null
    days: DayBrief[]
    week: WeekSummary | null
    last_sync_at: string | null
    /** Why the web could not read Garmin the last time; null when it could (or it does not read it) */
    garmin_error?: string | null
    /** How much of the history the web has read from Garmin; null when it does not read Garmin itself */
    history?: HistoryProgress | null
    /** Garmin's profile: what the calories of walking are estimated with; null until a sync brings it */
    profile?: Profile | null
}

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message)
    }
}

/** Same origin, the session cookie and the header the API asks for on writes (CSRF). */
export async function api<T>(path: string, options: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<T> {
    const method = options.method ?? 'GET'
    const response = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: {
            Accept: 'application/json',
            ...(method === 'POST' && { 'Content-Type': 'application/json', 'X-Requested-With': 'garmin-tracker' }),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    const data = await response.json().catch(() => ({}))

    if (!response.ok) throw new ApiError(data.detail || `Error ${response.status}`, response.status)

    return data as T
}
