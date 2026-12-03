import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleLogin } from '../lib/handlers'

export default async (request: Request, context: Context) => handleLogin(request, netlifyDeps(context))

export const config: Config = { path: '/api/login', method: 'POST' }
