// Disposable loopback PostgreSQL only. Run serially with the existing identity suites.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { verifyDeletionFlow } from '../fixtures/account-deletion-cases'
import { verifyContentReportFlow } from '../fixtures/content-reports-cases'

const raw = process.env.IDENTITY_TEST_DATABASE_URL
if (!raw) throw new Error('Explicit disposable account deletion test database required')
const origin = new URL(raw)
if (!['127.0.0.1','localhost'].includes(origin.hostname) || origin.pathname !== '/xmartmenu_identity_test'
  || origin.search || origin.hash) throw new Error('Account deletion tests require the disposable loopback database')
const target = new URL(origin)
target.pathname = '/xmartmenu'
const control = new pg.Client({ connectionString: raw })
const admin = new pg.Client({ connectionString: target.href })
const runtime = new pg.Client({ connectionString: target.href, options: '-c role=xmartmenu_runtime' })
const roles = ['xmartmenu_owner','xmartmenu_runtime','xmartmenu_staging_reader'] as const

test('account deletion works as the restricted runtime and does not cross account or restaurant boundaries', async () => {
  const createdRoles: string[] = []
  let createdDatabase = false
  await control.connect()
  try {
    assert.equal((await control.query("SELECT 1 FROM pg_database WHERE datname='xmartmenu'")).rows.length, 0)
    for (const role of roles) {
      assert.equal((await control.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rows.length, 0)
      await control.query(`CREATE ROLE ${role} NOLOGIN`)
      createdRoles.push(role)
    }
    await control.query('CREATE DATABASE xmartmenu OWNER xmartmenu_owner')
    createdDatabase = true
    await admin.connect()
    await admin.query('SET ROLE xmartmenu_owner')
    await admin.query(await readFile(new URL('../fixtures/account-deletion.sql', import.meta.url), 'utf8'))
    const migration = await readFile(new URL('../../docs/owned-schema/20261202160000_account_deletion.sql', import.meta.url), 'utf8')
    await admin.query(migration)
    await admin.query(migration) // additive migration reapply
    await runtime.connect()
    await verifyDeletionFlow((sql, values) => admin.query(sql, values), (sql, values) => runtime.query(sql, values))
    await admin.query(await readFile(new URL('../fixtures/content-reports.sql', import.meta.url), 'utf8'))
    const reports = await readFile(new URL('../../docs/owned-schema/20261202161000_content_reports.sql', import.meta.url), 'utf8')
    await admin.query(reports)
    await admin.query(reports)
    await verifyContentReportFlow((sql, values) => admin.query(sql, values), (sql, values) => runtime.query(sql, values))
  } finally {
    await runtime.end()
    await admin.end()
    if (createdDatabase) await control.query('DROP DATABASE xmartmenu')
    for (const role of createdRoles.reverse()) await control.query(`DROP ROLE ${role}`)
    await control.end()
  }
})
