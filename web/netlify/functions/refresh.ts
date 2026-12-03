import type { Config, Context } from '@netlify/functions'
import { netlifyDeps } from '../lib/deps'
import { handleRefresh } from '../lib/handlers'

// On Netlify there is no sync to run (it lives on the PC): it answers so, and the page reloads what there is
export default async (request: Request, context: Context) => handleRefresh(request, netlifyDeps(context))

export const config: Config = { path: '/api/refresh', method: 'POST' }
