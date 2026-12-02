import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

type Query = (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

export async function verifyContentReportFlow(admin: Query, runtime: Query) {
  const [one,two,menuOne,menuTwo,conversation,assistant,customer,moderator,guest] = Array.from({ length: 9 }, () => randomUUID())
  const phone = '12025550103'
  const moderatorToken = hash('test-moderator')
  const guestToken = hash('test-guest')
  await admin("INSERT INTO public.tenants(id,is_active,slug,name) VALUES($1,true,'report-one','One'),($2,true,'report-two','Two')", [one,two])
  await admin("INSERT INTO public.menus VALUES($1,$2,'Main','main',true),($3,$4,'Other','other',true)", [menuOne,one,menuTwo,two])
  await admin('INSERT INTO public.chat_conversations VALUES($1,$2,$3)', [conversation,one,hash(one+':'+phone)])
  await admin("INSERT INTO public.chat_messages VALUES($1,$2,'Assistant answer','assistant'),($3,$2,'Guest question','user')", [assistant,conversation,customer])
  for (const [id,role,token] of [[moderator,'superadmin',moderatorToken],[guest,'customer',guestToken]]) {
    await admin('INSERT INTO public.app_accounts(id) VALUES($1)', [id])
    await admin('INSERT INTO public.profiles(id,role,phone) VALUES($1,$2,$3)', [id,role,role === 'customer' ? '+'+phone : null])
    await admin("INSERT INTO public.app_identity_bindings VALUES('fixture',$1,$2,$3,NULL)", [id,id,role === 'customer' ? 'phone' : 'google.com'])
    await admin("INSERT INTO public.app_sessions(token_hash,user_id,project_id,subject) VALUES($1,$2,'fixture',($2::uuid)::text)", [token,id])
  }

  const submit = async (slug: string, kind: string, target: string | null, digits: string | null = null) =>
    (await runtime('SELECT public.content_report_submit($1,$2,$3,$4,$5) AS result', [slug,kind,target,'harmful',digits])).rows[0].result
  const queue = async (actor = moderator, token = moderatorToken) => (await runtime('SELECT public.content_report_queue($1,$2) AS result', [actor,token])).rows[0].result as Array<Record<string,unknown>>
  const resolve = async (id: unknown, decision: string, actor = moderator, token = moderatorToken) =>
    (await runtime('SELECT public.content_report_resolve($1,$2,$3,$4) AS result', [actor,token,id,decision])).rows[0].result

  await assert.rejects(runtime('SELECT * FROM public.app_content_reports'), { code: '42501' })
  assert.equal(await submit('report-one','merchant',null), true)
  assert.equal(await submit('report-one','menu',menuOne), true)
  assert.equal(await submit('report-one','menu',menuOne), true)
  assert.equal(await submit('report-one','menu',menuTwo), false)
  assert.equal(await submit('report-two','assistant',assistant,phone), false)
  assert.equal(await submit('report-one','assistant',assistant), false)
  assert.equal(await submit('report-one','assistant',assistant,'13035550103'), false)
  assert.equal(await submit('report-one','assistant',customer,phone), false)
  assert.equal(await submit('report-one','assistant',assistant,phone), true)
  await assert.rejects(queue(guest,guestToken), { code: 'P0D03' })
  const reports = await queue()
  assert.equal(reports.length, 3)
  const answer = reports.find(report => report.kind === 'assistant')
  assert.equal(answer?.assistant_excerpt, 'Assistant answer')
  assert.ok(!JSON.stringify(reports).includes(phone))
  assert.ok(!JSON.stringify(reports).includes('Guest question'))
  await assert.rejects(resolve(answer?.id,'dismissed',guest,guestToken), { code: 'P0D03' })
  assert.equal(await resolve(answer?.id,'action-taken'), true)
  assert.equal(await resolve(answer?.id,'action-taken'), false)
  assert.equal((await queue()).length, 2)
  assert.equal((await admin('SELECT COUNT(*)::int AS n FROM public.audit_events WHERE record_id=$1', [answer?.id])).rows[0].n, 1)
  assert.equal((await admin('SELECT content FROM public.chat_messages WHERE id=$1', [assistant])).rows[0].content, 'Assistant answer')

  // Erasure must remove the reporter's own chat and the cited answer, without
  // leaving report FKs that either retain PII or block the account deletion.
  assert.equal(await submit('report-one','assistant',assistant,phone), true)
  const request = (await runtime('SELECT public.account_deletion_request($1,$2,NULL) AS value', [guest,guestToken])).rows[0].value as { id: string }
  const plan = (await runtime('SELECT public.account_deletion_review($1,$2,$3,NULL) AS value', [moderator,moderatorToken,request.id])).rows[0].value as { planId: string }
  assert.ok(plan.planId)
  const receipt = (await runtime('SELECT public.account_deletion_review($1,$2,$3,$4) AS value', [moderator,moderatorToken,request.id,plan.planId])).rows[0].value as { status: string }
  assert.equal(receipt.status,'fulfilled')
  assert.equal((await admin('SELECT 1 FROM public.app_content_reports WHERE message_id=$1', [assistant])).rows.length, 0)
  assert.equal((await admin('SELECT 1 FROM public.chat_messages WHERE id=$1', [assistant])).rows.length, 0)
  assert.equal((await queue()).length, 2)
  assert.equal((await admin('SELECT 1 FROM public.audit_events WHERE record_id=$1', [answer?.id])).rows.length, 1)
}
