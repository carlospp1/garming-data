/**
 * Key-value storage: Netlify Blobs in production, in memory in the tests.
 */
import { getStore } from '@netlify/blobs'

export interface KV {
    get<T>(key: string): Promise<T | null>
    set(key: string, value: unknown): Promise<void>
}

export function blobsKV(): KV {
    // strong: a write is visible to the next read (login attempts, session version)
    const store = getStore({ name: 'garmin-tracker', consistency: 'strong' })

    return {
        async get<T>(key: string) {
            return ((await store.get(key, { type: 'json' })) as T | null) ?? null
        },
        async set(key: string, value: unknown) {
            await store.setJSON(key, value)
        },
    }
}

export function memoryKV(): KV & { data: Map<string, unknown> } {
    const data = new Map<string, unknown>()

    return {
        data,
        async get<T>(key: string) {
            return data.has(key) ? (structuredClone(data.get(key)) as T) : null
        },
        async set(key: string, value: unknown) {
            data.set(key, structuredClone(value))
        },
    }
}
