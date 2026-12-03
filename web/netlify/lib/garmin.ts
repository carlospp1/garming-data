/**
 * Garmin Connect read from the web itself (Netlify), with the tokens of a login the PC did for it once
 * (sync.bat netlify). The password of Garmin is never here.
 *
 * Only the login needs Garmin's anti-bot checks (the PC does it); the API calls and the token refresh are plain HTTPS
 * with the headers of the Garmin Connect app, as garminconnect does (sync/.venv/.../garminconnect/client).
 * The tokens are kept encrypted (AES-256-GCM, key derived from the sync key). Each refresh rotates the refresh token
 * (valid 30 days), so reading Garmin at least once a month keeps the access alive.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { datesEndingAt, DayRecord, parseIngest } from './steps'
import type { KV } from './store'

export interface GarminTokens {
    di_token: string
    di_refresh_token: string
    di_client_id: string
}

interface Sealed {
    iv: string
    tag: string
    data: string
}

export type Fetch = typeof fetch

export class GarminAccessError extends Error {}

export const NO_ACCESS = 'La web aún no tiene acceso a Garmin: en tu PC ejecuta sync\\sync.bat netlify.'
export const ACCESS_LOST = 'Garmin ha cortado el acceso de la web: en tu PC ejecuta sync\\sync.bat netlify.'

const API = 'https://connectapi.garmin.com'
const TOKEN_URL = 'https://diauth.garmin.com/di-oauth2-service/oauth/token'
const NATIVE_HEADERS = {
    'User-Agent': 'GCM-Android-5.23',
    'X-Garmin-User-Agent': 'com.garmin.android.apps.connectmobile/5.23; ; Google/sdk_gphone64_arm64/google; Android/33; Dalvik/2.1.0',
    'X-Garmin-Paired-App-Version': '10861',
    'X-Garmin-Client-Platform': 'Android',
    'X-App-Ver': '10861',
    'X-Lang': 'en',
    'X-GCExperience': 'GC5',
    'Accept-Language': 'en-US,en;q=0.9',
}
const TOKENS_KEY = 'garmin/tokens'
const REFRESH_BEFORE_MS = 60 * 60 * 1000

// Garmin's daily summary -> our key: same as SUMMARY_FIELDS of sync/garmin_sync/garmin.py
const SUMMARY_FIELDS: Record<string, string> = {
    calories_active: 'activeKilocalories',
    calories_total: 'totalKilocalories',
    calories_resting: 'bmrKilocalories',
    floors: 'floorsAscended',
    floors_goal: 'userFloorsAscendedGoal',
    intensity_moderate: 'moderateIntensityMinutes',
    intensity_vigorous: 'vigorousIntensityMinutes',
    intensity_goal: 'intensityMinutesGoal',
    hr_resting: 'restingHeartRate',
    hr_min: 'minHeartRate',
    hr_max: 'maxHeartRate',
    hr_resting_7d: 'lastSevenDaysAvgRestingHeartRate',
    stress_avg: 'averageStressLevel',
    bb_high: 'bodyBatteryHighestValue',
    bb_low: 'bodyBatteryLowestValue',
    bb_now: 'bodyBatteryMostRecentValue',
    bb_wake: 'bodyBatteryAtWakeTime',
    bb_charged: 'bodyBatteryChargedValue',
    bb_drained: 'bodyBatteryDrainedValue',
    sleep_seconds: 'sleepingSeconds',
    spo2_avg: 'averageSpo2',
    spo2_low: 'lowestSpo2',
    respiration_avg: 'avgWakingRespirationValue',
    active_seconds: 'activeSeconds',
    highly_active_seconds: 'highlyActiveSeconds',
    sedentary_seconds: 'sedentarySeconds',
}
const WALKING_ACTIVITIES = ['walk', 'hiking']

// ------------------------------------------------------------------ tokens

function tokenKey(secret: string): Buffer {
    return createHash('sha256').update(`garmin-tokens:${secret}`).digest()
}

export function seal(secret: string, tokens: GarminTokens): Sealed {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', tokenKey(secret), iv)
    const data = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()])
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
}

export function unseal(secret: string, sealed: Sealed): GarminTokens | null {
    try {
        const decipher = createDecipheriv('aes-256-gcm', tokenKey(secret), Buffer.from(sealed.iv, 'base64'))
        decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'))
        const text = Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8')
        return parseTokens(JSON.parse(text))
    } catch {
        // Another web_password (another key): as if there were none
        return null
    }
}

/** The three tokens, as strings of a sane size; null otherwise. */
export function parseTokens(value: unknown): GarminTokens | null {
    const item = value as Record<string, unknown> | null
    const ok = (key: string) => typeof item?.[key] === 'string' && (item[key] as string).length > 0 && (item[key] as string).length < 8192
    if (!ok('di_token') || !ok('di_refresh_token') || !ok('di_client_id')) return null
    return { di_token: item!.di_token as string, di_refresh_token: item!.di_refresh_token as string, di_client_id: item!.di_client_id as string }
}

