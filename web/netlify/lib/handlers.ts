/**
 * The API of the web, without Netlify: each function of netlify/functions calls one of these with its dependencies.
 *
 * Security:
 * - Login: web_password of the environment variables (the account is its mail) (the .env of the project in local). There is no sign up.
 *   The password of Garmin is not here: only the sync of the PC uses it, to log in to Garmin.
 * - Login: 5 wrong passwords from an IP lock it 15 min; 30 wrong ones in an hour from anywhere lock the login 15 min.
 * - Session: signed cookie (see session.ts); logout revokes every session, and so does changing the password.
 * - Requests that change something: same Origin and X-Requested-With header (CSRF).
 * - Sync of the PC: HMAC-SHA256 signature over "timestamp.body", 5 min of clock skew, each timestamp only once
 *   (replay), validated body of 512 KB at most.
 * - The keys of the session and of the sync are derived from web_password (crypto.ts deriveSecret).
 */
import { deriveSecret, hmac, normalizeMail, safeEqual, sameSecret, sha256 } from './crypto'
import { clearSessionCookie, COOKIE_NAME, createSessionToken, readCookie, readSessionToken, SESSION_MAX_AGE, sessionCookie } from './session'
import { Fetch, fetchDates, GarminAccessError, GarminClient, parseTokens, saveTokens, todayIn } from './garmin'
import { datesEndingAt, DayRecord, parseIngest, parseProfile, ValidationError, weekDates } from './steps'
import type { KV } from './store'

export interface Env {
    mail: string
    /** web_password: the password of the web, not the one of Garmin */
    webPassword: string
    /** Steps from Monday to Sunday (weekly_goal of the .env); DEFAULT_WEEKLY_GOAL when missing */
    weeklyGoal?: number
    /** Time zone of the user (timezone of the .env): what "today" is when the web reads Garmin */
    timeZone?: string
    /** password of Garmin (variable password): the web logs in to Garmin by itself. Never sent to the browser */
    garminPassword?: string
}

export const DEFAULT_TIME_ZONE = 'Europe/Madrid'
/** Days the web reads from Garmin each time */
export const GARMIN_DAYS = 3
/** The history the web fills by itself, BACKFILL_DAYS older days on each reading */
const HISTORY_DAYS = 90
const BACKFILL_DAYS = 14
/** The button waits for the history only when the reading was quick (the functions have a time limit) */
const BACKFILL_IF_UNDER_MS = 4000

export const DEFAULT_WEEKLY_GOAL = 70_000

/** weekly_goal of the environment: a positive integer, or the default one. */
export function parseWeeklyGoal(value: string | undefined): number {
    const goal = Number(value)
    return Number.isInteger(goal) && goal > 0 ? goal : DEFAULT_WEEKLY_GOAL
}

interface Keys {
    session: string
    sync: string
}

export interface Deps {
    kv: KV
    env: Env
    ip: string
    /** milliseconds */
    now: () => number
    /** Runs the sync of the PC (Garmin -> this web); only in npm run dev, where the web runs on the same PC */
    runSync?: () => Promise<{ ok: boolean; message: string }>
    /** To read Garmin (the global fetch when missing; a fake one in the tests) */
    fetch?: Fetch
}

interface GarminStatus {
    ok: boolean
    at: string
    error?: string
}

const LOGIN_MAX_FAILS = 5
const LOGIN_GLOBAL_MAX_FAILS = 30
const LOGIN_LOCK = 15 * 60
const SYNC_MAX_SKEW_MS = 5 * 60 * 1000
const MAX_BODY_BYTES = 512 * 1024
const MAX_READ_DAYS = 90
export const CSRF_HEADER = 'x-requested-with'
export const CSRF_VALUE = 'garmin-tracker'

interface Attempts {
    fails: number
    first: number
    lockedUntil: number
}

interface SyncMeta {
    latest_date: string
    last_sync_at: string
    last_timestamp: number
}

// ------------------------------------------------------------------ helpers

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
    })
}

function seconds(deps: Deps): number {
    return Math.floor(deps.now() / 1000)
}

function envReady(env: Env): boolean {
    return normalizeMail(env.mail).length > 0 && env.webPassword.length > 0
}

const misconfigured = () => json(500, { detail: 'Faltan las variables de entorno mail y web_password.' })

// scrypt takes ~100 ms: once per mail and web password while the function stays warm
let keysCache: { mail: string; webPassword: string; keys: Promise<Keys> } | null = null

