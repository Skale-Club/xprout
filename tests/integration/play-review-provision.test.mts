// Writable disposable PostgreSQL only. No credentials or network calls to Firebase.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { createFixture, provision, readOptions } from '../../scripts/ops/provision-play-reviewer.mjs'
const require = createRequire(import.meta.url)
const { IdentityStore } = require('../../src/lib/auth/identity-store.ts') as typeof import('../../src/lib/auth/identity-store')
const { parseTableParam } = require('../../src/lib/service-modes.ts') as typeof import('../../src/lib/service-modes')
const { readOwnedCustomer } = require('../../src/lib/auth/owned-customer.ts') as typeof import('../../src/lib/auth/owned-customer')
const { createPublicChatSession } = require('../../src/lib/data/public-chat-session.ts') as typeof import('../../src/lib/data/public-chat-session')
const { readPublicChatAudio, readPublicChatHistory, readPublicChatTurn, savePublicChatTurn } =
  require('../../src/lib/data/public-chat-turns.ts') as typeof import('../../src/lib/data/public-chat-turns')

const connection = process.env.IDENTITY_TEST_DATABASE_URL
if (!connection) throw new Error('Explicit disposable reviewer PostgreSQL target required')
const selected = new URL(connection)
if (selected.protocol !== 'postgresql:' || !['127.0.0.1', 'localhost'].includes(selected.hostname) ||
  selected.username !== 'identity_test' || selected.pathname !== '/xmartmenu_identity_test' || selected.search || selected.hash) {
  throw new Error('Reviewer test must use the isolated identity PostgreSQL service')
}
const target = new URL(selected)
target.pathname = '/xmartmenu'
const settings = { max: 1, connectionTimeoutMillis: 4_000, statement_timeout: 5_000 }
const control = new pg.Pool({ ...settings, connectionString: selected.href })
const owner = new pg.Pool({ ...settings, connectionString: target.href, options: '-c role=xmartmenu_owner' })
const tenantId = randomUUID()
const userId = randomUUID()
const guestUserId = randomUUID()
const guestSubject = 'review-fixture-guest'
const guestPhone = '+12025550132'
const foreignTenant = randomUUID()
const foreignUser = randomUUID()
const projectId = 'xprout-play-review-fixture'
const subject = 'review-fixture-provider'
const email = 'reviewer@example.test'
const fixture = createFixture(tenantId)
const args = ['--tenant-id', tenantId, '--user-id', userId, '--project', projectId, '--subject', subject,
  '--guest-user-id', guestUserId, '--guest-subject', guestSubject, '--enable-chat']
let createdDatabase = false
let createdOwner = false

async function operate(mode: '--inspect' | '--apply', options = args) {
  const client = await owner.connect()
  try {
    const receipt = await provision(client, readOptions([mode, ...options]))
    assert.ok('bindingConstraintReady' in receipt && 'counts' in receipt)
    return receipt
  } finally { client.release() }
}
const sql = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')
async function countRows(table: string) {
  return (await owner.query(`SELECT count(*)::int AS count FROM public.${table}`)).rows[0].count
}

before(async () => {
  assert.equal((await control.query("SELECT count(*)::int AS count FROM pg_database WHERE datname='xmartmenu'")).rows[0].count, 0)
  assert.equal((await control.query("SELECT count(*)::int AS count FROM pg_roles WHERE rolname='xmartmenu_owner'")).rows[0].count, 0)
  await control.query('CREATE ROLE xmartmenu_owner NOLOGIN')
  createdOwner = true
  await control.query('CREATE DATABASE xmartmenu OWNER xmartmenu_owner')
  createdDatabase = true
  // Foundation grants target these cluster roles. Other serial suites may already have created them.
  await control.query(`DO $$ BEGIN
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
  END $$`)
  await owner.query(await sql('../../supabase/migrations/20261103190000_application_identity.sql'))
  await owner.query(await sql('../../supabase/migrations/20261103200000_identity_session_provenance.sql'))
  await owner.query(await sql('../fixtures/play-review-operator-schema.sql'))
  await owner.query("INSERT INTO public.plans(id,slug,features) VALUES($1,'payments','[\"orders\",\"payments\"]')", [randomUUID()])
  await owner.query("INSERT INTO public.tenants(id,slug,name,plan) VALUES($1,'unrelated-restaurant','Other Restaurant','payments')", [foreignTenant])
  await owner.query("INSERT INTO public.profiles(id,tenant_id,role,full_name) VALUES($1,$2,'store-admin','Other Manager')", [foreignUser, foreignTenant])
  await owner.query('INSERT INTO public.app_accounts(id) VALUES($1)', [foreignUser])
  await owner.query("INSERT INTO public.app_identity_bindings(project_id,subject,user_id,provider,binding_proof) VALUES('skaleclub','other-user',$1,'google.com','operator-recovery')", [foreignUser])
})

