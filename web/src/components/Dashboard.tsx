import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, HistoryProgress, StepsResponse } from '../api'
import { syncedAgo } from '../lib/format'
import DaySection from './DaySection'
import HistorySection from './HistorySection'
import Icon from './Icon'
import ProfileSection from './ProfileSection'
import WeekSection from './WeekSection'
import WeeksSection from './WeeksSection'

type Notice = { kind: 'ok' | 'info' | 'error'; text: string }

const NOTICE_ICON = { ok: 'check', info: 'info', error: 'alert' } as const

export default function Dashboard({ onSessionExpired }: { onSessionExpired: () => void }) {
    const [data, setData] = useState<StepsResponse | null>(null)
    const [loading, setLoading] = useState(true)
    const [refreshing, setRefreshing] = useState(false)
    const [notice, setNotice] = useState<Notice | null>(null)
    const [, setClock] = useState(0)
    const [filling, setFilling] = useState<HistoryProgress | null>(null)
    // One filling at a time, and none again after a failure (until the page is reloaded)
    const historyRun = useRef<'idle' | 'running' | 'failed'>('idle')

    // Everything at once (90 days): the period of the history changes without waiting
    const load = useCallback(async () => {
        setLoading(true)
        try {
            setData(await api<StepsResponse>('/api/steps?days=90'))
        } catch (err) {
            if (err instanceof ApiError && err.status === 401) return onSessionExpired()
            setNotice({ kind: 'error', text: (err as Error).message })
        } finally {
            setLoading(false)
        }
    }, [onSessionExpired])

    useEffect(() => {
        load()
    }, [load])

    // The history the web has not read from Garmin yet: 14 days per request, one after another, then everything reloads
    useEffect(() => {
        if (!data?.history?.pending || historyRun.current !== 'idle') return
        historyRun.current = 'running'
        ;(async () => {
            let progress: HistoryProgress | null = data.history ?? null
            setFilling(progress)
            try {
                for (let piece = 0; piece < 10 && progress?.pending; piece++) {
                    progress = (await api<{ history: HistoryProgress | null }>('/api/history', { method: 'POST' })).history
                    setFilling(progress)
                }
                historyRun.current = 'idle'
            } catch (err) {
                historyRun.current = 'failed'
                if (err instanceof ApiError && err.status === 401) return onSessionExpired()
                setNotice({ kind: 'error', text: (err as Error).message })
            } finally {
                setFilling(null)
            }
            await load()
        })()
    }, [data, load, onSessionExpired])

    // "Sincronizado hace X min" stays true
    useEffect(() => {
        const timer = setInterval(() => setClock((tick) => tick + 1), 60_000)
        return () => clearInterval(timer)
    }, [])

    const refresh = async () => {
        setRefreshing(true)
        setNotice(null)
        try {
            const result = await api<{ ok: boolean; detail: string }>('/api/refresh', { method: 'POST' })
            setNotice({ kind: 'ok', text: result.detail })
        } catch (err) {
            if (err instanceof ApiError && err.status === 401) return onSessionExpired()
            setNotice({ kind: err instanceof ApiError && err.status === 501 ? 'info' : 'error', text: (err as Error).message })
        } finally {
            await load()
            setRefreshing(false)
        }
    }

    const busy = loading || refreshing

    return (
        <>
            <div className="toolbar">
                <p className="sync-state">
                    <Icon name="clock" size={16} />
                    {syncedAgo(data?.last_sync_at ?? null)}
                </p>
                <button type="button" className="btn btn-primary" onClick={refresh} disabled={refreshing} aria-busy={refreshing}>
                    <Icon name="refresh" size={18} className={refreshing ? 'spin' : ''} />
                    {refreshing ? 'Trayendo datos de Garmin…' : 'Actualizar desde Garmin'}
                </button>
            </div>

            <div role="status" aria-live="polite">
                {notice && (
                    <p className={`notice notice-${notice.kind}`}>
                        <Icon name={NOTICE_ICON[notice.kind]} size={18} />
                        <span>{notice.text}</span>
                    </p>
                )}
                {filling && (
                    <p className="notice notice-info">
                        <Icon name="refresh" size={18} className="spin" />
                        <span>
                            Trayendo tu histórico de Garmin: {filling.filled} de {filling.total} días…
                        </span>
                    </p>
                )}
                {/* The automatic reading of Garmin (every 15 min) failed: it says what to do */}
                {!notice && data?.garmin_error && (
                    <p className="notice notice-error">
                        <Icon name={NOTICE_ICON.error} size={18} />
                        <span>{data.garmin_error}</span>
                    </p>
                )}
            </div>

            {!data && loading && <div className="spinner" aria-label="Cargando" />}

            {data && !data.today && (
                <div className="card empty-state">
                    <Icon name="info" size={28} />
                    <p>Aún no hay datos. Pulsa “Actualizar desde Garmin” o ejecuta la sincronización en tu PC.</p>
                </div>
            )}

            {/* While it reloads, what there was stays in place, dimmed: no jumps */}
            {data?.today && (
                <div className={`content ${busy ? 'is-refreshing' : ''}`} aria-busy={busy}>
                    {data.week && <WeekSection week={data.week} history={data.days} />}
                    <DaySection today={data.today} previous={data.previous} profile={data.profile} />
                    {data.week && <WeeksSection history={data.days} week={data.week} />}
                    <HistorySection days={data.days} />
                    {data.profile && <ProfileSection profile={data.profile} today={data.today} history={data.days} />}
                </div>
            )}
        </>
    )
}