function keysOf(env: Env): Promise<Keys> {
    if (!keysCache || keysCache.mail !== env.mail || keysCache.webPassword !== env.webPassword) {
        const keys = Promise.all([deriveSecret('session', env.mail, env.webPassword), deriveSecret('sync', env.mail, env.webPassword)]).then(
            ([session, sync]) => ({ session, sync }),
        )
        keysCache = { mail: env.mail, webPassword: env.webPassword, keys }
    }
    return keysCache.keys
}

/** Same origin and the custom header: a page of another site can send neither (CSRF). */
function sameOriginWrite(request: Request): boolean {
    const origin = request.headers.get('origin')
    return !!origin && origin === new URL(request.url).origin && request.headers.get(CSRF_HEADER) === CSRF_VALUE
}

async function readBody(request: Request): Promise<string | null> {
    const length = Number(request.headers.get('content-length') || 0)
    if (length > MAX_BODY_BYTES) return null
    const text = await request.text()
    return Buffer.byteLength(text) > MAX_BODY_BYTES ? null : text
}

async function sessionVersion(deps: Deps): Promise<number> {
    return (await deps.kv.get<{ version: number }>('auth/session'))?.version ?? 0
}

/** The cookie to send back when the session is valid (sliding idle timeout); null when there is no valid session. */
async function authenticate(request: Request, deps: Deps): Promise<string | null> {
    const token = readCookie(request, COOKIE_NAME)
    if (!token) return null

    const now = seconds(deps)
    const { session } = await keysOf(deps.env)
    const payload = readSessionToken(session, token, await sessionVersion(deps), now)
    if (!payload) return null

    return sessionCookie(createSessionToken(session, { ...payload, seen: now }), SESSION_MAX_AGE - (now - payload.iat))
}

// ------------------------------------------------------------------ session

export async function handleSession(request: Request, deps: Deps): Promise<Response> {
    if (!envReady(deps.env)) return misconfigured()

    const cookie = await authenticate(request, deps)
    if (cookie) return json(200, { authenticated: true }, { 'Set-Cookie': cookie })

    const hadCookie = readCookie(request, COOKIE_NAME) !== null
    return json(200, { authenticated: false }, hadCookie ? { 'Set-Cookie': clearSessionCookie() } : {})
}

export async function handleLogin(request: Request, deps: Deps): Promise<Response> {
    if (!envReady(deps.env)) return misconfigured()
    if (!sameOriginWrite(request)) return json(403, { detail: 'Petición no permitida.' })

    const raw = await readBody(request)
    // Only the password of the web: the account is the mail of the environment
    let password: unknown
    try {
        ;({ password } = JSON.parse(raw ?? ''))
    } catch {
        password = null
    }
    if (typeof password !== 'string' || password.length === 0 || password.length > 256) {
        return json(422, { detail: 'Contraseña no válida.' })
    }

    const now = seconds(deps)
    // The IP only as a hash: no raw IPs stored
    const ipKey = `auth/attempts/${sha256(deps.ip || 'unknown')}`
    const ipAttempts = (await deps.kv.get<Attempts>(ipKey)) ?? { fails: 0, first: now, lockedUntil: 0 }
    const globalAttempts = (await deps.kv.get<Attempts>('auth/attempts/global')) ?? { fails: 0, first: now, lockedUntil: 0 }

    const lockedUntil = Math.max(ipAttempts.lockedUntil, globalAttempts.lockedUntil)
    if (lockedUntil > now) {
        return json(429, { detail: `Demasiados intentos. Prueba en ${Math.ceil((lockedUntil - now) / 60)} min.` })
    }

    if (!sameSecret(password, deps.env.webPassword)) {
        await deps.kv.set(ipKey, registerFail(ipAttempts, now, LOGIN_MAX_FAILS, LOGIN_LOCK))
        await deps.kv.set('auth/attempts/global', registerFail(globalAttempts, now, LOGIN_GLOBAL_MAX_FAILS, 60 * 60))
        return json(401, { detail: 'Contraseña incorrecta.' })
    }

    await deps.kv.set(ipKey, { fails: 0, first: now, lockedUntil: 0 })

    const { session } = await keysOf(deps.env)
    const token = createSessionToken(session, { v: await sessionVersion(deps), iat: now, seen: now })
    return json(200, { authenticated: true }, { 'Set-Cookie': sessionCookie(token, SESSION_MAX_AGE) })
}

/** One more fail inside a window of `window` seconds; at `max` fails the login locks LOGIN_LOCK seconds. */
function registerFail(attempts: Attempts, now: number, max: number, window: number = LOGIN_LOCK): Attempts {
    const current = now - attempts.first > window ? { fails: 0, first: now, lockedUntil: 0 } : { ...attempts }
    current.fails += 1
    if (current.fails >= max) return { fails: 0, first: now, lockedUntil: now + LOGIN_LOCK }
    return current
}

