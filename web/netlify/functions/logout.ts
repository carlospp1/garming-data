import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleLogout } from '../lib/handlers'

export default async (request: Request, context: Context) => handleLogout(request, netlifyDeps(context))

export const config: Config = { path: '/api/logout', method: 'POST' }
