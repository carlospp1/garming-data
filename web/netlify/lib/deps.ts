import type { Context } from '@netlify/functions'
import { parseWeeklyGoal, type Deps } from './handlers'
import { blobsKV } from './store'

/** Dependencies of the handlers on Netlify: Blobs, the site's environment variables, the client IP. */
export function netlifyDeps(context?: Context): Deps {
    return {
        kv: blobsKV(),
        env: {
            // In local, from the .env of the project (netlify dev); on Netlify, from its environment variables
            mail: process.env.mail ?? process.env.MAIL ?? '',
            // The password of the web (its login)
            webPassword: process.env.web_password ?? process.env.WEB_PASSWORD ?? '',
            weeklyGoal: parseWeeklyGoal(process.env.weekly_goal ?? process.env.WEEKLY_GOAL),
            timeZone: process.env.timezone ?? process.env.TIMEZONE ?? undefined,
            // The password of Garmin: the functions log in to Garmin with it (it never reaches the browser)
            garminPassword: process.env.password ?? process.env.PASSWORD ?? '',
        },
        // The scheduled function has no request: no IP
        ip: context?.ip ?? '',
        now: () => Date.now(),
    }
}