export async function handleLogout(request: Request, deps: Deps): Promise<Response> {
    if (!envReady(deps.env)) return misconfigured()
    if (!sameOriginWrite(request)) return json(403, { detail: 'Petición no permitida.' })

    if (await authenticate(request, deps)) {
        // Every session out, not only this one
        await deps.kv.set('auth/session', { version: (await sessionVersion(deps)) + 1 })
    }

    return json(200, { authenticated: false }, { 'Set-Cookie': clearSessionCookie() })
}

// ------------------------------------------------------------------ steps

export async function handleSteps(request: Request, deps: Deps): Promise<Response> {
    if (!envReady(deps.env)) return misconfigured()

    const cookie = await authenticate(request, deps)
    if (!cookie) return json(401, { detail: 'Sesión no iniciada o caducada.' }, { 'Set-Cookie': clearSessionCookie() })

    const days = Number(new URL(request.url).searchParams.get('days') ?? 7)
    if (!Number.isInteger(days) || days < 1 || days > MAX_READ_DAYS) {
        return json(422, { detail: `days: entre 1 y ${MAX_READ_DAYS}.` }, { 'Set-Cookie': cookie })
    }

    const meta = await deps.kv.get<SyncMeta>('sync/meta')
    const garmin = await deps.kv.get<GarminStatus>('garmin/status')
    const garminError = garmin && !garmin.ok ? (garmin.error ?? null) : null
    const history = await historyProgress(deps)
    const profile = await deps.kv.get('profile')
    if (!meta) return json(200, { today: null, previous: null, days: [], week: null, last_sync_at: null, garmin_error: garminError, history, profile }, { 'Set-Cookie': cookie })

    // The range asked for, the week of the latest day synced (today on the Garmin timezone) and the day before it,
    // each day read once
    const dates = datesEndingAt(meta.latest_date, days)
    const week = weekDates(meta.latest_date)
    const [previousDate] = datesEndingAt(meta.latest_date, 2)
    const wanted = [...new Set([...dates, ...week, previousDate])].filter((date) => date <= meta.latest_date)
    const loaded = await Promise.all(wanted.map((date) => deps.kv.get<DayRecord>(`steps/day/${date}`)))
    const byDate = new Map(wanted.map((date, index) => [date, loaded[index]]))

    // Without the 15-minute intervals: those only for today and the day before
    const brief = (date: string) => {
        const record = byDate.get(date)
        return record
            ? { date, total: record.total, goal: record.goal, distance_m: record.distance_m, summary: record.summary ?? {} }
            : { date, total: null, goal: null, distance_m: null, summary: {} }
    }
    const full = (date: string) => {
        const record = byDate.get(date)
        return record ? { ...record, summary: record.summary ?? {} } : null
    }
    const weekDays = week.map(brief)

    return json(
        200,
        {
            today: full(meta.latest_date),
            previous: full(previousDate),
            days: dates.map(brief),
            week: {
                start: week[0],
                end: week[6],
                today: meta.latest_date,
                goal: deps.env.weeklyGoal ?? DEFAULT_WEEKLY_GOAL,
                total: weekDays.reduce((sum, day) => sum + (day.total ?? 0), 0),
                // total null: a day without data, or still to come
                days: weekDays,
            },
            last_sync_at: meta.last_sync_at,
            garmin_error: garminError,
            history,
            profile,
        },
        { 'Set-Cookie': cookie },
    )
}

// ------------------------------------------------------------------ refresh from Garmin

export async function handleRefresh(request: Request, deps: Deps): Promise<Response> {
    if (!envReady(deps.env)) return misconfigured()
    if (!sameOriginWrite(request)) return json(403, { detail: 'Petición no permitida.' })

    const cookie = await authenticate(request, deps)
    if (!cookie) return json(401, { detail: 'Sesión no iniciada o caducada.' }, { 'Set-Cookie': clearSessionCookie() })

    // On the PC (npm run dev) the sync of the PC; on Netlify, the web reads Garmin itself with its tokens
    const result = deps.runSync ? await deps.runSync() : await readGarmin(deps)
    return json(result.ok ? 200 : 502, { ok: result.ok, detail: result.message }, { 'Set-Cookie': cookie })
}

// ------------------------------------------------------------------ Garmin from the web

