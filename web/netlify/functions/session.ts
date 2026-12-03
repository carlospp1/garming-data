import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleSession } from '../lib/handlers'

export default async (request: Request, context: Context) => handleSession(request, netlifyDeps(context))

export const config: Config = { path: '/api/session', method: 'GET' }
