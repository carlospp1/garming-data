import { FormEvent, useState } from 'react'
import { api } from '../api'

export default function Login({ onLoggedIn }: { onLoggedIn: () => void }) {
    const [password, setPassword] = useState('')
    const [error, setError] = useState<string | null>(null)
    const [sending, setSending] = useState(false)

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        setSending(true)
        setError(null)
        try {
            await api('/api/login', { method: 'POST', body: { password } })
            setPassword('')
            onLoggedIn()
        } catch (err) {
            setError((err as Error).message)
        } finally {
            setSending(false)
        }
    }

    return (
        <section className="card card-narrow">
            <h1>Entrar</h1>
            <p className="muted">Con la contraseña de la web (web_password), no la de Garmin.</p>
            {error && (
                <div className="alert" role="alert">
                    {error}
                </div>
            )}
            <form onSubmit={submit}>
                <label htmlFor="password">Contraseña</label>
                <input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    autoFocus
                    maxLength={256}
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                />
                <button type="submit" className="btn btn-primary" disabled={sending}>
                    {sending ? 'Entrando…' : 'Entrar'}
                </button>
            </form>
        </section>
    )
}
