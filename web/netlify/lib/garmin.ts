/**
 * Garmin Connect read from the web itself (Netlify), without the PC.
 *
 * The web logs in by itself with the mail and password of its environment variables (the login of the Garmin Connect
 * iOS app, as garminconnect's "mobile+requests" strategy), or uses the tokens the PC gave it (sync.bat netlify).
 * The API calls and the token refresh are plain HTTPS with the headers of the Garmin Connect app.
 * The tokens are kept encrypted (AES-256-GCM, key derived from the sync key). Each refresh rotates the refresh token
 * (valid 30 days), so reading Garmin at least once a month keeps the access alive.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { datesEndingAt, DayRecord, parseIngest, parseProfile, Profile } from './steps'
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

export const NO_ACCESS = 'La web no tiene acceso a Garmin: pon tu mail y contraseña de Garmin en las variables mail y password de Netlify.'
export const ACCESS_LOST = 'Garmin ha cortado el acceso de la web y no hay contraseña de Garmin en Netlify (variable password) para volver a entrar.'
export const WRONG_PASSWORD = 'Garmin no acepta el mail o la contraseña de las variables mail y password de Netlify.'
export const MFA = 'Tu cuenta de Garmin pide código de verificación: la web no puede escribirlo. En tu PC ejecuta sync\\sync.bat netlify.'

export interface GarminCredentials {
    mail: string
    password: string
}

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
const LOGIN_FAILED_KEY = 'garmin/login_failed_at'
const REFRESH_BEFORE_MS = 60 * 60 * 1000
// After a refused login, an hour before trying again: Garmin locks accounts that insist
const LOGIN_COOLDOWN_MS = 60 * 60 * 1000

const SSO = 'https://sso.garmin.com'
const SSO_SERVICE = 'https://mobile.integration.garmin.com/gcm/ios'
const SSO_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const DI_CLIENT_IDS = ['GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2', 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2024Q4', 'GARMIN_CONNECT_MOBILE_ANDROID_DI', 'GARMIN_CONNECT_MOBILE_IOS_DI']
const DI_GRANT_TYPE = 'https://connectapi.garmin.com/di-oauth2-service/oauth/grant/service_ticket'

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

// ------------------------------------------------------------------ login

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Login of the Garmin Connect iOS app: its sign-in page (Garmin wants its cookies before the credentials), the
 * credentials, and the service ticket exchanged for the tokens of the app.
 */
export async function garminLogin(credentials: GarminCredentials, fetcher: Fetch, pause = 2000): Promise<GarminTokens> {
    const cookies = new Map<string, string>()
    const keep = (response: Response) => {
        for (const line of response.headers.getSetCookie?.() ?? []) {
            const pair = line.split(';')[0]
            const at = pair.indexOf('=')
            if (at > 0) cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1))
        }
    }
    const cookieHeader = () => [...cookies].map(([key, value]) => `${key}=${value}`).join('; ')

    const signIn = `${SSO}/mobile/sso/en_US/sign-in?${new URLSearchParams({ clientId: 'GCM_IOS_DARK', service: SSO_SERVICE })}`
    const page = await fetcher(signIn, {
        headers: { 'User-Agent': SSO_USER_AGENT, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' },
    })
    if (!page.ok) throw new Error(`Garmin no deja abrir su login desde la web (${page.status}).`)
    keep(page)
    // As a person: a moment between opening the page and sending the form
    await wait(pause)

    const response = await fetcher(`${SSO}/mobile/api/login?${new URLSearchParams({ clientId: 'GCM_IOS_DARK', locale: 'en-US', service: SSO_SERVICE })}`, {
        method: 'POST',
        headers: {
            'User-Agent': SSO_USER_AGENT,
            Accept: 'application/json, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            'Content-Type': 'application/json',
            Origin: SSO,
            Referer: signIn,
            Cookie: cookieHeader(),
        },
        body: JSON.stringify({ username: credentials.mail, password: credentials.password, rememberMe: true, captchaToken: '' }),
    })
    let result: { responseStatus?: { type?: string }; serviceTicketId?: string } = {}
    try {
        result = await response.json()
    } catch {
        // Not JSON: a bot challenge
    }
    const type = result.responseStatus?.type
    if (type === 'INVALID_USERNAME_PASSWORD') throw new GarminAccessError(WRONG_PASSWORD)
    if (type === 'MFA_REQUIRED') throw new GarminAccessError(MFA)
    if (type !== 'SUCCESSFUL' || !result.serviceTicketId) {
        throw new Error(`Garmin no deja entrar desde la web ahora (${response.status}${type ? `, ${type}` : ''}). Se reintenta en una hora.`)
    }

    for (const clientId of DI_CLIENT_IDS) {
        const exchange = await fetcher(TOKEN_URL, {
            method: 'POST',
            headers: {
                ...NATIVE_HEADERS,
                Authorization: `Basic ${Buffer.from(`${clientId}:`).toString('base64')}`,
                Accept: 'application/json,text/html;q=0.9,*/*;q=0.8',
                'Content-Type': 'application/x-www-form-urlencoded',
                'Cache-Control': 'no-cache',
            },
            body: new URLSearchParams({ client_id: clientId, service_ticket: result.serviceTicketId, grant_type: DI_GRANT_TYPE, service_url: SSO_SERVICE }),
        })
        if (!exchange.ok) continue
        const data = (await exchange.json()) as { access_token?: string; refresh_token?: string }
        const tokens = parseTokens({ di_token: data.access_token, di_refresh_token: data.refresh_token, di_client_id: clientIdOf(data.access_token ?? '') || clientId })
        if (tokens) return tokens
    }
    throw new Error('Garmin no ha dado acceso tras el login.')
}

