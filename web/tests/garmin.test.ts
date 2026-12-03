import { beforeEach, describe, expect, it } from 'vitest'
import { expiresAt, parseTokens, seal, unseal, walkingCalories } from '../netlify/lib/garmin'
import { Deps, handleCron, handleGarminTokens, handleRefresh, handleSteps, syncSignature } from '../netlify/lib/handlers'
import { memoryKV } from '../netlify/lib/store'

const ORIGIN = 'https://garmin.example'
const MAIL = 'yo@example.com'
const PASSWORD = 'una-clave-muy-larga-123'
const SYNC_SECRET = 'a0013cacd880f2915cf26d5186c4c7dc8c6b4e093b37ccbc038d6610600241d3'
const NOW = Date.parse('2026-12-03T12:00:00Z') // 13:00 in Madrid

const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp: Math.floor(exp / 1000) })).toString('base64url')}.y`
const GARMIN_PASSWORD = 'garmin-ok-1234'
const TOKENS = { di_token: jwt(NOW + 20 * 3600_000), di_refresh_token: 'refresh-1', di_client_id: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2' }

/** Garmin Connect as seen by the web: it answers the API with the right Bearer token and rotates on refresh. */
function fakeGarmin() {
    const state = { token: TOKENS.di_token, refresh: 'refresh-1', refreshes: 0, logins: 0, calls: [] as string[] }
    const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input))
        const headers = new Headers(init?.headers)
        state.calls.push(url.pathname)
        if (url.hostname === 'sso.garmin.com' && url.pathname === '/mobile/sso/en_US/sign-in') {
            return new Response('<html></html>', { headers: [['set-cookie', 'SESSION=abc; Path=/; Secure'], ['set-cookie', '__cf_bm=xyz; Path=/']] })
        }
        if (url.hostname === 'sso.garmin.com' && url.pathname === '/mobile/api/login') {
            const sent = JSON.parse(String(init?.body))
            if (!headers.get('cookie')?.includes('SESSION=abc')) return new Response('', { status: 429 })
            if (sent.username !== MAIL || sent.password !== GARMIN_PASSWORD) return Response.json({ responseStatus: { type: 'INVALID_USERNAME_PASSWORD' } })
            state.logins++
            return Response.json({ responseStatus: { type: 'SUCCESSFUL' }, serviceTicketId: 'ST-1' })
        }
        if (url.hostname === 'diauth.garmin.com' && new URLSearchParams(String(init?.body)).get('service_ticket') === 'ST-1') {
            state.token = jwt(NOW + 27 * 3600_000)
            state.refresh = 'refresh-login'
            return Response.json({ access_token: state.token, refresh_token: state.refresh })
        }
        if (url.hostname === 'diauth.garmin.com') {
            const body = new URLSearchParams(String(init?.body))
            if (body.get('refresh_token') !== state.refresh) return Response.json({ error: 'invalid_grant' }, { status: 400 })
            state.refreshes++
            state.token = jwt(NOW + 27 * 3600_000)
            state.refresh = `refresh-${state.refreshes + 1}`
            return Response.json({ access_token: state.token, refresh_token: state.refresh })
        }
        if (headers.get('authorization') !== `Bearer ${state.token}`) return new Response('', { status: 401 })
        if (headers.get('user-agent') !== 'GCM-Android-5.23') return new Response('', { status: 403 })
        const path = url.pathname
        if (path === '/userprofile-service/socialProfile') return Response.json({ displayName: 'persona' })
        if (path.startsWith('/usersummary-service/stats/steps/daily/'))
            return Response.json([
                { calendarDate: '2026-12-02', totalSteps: 9000, stepGoal: 8000, totalDistance: 7000 },
                { calendarDate: '2026-12-03', totalSteps: 4321, stepGoal: 8000, totalDistance: 3150 },
            ])
        if (path === '/activitylist-service/activities/search/activities')
            return Response.json([{ startTimeLocal: '2026-12-03 19:00:00', activityType: { typeKey: 'treadmill_running' }, calories: 150, bmrCalories: 20, steps: 1321 }])
        if (path === '/userprofile-service/userprofile/user-settings') return Response.json({ userData: { weight: 92400, height: 172, gender: 'MALE' } })
        if (path === '/usersummary-service/usersummary/daily/persona') return Response.json({ activeKilocalories: 468, averageStressLevel: -1, restingHeartRate: 50 })
        if (path === '/wellness-service/wellness/dailySummaryChart/persona')
            return Response.json([
                { startGMT: `${url.searchParams.get('date')}T07:15:00.0`, steps: 500 },
                { startGMT: `${url.searchParams.get('date')}T07:30:00.0`, steps: 0 },
            ])
        return new Response('', { status: 404 })
    }
    return { state, fetcher: fetcher as typeof fetch }
}

let deps: Deps & { kv: ReturnType<typeof memoryKV> }
let garmin: ReturnType<typeof fakeGarmin>
let clock: number

beforeEach(() => {
    clock = NOW
    garmin = fakeGarmin()
    deps = { kv: memoryKV(), env: { mail: MAIL, webPassword: PASSWORD }, ip: '203.0.113.7', now: () => clock, fetch: garmin.fetcher }
})

function signed(path: string, body: unknown, { timestamp = String(clock), secret = SYNC_SECRET } = {}) {
    const raw = JSON.stringify(body)
    return new Request(`${ORIGIN}${path}`, {
        method: 'POST',
        body: raw,
        headers: { 'content-type': 'application/json', 'x-sync-timestamp': timestamp, 'x-sync-signature': syncSignature(secret, timestamp, raw) },
    })
}

async function login(): Promise<string> {
    const { handleLogin } = await import('../netlify/lib/handlers')
    const response = await handleLogin(
        new Request(`${ORIGIN}/api/login`, { method: 'POST', body: JSON.stringify({ password: PASSWORD }), headers: { origin: ORIGIN, 'x-requested-with': 'garmin-tracker' } }),
        deps,
    )
    return (response.headers.get('set-cookie') ?? '').split(';')[0]
}

const refresh = async (cookie: string) =>
    handleRefresh(new Request(`${ORIGIN}/api/refresh`, { method: 'POST', headers: { cookie, origin: ORIGIN, 'x-requested-with': 'garmin-tracker' } }), deps)

describe('the access the PC gives the web', () => {
    it('only signed by the PC, and kept encrypted', async () => {
        expect((await handleGarminTokens(signed('/api/garmin-tokens', TOKENS, { secret: 'otra' }), deps)).status).toBe(401)
        expect((await handleGarminTokens(signed('/api/garmin-tokens', { di_token: 'x' }), deps)).status).toBe(422)
        expect((await handleGarminTokens(signed('/api/garmin-tokens', TOKENS), deps)).status).toBe(200)

        const stored = JSON.stringify(deps.kv.data.get('garmin/tokens'))
        expect(stored).not.toContain('refresh-1')
        expect(unseal(SYNC_SECRET, deps.kv.data.get('garmin/tokens') as any)).toEqual(TOKENS)
        expect(unseal('otra-clave', deps.kv.data.get('garmin/tokens') as any)).toBeNull()
    })

    it('a repeated request is rejected', async () => {
        const request = signed('/api/garmin-tokens', TOKENS)
        expect((await handleGarminTokens(request.clone(), deps)).status).toBe(200)
        expect((await handleGarminTokens(request, deps)).status).toBe(409)
    })

    it('tokens: three strings of a sane size', () => {
        expect(parseTokens(TOKENS)).toEqual(TOKENS)
        expect(parseTokens({ ...TOKENS, di_client_id: 5 })).toBeNull()
        expect(parseTokens({ ...TOKENS, di_token: 'x'.repeat(9000) })).toBeNull()
        expect(expiresAt(jwt(NOW))).toBe(NOW)
        expect(expiresAt('no-jwt')).toBe(0)
        expect(seal(SYNC_SECRET, TOKENS).iv).not.toBe(seal(SYNC_SECRET, TOKENS).iv)
    })
})

describe('the web reads Garmin by itself', () => {
    it('the button brings the last days, as the PC builds them', async () => {
        await handleGarminTokens(signed('/api/garmin-tokens', TOKENS), deps)
        const cookie = await login()

        const response = await refresh(cookie)
        expect(response.status).toBe(200)
        expect((await response.json()).detail).toBe('Actualizado desde Garmin. Hoy: 4.321 pasos.')

        const today = deps.kv.data.get('steps/day/2026-12-03') as any
        expect(today.total).toBe(4321)
        expect(today.intervals).toEqual([{ start: '08:15', steps: 500 }]) // GMT to Madrid, empty ones out
        // 4.321 steps minus the 1.321 of the treadmill; Garmin's "no data" (-1) left out
        expect(today.summary).toEqual({ calories_active: 468, hr_resting: 50, calories_workouts: 130, calories_walking: walkingCalories(3000, 92.4, 172, true) })
        expect((deps.kv.data.get('steps/day/2026-12-01') as any).total).toBe(0)

        const data = await (await handleSteps(new Request(`${ORIGIN}/api/steps?days=3`, { headers: { cookie } }), deps)).json()
        expect(data.today.date).toBe('2026-12-03')
        expect(data.garmin_error).toBeNull()
    })

    it('refreshes the token near its end and keeps the new one', async () => {
        await handleGarminTokens(signed('/api/garmin-tokens', { ...TOKENS, di_token: jwt(NOW + 10 * 60_000) }), deps)
        garmin.state.token = jwt(NOW + 10 * 60_000)

        expect((await handleCron(deps))?.ok).toBe(true)
        expect(garmin.state.refreshes).toBe(1)
        expect(unseal(SYNC_SECRET, deps.kv.data.get('garmin/tokens') as any)?.di_refresh_token).toBe('refresh-2')

        expect((await handleCron(deps))?.ok).toBe(true)
        expect(garmin.state.refreshes).toBe(1) // the new one lasts: no refresh each time
    })

    it('a token Garmin no longer takes: refreshed once and retried', async () => {
        await handleGarminTokens(signed('/api/garmin-tokens', TOKENS), deps)
        garmin.state.token = 'otro' // revoked by Garmin

        expect((await handleCron(deps))?.ok).toBe(true)
        expect(garmin.state.refreshes).toBe(1)
    })

    it('when Garmin cuts the access and there is no password, the dashboard says what to do', async () => {
        await handleGarminTokens(signed('/api/garmin-tokens', TOKENS), deps)
        garmin.state.token = 'otro'
        garmin.state.refresh = 'otro' // the refresh token too

        const result = await handleCron(deps)
        expect(result?.ok).toBe(false)
        expect(result?.message).toContain('variable password')

        const data = await (await handleSteps(new Request(`${ORIGIN}/api/steps?days=3`, { headers: { cookie: await login() } }), deps)).json()
        expect(data.garmin_error).toContain('variable password')
    })

    it('with the password of Garmin, the web logs in by itself: no PC', async () => {
        deps.env.garminPassword = GARMIN_PASSWORD
        expect((await handleCron(deps))?.ok).toBe(true)
        expect(garmin.state.logins).toBe(1)
        expect((deps.kv.data.get('steps/day/2026-12-03') as any).total).toBe(4321)
        expect(JSON.stringify([...deps.kv.data.values()])).not.toContain(GARMIN_PASSWORD)

        expect((await handleCron(deps))?.ok).toBe(true)
        expect(garmin.state.logins).toBe(1) // its tokens from then on
    })

    it('and logs in again when Garmin cuts the access', async () => {
        deps.env.garminPassword = GARMIN_PASSWORD
        await handleGarminTokens(signed('/api/garmin-tokens', TOKENS), deps)
        garmin.state.token = 'otro'
        garmin.state.refresh = 'otro'

        expect((await handleCron(deps))?.ok).toBe(true)
        expect(garmin.state.logins).toBe(1)
    })

    it('a wrong password: says so, and does not insist for an hour', async () => {
        deps.env.garminPassword = 'mal'
        expect((await handleCron(deps))?.message).toContain('no acepta el mail o la contraseña')
        expect((await handleCron(deps))?.message).toContain('se reintenta en 60 min')
        expect(garmin.state.calls.filter((path) => path === '/mobile/api/login')).toHaveLength(1)

        clock += 61 * 60_000
        deps.env.garminPassword = GARMIN_PASSWORD
        expect((await handleCron(deps))?.ok).toBe(true)
    })

    it('fills the 90 days of history, 14 older days on each run', async () => {
        deps.env.garminPassword = GARMIN_PASSWORD
        await handleCron(deps)
        expect(deps.kv.data.get('garmin/history_from')).toBe('2026-11-17') // 3 days + 14 before them
        expect(deps.kv.data.has('steps/day/2026-11-17')).toBe(true)

        for (let run = 0; run < 10; run++) await handleCron(deps)
        expect(deps.kv.data.get('garmin/history_from')).toBe('2026-09-05') // 90 days ending on 3/12
        expect([...deps.kv.data.keys()].filter((key) => key.startsWith('steps/day/'))).toHaveLength(90)
    })

    it('the scheduled run waits for the access, without errors', async () => {
        expect(await handleCron(deps)).toBeNull()
        expect(garmin.state.calls).toEqual([])
    })
})

describe('the history from the dashboard', () => {
    const post = (path: string, cookie: string) => new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { cookie, origin: ORIGIN, 'x-requested-with': 'garmin-tracker' } })

    it('says how much is missing and fills it 14 days per request', async () => {
        const { handleHistory } = await import('../netlify/lib/handlers')
        deps.env.garminPassword = GARMIN_PASSWORD
        const cookie = await login()
        await refresh(cookie)

        const steps = async () => (await handleSteps(new Request(`${ORIGIN}/api/steps?days=90`, { headers: { cookie } }), deps)).json()
        expect((await steps()).history.pending).toBe(true)

        let progress = (await steps()).history
        let requests = 0
        while (progress.pending && requests < 10) {
            const response = await handleHistory(post('/api/history', cookie), deps)
            expect(response.status).toBe(200)
            progress = (await response.json()).history
            requests++
        }
        expect(progress).toEqual({ filled: 90, total: 90, pending: false })
        expect([...deps.kv.data.keys()].filter((key) => key.startsWith('steps/day/'))).toHaveLength(90)
        expect((await steps()).days).toHaveLength(90)
    })

    it('needs a session; on the PC (or without reading Garmin) there is nothing to fill', async () => {
        const { handleHistory } = await import('../netlify/lib/handlers')
        expect((await handleHistory(post('/api/history', ''), deps)).status).toBe(401)
        const response = await handleHistory(post('/api/history', await login()), deps)
        expect(await response.json()).toEqual({ history: null })
    })
})
