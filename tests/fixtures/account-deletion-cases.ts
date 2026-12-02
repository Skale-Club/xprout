import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

type Query = (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const subjectPhone = '+12025550101'
const unrelatedPhone = '+13035550101' // same last eight digits

export async function verifyDeletionFlow(admin: Query, runtime: Query) {
  const [first, second] = [randomUUID(), randomUUID()]
  const roles = ['superadmin','superadmin','customer','customer','store-staff','store-admin','store-admin'] as const
  const ids = roles.map(() => randomUUID())
  const tokens = roles.map((_, index) => hash('deletion-test-' + String(index)))
  const [operator, alternateOperator, guest, unrelated, staff, soleOwner, otherOwner] = ids
  const [operatorToken, alternateToken, guestToken, unrelatedToken, staffToken, ownerToken] = tokens
  await admin('INSERT INTO public.tenants VALUES($1,true),($2,true)', [first, second])
  for (const [index, role] of roles.entries()) {
    const id = ids[index]
    const phone = id === guest ? subjectPhone : id === unrelated ? unrelatedPhone : null
    const tenant = role === 'store-staff' || id === soleOwner ? first : id === otherOwner ? second : null
    await admin('INSERT INTO auth.users VALUES($1)', [id])
    await admin('INSERT INTO public.app_accounts(id) VALUES($1)', [id])
    await admin('INSERT INTO public.profiles(id,role,tenant_id,full_name,phone) VALUES($1,$2,$3,$4,$5)', [id, role, tenant, 'Synthetic person', phone])
    await admin('INSERT INTO public.app_identity_bindings VALUES($1,$2,$3,$4,NULL)', ['fixture', id, id, phone ? 'phone' : 'google.com'])
    await admin('INSERT INTO public.app_sessions(token_hash,user_id,project_id,subject) VALUES($1,$2,$3,$4)', [tokens[index], id, 'fixture', id])
  }
  await admin('INSERT INTO public.customer_profiles VALUES($1),($2)', [guest, unrelated])
  await admin('INSERT INTO public.identity_google_subject_claims VALUES($1,$2)', ['synthetic-google-subject', guest])
  await admin('INSERT INTO public.app_mcp_grants VALUES($1,$2)', [randomUUID(), guest])
  await admin('INSERT INTO public.app_staff_access_codes VALUES($1,$2)', [randomUUID(), staff])
  const [privateSession, sharedSession] = [randomUUID(), randomUUID()]
  await admin('INSERT INTO public.menu_sessions VALUES($1,$2),($3,$4)', [privateSession, first, sharedSession, second])
  await admin('INSERT INTO public.menu_events VALUES($1,$2),($3,$4)', [randomUUID(), privateSession, randomUUID(), sharedSession])
  const [ownedOrder, guestOrder, protectedOrder, newOrder] = [randomUUID(),randomUUID(),randomUUID(),randomUUID()]
  const insertOrder = (id: string, tenant: string, account: string | null, phone: string, session: string | null, status = 'done') => admin(
    `INSERT INTO public.orders(id,tenant_id,customer_id,customer_name,customer_phone,customer_phone_key,customer_phone_e164,customer_email,
      delivery_address,notes,analytics_session_id,status,idempotency_key,request_fingerprint)
      VALUES($1,$2,$3,'Synthetic guest',$4,'25550101',$4,'guest@example.test','synthetic address','private notes',$5,$6,'fixture','fingerprint')`,
    [id, tenant, account, phone, session, status],
  )
  await insertOrder(ownedOrder, first, guest, subjectPhone, privateSession, 'pending')
  await insertOrder(guestOrder, second, null, subjectPhone, sharedSession)
  // A row with the same full number already attributed elsewhere must survive.
  await insertOrder(protectedOrder, second, unrelated, subjectPhone, sharedSession)
  await admin('INSERT INTO public.order_items VALUES($1,$2,$3),($4,$5,$6)', [randomUUID(), ownedOrder, 'private item note', randomUUID(), protectedOrder, 'other person note'])
  await admin('INSERT INTO public.loyalty_ledger VALUES($1,$2,$3,$4),($5,$6,$7,$8)', [randomUUID(), first, guest, ownedOrder, randomUUID(), second, unrelated, protectedOrder])
  const [ownedChat, protectedChat] = [randomUUID(), randomUUID()]
  await admin('INSERT INTO public.chat_conversations VALUES($1,$2,$3),($4,$5,$6)', [
    ownedChat, second, hash(second + ':' + subjectPhone.slice(1)), protectedChat, first, hash(first + ':' + unrelatedPhone.slice(1)),
  ])
  await admin('INSERT INTO public.chat_messages VALUES($1,$2,$3),($4,$5,$6)', [randomUUID(), ownedChat, 'private question', randomUUID(), protectedChat, 'other user question'])
  await admin('INSERT INTO public.page_form_submissions VALUES($1,$2,$3,$4,$5),($6,$7,$8,$9,$10)', [
    randomUUID(), second, subjectPhone, 'guest@example.test', 'private form', randomUUID(), second, unrelatedPhone, 'unrelated@example.test', 'other form',
  ])
  const access = randomUUID()
  await admin('INSERT INTO public.access_requests VALUES($1,$2,$3)', [access, guest, { contactEmail: 'guest@example.test' }])
  await admin("INSERT INTO public.audit_events(actor_id,via,table_name,record_id,action,changes) VALUES($1,'server','profiles',$2,'insert',$3)", [guest, guest, { phone: subjectPhone }])
  await admin("INSERT INTO public.audit_events(actor_id,via,table_name,record_id,action,changes) VALUES($1,'server','access_requests',$2,'insert',$3)", [guest, access, { email: 'guest@example.test' }])

  async function value<T>(sql: string, values: unknown[]) {
    return (await runtime(sql, values)).rows[0].value as T
  }
  const intake = (id: string, token: string, target: string | null = null) => value<{id: string; status: string}>(
    'SELECT public.account_deletion_request($1,$2,$3) value', [id, token, target])
  const review = (id: string, plan: string | null = null, actor = operator, token = operatorToken) => value<{
    status: string; planId: string | null; blockers: string[]; receipt: Record<string,number>
  }>('SELECT public.account_deletion_review($1,$2,$3,$4) value', [actor, token, id, plan])

  await assert.rejects(runtime('SELECT * FROM public.app_account_deletion_requests'), { code: '42501' })
  await assert.rejects(intake(guest, unrelatedToken), { code: 'P0D01' })
  await assert.rejects(intake(guest, guestToken, unrelated), { code: 'P0D03' })
  const customerCase = await intake(guest, guestToken)
  assert.deepEqual(await intake(guest, guestToken), customerCase)
  await assert.rejects(review(customerCase.id, null, unrelated, unrelatedToken), { code: 'P0D03' })
  await admin("UPDATE public.app_sessions SET authenticated_at=now()-interval '1 hour' WHERE user_id=$1", [operator])
  await assert.rejects(review(customerCase.id), { code: 'P0D01' })
  await admin('UPDATE public.app_sessions SET authenticated_at=now() WHERE user_id=$1', [operator])

  const blockedOrder = await review(customerCase.id)
  assert.equal(blockedOrder.planId, null)
  assert.deepEqual(blockedOrder.blockers, ['active-orders'])
  await admin("UPDATE public.orders SET status='done' WHERE id=$1", [ownedOrder])
  const firstPlan = await review(customerCase.id)
  assert.ok(firstPlan.planId)
  await assert.rejects(review(customerCase.id, firstPlan.planId, alternateOperator, alternateToken), { code: 'P0D09' })
  await insertOrder(newOrder, second, guest, subjectPhone, null)
  await assert.rejects(review(customerCase.id, firstPlan.planId), { code: 'P0D09' })

  const currentPlan = await review(customerCase.id)
  assert.ok(currentPlan.planId)
  await admin('INSERT INTO public.fixture_erasure_dependency VALUES($1)', [guest])
  await assert.rejects(review(customerCase.id, currentPlan.planId), (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && ['23001','23503'].includes(String(error.code)))
  assert.equal((await admin('SELECT customer_id FROM public.orders WHERE id=$1', [ownedOrder])).rows[0].customer_id, guest)
  assert.equal((await admin('SELECT 1 FROM public.chat_messages WHERE conversation_id=$1', [ownedChat])).rows.length, 1)
  assert.equal((await admin('SELECT fulfilled_at FROM public.app_account_deletion_requests WHERE id=$1', [customerCase.id])).rows[0].fulfilled_at, null)
  await admin('DELETE FROM public.fixture_erasure_dependency WHERE user_id=$1', [guest])
  const receipt = await review(customerCase.id, currentPlan.planId)
  assert.equal(receipt.status, 'fulfilled')
  assert.deepEqual(receipt.receipt, { orders: 3, conversations: 1, contactForms: 1 })
  assert.deepEqual(await review(customerCase.id, currentPlan.planId), receipt)
  const remaining = await admin('SELECT customer_id,customer_phone,customer_phone_e164,customer_email,delivery_address,notes,total FROM public.orders WHERE id IN ($1,$2,$3)', [ownedOrder, guestOrder, newOrder])
  assert.equal(remaining.rows.length, 3)
  for (const row of remaining.rows) {
    assert.deepEqual(row, { customer_id: null, customer_phone: '', customer_phone_e164: null, customer_email: null, delivery_address: null, notes: null, total: row.total })
    assert.equal(Number(row.total), 42)
  }
  const historicClaim = await admin('SELECT id FROM public.orders WHERE customer_id IS NULL AND customer_phone_e164=$1', [subjectPhone])
  assert.deepEqual(historicClaim.rows, [])
  assert.equal((await admin('SELECT customer_id FROM public.orders WHERE id=$1', [protectedOrder])).rows[0].customer_id, unrelated)
  assert.equal((await admin('SELECT content FROM public.chat_messages WHERE conversation_id=$1', [protectedChat])).rows[0].content, 'other user question')
  assert.equal((await admin('SELECT COUNT(*)::int AS value FROM public.menu_sessions')).rows[0].value, 2)
  assert.equal((await admin('SELECT analytics_session_id FROM public.orders WHERE id=$1', [ownedOrder])).rows[0].analytics_session_id, null)
  for (const [table, column] of [
    ['app_accounts','id'],['profiles','id'],['customer_profiles','id'],['app_identity_bindings','user_id'],
    ['identity_google_subject_claims','account_id'],['app_sessions','user_id'],['app_mcp_grants','user_id'],
    ['loyalty_ledger','customer_id'],['access_requests','user_id'],
  ]) assert.equal((await admin(`SELECT 1 FROM public.${table} WHERE ${column}=$1`, [guest])).rows.length, 0, table)
  assert.equal((await admin('SELECT 1 FROM public.audit_events WHERE actor_id=$1 OR record_id IN ($2,$3)', [guest, guest, access])).rows.length, 0)
  assert.equal((await admin('SELECT 1 FROM auth.users WHERE id=$1', [guest])).rows.length, 1)
  assert.equal((await admin('SELECT subject_id FROM public.app_account_deletion_requests WHERE id=$1', [customerCase.id])).rows[0].subject_id, null)

  const staffCase = await intake(operator, operatorToken, staff)
  const staffPlan = await review(staffCase.id)
  assert.ok(staffPlan.planId)
  await review(staffCase.id, staffPlan.planId)
  assert.equal((await admin('SELECT 1 FROM public.app_staff_access_codes WHERE recipient_user_id=$1', [staff])).rows.length, 0)
  await assert.rejects(intake(staff, staffToken), { code: 'P0D01' })

  const ownerCase = await intake(soleOwner, ownerToken)
  const ownerBlocked = await review(ownerCase.id)
  assert.deepEqual(ownerBlocked.blockers, ['restaurant-handoff'])
  assert.equal(ownerBlocked.planId, null)
  const successor = randomUUID()
  await admin('INSERT INTO public.app_accounts(id) VALUES($1)', [successor])
  await admin("INSERT INTO public.profiles(id,role,tenant_id) VALUES($1,'store-admin',$2)", [successor,first])
  await admin("INSERT INTO public.app_identity_bindings VALUES('fixture',$1,$2,'google.com',NULL)", [successor,successor])
  assert.deepEqual((await review(ownerCase.id)).blockers, ['restaurant-handoff'])
  await admin("INSERT INTO public.app_sessions(token_hash,user_id,project_id,subject) VALUES($1,$2::uuid,'fixture',($2::uuid)::text)", [hash('successor'), successor])
  const ownerPlan = await review(ownerCase.id)
  assert.ok(ownerPlan.planId)
  await review(ownerCase.id, ownerPlan.planId)
  assert.equal((await admin('SELECT 1 FROM public.tenants WHERE id IN ($1,$2)', [first, second])).rows.length, 2)
  assert.equal((await admin('SELECT 1 FROM public.profiles WHERE id IN ($1,$2)', [otherOwner,successor])).rows.length, 2)
}
