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
const allowedHosts = new Set((env.DEV_OUTBOUND_ALLOW_HOSTS ?? '').split(/[,\s]+/))
let cloverCallbackConfigured = false
try {
  const url = new URL(env.CLOVER_SANDBOX_PUBLIC_URL)
  cloverCallbackConfigured = url.protocol === 'https:' && url.pathname === '/'
    && !url.search && !url.hash && !url.username && !url.password
} catch { /* Report only readiness, never the configured address. */ }
const providerConfiguration = {
  square: { adapterImplemented: true, serverConfigurationReady: Object.values(checks).every(Boolean) },
  toast: { adapterImplemented: true, assignedSandboxHostPresent: /^https:\/\/[a-z0-9.-]*sandbox[a-z0-9.-]*\.toasttab\.com\/?$/i.test(env.TOAST_SANDBOX_ORIGIN ?? '') },
  clover: { adapterImplemented: true, testTokenPresent: !!env.CLOVER_SANDBOX_ACCESS_TOKEN,
    testMerchantPresent: /^[A-Z0-9]{13}$/.test(env.CLOVER_SANDBOX_MERCHANT_ID ?? ''), apiHostAllowed: allowedHosts.has('apisandbox.dev.clover.com'),
    oauthApplicationIdPresent: /^[A-Za-z0-9]{13}$/.test(env.CLOVER_SANDBOX_APPLICATION_ID ?? ''),
    oauthApplicationSecretPresent: !!env.CLOVER_SANDBOX_APPLICATION_SECRET,
    oauthHttpsCallbackConfigured: cloverCallbackConfigured },
  simphony: { adapterImplemented: true, labConfirmed: env.SIMPHONY_SANDBOX_CONFIRMED === 'true',
    assignedLabOriginPresent: /^https:\/\/[a-z0-9.-]+\.oraclecloud\.com$/.test(env.SIMPHONY_SANDBOX_ORIGIN ?? ''),
    localAcceptanceCredentialPresent: !!env.SIMPHONY_SANDBOX_CREDENTIAL_JSON },
  par: { adapterImplemented: true, testStoreConfirmed: env.PAR_SANDBOX_CONFIRMED === 'true',
    locationPinPresent: /^[a-f0-9]{64}$/.test(env.PAR_SANDBOX_LOCATION_TOKEN_SHA256 ?? ''),
    provisionedNamePresent: !!env.PAR_SANDBOX_LOCATION_NAME, currencyAttested: ['USD', 'CAD'].includes(env.PAR_SANDBOX_CURRENCY) },
  lightspeed: { adapterImplemented: false, partnerAccessRequired: true },
  aloha: { adapterImplemented: false, productContractAndAccessRequired: true },
}
console.log(JSON.stringify({ mode: 'sandbox', configurationScope: 'Square development foundation; provider prerequisites reported separately',
  checks, configurationReady: Object.values(checks).every(Boolean), providerConfiguration,
  credentialedAcceptance: 'not checked by this script', productionReady: false }, null, 2))
process.exitCode = Object.values(checks).every(Boolean) ? 0 : 1
