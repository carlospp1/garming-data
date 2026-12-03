/**
 * Keys derived from the password (scrypt), HMAC signatures and constant-time comparisons, with node:crypto only.
 */
import { createHash, createHmac, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'

// Same parameters as derived_secret() of the sync (sync/garmin_sync/settings.py)
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 32 }
// 128 * N * r = 32 MB: above Node's default maxmem
const SCRYPT_MAXMEM = 64 * 1024 * 1024

/**
 * A secret for one purpose ('session', 'sync'), derived from the mail and the password of the .env: the web and the
 * sync of the PC get the same one without sharing anything else. scrypt: slow to guess the password from it.
 */
export function deriveSecret(purpose: string, mail: string, password: string): Promise<string> {
    const salt = `garmin-tracker:${purpose}:${normalizeMail(mail)}`
    return new Promise((resolve, reject) => {
        scryptCallback(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT_MAXMEM }, (error, key) =>
            error ? reject(error) : resolve(key.toString('hex')),
        )
    })
}

export function normalizeMail(mail: string): string {
    return mail.trim().toLowerCase()
}

export function hmac(secret: string, data: string): string {
    return createHmac('sha256', secret).update(data).digest('hex')
}

export function sha256(data: string): string {
    return createHash('sha256').update(data).digest('hex')
}

/** Constant-time comparison of two strings. */
export function safeEqual(a: string, b: string): boolean {
    const left = Buffer.from(a)
    const right = Buffer.from(b)
    return left.length === right.length && timingSafeEqual(left, right)
}

/** Constant-time and without telling the length: for what the user types against the stored one. */
export function sameSecret(typed: string, stored: string): boolean {
    return safeEqual(sha256(typed), sha256(stored))
}
