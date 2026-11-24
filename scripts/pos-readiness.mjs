import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import dotenv from 'dotenv'
import { applyOwnedStack } from './lib/dev-environment.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const env = {}
for (const file of ['.env', '.env.development', '.env.local', '.env.development.local']) {
  const path = resolve(root, file)
  if (existsSync(path)) Object.assign(env, dotenv.parse(readFileSync(path)))
}
Object.assign(env, process.env)
if (env.NODE_ENV !== 'production') applyOwnedStack(env, env.PORT ?? '3000')
const checks = {
  development_environment: env.NODE_ENV !== 'production',
  sandbox_opt_in: env.POS_SANDBOX_ENABLED === 'true',
  native_identity: env.OWNED_AUTH_ENABLED === 'true',
  native_admin_data: env.OWNED_ADMIN_MENUS_ENABLED === 'true',
  native_order_data: env.OWNED_ORDER_DATA_ENABLED === 'true',
  native_payment_data: env.OWNED_PAYMENT_DATA_ENABLED === 'true',
  encryption_key_configured: /^[a-f0-9]{64}$/i.test(env.POS_ENCRYPTION_KEY ?? ''),
  square_application_id_configured: /^sandbox-[A-Za-z0-9_-]+$/.test(env.SQUARE_SANDBOX_APPLICATION_ID ?? ''),
  square_application_secret_configured: !!env.SQUARE_SANDBOX_APPLICATION_SECRET,
  sandbox_host_explicitly_allowed: (env.DEV_OUTBOUND_ALLOW_HOSTS ?? '').split(/[,\s]+/).includes('connect.squareupsandbox.com'),
  canonical_callback_origin_configured: false,
}
try {
  const url = new URL(env.POS_SANDBOX_PUBLIC_URL)
  checks.canonical_callback_origin_configured = (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost'))
    && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password
} catch { /* Report only the missing check, never the configured value. */ }
console.log(JSON.stringify({ mode: 'sandbox', checks, configurationReady: Object.values(checks).every(Boolean), credentialedAcceptance: 'not checked', productionReady: false }, null, 2))
process.exitCode = Object.values(checks).every(Boolean) ? 0 : 1