after(async () => {
  await owner.end()
  try {
    if (createdDatabase) await control.query('DROP DATABASE xmartmenu')
    if (createdOwner) await control.query('DROP ROLE xmartmenu_owner')
  } finally { await control.end() }
})

test('requires the actual owned provider migration and refuses a legacy Auth profile foreign key', async () => {
  assert.equal((await operate('--inspect')).bindingConstraintReady, false)
  await assert.rejects(operate('--apply'), /Apply the owned review identity schema change first/)
  assert.equal(await countRows('tenants'), 1)
  const migration = await sql('../../docs/owned-schema/20261201160000_play_review_identity_provider.sql')
  await owner.query(migration)
  await owner.query(migration)
  assert.equal((await operate('--inspect')).bindingConstraintReady, true)
  await assert.rejects(owner.query(
    "UPDATE public.app_identity_bindings SET provider='password',binding_proof='legacy-session' WHERE user_id=$1", [foreignUser]), { code: '23514' })

  // Use NOT VALID so the test can emulate the legacy FK without adding fake source Auth identities.
  await owner.query('ALTER TABLE public.profiles ADD CONSTRAINT fixture_legacy_auth_fk FOREIGN KEY(id) REFERENCES auth.users(id) NOT VALID')
  try { await assert.rejects(operate('--inspect'), /Legacy Auth profile foreign key/) }
  finally { await owner.query('ALTER TABLE public.profiles DROP CONSTRAINT fixture_legacy_auth_fk') }
})

test('rolls back a catalog-key collision after tenant and account inserts without touching existing data', async () => {
  const conflictingProduct = fixture.products[0].id
  await owner.query("INSERT INTO public.products(id,tenant_id,name,price,position) VALUES($1,$2,'Unrelated item',1,0)", [conflictingProduct, foreignTenant])
  try {
    await assert.rejects(operate('--apply'), { code: '23505' })
    for (const table of ['tenants', 'profiles', 'app_accounts', 'app_identity_bindings']) assert.equal(await countRows(table), 1)
    for (const table of ['tenant_subscriptions', 'tenant_settings', 'menus', 'categories', 'restaurant_tables', 'orders', 'order_items', 'chat_addon_settings', 'app_tenant_effects']) {
      assert.equal(await countRows(table), 0)
    }
    assert.deepEqual((await owner.query('SELECT tenant_id,name FROM public.products WHERE id=$1', [conflictingProduct])).rows,
      [{ tenant_id: foreignTenant, name: 'Unrelated item' }])
    assert.equal((await operate('--inspect')).status, 'absent')
  } finally { await owner.query('DELETE FROM public.products WHERE id=$1 AND tenant_id=$2', [conflictingProduct, foreignTenant]) }
})

test('creates and reinspects the fixture, preserves rows on rerun, and rejects a conflicting local pin', async () => {
  const first = await operate('--apply')
  const counts = { menus: 1, categories: 2, products: 3, tables: 3, orders: 3, items: 3 }
  assert.equal(first.status, 'created')
  assert.equal(first.guestUserId, guestUserId)
  assert.deepEqual(first.counts, counts)
  assert.deepEqual((await owner.query('SELECT role,tenant_id,phone FROM public.profiles WHERE id=$1', [guestUserId])).rows,
    [{ role: 'customer', tenant_id: tenantId, phone: null }])
  assert.deepEqual((await owner.query('SELECT enabled,text_enabled,audio_enabled,rate_limit_per_phone_per_day FROM public.chat_addon_settings WHERE tenant_id=$1', [tenantId])).rows,
    [{ enabled: true, text_enabled: true, audio_enabled: true, rate_limit_per_phone_per_day: 20 }])
  assert.deepEqual((await operate('--inspect')).counts, counts)
  const seeded = (await owner.query('SELECT updated_at, table_id FROM public.orders WHERE tenant_id=$1 ORDER BY id', [tenantId])).rows
  assert.ok(seeded.every(order => parseTableParam(order.table_id) === order.table_id))
  const repeat = await operate('--apply')
  assert.equal(repeat.status, 'present')
  assert.deepEqual(repeat.counts, counts)
  assert.deepEqual((await owner.query('SELECT updated_at, table_id FROM public.orders WHERE tenant_id=$1 ORDER BY id', [tenantId])).rows, seeded)
  const conflictingPins = args.map(arg => arg === tenantId ? randomUUID() : arg)
  await assert.rejects(operate('--apply', conflictingPins), /Review tenant collision/)
  assert.equal(await countRows('tenants'), 2)
  assert.equal(await countRows('app_tenant_effects'), 0)
  assert.equal(await countRows('stripe_connections'), 0)
  assert.deepEqual((await owner.query('SELECT provider FROM public.app_identity_bindings WHERE user_id=$1', [foreignUser])).rows,
    [{ provider: 'google.com' }])
})

