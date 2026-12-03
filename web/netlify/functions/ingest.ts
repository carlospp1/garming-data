import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleIngest } from '../lib/handlers'

export default async (request: Request, context: Context) => handleIngest(request, netlifyDeps(context))

export const config: Config = { path: '/api/ingest', method: 'POST' }