/**
 * Reads the last GARMIN_DAYS days from Garmin and saves them, plus BACKFILL_DAYS older ones until the history has
 * HISTORY_DAYS (`backfill`: always; else only when there is time). Its result is also kept for the dashboard.
 */
export async function readGarmin(deps: Deps, backfill = false): Promise<{ ok: boolean; message: string }> {
    const { sync } = await keysOf(deps.env)
    const started = Date.now()
    const at = new Date(deps.now()).toISOString()
    const timeZone = deps.env.timeZone || DEFAULT_TIME_ZONE
    try {
        const credentials = deps.env.garminPassword ? { mail: deps.env.mail, password: deps.env.garminPassword } : undefined
        const client = await GarminClient.open(deps.kv, sync, deps.fetch ?? fetch, deps.now, credentials)
        const today = todayIn(timeZone, deps.now())
        const { days, profile } = await fetchDates(client, datesEndingAt(today, GARMIN_DAYS), timeZone)
        await saveDays(deps, days)
        if (profile) await deps.kv.set('profile', profile)

        if (!(await deps.kv.get<string>('garmin/history_from'))) await deps.kv.set('garmin/history_from', days[0].date)
        if (backfill || Date.now() - started < BACKFILL_IF_UNDER_MS) await backfillChunk(deps, client, today, timeZone)
        await deps.kv.set('garmin/status', { ok: true, at } satisfies GarminStatus)
        const latest = days[days.length - 1]
        return { ok: true, message: `Actualizado desde Garmin. Hoy: ${new Intl.NumberFormat('es-ES', { useGrouping: 'always' }).format(latest.total)} pasos.` }
    } catch (error) {
        const message = error instanceof GarminAccessError ? error.message : `No se pudo leer Garmin: ${(error as Error).message}`
        await deps.kv.set('garmin/status', { ok: false, at, error: message } satisfies GarminStatus)
        return { ok: false, message }
    }
}