export async function saveTokens(kv: KV, secret: string, tokens: GarminTokens): Promise<void> {
    await kv.set(TOKENS_KEY, seal(secret, tokens))
}

async function loadTokens(kv: KV, secret: string): Promise<GarminTokens | null> {
    const sealed = await kv.get<Sealed>(TOKENS_KEY)
    return sealed ? unseal(secret, sealed) : null
}

/** When the access token stops working (exp of its JWT, ms); 0 when unknown. */
export function expiresAt(token: string): number {
    try {
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
        return typeof payload.exp === 'number' ? payload.exp * 1000 : 0
    } catch {
        return 0
    }
}

// ------------------------------------------------------------------ client

export class GarminClient {
    private tokens: GarminTokens
    private displayName = ''

    private constructor(
        private kv: KV,
        private secret: string,
        tokens: GarminTokens,
        private fetcher: Fetch,
        private now: () => number,
    ) {
        this.tokens = tokens
    }

    /** With the stored tokens, refreshed when they are about to expire. */
    static async open(kv: KV, secret: string, fetcher: Fetch, now: () => number): Promise<GarminClient> {
        const tokens = await loadTokens(kv, secret)
        if (!tokens) throw new GarminAccessError(NO_ACCESS)
        const client = new GarminClient(kv, secret, tokens, fetcher, now)
        if (expiresAt(tokens.di_token) - now() < REFRESH_BEFORE_MS) await client.refresh()
        return client
    }

    private async refresh(): Promise<void> {
        const response = await this.fetcher(TOKEN_URL, {
            method: 'POST',
            headers: {
                ...NATIVE_HEADERS,
                Authorization: `Basic ${Buffer.from(`${this.tokens.di_client_id}:`).toString('base64')}`,
                Accept: 'application/json',
                'Content-Type': 'application/x-www-form-urlencoded',
                'Cache-Control': 'no-cache',
            },
            body: new URLSearchParams({ grant_type: 'refresh_token', client_id: this.tokens.di_client_id, refresh_token: this.tokens.di_refresh_token }),
        })

        if (!response.ok) {
            // Another run (the cron and the button at once) may have rotated it first: its tokens are in the store
            const stored = await loadTokens(this.kv, this.secret)
            if (stored && stored.di_refresh_token !== this.tokens.di_refresh_token && expiresAt(stored.di_token) > this.now()) {
                this.tokens = stored
                return
            }
            throw new GarminAccessError(response.status === 400 || response.status === 401 ? ACCESS_LOST : `Garmin no deja renovar el acceso (${response.status}).`)
        }

        const data = (await response.json()) as { access_token?: string; refresh_token?: string }
        if (!data.access_token) throw new GarminAccessError(ACCESS_LOST)
        this.tokens = { ...this.tokens, di_token: data.access_token, di_refresh_token: data.refresh_token ?? this.tokens.di_refresh_token }
        await saveTokens(this.kv, this.secret, this.tokens)
    }

    /** GET of the API; on a 401 the token is refreshed once. */
    async get<T>(path: string, params: Record<string, string> = {}, retried = false): Promise<T> {
        const query = new URLSearchParams(params).toString()
        const response = await this.fetcher(`${API}${path}${query ? `?${query}` : ''}`, {
            headers: { ...NATIVE_HEADERS, Authorization: `Bearer ${this.tokens.di_token}`, Accept: 'application/json' },
        })
        if (response.status === 401 && !retried) {
            await this.refresh()
            return this.get(path, params, true)
        }
        if (response.status === 401) throw new GarminAccessError(ACCESS_LOST)
        if (response.status === 204) return null as T
        if (!response.ok) throw new Error(`Garmin respondió ${response.status} en ${path.split('/')[1]}`)
        return (await response.json()) as T
    }

    async name(): Promise<string> {
        if (!this.displayName) {
            const profile = await this.get<{ displayName?: string }>('/userprofile-service/socialProfile')
            if (!profile?.displayName) throw new Error('Garmin no da el nombre de la cuenta')
            this.displayName = profile.displayName
        }
        return this.displayName
    }
}

