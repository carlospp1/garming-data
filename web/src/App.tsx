import { useEffect, useState } from 'react'
import { api } from './api'
import Dashboard from './components/Dashboard'
import Icon from './components/Icon'
import Login from './components/Login'

type Status = 'loading' | 'login' | 'app'

export default function App() {
    const [status, setStatus] = useState<Status>('loading')
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        api<{ authenticated: boolean }>('/api/session')
            .then((session) => setStatus(session.authenticated ? 'app' : 'login'))
            .catch((err: Error) => {
                setError(err.message)
                setStatus('login')
            })
    }, [])

    const logout = async () => {
        await api('/api/logout', { method: 'POST' }).catch(() => undefined)
        setStatus('login')
    }

    return (
        <>
            <header className="topbar">
                <div className="brand">
                    <span className="brand-mark" aria-hidden="true">
                        <Icon name="footprints" size={18} />
                    </span>
                    Garmin Tracker
                </div>
                {status === 'app' && (
                    <button type="button" className="btn btn-ghost" onClick={logout}>
                        <Icon name="logout" size={18} />
                        Salir
                    </button>
                )}
            </header>
            <main className="container">
                {error && status !== 'app' && (
                    <div className="alert" role="alert">
                        {error}
                    </div>
                )}
                {status === 'loading' && <div className="spinner" aria-label="Cargando" />}
                {status === 'login' && (
                    <Login
                        onLoggedIn={() => {
                            setError(null)
                            setStatus('app')
                        }}
                    />
                )}
                {status === 'app' && <Dashboard onSessionExpired={() => setStatus('login')} />}
            </main>
        </>
    )
}