/** The client id inside the access token (garminconnect does the same). */
function clientIdOf(token: string): string {
    try {
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
        return typeof payload.client_id === 'string' ? payload.client_id : ''
    } catch {
        return ''
    }
}

/** A new login with the credentials, at most once an hour after a refused one; the tokens are saved. */
async function loginAndSave(kv: KV, secret: string, credentials: GarminCredentials | undefined, fetcher: Fetch, now: () => number, lost: boolean): Promise<GarminTokens> {
    if (!credentials?.mail || !credentials.password) throw new GarminAccessError(lost ? ACCESS_LOST : NO_ACCESS)
    const failedAt = (await kv.get<number>(LOGIN_FAILED_KEY)) ?? 0
    if (now() - failedAt < LOGIN_COOLDOWN_MS) {
        const minutes = Math.ceil((failedAt + LOGIN_COOLDOWN_MS - now()) / 60_000)
        throw new GarminAccessError(`Garmin rechazó el último intento de entrar: se reintenta en ${minutes} min.`)
    }
    try {
        const tokens = await garminLogin(credentials, fetcher)
        await saveTokens(kv, secret, tokens)
        return tokens
    } catch (error) {
        await kv.set(LOGIN_FAILED_KEY, now())
        throw error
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
        private credentials?: GarminCredentials,
    ) {
        this.tokens = tokens
    }

    /**
     * With the stored tokens, refreshed when they are about to expire; without them, or when Garmin no longer takes
     * them, with a new login with the credentials.
     */
    static async open(kv: KV, secret: string, fetcher: Fetch, now: () => number, credentials?: GarminCredentials): Promise<GarminClient> {
        const stored = await loadTokens(kv, secret)
        const tokens = stored ?? (await loginAndSave(kv, secret, credentials, fetcher, now, false))
        const client = new GarminClient(kv, secret, tokens, fetcher, now, credentials)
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
            if (response.status !== 400 && response.status !== 401) throw new Error(`Garmin no deja renovar el acceso (${response.status}).`)
            // The refresh token is dead: a new login
            this.tokens = await loginAndSave(this.kv, this.secret, this.credentials, this.fetcher, this.now, true)
            return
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

/** The profile in Garmin's user settings (weight in grams), validated; null when something is missing. */
export function profileOf(user: Record<string, unknown> | null | undefined): Profile | null {
    if (!user) return null
    return parseProfile({
        sex: String(user.gender ?? '').toUpperCase() === 'FEMALE' ? 'female' : 'male',
        height_cm: user.height,
        weight_kg: typeof user.weight === 'number' ? user.weight / 1000 : null,
        birth_date: user.birthDate,
        vo2max: user.vo2MaxRunning,
        lt_hr: user.lactateThresholdHeartRate,
    })
}

/**
 * The days of `dates` (consecutive, oldest first, at most 28), as the sync of the PC builds them, validated like an
 * upload, and the profile of the user. Each day is 2 calls (summary and 15-minute steps), all in parallel.
 */
export async function fetchDates(client: GarminClient, dates: string[], timeZone: string): Promise<{ days: DayRecord[]; profile: Profile | null }> {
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

    const profile = profileOf(settings?.userData)
    const body = profile ? { weight: profile.weight_kg, height: profile.height_cm, male: profile.sex === 'male' } : null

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

    return { days: parseIngest({ days: records }), profile }
}
