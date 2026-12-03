import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleSteps } from '../lib/handlers'

export default async (request: Request, context: Context) => handleSteps(request, netlifyDeps(context))

export const config: Config = { path: '/api/steps', method: 'GET' }
