import { beforeEach, describe, expect, it } from 'vitest'
import { deriveSecret } from '../netlify/lib/crypto'
import { Deps, handleIngest, handleLogin, handleLogout, handleRefresh, handleSession, handleSteps, parseWeeklyGoal, syncSignature } from '../netlify/lib/handlers'
import { parseIngest, weekDates } from '../netlify/lib/steps'
import { memoryKV } from '../netlify/lib/store'

const ORIGIN = 'https://garmin.example'
const MAIL = 'yo@example.com'
const PASSWORD = 'una-clave-muy-larga-123'
// deriveSecret('sync', MAIL, PASSWORD): the key the sync of the PC signs with (same vector as sync/tests)
const SYNC_SECRET = 'a0013cacd880f2915cf26d5186c4c7dc8c6b4e093b37ccbc038d6610600241d3'
const NOW = Date.parse('2026-12-03T12:00:00Z')

let deps: Deps & { kv: ReturnType<typeof memoryKV> }
let clock: number

beforeEach(async () => {
    clock = NOW
    deps = {
        kv: memoryKV(),
        env: { mail: MAIL, webPassword: PASSWORD },
        ip: '203.0.113.7',
        now: () => clock,
    }
})

function request(path: string, init: RequestInit & { cookie?: string } = {}) {
    const headers = new Headers(init.headers)
    if (init.cookie) headers.set('cookie', init.cookie)
    return new Request(`${ORIGIN}${path}`, { ...init, headers })
}

function browserPost(path: string, body: unknown, cookie?: string) {
    return request(path, {
        method: 'POST',
        body: JSON.stringify(body),
        cookie,
        headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-requested-with': 'garmin-tracker' },
    })
}

function cookieOf(response: Response): string {
    return (response.headers.get('set-cookie') ?? '').split(';')[0]
}

async function login(): Promise<string> {
    const response = await handleLogin(browserPost('/api/login', { mail: MAIL, password: PASSWORD }), deps)
    expect(response.status).toBe(200)
    return cookieOf(response)
}

function day(date: string, total = 1000) {
    return { date, total, goal: 8000, distance_m: 800.4, intervals: [{ start: '08:15', steps: total }] }
}

function ingest(body: unknown, { timestamp = String(clock), secret = SYNC_SECRET } = {}) {
    const raw = JSON.stringify(body)
    return request('/api/ingest', {
        method: 'POST',
        body: raw,
        headers: { 'content-type': 'application/json', 'x-sync-timestamp': timestamp, 'x-sync-signature': syncSignature(secret, timestamp, raw) },
    })
}

describe('keys from the mail and password', () => {
    it('derives the same keys as the Python sync (same test vectors)', async () => {
        expect(await deriveSecret('sync', ' Yo@Example.com ', PASSWORD)).toBe(SYNC_SECRET)
        expect(await deriveSecret('session', MAIL, PASSWORD)).toBe('1ae35f19952edaccd0a097550d783f36d7e585be4620821daff6dab018b52958')
    })
})

