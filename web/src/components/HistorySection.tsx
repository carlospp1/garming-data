import { useEffect, useMemo, useState } from 'react'
import type { DayBrief } from '../api'
import { int, longDate, mediumDate, shortDate } from '../lib/format'
import { axisValue, kcalDetail, METRICS, valueLabel, walkingCalories } from '../metrics'
import Icon from './Icon'
import TimeChart from './TimeChart'

const RANGES = [7, 14, 28, 90]

/** #metrica=hr&dias=90: the view of the history stays in the address (a link or a reload keeps it). */
function fromAddress(): { metric: string; range: number } {
    const params = new URLSearchParams(window.location.hash.slice(1))
    const range = Number(params.get('dias'))
    const metric = params.get('metrica') ?? ''
    return {
        metric: METRICS.some((item) => item.key === metric) ? metric : METRICS[0].key,
        range: RANGES.includes(range) ? range : 28,
    }
}

/** Any metric over the last 7 to 90 days: the period and the metric in one row above the chart they scope. */
export default function HistorySection({ days }: { days: DayBrief[] }) {
    const [range, setRange] = useState(() => fromAddress().range)
    const [metricKey, setMetricKey] = useState(() => fromAddress().metric)
    const metric = METRICS.find((item) => item.key === metricKey) ?? METRICS[0]

    useEffect(() => {
        window.history.replaceState(null, '', `#metrica=${metricKey}&dias=${range}`)
    }, [metricKey, range])

    const shown = useMemo(() => days.slice(-range), [days, range])
    const points = shown.map((day) => ({
        key: day.date,
        axis: shortDate(day.date),
        title: longDate(day.date),
        value: metric.value(day),
        // The steps of a day: also what they burned
        detail: metric.key === 'steps' ? kcalDetail(walkingCalories(day.summary)) : null,
    }))
    const values = points.filter((point) => point.value !== null) as { value: number; title: string }[]

    const mean = values.length ? values.reduce((total, point) => total + point.value, 0) / values.length : null
    const best = values.length ? values.reduce((top, point) => (point.value > top.value ? point : top)) : null
    const lowest = values.length ? values.reduce((low, point) => (point.value < low.value ? point : low)) : null
    const goal = metric.goal?.(shown) ?? null

    return (
        <section className="section" aria-labelledby="history-title">
            <div className="section-head">
                <h2 id="history-title">Histórico</h2>
                <div className="segmented" role="group" aria-label="Periodo">
                    {RANGES.map((item) => (
                        <button key={item} type="button" aria-pressed={range === item} onClick={() => setRange(item)}>
                            {item} días
                        </button>
                    ))}
                </div>
            </div>

            <div className="chips" role="group" aria-label="Qué ver">
                {METRICS.map((item) => (
                    <button key={item.key} type="button" className="chip" aria-pressed={item.key === metric.key} onClick={() => setMetricKey(item.key)}>
                        <Icon name={item.icon} size={16} />
                        {item.label}
                    </button>
                ))}
            </div>

            <article className="card">
                <h3 className="card-title">
                    {metric.label} · {shown.length ? `${mediumDate(shown[0].date)} – ${mediumDate(shown[shown.length - 1].date)}` : 'sin datos'}
                </h3>

                {values.length > 0 && mean !== null && best && lowest ? (
                    <dl className="history-stats">
                        <div>
                            <dt>Media</dt>
                            <dd>{metric.format(mean)}</dd>
                        </div>
                        {metric.total && (
                            <div>
                                <dt>Total</dt>
                                <dd>{metric.format(values.reduce((total, point) => total + point.value, 0))}</dd>
                            </div>
                        )}
                        <div>
                            <dt>{metric.kind === 'line' ? 'Máximo' : 'Mejor día'}</dt>
                            <dd>
                                {metric.format(best.value)} <span className="muted">· {best.title}</span>
                            </dd>
                        </div>
                        {metric.kind === 'line' && (
                            <div>
                                <dt>Mínimo</dt>
                                <dd>
                                    {metric.format(lowest.value)} <span className="muted">· {lowest.title}</span>
                                </dd>
                            </div>
                        )}
                        {goal && metric.kind === 'bar' && (
                            <div>
                                <dt>Días con el objetivo</dt>
                                <dd>
                                    {/* Each day against its own goal: Garmin moves the step goal day by day */}
                                    {int(
                                        shown.filter((day) => {
                                            const value = metric.value(day)
                                            const own = metric.key === 'steps' ? day.goal : goal
                                            return value !== null && !!own && value >= own
                                        }).length,
                                    )}{' '}
                                    de {int(values.length)}
                                </dd>
                            </div>
                        )}
                    </dl>
                ) : (
                    <p className="muted">Sin datos de {metric.label.toLowerCase()} en este periodo. Si acabas de añadirlo, pulsa Actualizar desde Garmin.</p>
                )}

                <TimeChart
                    label={`${metric.label} por día`}
                    kind={metric.kind}
                    points={points}
                    format={metric.format}
                    axisFormat={(value) => axisValue(metric, value)}
                    labelFormat={(value) => valueLabel(metric, value)}
                    goal={goal ? { value: goal, label: `Objetivo ${axisValue(metric, goal)}` } : null}
                    labelEvery={range > 28 ? 14 : range > 14 ? 4 : range > 7 ? 2 : 1}
                    height={280}
                />
            </article>
        </section>
    )
}