/** The days of the history the web has read from Garmin, of HISTORY_DAYS; null when it does not read Garmin. */
async function historyProgress(deps: Deps): Promise<{ filled: number; total: number; pending: boolean } | null> {
    if (deps.runSync || !(await deps.kv.get('garmin/status'))) return null
    const today = todayIn(deps.env.timeZone || DEFAULT_TIME_ZONE, deps.now())
    const oldest = datesEndingAt(today, HISTORY_DAYS)[0]
    const from = (await deps.kv.get<string>('garmin/history_from')) ?? today
    const filled = Math.min(Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${(from < oldest ? oldest : from)}T00:00:00Z`)) / 86_400_000) + 1, HISTORY_DAYS)
    return { filled, total: HISTORY_DAYS, pending: from > oldest }
}

/** BACKFILL_DAYS days older than those the web has, until the history has HISTORY_DAYS. */
async function backfillChunk(deps: Deps, client: GarminClient, today: string, timeZone: string): Promise<void> {
    const oldest = datesEndingAt(today, HISTORY_DAYS)[0]
    const filledFrom = (await deps.kv.get<string>('garmin/history_from')) ?? today
    if (filledFrom <= oldest) return
    const before = datesEndingAt(filledFrom, BACKFILL_DAYS + 1).slice(0, -1).filter((date) => date >= oldest)
    await saveDays(deps, (await fetchDates(client, before, timeZone)).days)
    await deps.kv.set('garmin/history_from', before[0])
}

/** One more piece of the history (the dashboard asks for them one after another until it has the 90 days). */
export async function handleHistory(request: Request, deps: Deps): Promise<Response> {
    if (!envReady(deps.env)) return misconfigured()
    if (!sameOriginWrite(request)) return json(403, { detail: 'Petición no permitida.' })
    const cookie = await authenticate(request, deps)
    if (!cookie) return json(401, { detail: 'Sesión no iniciada o caducada.' }, { 'Set-Cookie': clearSessionCookie() })

    const before = await historyProgress(deps)
    if (!before?.pending) return json(200, { history: before }, { 'Set-Cookie': cookie })

    try {
        const { sync } = await keysOf(deps.env)
        const timeZone = deps.env.timeZone || DEFAULT_TIME_ZONE
        const credentials = deps.env.garminPassword ? { mail: deps.env.mail, password: deps.env.garminPassword } : undefined
        const client = await GarminClient.open(deps.kv, sync, deps.fetch ?? fetch, deps.now, credentials)
        await backfillChunk(deps, client, todayIn(timeZone, deps.now()), timeZone)
    } catch (error) {
        const message = error instanceof GarminAccessError ? error.message : `No se pudo leer el histórico de Garmin: ${(error as Error).message}`
        return json(502, { detail: message }, { 'Set-Cookie': cookie })
    }
    return json(200, { history: await historyProgress(deps) }, { 'Set-Cookie': cookie })
}

/** Every 15 minutes (scheduled function): nothing to do without a way into Garmin (password or tokens). */
export async function handleCron(deps: Deps): Promise<{ ok: boolean; message: string } | null> {
    if (!envReady(deps.env) || (!deps.env.garminPassword && !(await deps.kv.get('garmin/tokens')))) return null
    return readGarmin(deps, true)
}

/** The tokens of a Garmin login the PC did for the web (sync.bat netlify), signed like an upload. */
export async function handleGarminTokens(request: Request, deps: Deps): Promise<Response> {
    if (!envReady(deps.env)) return misconfigured()

    const verified = await verifySigned(request, deps, 'garmin/tokens_timestamp')
    if (verified instanceof Response) return verified

    let tokens
    try {
        tokens = parseTokens(JSON.parse(verified.body))
    } catch {
        tokens = null
    }
    if (!tokens) return json(422, { detail: 'Tokens no válidos.' })

    const { sync } = await keysOf(deps.env)
    await saveTokens(deps.kv, sync, tokens)
    await deps.kv.set('garmin/tokens_timestamp', verified.sentAt)
    await deps.kv.set('garmin/status', { ok: true, at: new Date(deps.now()).toISOString() } satisfies GarminStatus)
    return json(200, { saved: true })
}

// ------------------------------------------------------------------ sync of the PC

export function syncSignature(secret: string, timestamp: string, body: string): string {
    return hmac(secret, `${timestamp}.${body}`)
}

/**
 * A request of the PC: its body when the signature is right, the clock is within 5 minutes and the timestamp is newer
 * than the last one (at `lastKey`, or the one of the uploads); else the Response to answer.
 */
async function verifySigned(request: Request, deps: Deps, lastKey?: string): Promise<{ body: string; sentAt: number } | Response> {
    const timestamp = request.headers.get('x-sync-timestamp') || ''
    const signature = request.headers.get('x-sync-signature') || ''
    const body = await readBody(request)
    if (body === null) return json(413, { detail: 'Demasiado grande.' })

    // Signature first: nothing is read from the store nor parsed for an unsigned request
    const { sync } = await keysOf(deps.env)
    if (!/^\d{13}$/.test(timestamp) || !safeEqual(signature, syncSignature(sync, timestamp, body))) {
        return json(401, { detail: 'Firma no válida.' })
    }

    const sentAt = Number(timestamp)
    if (Math.abs(deps.now() - sentAt) > SYNC_MAX_SKEW_MS) return json(401, { detail: 'Hora del PC desfasada más de 5 min.' })

    const last = lastKey ? await deps.kv.get<number>(lastKey) : (await deps.kv.get<SyncMeta>('sync/meta'))?.last_timestamp
    if (last && sentAt <= last) return json(409, { detail: 'Petición repetida.' })
    return { body, sentAt }
}

/** Saves the days (validated); `sentAt`: the timestamp of an upload of the PC, kept against replays. */
async function saveDays(deps: Deps, days: DayRecord[], sentAt?: number): Promise<string> {
    const meta = await deps.kv.get<SyncMeta>('sync/meta')
    const syncedAt = new Date(deps.now()).toISOString()
    await Promise.all(days.map((day) => deps.kv.set(`steps/day/${day.date}`, { ...day, synced_at: syncedAt })))

    const latest = days.reduce((max, day) => (day.date > max ? day.date : max), meta?.latest_date ?? '')
    await deps.kv.set('sync/meta', { latest_date: latest, last_sync_at: syncedAt, last_timestamp: sentAt ?? meta?.last_timestamp ?? 0 })
    return latest
}

export async function handleIngest(request: Request, deps: Deps): Promise<Response> {
    if (!envReady(deps.env)) return misconfigured()

    const verified = await verifySigned(request, deps)
    if (verified instanceof Response) return verified

    let days: DayRecord[]
    let body: { profile?: unknown }
    try {
        body = JSON.parse(verified.body)
        days = parseIngest(body)
    } catch (error) {
        return json(422, { detail: error instanceof ValidationError ? error.message : 'JSON no válido.' })
    }

    const latest = await saveDays(deps, days, verified.sentAt)
    // The profile the sync of the PC sends with the days (optional)
    const profile = parseProfile(body.profile)
    if (profile) await deps.kv.set('profile', profile)
    return json(200, { saved: days.length, latest_date: latest })
}
