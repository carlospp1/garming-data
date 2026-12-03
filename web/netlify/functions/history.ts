import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleHistory } from '../lib/handlers'

// One more piece of the history from Garmin: the dashboard asks for them until it has the 90 days
export default async (request: Request, context: Context) => handleHistory(request, netlifyDeps(context))

export const config: Config = { path: '/api/history', method: 'POST' }
