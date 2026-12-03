import { useState } from 'react'
import type { DayFull, Profile } from '../api'
import { duration, int, km, longDate } from '../lib/format'
import { intensityMinutes, kcalDetail, kcalPer1000Steps, stressBand, walkingCalories } from '../metrics'
import Icon from './Icon'
import Meter from './Meter'
import StatTile from './StatTile'
import TimeChart from './TimeChart'

const hour = (value: number) => String(value).padStart(2, '0')

/** The figures of one day (today or the day before) and its steps per hour. */
export default function DaySection({ today, previous, profile }: { today: DayFull; previous: DayFull | null; profile?: Profile | null }) {
    const [showing, setShowing] = useState<'today' | 'previous'>('today')
    const day = showing === 'previous' && previous ? previous : today
    const s = day.summary
    const intensity = intensityMinutes(s)
    const walking = walkingCalories(s)

    const hours = Array.from({ length: 24 }, () => 0)
    for (const interval of day.intervals) {
        const index = Number(interval.start.slice(0, 2))
        if (index >= 0 && index < 24) hours[index] += interval.steps
    }

    return (
        <section className="section" aria-labelledby="day-title">
            <div className="section-head">
                <h2 id="day-title">
                    {day === today ? 'Hoy' : 'Ayer'} <span className="section-sub">· {longDate(day.date)}</span>
                </h2>
                {previous && (
                    <div className="segmented" role="group" aria-label="Día">
                        <button type="button" aria-pressed={day === today} onClick={() => setShowing('today')}>
                            Hoy
                        </button>
                        <button type="button" aria-pressed={day !== today} onClick={() => setShowing('previous')}>
                            Ayer
                        </button>
                    </div>
                )}
            </div>

            {day === today && day.total === 0 && (
                <p className="notice notice-info">
                    <Icon name="info" size={18} />
                    <span>
                        Garmin aún no tiene pasos de hoy. Abre la app <strong>Garmin Connect</strong> en el móvil para que el reloj los envíe y pulsa{' '}
                        <strong>Actualizar desde Garmin</strong>.
                    </span>
                </p>
            )}

            <div className="tiles">
                <StatTile icon="footprints" label="Pasos" value={int(day.total)}>
                    {day.goal > 0 && (
                        <>
                            <Meter value={day.total} goal={day.goal} label="Pasos del día frente al objetivo" />
                            <span>Objetivo {int(day.goal)}</span>
                        </>
                    )}
                </StatTile>

                {walking !== null && (
                    <StatTile icon="flame" label="Calorías caminando" value={`≈ ${int(walking)}`} unit="kcal">
                        <span>
                            Estimadas con tus pasos, peso y altura
                            {s.calories_active !== undefined && ` · Garmin cuenta ${int(s.calories_active)} activas`}
                        </span>
                    </StatTile>
                )}

                <StatTile icon="route" label="Distancia" value={km(day.distance_m)} unit="km">
                    {s.active_seconds !== undefined && <span>{duration(s.active_seconds + (s.highly_active_seconds ?? 0))} en movimiento</span>}
                </StatTile>

                {s.floors !== undefined && (
                    <StatTile icon="mountain" label="Pisos subidos" value={int(Math.floor(s.floors))}>
                        {s.floors_goal ? (
                            <>
                                <Meter value={Math.floor(s.floors)} goal={s.floors_goal} label="Pisos del día frente al objetivo" />
                                <span>Objetivo {int(s.floors_goal)}</span>
                            </>
                        ) : null}
                    </StatTile>
                )}

                {intensity !== null && (
                    <StatTile icon="zap" label="Minutos de intensidad" value={int(intensity)} unit="min">
                        <span>
                            {int(s.intensity_moderate ?? 0)} moderados · {int(s.intensity_vigorous ?? 0)} intensos (cuentan doble)
                        </span>
                    </StatTile>
                )}

                {s.hr_resting !== undefined && (
                    <StatTile icon="heart" label="FC en reposo" value={int(s.hr_resting)} unit="ppm">
                        <span>
                            {s.hr_resting_7d !== undefined && `Media 7 días ${int(s.hr_resting_7d)}`}
                            {s.hr_min !== undefined && s.hr_max !== undefined && ` · mín ${int(s.hr_min)} / máx ${int(s.hr_max)}`}
                        </span>
                    </StatTile>
                )}

                {s.sleep_seconds !== undefined && s.sleep_seconds > 0 && <StatTile icon="moon" label="Sueño" value={duration(s.sleep_seconds)} />}

                {s.stress_avg !== undefined && (
                    <StatTile icon="activity" label="Estrés medio" value={int(s.stress_avg)} unit="/ 100">
                        <span>Nivel {stressBand(s.stress_avg)}</span>
                    </StatTile>
                )}

                {s.bb_now !== undefined && (
                    <StatTile icon="battery" label="Body Battery" value={int(s.bb_now)} unit="/ 100">
                        <span>
                            {s.bb_high !== undefined && `Máx ${int(s.bb_high)}`}
                            {s.bb_low !== undefined && ` · mín ${int(s.bb_low)}`}
                            {s.bb_wake !== undefined && ` · al despertar ${int(s.bb_wake)}`}
                        </span>
                    </StatTile>
                )}

                {s.spo2_avg !== undefined && (
                    <StatTile icon="droplet" label="SpO₂ media" value={int(s.spo2_avg)} unit="%">
                        {s.spo2_low !== undefined && <span>Mínimo {int(s.spo2_low)} %</span>}
                    </StatTile>
                )}
            </div>

            <article className="card">
                <h3 className="card-title">Pasos por hora</h3>
                <TimeChart
                    label={`Pasos por hora del ${longDate(day.date)}`}
                    kind="bar"
                    points={hours.map((steps, index) => ({
                        key: String(index),
                        axis: hour(index),
                        title: `${hour(index)}:00 – ${hour(index + 1 === 24 ? 0 : index + 1)}:00`,
                        value: steps || null,
                        // The estimate of the sync for these steps (the workouts of the hour are not told apart)
                        detail: profile && steps ? kcalDetail((kcalPer1000Steps(profile) * steps) / 1000) : null,
                    }))}
                    format={(value) => `${int(value)} pasos`}
                    axisFormat={int}
                    labelEvery={3}
                    height={220}
                />
            </article>
        </section>
    )
}