describe('login and session', () => {
    it('logs in with the right password and sets a secure cookie', async () => {
        const response = await handleLogin(browserPost('/api/login', { mail: MAIL, password: PASSWORD }), deps)
        const setCookie = response.headers.get('set-cookie') ?? ''

        expect(response.status).toBe(200)
        expect(setCookie).toMatch(/^__Host-gt_session=/)
        for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) expect(setCookie).toContain(flag)

        const session = await handleSession(request('/api/session', { cookie: cookieOf(response) }), deps)
        expect(await session.json()).toEqual({ authenticated: true })
    })

    it('rejects writes from another site or without the header (CSRF)', async () => {
        const otherSite = request('/api/login', { method: 'POST', body: JSON.stringify({ mail: MAIL, password: PASSWORD }), headers: { origin: 'https://evil.example', 'x-requested-with': 'garmin-tracker' } })
        const noHeader = request('/api/login', { method: 'POST', body: JSON.stringify({ mail: MAIL, password: PASSWORD }), headers: { origin: ORIGIN } })

        expect((await handleLogin(otherSite, deps)).status).toBe(403)
        expect((await handleLogin(noHeader, deps)).status).toBe(403)
    })

    it('locks the IP after 5 wrong passwords, even with the right one', async () => {
        for (let i = 0; i < 5; i++) expect((await handleLogin(browserPost('/api/login', { mail: MAIL, password: 'mal' }), deps)).status).toBe(401)

        expect((await handleLogin(browserPost('/api/login', { mail: MAIL, password: PASSWORD }), deps)).status).toBe(429)

        clock += 16 * 60 * 1000
        expect((await handleLogin(browserPost('/api/login', { mail: MAIL, password: PASSWORD }), deps)).status).toBe(200)
    })

    it('stores only a hash of the IP', async () => {
        await handleLogin(browserPost('/api/login', { mail: MAIL, password: 'mal' }), deps)
        expect([...deps.kv.data.keys()].join(' ')).not.toContain(deps.ip)
    })

    it('a forged or tampered cookie is not a session', async () => {
        const cookie = await login()
        const [name, value] = cookie.split('=')
        const [body] = value.split('.')

        for (const forged of [`${name}=${body}.00`, `${name}=x.y`, `${name}=`]) {
            const response = await handleSteps(request('/api/steps', { cookie: forged }), deps)
            expect(response.status).toBe(401)
        }
    })

    it('expires after 30 minutes idle and 8 hours in total', async () => {
        let cookie = await login()

        clock += 29 * 60 * 1000
        let response = await handleSteps(request('/api/steps', { cookie }), deps)
        expect(response.status).toBe(200)
        cookie = cookieOf(response)

        clock += 31 * 60 * 1000
        expect((await handleSteps(request('/api/steps', { cookie }), deps)).status).toBe(401)

        cookie = await login()
        for (let i = 0; i < 17; i++) {
            clock += 29 * 60 * 1000
            response = await handleSteps(request('/api/steps', { cookie }), deps)
            if (response.status !== 200) break
            cookie = cookieOf(response)
        }
        expect(response.status).toBe(401)
    })

    it('logout revokes every session', async () => {
        const first = await login()
        const second = await login()

        await handleLogout(browserPost('/api/logout', {}, first), deps)

        expect((await handleSteps(request('/api/steps', { cookie: second }), deps)).status).toBe(401)
    })

    it('accepts the mail with other capitals and spaces, but not another mail', async () => {
        expect((await handleLogin(browserPost('/api/login', { mail: ' YO@example.com', password: PASSWORD }), deps)).status).toBe(200)
        const other = await handleLogin(browserPost('/api/login', { mail: 'otro@example.com', password: PASSWORD }), deps)
        expect(other.status).toBe(401)
        expect((await other.json()).detail).toBe('Email o contraseña incorrectos.')
    })

    it('changing the password ends the sessions', async () => {
        const cookie = await login()
        deps.env.webPassword = 'otra-clave-muy-larga-456'
        expect((await handleSteps(request('/api/steps', { cookie }), deps)).status).toBe(401)
    })

    it('without the environment variables nothing works', async () => {
        deps.env.webPassword = ''
        expect((await handleSession(request('/api/session'), deps)).status).toBe(500)
    })
})

describe('sync of the PC', () => {
    it('signs like the Python sync (same test vector)', () => {
        expect(syncSignature('test-secret-0123456789-abcdefghijklmnop', '1764763200000', '{"days":[]}')).toBe('bc7989409f04ce734b0eea03a11a44e65fc2a67981c8e7ff39cf4b090b57dc57')
    })

    it('saves signed days and the dashboard reads them', async () => {
        const response = await handleIngest(ingest({ days: [day('2026-12-02', 9000), day('2026-12-03', 4321)] }), deps)
        expect(response.status).toBe(200)

        const cookie = await login()
        const steps = await (await handleSteps(request('/api/steps?days=3', { cookie }), deps)).json()

        expect(steps.today.date).toBe('2026-12-03')
        expect(steps.today.total).toBe(4321)
        expect(steps.today.intervals).toEqual([{ start: '08:15', steps: 4321 }])
        expect(steps.days.map((item: any) => [item.date, item.total])).toEqual([
            ['2026-12-01', null],
            ['2026-12-02', 9000],
            ['2026-12-03', 4321],
        ])
        expect(steps.last_sync_at).toBe('2026-12-03T12:00:00.000Z')
    })

    it('rejects a wrong signature, an old timestamp and a replay', async () => {
        const body = { days: [day('2026-12-03')] }

        expect((await handleIngest(ingest(body, { secret: 'otro-secreto-0123456789-abcdefghijklmn' }), deps)).status).toBe(401)
        expect((await handleIngest(ingest(body, { timestamp: String(clock - 6 * 60 * 1000) }), deps)).status).toBe(401)

        const signed = ingest(body)
        const replay = signed.clone()
        expect((await handleIngest(signed, deps)).status).toBe(200)
        expect((await handleIngest(replay, deps)).status).toBe(409)
    })

    it('validates every field before saving', async () => {
        const bad = [
            { days: [] },
            { days: [{ ...day('2026-12-03'), date: '../../etc' }] },
            { days: [{ ...day('2026-12-03'), total: -5 }] },
            { days: [{ ...day('2026-12-03'), intervals: [{ start: '25:00', steps: 1 }] }] },
            { days: [{ ...day('2026-12-03'), total: '1000' }] },
        ]

        for (const body of bad) {
            clock += 1
            expect((await handleIngest(ingest(body), deps)).status).toBe(422)
        }
        expect([...deps.kv.data.keys()].some((key) => key.startsWith('steps/'))).toBe(false)
    })

    it('adds up the steps from Monday to Sunday against the weekly goal', async () => {
        // 2026-12-03 is a Thursday: its week goes from Monday 30/11 to Sunday 06/12; Sunday 29/11 is the week before
        const body = { days: [day('2026-11-29', 50000), day('2026-11-30', 10000), day('2026-12-01', 8170), day('2026-12-02', 11801), day('2026-12-03', 2000)] }
        expect((await handleIngest(ingest(body), deps)).status).toBe(200)

        const cookie = await login()
        const { week } = await (await handleSteps(request('/api/steps?days=7', { cookie }), deps)).json()

        expect(week).toEqual({
            start: '2026-11-30',
            end: '2026-12-06',
            today: '2026-12-03',
            goal: 70000,
            total: 10000 + 8170 + 11801 + 2000,
            days: expect.any(Array),
        })
        expect(week.days.map((item: any) => [item.date, item.total])).toEqual([
            ['2026-11-30', 10000],
            ['2026-12-01', 8170],
            ['2026-12-02', 11801],
            ['2026-12-03', 2000],
            ['2026-12-04', null],
            ['2026-12-05', null],
            ['2026-12-06', null],
        ])
    })

    it('the week starts on Monday and ends on Sunday', () => {
        for (const date of ['2026-11-30', '2026-12-03', '2026-12-06']) expect(weekDates(date)[0]).toBe('2026-11-30')
        expect(weekDates('2026-12-06')[6]).toBe('2026-12-06')
        expect(weekDates('2026-12-07')[0]).toBe('2026-12-07')
    })

    it('takes the weekly goal from the environment (weekly_goal)', async () => {
        expect(parseWeeklyGoal(undefined)).toBe(70000)
        expect(parseWeeklyGoal('abc')).toBe(70000)
        expect(parseWeeklyGoal('-5')).toBe(70000)

        deps.env.weeklyGoal = parseWeeklyGoal('80000')
        await handleIngest(ingest({ days: [day('2026-12-03')] }), deps)
        const { week } = await (await handleSteps(request('/api/steps', { cookie: await login() }), deps)).json()
        expect(week.goal).toBe(80000)
    })

    it('the steps need a session', async () => {
        expect((await handleSteps(request('/api/steps'), deps)).status).toBe(401)
    })
})

