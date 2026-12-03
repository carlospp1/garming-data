import { KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import Icon from './Icon'

export interface Point {
    key: string
    /** under the axis */
    axis: string
    /** head of the tooltip and first column of the table */
    title: string
    /** null: no data (no mark) */
    value: number | null
    /** a second line in the tooltip and the table (the calories of some steps) */
    detail?: string | null
}

interface Props {
    /** what the chart shows: its accessible name and the header of the table */
    label: string
    points: Point[]
    /** bar: amounts per day; line: levels */
    kind: 'bar' | 'line'
    format: (value: number) => string
    axisFormat: (value: number) => string
    /** the values written over the marks; axisFormat when missing */
    labelFormat?: (value: number) => string
    goal?: { value: number; label: string } | null
    labelEvery?: number
    height?: number
}

const TOP = 24
const BOTTOM = 28
const BAR_MAX = 24
const RADIUS = 4

/** A clean step (1, 2, 2.5, 5 × 10^n) for about `count` ticks over `range`. */
function niceStep(range: number, count = 4): number {
    const raw = range / count || 1
    const power = 10 ** Math.floor(Math.log10(raw))
    const n = raw / power
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * power
}

function domain(values: number[], kind: Props['kind'], goal?: number) {
    const all = goal ? [...values, goal] : values
    const high = Math.max(...all, 0)
    if (kind === 'bar' || all.length === 0) {
        const step = niceStep(high || 1)
        return { min: 0, max: Math.max(Math.ceil(high / step) * step, step), step }
    }
    // Levels (heart rate, stress): the axis hugs the data
    const low = Math.min(...all)
    const span = high - low || Math.max(high * 0.1, 1)
    const step = niceStep(span)
    const min = Math.max(Math.floor((low - span * 0.15) / step) * step, 0)
    return { min, max: Math.ceil((high + span * 0.15) / step) * step, step }
}

/** Data-end rounded, square on the baseline. */
function barPath(x: number, y: number, width: number, base: number): string {
    const r = Math.min(RADIUS, width / 2, base - y)
    return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${base}Z`
}

/** Bars or a line over days, with a tooltip on hover and on the arrow keys, and a table view. */
export default function TimeChart({ label, points, kind, format, axisFormat, labelFormat = axisFormat, goal, labelEvery = 1, height = 240 }: Props) {
    const frame = useRef<HTMLDivElement>(null)
    const [width, setWidth] = useState(640)
    const [active, setActive] = useState<number | null>(null)
    const liveId = useId()

    useLayoutEffect(() => {
        const element = frame.current
        if (!element) return
        const observer = new ResizeObserver(([entry]) => setWidth(Math.max(Math.floor(entry.contentRect.width), 240)))
        observer.observe(element)
        return () => observer.disconnect()
    }, [])

    // Another range or metric: nothing selected
    useEffect(() => setActive(null), [points.length, label])

    const values = points.map((point) => point.value).filter((value): value is number => value !== null)
    const { min, max, step } = domain(values, kind, goal?.value)
    const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => min + index * step)

    const left = Math.max(...ticks.map((tick) => axisFormat(tick).length)) * 7 + 12
    const plotWidth = width - left - 8
    const base = height - BOTTOM
    const plotHeight = base - TOP
    const slot = plotWidth / Math.max(points.length, 1)
    const barWidth = Math.min(BAR_MAX, Math.max(slot * 0.62, 2))
    const x = (index: number) => left + index * slot + slot / 2
    // Day labels at least 44px apart, whatever the width (02/12 and 03/12 do not overlap on a phone)
    const every = Math.max(labelEvery, Math.ceil(44 / slot))
    const y = (value: number) => base - ((value - min) / (max - min || 1)) * plotHeight

    // Labelled values: all of them when they fit (7 or fewer), else only the highest and the latest
    const lastIndex = points.reduce((found, point, index) => (point.value !== null ? index : found), -1)
    const highest = values.length ? points.findIndex((point) => point.value === Math.max(...values)) : -1
    // (the latest only when it does not touch the highest: two numbers side by side would overlap)
    const labelled = new Set(points.length <= 7 ? points.map((_, index) => index) : Math.abs(highest - lastIndex) * slot < 52 ? [highest] : [highest, lastIndex])

    const linePath = points
        .map((point, index) => (point.value === null ? null : `${x(index)},${y(point.value)}`))
        .reduce<string[][]>((segments, coordinate) => {
            if (coordinate === null) segments.push([])
            else segments[segments.length - 1].push(coordinate)
            return segments
        }, [[]])
        .filter((segment) => segment.length > 0)
        .map((segment) => (segment.length === 1 ? `M${segment[0]}h0.01` : `M${segment.join('L')}`))
        .join('')

    const keyboard = (event: KeyboardEvent) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (event.key === 'Home') setActive(0)
        else if (event.key === 'End') setActive(points.length - 1)
        else if (event.key === 'Escape') setActive(null)
        else if (step) setActive((current) => Math.min(Math.max((current ?? (step > 0 ? -1 : points.length)) + step, 0), points.length - 1))
        else return
        event.preventDefault()
    }

    // Over its line, or under it when the value written over the last mark would cover it
    const lastLabelY = lastIndex >= 0 && labelled.has(lastIndex) ? y(points[lastIndex].value!) - 8 : null
    const goalLabelY = goal ? (lastLabelY !== null && Math.abs(lastLabelY - (y(goal.value) - 6)) < 14 ? y(goal.value) + 15 : y(goal.value) - 6) : 0

    const current = active === null ? null : points[active]
    const describe = (point: Point) => `${point.title}: ${point.value === null ? 'sin datos' : format(point.value)}${point.detail ? `, ${point.detail}` : ''}`
    const tooltipLeft = active === null ? 0 : Math.min(Math.max(x(active), 70), width - 70)
    const tooltipTop = current?.value != null ? y(current.value) - 10 : TOP

    return (
        <figure className="chart">
            <div className="chart-frame" ref={frame}>
                <svg
                    width={width}
                    height={height}
                    tabIndex={0}
                    role="group"
                    aria-label={`${label}. Usa las flechas para recorrer los días.`}
                    aria-describedby={liveId}
                    onKeyDown={keyboard}
                    onBlur={() => setActive(null)}
                    onPointerLeave={() => setActive(null)}
                >
                    {ticks.map((tick) => (
                        <g key={tick}>
                            <line className="grid-line" x1={left} x2={width - 8} y1={y(tick)} y2={y(tick)} />
                            <text className="axis" x={left - 8} y={y(tick)} dy="0.32em" textAnchor="end">
                                {axisFormat(tick)}
                            </text>
                        </g>
                    ))}

                    {goal && goal.value <= max && <line className="goal-line" x1={left} x2={width - 8} y1={y(goal.value)} y2={y(goal.value)} />}

                    {kind === 'bar' &&
                        points.map((point, index) =>
                            point.value === null || point.value <= min ? null : (
                                <path key={point.key} className={`bar ${active === index ? 'is-active' : ''}`} d={barPath(x(index) - barWidth / 2, y(point.value), barWidth, base)} />
                            ),
                        )}

                    {kind === 'line' && (
                        <>
                            <path className="line" d={linePath} />
                            {[lastIndex, active].map((index, order) =>
                                index === null || index < 0 || points[index].value === null ? null : (
                                    <circle key={`${order}-${index}`} className="dot" cx={x(index)} cy={y(points[index].value!)} r={4} />
                                ),
                            )}
                        </>
                    )}

                    {active !== null && kind === 'line' && <line className="crosshair" x1={x(active)} x2={x(active)} y1={TOP} y2={base} />}

                    {/* Over the marks, with its halo: a bar at the right end does not hide it */}
                    {goal && goal.value <= max && (
                        <text className="goal-label" x={width - 8} y={goalLabelY} textAnchor="end">
                            {goal.label}
                        </text>
                    )}

                    {points.map((point, index) =>
                        point.value === null || !labelled.has(index) ? null : (
                            <text key={point.key} className="value" x={x(index)} y={y(point.value) - 8} textAnchor="middle">
                                {labelFormat(point.value)}
                            </text>
                        ),
                    )}

                    {/* Every `every`-th day and the last one; a regular one closer than 44px to the last is left out */}
                    {points.map((point, index) =>
                        (index % every === 0 && (points.length - 1 - index) * slot >= 44) || index === points.length - 1 ? (
                            <text key={point.key} className={`axis ${active === index ? 'is-active' : ''}`} x={x(index)} y={base + 18} textAnchor="middle">
                                {point.axis}
                            </text>
                        ) : null,
                    )}

                    <line className="baseline" x1={left} x2={width - 8} y1={base} y2={base} />

                    {/* Hit targets: the whole column of each day, bigger than its mark */}
                    {points.map((point, index) => (
                        <rect key={point.key} className="hit" x={left + index * slot} y={TOP} width={slot} height={plotHeight} onPointerEnter={() => setActive(index)} />
                    ))}
                </svg>

                {current && (
                    <div className="tooltip" style={{ left: tooltipLeft, top: tooltipTop }} aria-hidden="true">
                        <strong>{current.value === null ? 'Sin datos' : format(current.value)}</strong>
                        {current.value !== null && current.detail && <span className="tooltip-detail">{current.detail}</span>}
                        <span>{current.title}</span>
                    </div>
                )}
                <p id={liveId} className="sr-only" aria-live="polite">
                    {current ? describe(current) : ''}
                </p>
            </div>

            <details className="table-view">
                <summary>
                    <Icon name="table" size={16} /> Ver como tabla
                </summary>
                <div className="table-scroll">
                    <table>
                        <thead>
                            <tr>
                                <th scope="col">Día</th>
                                <th scope="col">{label}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {[...points].reverse().map((point) => (
                                <tr key={point.key}>
                                    <th scope="row">{point.title}</th>
                                    <td>
                                        {point.value === null ? '—' : format(point.value)}
                                        {point.value !== null && point.detail && <span className="muted"> · {point.detail}</span>}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </figure>
    )
}
