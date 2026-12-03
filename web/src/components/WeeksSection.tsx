import type { DayBrief, WeekSummary } from '../api'
import { int, mediumDate, shortDate, tick } from '../lib/format'
import TimeChart from './TimeChart'
import { shiftDate } from './WeekSection'

export interface WeekTotal {
    start: string
    total: number
}

/** The weeks (Monday to Sunday) already over that the history covers whole, oldest first. */
export function completeWeeks(history: DayBrief[], current: WeekSummary): WeekTotal[] {
    const byDate = new Map(history.map((day) => [day.date, day]))
    const weeks: WeekTotal[] = []
    for (let start = shiftDate(current.start, -7); ; start = shiftDate(start, -7)) {
        const days = Array.from({ length: 7 }, (_, index) => byDate.get(shiftDate(start, index)))
        if (days.some((day) => !day || day.total === null)) break
        weeks.unshift({ start, total: days.reduce((total, day) => total + (day!.total ?? 0), 0) })
    }
    return weeks
}

/** Each week of the history against the weekly goal: how many met it, the mean and the best one. */
export default function WeeksSection({ history, week }: { history: DayBrief[]; week: WeekSummary }) {
    const weeks = completeWeeks(history, week)
    if (weeks.length < 2) return null

    const met = weeks.filter((item) => item.total >= week.goal).length
    const mean = weeks.reduce((total, item) => total + item.total, 0) / weeks.length
    const best = weeks.reduce((top, item) => (item.total > top.total ? item : top))
    const weekLabel = (start: string) => `${mediumDate(start)} – ${mediumDate(shiftDate(start, 6))}`

    return (
        <section className="section" aria-labelledby="weeks-title">
            <div className="section-head">
                <h2 id="weeks-title">Tus semanas</h2>
            </div>
            <article className="card">
                <dl className="history-stats">
                    <div>
                        <dt>Semanas con el objetivo</dt>
                        <dd>
                            {met} de {weeks.length}
                        </dd>
                    </div>
                    <div>
                        <dt>Media semanal</dt>
                        <dd>{int(mean)} pasos</dd>
                    </div>
                    <div>
                        <dt>Mejor semana</dt>
                        <dd>
                            {int(best.total)} <span className="muted">· {weekLabel(best.start)}</span>
                        </dd>
                    </div>
                </dl>
                <TimeChart
                    label="Pasos por semana"
                    kind="bar"
                    points={weeks.map((item) => ({ key: item.start, axis: shortDate(item.start), title: `Semana del ${weekLabel(item.start)}`, value: item.total }))}
                    format={(value) => `${int(value)} pasos`}
                    axisFormat={tick}
                    labelFormat={int}
                    goal={{ value: week.goal, label: `Objetivo ${tick(week.goal)}` }}
                    height={260}
                />
            </article>
        </section>
    )
}
