import type { Config } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleCron } from '../lib/handlers'

// Every 15 minutes the web reads the last days from Garmin by itself, without the PC
export default async () => {
    const result = await handleCron(netlifyDeps())
    console.log(result ? `Garmin: ${result.message}` : 'Garmin: sin acceso todavía (sync.bat netlify)')
}

export const config: Config = { schedule: '*/15 * * * *' }
