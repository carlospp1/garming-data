/**
 * npm run dev: the API of netlify/functions inside the Vite dev server, to try everything on the PC without Netlify.
 *
 * - The mail and web_password (the login of the web) come from the .env of the project (garmin-tracker/.env), read on each request: a change in
 *   it needs no restart.
 * - The data goes to web/.local-data/ instead of Netlify Blobs.
 * - The handlers are the same ones as on Netlify (netlify/lib/handlers.ts); only the dependencies change.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import path from 'node:path'
import type { Plugin } from 'vite'

type Handler = (request: Request, deps: unknown) => Promise<Response>
type SyncResult = { ok: boolean; message: string }

// Same paths and methods as the config of each file of netlify/functions
const ROUTES: Record<string, { method: string; handler: string }> = {
    '/api/session': { method: 'GET', handler: 'handleSession' },
    '/api/login': { method: 'POST', handler: 'handleLogin' },
    '/api/logout': { method: 'POST', handler: 'handleLogout' },
    '/api/steps': { method: 'GET', handler: 'handleSteps' },
    '/api/ingest': { method: 'POST', handler: 'handleIngest' },
    '/api/refresh': { method: 'POST', handler: 'handleRefresh' },
    '/api/history': { method: 'POST', handler: 'handleHistory' },
}

const SYNC_TIMEOUT_MS = 3 * 60 * 1000

/**
 * The button "Actualizar": runs `python -m garmin_sync run` of sync/ (it logs in to Garmin with the same .env and
 * uploads to this web). Without a console: if Garmin asks for the MFA code it says so instead of waiting.
 * Several clicks at once share one run.
 */
function syncRunner(syncDir: string): () => Promise<SyncResult> {
    let running: Promise<SyncResult> | null = null

    const run = () =>
        new Promise<SyncResult>((resolve) => {
            const python = path.join(syncDir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
            if (!existsSync(python)) {
                return resolve({ ok: false, message: 'El sincronizador no está instalado: ejecuta npm run sync una vez desde la terminal.' })
            }

            // UTF-8: without a console, Python on Windows writes in the ANSI code page ("d�as")
            const child = spawn(python, ['-m', 'garmin_sync', 'run'], {
                cwd: syncDir,
                env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
            })
            let output = ''
            child.stdout.on('data', (chunk) => (output += chunk))
            child.stderr.on('data', (chunk) => (output += chunk))
            const timer = setTimeout(() => child.kill(), SYNC_TIMEOUT_MS)

            child.on('error', (error) => {
                clearTimeout(timer)
                resolve({ ok: false, message: `No se pudo ejecutar el sincronizador: ${error.message}` })
            })
            child.on('close', (code) => {
                clearTimeout(timer)
                const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
                const message = lines[lines.length - 1] ?? (code === 0 ? 'Sincronizado.' : 'El sincronizador falló sin mensaje.')
                resolve({ ok: code === 0, message })
            })
        })

    return () => {
        running ??= run().finally(() => (running = null))
        return running
    }
}

/** KEY=value lines, like dotenv and like parse_env of the sync (sync/garmin_sync/settings.py). Keys in lowercase. */
export function parseEnv(text: string): Record<string, string> {
    const values: Record<string, string> = {}
    for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/.exec(line)
        if (!match) continue
        let value = match[2].trim()
        const quote = value[0]
        if ((quote === '"' || quote === "'" || quote === '`') && value.indexOf(quote, 1) > 0) {
            value = value.slice(1, value.indexOf(quote, 1))
            if (quote === '"') value = value.replace(/\\n/g, '\n')
        } else {
            value = value.split('#')[0].trim()
        }
        values[match[1].toLowerCase()] = value
    }
    return values
}

/** A JSON file as the key-value store (only for this PC: small data, one process). */
function fileKV(file: string) {
    const read = (): Record<string, unknown> => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})

    return {
        async get<T>(key: string): Promise<T | null> {
            const data = read()
            return key in data ? (data[key] as T) : null
        },
        async set(key: string, value: unknown): Promise<void> {
            const data = read()
            data[key] = value
            mkdirSync(path.dirname(file), { recursive: true })
            writeFileSync(file, JSON.stringify(data, null, 2))
        },
    }
}

function readRaw(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => resolve(Buffer.concat(chunks)))
        req.on('error', reject)
    })
}

export function localApi(): Plugin {
    return {
        name: 'garmin-tracker-local-api',
        apply: 'serve',
        configureServer(server) {
            if (process.env.VITEST) return

            const envFile = path.resolve(server.config.root, '..', '.env')
            const kv = fileKV(path.resolve(server.config.root, '.local-data', 'blobs.json'))
            const runSync = syncRunner(path.resolve(server.config.root, '..', 'sync'))

            server.middlewares.use(async (req, res, next) => {
                const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
                if (!url.pathname.startsWith('/api/')) return next()

                const send = (response: Response) =>
                    response.arrayBuffer().then((body) => {
                        res.statusCode = response.status
                        response.headers.forEach((value, key) => res.setHeader(key, value))
                        res.end(Buffer.from(body))
                    })

                const route = ROUTES[url.pathname]
                if (!route || route.method !== req.method) {
                    return send(Response.json({ detail: 'No encontrado.' }, { status: 404 }))
                }

                try {
                    const handlers = await server.ssrLoadModule('/netlify/lib/handlers.ts')
                    const values = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}

                    const headers = new Headers()
                    for (const [key, value] of Object.entries(req.headers)) {
                        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value)
                    }
                    const body = req.method === 'GET' ? undefined : new Uint8Array(await readRaw(req))
                    const request = new Request(url, { method: req.method, headers, body })

                    const deps = {
                        kv,
                        env: { mail: values.mail ?? '', webPassword: values.web_password ?? '', weeklyGoal: handlers.parseWeeklyGoal(values.weekly_goal) },
                        ip: req.socket.remoteAddress ?? '',
                        now: () => Date.now(),
                        runSync,
                    }
                    await send(await (handlers[route.handler] as Handler)(request, deps))
                } catch (error) {
                    server.config.logger.error(`API ${url.pathname}: ${(error as Error).stack ?? error}`)
                    await send(Response.json({ detail: 'Error interno (mira la terminal de npm run dev).' }, { status: 500 }))
                }
            })

            server.httpServer?.once('listening', () => {
                const found = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}
                const state = !existsSync(envFile) ? 'no existe' : found.mail && found.web_password ? 'mail y web_password: OK' : 'falta mail o web_password'
                server.config.logger.info(`  API local con ${envFile} (${state})`)
            })
        },
    }
}