describe('daily summary of Garmin', () => {
    it('keeps the known values, rounded, and leaves out the rest without losing the steps', () => {
        const [parsed] = parseIngest({
            days: [{ ...day('2026-12-03'), summary: { calories_active: 468.04, calories_workouts: 330, calories_walking: 504.44, floors: 14.59449, hr_resting: 50, stress_avg: 250, nuevo: 1, sleep_seconds: '7h' } }],
        })
        expect(parsed.summary).toEqual({ calories_active: 468, calories_workouts: 330, calories_walking: 504.4, floors: 14.6, hr_resting: 50 })
        expect(parsed.total).toBe(1000)
        expect(parseIngest({ days: [day('2026-12-03')] })[0].summary).toEqual({})
        expect(() => parseIngest({ days: [{ ...day('2026-12-03'), summary: [1, 2] }] })).toThrow('summary')
    })

    it('the dashboard gets the summary of each day, today and the day before with their hours', async () => {
        const body = { days: [{ ...day('2026-12-02', 9000), summary: { calories_active: 500 } }, { ...day('2026-12-03', 4321), summary: { hr_resting: 50 } }] }
        expect((await handleIngest(ingest(body), deps)).status).toBe(200)

        const data = await (await handleSteps(request('/api/steps?days=3', { cookie: await login() }), deps)).json()

        expect(data.today.summary).toEqual({ hr_resting: 50 })
        expect(data.previous.date).toBe('2026-12-02')
        expect(data.previous.intervals).toEqual([{ start: '08:15', steps: 9000 }])
        expect(data.days.map((item: any) => item.summary)).toEqual([{}, { calories_active: 500 }, { hr_resting: 50 }])
        expect(data.days[0].intervals).toBeUndefined()
    })
})

describe('refresh from Garmin', () => {
    it('needs a session and the same origin', async () => {
        expect((await handleRefresh(browserPost('/api/refresh', {}), deps)).status).toBe(401)
        const otherSite = request('/api/refresh', { method: 'POST', cookie: await login(), headers: { origin: 'https://evil.example', 'x-requested-with': 'garmin-tracker' } })
        expect((await handleRefresh(otherSite, deps)).status).toBe(403)
    })

    it('on Netlify, without the access the PC gives, it says what to do', async () => {
        const response = await handleRefresh(browserPost('/api/refresh', {}, await login()), deps)
        expect(response.status).toBe(502)
        expect((await response.json()).detail).toContain('sync.bat netlify')
    })

    it('on the PC it runs the sync and tells how it went', async () => {
        let runs = 0
        deps.runSync = async () => ({ ok: ++runs === 1, message: runs === 1 ? 'Sincronizados 3 días.' : 'Garmin pide el código' })
        const cookie = await login()

        const done = await handleRefresh(browserPost('/api/refresh', {}, cookie), deps)
        expect(done.status).toBe(200)
        expect(await done.json()).toEqual({ ok: true, detail: 'Sincronizados 3 días.' })

        const failed = await handleRefresh(browserPost('/api/refresh', {}, cookie), deps)
        expect(failed.status).toBe(502)
        expect((await failed.json()).detail).toBe('Garmin pide el código')
    })
})