// ------------------------------------------------------------------ days

/** Today (Y-m-d) in the time zone of the user. */
export function todayIn(timeZone: string, now: number): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** 'HH:MM' in the time zone of the user of a GMT moment of Garmin ('2026-12-03T07:15:00.0'). */
function localTime(gmt: string, timeZone: string): string | null {
    const moment = Date.parse(`${gmt.split('.')[0]}Z`)
    if (Number.isNaN(moment)) return null
    return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(moment)
}

const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

/** Calories of walking, same as walking_calories() of sync/garmin_sync/garmin.py (ACSM: 0.0005 kcal per kg and m). */
export function walkingCalories(steps: number, weightKg: number, heightCm: number, male: boolean): number {
    const meters = (steps * heightCm) / 100 * (male ? 0.415 : 0.413)
    return Math.round(0.0005 * weightKg * meters * 10) / 10
}

/** Garmin's summary in our keys: numbers only, without its negative "no data" codes. */
function summaryOf(raw: Record<string, unknown> | null): Record<string, number> {
    const result: Record<string, number> = {}
    for (const [key, field] of Object.entries(SUMMARY_FIELDS)) {
        const value = raw?.[field]
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) result[key] = Math.round(value * 10) / 10
    }
    return result
}

/**
 * The last `days` days ending today (time zone of the user), as the sync of the PC builds them, validated like an
 * upload. Few days: each one is 2 calls (summary and 15-minute steps), all in parallel.
 */
export async function fetchDays(client: GarminClient, days: number, timeZone: string, now: number): Promise<DayRecord[]> {
    const dates = datesEndingAt(todayIn(timeZone, now), days)
    const [start, end] = [dates[0], dates[dates.length - 1]]
    const name = await client.name()

    const [totals, activities, settings] = await Promise.all([
        client.get<any[]>(`/usersummary-service/stats/steps/daily/${start}/${end}`),
        client.get<any[]>('/activitylist-service/activities/search/activities', { startDate: start, endDate: end, start: '0', limit: '100' }).catch(() => null),
        client.get<any>('/userprofile-service/userprofile/user-settings').catch(() => null),
    ])

    const byDate = new Map((totals ?? []).map((row) => [row?.calendarDate, row]))

    // Workouts of each day (walks left out): their active calories and their steps are not walking
    const workouts = new Map<string, { kcal: number; steps: number }>()
    for (const activity of activities ?? []) {
        const kind = String(activity?.activityType?.typeKey ?? '')
        const date = String(activity?.startTimeLocal ?? '').slice(0, 10)
        if (!date || WALKING_ACTIVITIES.some((word) => kind.includes(word))) continue
        const done = workouts.get(date) ?? { kcal: 0, steps: 0 }
        done.kcal += Math.max(number(activity.calories) - number(activity.bmrCalories), 0)
        done.steps += Math.floor(number(activity.steps))
        workouts.set(date, done)
    }

    const user = settings?.userData ?? {}
    const weight = number(user.weight) / 1000
    const height = number(user.height)
    const body = weight >= 20 && weight <= 400 && height >= 100 && height <= 250 ? { weight, height, male: String(user.gender ?? '').toUpperCase() !== 'FEMALE' } : null

    const records = await Promise.all(
        dates.map(async (date) => {
            const [summaryRaw, chart] = await Promise.all([
                client.get<Record<string, unknown>>(`/usersummary-service/usersummary/daily/${name}`, { calendarDate: date }).catch(() => null),
                client.get<any[]>(`/wellness-service/wellness/dailySummaryChart/${name}`, { date }),
            ])
            const row = byDate.get(date) ?? {}
            const total = Math.floor(number(row.totalSteps))
            const summary = summaryOf(summaryRaw)
            if (Object.keys(summary).length && activities) {
                const done = workouts.get(date) ?? { kcal: 0, steps: 0 }
                summary.calories_workouts = Math.round(done.kcal * 10) / 10
                if (body) summary.calories_walking = walkingCalories(Math.max(total - done.steps, 0), body.weight, body.height, body.male)
            }

            const intervals = (chart ?? [])
                .map((item) => ({ start: localTime(String(item?.startGMT ?? ''), timeZone), steps: Math.floor(number(item?.steps)) }))
                .filter((item): item is { start: string; steps: number } => item.start !== null && item.steps > 0)

            return { date, total, goal: Math.floor(number(row.stepGoal)), distance_m: number(row.totalDistance), intervals, summary }
        }),
    )

    return parseIngest({ days: records })
}
