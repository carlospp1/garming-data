import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleRefresh } from '../lib/handlers'

// On Netlify the web reads the last days from Garmin with the access the PC gave it (sync.bat netlify)
export default async (request: Request, context: Context) => handleRefresh(request, netlifyDeps(context))

export const config: Config = { path: '/api/refresh', method: 'POST' }
