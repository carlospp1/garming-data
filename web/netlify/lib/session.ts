/**
 * Session in a signed cookie (HMAC-SHA256): __Host- prefix, HttpOnly, Secure, SameSite=Strict.
 * v: session version (logout bumps it and every older cookie stops working); iat: login time (8 h max);
 * seen: last request (30 min idle). Times in seconds.
 */
import { hmac, safeEqual } from './crypto'

export const COOKIE_NAME = '__Host-gt_session'
export const SESSION_MAX_AGE = 8 * 60 * 60
export const SESSION_IDLE = 30 * 60

export interface SessionPayload {
    v: number
    iat: number
    seen: number
}

export function createSessionToken(secret: string, payload: SessionPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
    return `${body}.${hmac(secret, body)}`
}

/** The payload when the signature is right and the session has not expired; null otherwise. */
export function readSessionToken(secret: string, token: string, version: number, now: number): SessionPayload | null {
    const [body, signature] = token.split('.')
    if (!body || !signature || !safeEqual(signature, hmac(secret, body))) return null

    let payload: SessionPayload
    try {
        payload = JSON.parse(Buffer.from(body, 'base64url').toString())
    } catch {
        return null
    }

    if (payload.v !== version) return null
    if (now - payload.iat > SESSION_MAX_AGE || now - payload.seen > SESSION_IDLE) return null

    return payload
}

export function sessionCookie(token: string, maxAge: number): string {
    return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`
}

export function clearSessionCookie(): string {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
}

export function readCookie(request: Request, name: string): string | null {
    const header = request.headers.get('cookie') || ''
    for (const part of header.split(';')) {
        const [key, ...value] = part.trim().split('=')
        if (key === name) return value.join('=')
    }
    return null
}
