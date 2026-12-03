/** Numbers and dates in Spanish. "always": 8.170 too (es-ES groups only from 5 digits by default). */

const integer = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0, useGrouping: 'always' })
const decimal = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1, useGrouping: 'always' })

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

export const int = (value: number) => integer.format(Math.round(value))
export const dec = (value: number) => decimal.format(value)
export const km = (meters: number) => decimal.format(meters / 1000)
/** Exactly `digits` decimals: 0,415 · 1,72 · 71,4 (where one decimal loses what matters) */
export const fixed = (value: number, digits: number) =>
    new Intl.NumberFormat('es-ES', { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: 'always' }).format(value)

/** Axis ticks: in full under 10.000, compact from there (10K, 12,5K). */
export const tick = (value: number) => (Math.abs(value) >= 10_000 ? `${decimal.format(value / 1000)}K` : int(value))

/** 23580 -> "6 h 33 min" */
export function duration(seconds: number): string {
    const minutes = Math.round(seconds / 60)
    const hours = Math.floor(minutes / 60)
    return hours ? `${hours} h ${String(minutes % 60).padStart(2, '0')} min` : `${minutes} min`
}

const parse = (date: string) => new Date(`${date}T12:00:00Z`)

/** "2026-12-03" -> "03/12" */
export const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`
/** "2026-12-03" -> "jueves 3 dic" */
export const longDate = (date: string) => {
    const day = parse(date)
    return `${WEEKDAYS[day.getUTCDay()]} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`
}
/** "2026-12-03" -> "jue 3 dic" */
export const mediumDate = (date: string) => {
    const day = parse(date)
    return `${WEEKDAYS[day.getUTCDay()].slice(0, 3)} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`
}

export function syncedAgo(iso: string | null): string {
    if (!iso) return 'Sin sincronizar'
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000)
    if (minutes < 1) return 'Sincronizado ahora mismo'
    if (minutes < 60) return `Sincronizado hace ${minutes} min`
    if (minutes < 48 * 60) return `Sincronizado hace ${Math.round(minutes / 60)} h`
    return `Sincronizado el ${new Date(iso).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
}
