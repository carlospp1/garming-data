import { useState } from 'react'
import type { DayBrief, WeekSummary } from '../api'
import { int, km, longDate, mediumDate, tick } from '../lib/format'
import { intensityMinutes, kcalDetail, walkingCalories } from '../metrics'
import Icon from './Icon'
import Meter from './Meter'
import TimeChart from './TimeChart'

const DAY_LETTERS = ['L', 'M', 'X', 'J', 'V', 'S', 'D']

const sum = (days: DayBrief[], pick: (day: DayBrief) => number | null | undefined) => days.reduce((total, day) => total + (pick(day) ?? 0), 0)

/** Days in a row reaching the daily step goal, back from the latest day (today still counts if it got there). */
export function streak(days: DayBrief[]): number {
    const met = (day: DayBrief) => day.total !== null && !!day.goal && day.total >= day.goal
    let index = days.length - 1
    if (index >= 0 && !met(days[index])) index-- // today is not over yet
    let count = 0
    while (index >= 0 && met(days[index])) {
        count++
        index--
    }
    return count
}

/** The date `days` days after an ISO date (YYYY-MM-DD). */
export function shiftDate(date: string, days: number): string {
    const moment = new Date(`${date}T00:00:00Z`)
    moment.setUTCDate(moment.getUTCDate() + days)
    return moment.toISOString().slice(0, 10)
}

/** The week `back` weeks before the current one, from the days of the history: every day of it already over. */
export function pastWeek(current: WeekSummary, history: DayBrief[], back: number): WeekSummary {
    const byDate = new Map(history.map((day) => [day.date, day]))
    const start = shiftDate(current.start, -7 * back)
    const days = Array.from({ length: 7 }, (_, index) => {
        const date = shiftDate(start, index)
        return byDate.get(date) ?? { date, total: null, goal: null, distance_m: null, summary: {} }
    })
    return { start, end: days[6].date, today: days[6].date, goal: current.goal, total: sum(days, (day) => day.total), days }
}

/** How far back the history goes: the oldest week with any day in it. */
export function oldestWeek(current: WeekSummary, history: DayBrief[]): number {
    if (!history.length) return 0
    let back = 0
    while (shiftDate(current.start, -7 * (back + 1) + 6) >= history[0].date) back++
    return back
}

const weekName = (back: number) => (back === 0 ? 'Esta semana' : back === 1 ? 'Semana pasada' : `Hace ${back} semanas`)

