/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { localApi } from './dev/local-api.ts'

export default defineConfig({
    // localApi: /api on this PC with the .env of the project (npm run dev); on Netlify, netlify/functions
    plugins: [react(), localApi()],
    server: {
        // The address the sync uses when the .env has no web=
        port: 8888,
        strictPort: true,
        fs: {
            // Vite's own list, plus the local data of the API (only through /api, with the login)
            deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local-data/**'],
        },
    },
    build: {
        sourcemap: false,
    },
    test: {
        environment: 'node',
        include: ['tests/**/*.test.ts'],
    },
})
