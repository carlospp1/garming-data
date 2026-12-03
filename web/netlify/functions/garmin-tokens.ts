import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleGarminTokens } from '../lib/handlers'

// The access to Garmin the PC gives the web once (sync.bat netlify), signed like an upload
export default async (request: Request, context: Context) => handleGarminTokens(request, netlifyDeps(context))

export const config: Config = { path: '/api/garmin-tokens', method: 'POST' }