/** Steps from Monday to Sunday against the weekly goal: the hero of the page. The arrows go to the weeks before. */
export default function WeekSection({ week: current, history }: { week: WeekSummary; history: DayBrief[] }) {
    const [back, setBack] = useState(0)
    const oldest = oldestWeek(current, history)
    const week = back === 0 ? current : pastWeek(current, history, back)
    const past = back > 0
    const todayIndex = Math.max(
        week.days.findIndex((day) => day.date === week.today),
        0,
    )
    const daysLeft = 7 - todayIndex // counting today
    const remaining = Math.max(week.goal - week.total, 0)
    const dailyPace = week.goal / 7
    const ahead = week.total - dailyPace * todayIndex // against the pace of the days already over
    const elapsed = week.days.slice(0, todayIndex + 1)

    const intensity = sum(elapsed, (day) => intensityMinutes(day.summary))
    const garminActive = sum(elapsed, (day) => day.summary.calories_active)
    const intensityGoal = [...elapsed].reverse().find((day) => day.summary.intensity_goal)?.summary.intensity_goal ?? 0
    const floorsGoal = ([...elapsed].reverse().find((day) => day.summary.floors_goal)?.summary.floors_goal ?? 0) * 7
    const days = streak(history)

    // The week before up to the same weekday, and where this one ends at the pace of the days already over
    const byDate = new Map(history.map((day) => [day.date, day]))
    const lastWeekDays = Array.from({ length: todayIndex + 1 }, (_, index) => byDate.get(shiftDate(week.start, index - 7)))
    const lastWeekSoFar = lastWeekDays.every((day) => day && day.total !== null) ? sum(lastWeekDays as DayBrief[], (day) => day.total) : null
    // The days already over, today at least at their mean, and the days left at their mean
    const overSteps = sum(week.days.slice(0, todayIndex), (day) => day.total)
    const dayMean = todayIndex > 0 ? overSteps / todayIndex : 0
    const projection = todayIndex > 0 ? overSteps + Math.max(week.days[todayIndex].total ?? 0, dayMean) + dayMean * (6 - todayIndex) : null

    return (
        <section className="section" aria-labelledby="week-title">
            <div className="week">
                <article className="card week-hero">
                    <div className="week-head">
                        <h2 id="week-title" className="eyebrow">
                            {weekName(back)} · {mediumDate(week.start)} – {mediumDate(week.end)}
                        </h2>
                        <div className="week-nav" role="group" aria-label="Cambiar de semana">
                            {past && (
                                <button type="button" className="btn btn-ghost week-now" onClick={() => setBack(0)}>
                                    Esta semana
                                </button>
                            )}
                            <button type="button" className="btn btn-ghost btn-icon" aria-label="Semana anterior" disabled={back >= oldest} onClick={() => setBack(back + 1)}>
                                <Icon name="chevronLeft" />
                            </button>
                            <button type="button" className="btn btn-ghost btn-icon" aria-label="Semana siguiente" disabled={!past} onClick={() => setBack(back - 1)}>
                                <Icon name="chevronRight" />
                            </button>
                        </div>
                    </div>
                    <p className="hero-figure">
                        {int(week.total)} <span className="hero-unit">pasos</span>
                    </p>
                    <p className="hero-goal">
                        de {int(week.goal)} · <strong>{Math.floor((week.total / week.goal) * 100)} %</strong>
                    </p>
                    <Meter value={week.total} goal={week.goal} label="Pasos de la semana frente al objetivo" size="large" />

                    {remaining === 0 ? (
                        <p className="status status-good">
                            <Icon name="check" size={18} />
                            ¡Objetivo semanal cumplido!{week.total > week.goal && ` ${int(week.total - week.goal)} pasos de más.`}
                        </p>
                    ) : past ? (
                        <p className="status status-behind">
                            <Icon name="info" size={18} />
                            No llegaste al objetivo: faltaron {int(remaining)} pasos.
                        </p>
                    ) : (
                        <>
                            <p className="week-note">
                                Te faltan <strong>{int(remaining)}</strong> pasos
                                {daysLeft > 1 ? (
                                    <>
                                        : unos <strong>{int(Math.ceil(remaining / daysLeft))}</strong> al día hasta el domingo ({daysLeft} días contando hoy).
                                    </>
                                ) : (
                                    ' y hoy es el último día.'
                                )}
                            </p>
                            {todayIndex > 0 && (
                                <p className={`status ${ahead >= 0 ? 'status-good' : 'status-behind'}`}>
                                    <Icon name={ahead >= 0 ? 'check' : 'info'} size={18} />
                                    {ahead >= 0
                                        ? `Vas ${int(ahead)} pasos por delante del ritmo de ${int(dailyPace)} al día.`
                                        : `Vas ${int(-ahead)} pasos por detrás del ritmo de ${int(dailyPace)} al día.`}
                                </p>
                            )}
                        </>
                    )}

                    {!past && (lastWeekSoFar !== null || projection !== null) && (
                        <ul className="week-compare">
                            {lastWeekSoFar !== null && (
                                <li>
                                    <Icon name={week.total >= lastWeekSoFar ? 'trendUp' : 'trendDown'} size={16} />
                                    <span>
                                        La semana pasada a estas alturas llevabas {int(lastWeekSoFar)}:{' '}
                                        <strong>
                                            {week.total >= lastWeekSoFar ? `${int(week.total - lastWeekSoFar)} más` : `${int(lastWeekSoFar - week.total)} menos`}
                                        </strong>
                                        .
                                    </span>
                                </li>
                            )}
                            {projection !== null && (
                                <li>
                                    <Icon name="target" size={16} />
                                    <span>
                                        A tu ritmo de estos días acabarías la semana con unos <strong>{int(Math.round(projection / 100) * 100)}</strong> pasos
                                        {projection >= week.goal ? ' (objetivo cumplido).' : '.'}
                                    </span>
                                </li>
                            )}
                        </ul>
                    )}

                    {past && (
                        <p className="week-note">
                            {week.days.filter((day) => day.total !== null && !!day.goal && day.total >= day.goal).length} de 7 días cumpliendo tu objetivo diario de pasos.
                        </p>
                    )}

                    {!past && days > 1 && (
                        <p className="streak">
                            <Icon name="flame" size={18} />
                            <span>
                                <strong>{days} días seguidos</strong> cumpliendo tu objetivo diario de pasos
                            </span>
                        </p>
                    )}

                    <dl className="week-figures">
                        <div>
                            <dt>
                                <Icon name="flame" size={16} /> Calorías caminando
                            </dt>
                            <dd>
                                ≈ {int(sum(elapsed, (day) => walkingCalories(day.summary)))} kcal
                                {garminActive > 0 && <span className="muted figure-extra">Garmin cuenta {int(garminActive)} activas</span>}
                            </dd>
                        </div>
                        <div>
                            <dt>
                                <Icon name="route" size={16} /> Distancia
                            </dt>
                            <dd>{km(sum(elapsed, (day) => day.distance_m))} km</dd>
                        </div>
                        <div>
                            <dt>
                                <Icon name="zap" size={16} /> Minutos de intensidad
                            </dt>
                            <dd>
                                {int(intensity)}
                                {intensityGoal > 0 && <span className="muted"> de {int(intensityGoal)}</span>}
                            </dd>
                            {intensityGoal > 0 && <Meter value={intensity} goal={intensityGoal} label="Minutos de intensidad de la semana frente al objetivo" />}
                        </div>
                        <div>
                            <dt>
                                <Icon name="mountain" size={16} /> Pisos
                            </dt>
                            <dd>
                                {int(sum(elapsed, (day) => (day.summary.floors === undefined ? 0 : Math.floor(day.summary.floors))))}
                                {floorsGoal > 0 && <span className="muted"> de {int(floorsGoal)}</span>}
                            </dd>
                        </div>
                    </dl>
                </article>

                <article className="card">
                    <h3 className="card-title">Pasos por día</h3>
                    <TimeChart
                        label={`Pasos por día, ${weekName(back).toLowerCase()}`}
                        kind="bar"
                        points={week.days.map((day, index) => ({
                            key: day.date,
                            axis: DAY_LETTERS[index],
                            title: index > todayIndex ? `${longDate(day.date)} (por llegar)` : longDate(day.date),
                            value: index > todayIndex ? null : day.total,
                            detail: kcalDetail(walkingCalories(day.summary)),
                        }))}
                        format={(value) => `${int(value)} pasos`}
                        axisFormat={tick}
                        labelFormat={int}
                        goal={{ value: dailyPace, label: `${int(dailyPace)} al día` }}
                        height={330}
                    />
                </article>
            </div>
        </section>
    )
}
