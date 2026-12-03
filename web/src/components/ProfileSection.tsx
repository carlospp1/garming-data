import type { DayBrief, DayFull, Profile } from '../api'
import { dec, fixed, int } from '../lib/format'
import { ageOn, KCAL_PER_KG_M, kcalPer1000Steps, measuredStride, restingCalories, STRIDE_FACTOR, strideFromHeight, walkingCalories } from '../metrics'
import Icon from './Icon'

/** The data of Garmin's profile and the estimate of the calories of walking, step by step with today's numbers. */
export default function ProfileSection({ profile, today, history }: { profile: Profile; today: DayFull; history: DayBrief[] }) {
    const age = profile.birth_date ? ageOn(profile.birth_date, today.date) : null
    const stride = strideFromHeight(profile)
    const per1000 = kcalPer1000Steps(profile)
    const measured = measuredStride(history)
    const walking = walkingCalories(today.summary)
    // The steps the estimate used: the day's without workouts; else the day's minus those of workouts (from the estimate)
    const walkingSteps = walking === null ? null : !today.summary.calories_workouts ? today.total : Math.round(walking / (KCAL_PER_KG_M * profile.weight_kg * stride))
    const resting = age === null ? null : restingCalories(profile, age)
    // Garmin's resting calories of a whole day: yesterday's (today's are still adding up)
    const yesterday = history.filter((day) => day.date < today.date).at(-1)

    return (
        <section className="section" aria-labelledby="profile-title">
            <div className="section-head">
                <h2 id="profile-title">Tu perfil y las calorías</h2>
            </div>
            <div className="profile">
                <article className="card">
                    <h3 className="card-title">Tus datos en Garmin</h3>
                    <dl className="profile-data">
                        {age !== null && (
                            <div>
                                <dt>Edad</dt>
                                <dd>{age} años</dd>
                            </div>
                        )}
                        <div>
                            <dt>Sexo</dt>
                            <dd>{profile.sex === 'male' ? 'Hombre' : 'Mujer'}</dd>
                        </div>
                        <div>
                            <dt>Altura</dt>
                            <dd>{fixed(profile.height_cm / 100, 2)} m</dd>
                        </div>
                        <div>
                            <dt>Peso</dt>
                            <dd>{dec(profile.weight_kg)} kg</dd>
                        </div>
                        {profile.vo2max !== undefined && (
                            <div>
                                <dt>VO2 máx.</dt>
                                <dd>{profile.vo2max}</dd>
                            </div>
                        )}
                        {profile.lt_hr !== undefined && (
                            <div>
                                <dt>FC umbral</dt>
                                <dd>{profile.lt_hr} ppm</dd>
                            </div>
                        )}
                    </dl>
                    <p className="muted small">Si algo no es correcto, cámbialo en la app Garmin Connect (Perfil → Configuración de usuario): la web lo coge en la siguiente actualización.</p>
                </article>

                <article className="card">
                    <h3 className="card-title">Cómo se calculan las calorías caminando</h3>
                    <ol className="steps-calc">
                        <li>
                            <span>Zancada por tu altura</span>
                            <strong>
                                {int(profile.height_cm)} cm × {fixed(STRIDE_FACTOR[profile.sex], 3)} = {fixed(stride * 100, 1)} cm
                            </strong>
                        </li>
                        {walkingSteps !== null && walking !== null && (
                            <>
                                <li>
                                    <span>Pasos caminando hoy {today.summary.calories_workouts ? '(sin los de entrenos)' : ''}</span>
                                    <strong>{int(walkingSteps)} pasos</strong>
                                </li>
                                <li>
                                    <span>Distancia</span>
                                    <strong>
                                        {int(walkingSteps)} × {fixed(stride, 3)} m = {fixed((walkingSteps * stride) / 1000, 2)} km
                                    </strong>
                                </li>
                                <li>
                                    <span>Gasto caminando en llano (ACSM)</span>
                                    <strong>
                                        0,0005 × {dec(profile.weight_kg)} kg × {int(walkingSteps * stride)} m = {int(walking)} kcal
                                    </strong>
                                </li>
                            </>
                        )}
                    </ol>
                    <p className="calc-result">
                        <Icon name="flame" size={18} />
                        <span>
                            Unas <strong>{int(per1000)} kcal por cada 1.000 pasos</strong>, solo lo que gastas de más por caminar.
                        </span>
                    </p>
                    {measured !== null && (
                        <p className="muted small">
                            Garmin mide tu zancada real en {fixed(measured, 2)} m (últimos 14 días). Con ella saldrían unas {int(kcalPer1000Steps(profile, measured))} kcal por cada 1.000
                            pasos ({measured > stride ? '+' : ''}
                            {int(((measured - stride) / stride) * 100)} %). Cuestas, escaleras o ir muy rápido gastan algo más.
                        </p>
                    )}
                    {resting !== null && (
                        <p className="muted small">
                            La edad no cambia lo que cuesta caminar: cambia lo que gastas en reposo. Por tu edad, peso y altura serían unas {int(resting)} kcal al día
                            (Mifflin-St Jeor){yesterday?.summary.calories_resting !== undefined && `; Garmin contó ${int(yesterday.summary.calories_resting)} ayer`}.
                        </p>
                    )}
                </article>
            </div>
        </section>
    )
}