test('uses the actual provisioned binding and invalidates the native reviewer session when the role changes', async () => {
  const box = {
    OWNED_AUTH_ENABLED: 'true', GOOGLE_AUTH_ENABLED: 'true', PLAY_REVIEW_AUTH_ENABLED: 'true',
    PLAY_REVIEW_AUTH_PROJECT_ID: projectId, PLAY_REVIEW_FIREBASE_PROJECT_NUMBER: '111111111111',
    PLAY_REVIEW_FIREBASE_API_KEY: 'fictional-public-web-config', PLAY_REVIEW_AUTH_SUBJECT: subject,
    PLAY_REVIEW_AUTH_EMAIL: email, PLAY_REVIEW_AUTH_USER_ID: userId, PLAY_REVIEW_TENANT_ID: tenantId,
    PLAY_REVIEW_GUEST_AUTH_USER_ID: guestUserId, PLAY_REVIEW_GUEST_AUTH_SUBJECT: guestSubject, PLAY_REVIEW_GUEST_AUTH_PHONE: guestPhone,
    CHAT_ADDON_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  }
  const previous = Object.fromEntries(Object.keys(box).map(key => [key, process.env[key]]))
  Object.assign(process.env, box)
  try {
    const store = new IdentityStore(owner, async identity => {
      assert.equal(identity.projectId, projectId)
      assert.ok([subject, guestSubject].includes(identity.subject))
      return { disabled: false, validSince: 0 }
    })
    const proof = { projectId, subject, email, provider: 'password' as const, authenticatedAt: Math.floor(Date.now() / 1000) }
    const session = await store.createPlayReviewSession(proof)
    assert.equal((await store.session(session.token))?.userId, userId)
    await owner.query("UPDATE public.profiles SET role='store-staff' WHERE id=$1", [userId])
    try {
      assert.equal(await store.session(session.token), null)
      await assert.rejects(store.createPlayReviewSession(proof), /Account unavailable/)
    } finally { await owner.query("UPDATE public.profiles SET role='store-admin' WHERE id=$1", [userId]) }

    const guestProof = { projectId, subject: guestSubject, provider: 'phone' as const, phone: guestPhone, authenticatedAt: proof.authenticatedAt }
    await assert.rejects(store.createSession(guestProof), /Account unavailable/)
    await assert.rejects(store.createPlayReviewGuestSession({ ...guestProof, phone: '+12025550133' }), /Guest reviewer sign-in unavailable/)
    const guestSession = await store.createPlayReviewGuestSession(guestProof)
    const guestPrincipal = await store.session(guestSession.token)
    assert.ok(guestPrincipal && guestPrincipal.userId === guestUserId)
    const guest = {
      ...guestPrincipal, role: 'customer' as const, tenantId, tenant: null, fullName: 'Guest', mustChangePassword: false,
    }
    const metadata = async () => ({ disabled: false, validSince: 0, phoneE164: guestPhone })
    const query = owner.query.bind(owner) as import('../../src/lib/auth/owned-principal').IdentityQuery
    assert.equal(await readOwnedCustomer(guest, guestSession.token, query, metadata), null)
    assert.equal(await readOwnedCustomer(guest, guestSession.token, query, metadata, foreignTenant), null)
    assert.equal((await readOwnedCustomer(guest, guestSession.token, query, metadata, tenantId))?.phoneE164, guestPhone)
    const chat = await createPublicChatSession(query, 'xprout-play-review', guestPhone, undefined, tenantId)
    assert.equal(chat.rate_limit, 20)
    assert.deepEqual(await readPublicChatHistory(query, 'xprout-play-review', String(chat.conversation_id), guestPhone, tenantId), [])
    assert.equal((await readPublicChatAudio(query, 'xprout-play-review', String(chat.conversation_id), guestPhone, tenantId)).tenant.id, tenantId)
    const foreignSlug = 'unrelated-restaurant', conversation = String(chat.conversation_id)
    const tries = [
      () => createPublicChatSession(query, foreignSlug, guestPhone, undefined, tenantId),
      () => readPublicChatTurn(query, foreignSlug, conversation, guestPhone, null, undefined, tenantId),
      () => readPublicChatHistory(query, foreignSlug, conversation, guestPhone, tenantId),
      () => readPublicChatAudio(query, foreignSlug, conversation, guestPhone, tenantId),
      () => savePublicChatTurn(query, { slug: foreignSlug, tenantId: foreignTenant, conversationId: conversation,
        guestPhone, reviewTenantId: tenantId, user: 'Question', assistant: 'Answer', tokens: null, voiceVerified: false }),
    ]
    for (const attempt of tries) await assert.rejects(attempt(), { status: 403 })
    assert.equal(await countRows('chat_conversations'), 1)
    assert.equal(await countRows('chat_messages'), 0)
    await owner.query('UPDATE public.profiles SET tenant_id=$2 WHERE id=$1', [guestUserId, foreignTenant])
    try { assert.equal(await store.session(guestSession.token), null) }
    finally { await owner.query('UPDATE public.profiles SET tenant_id=$2 WHERE id=$1', [guestUserId, tenantId]) }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
