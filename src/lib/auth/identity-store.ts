import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { VerifiedGoogleIdentity, VerifiedPlayReviewGuestIdentity, VerifiedPlayReviewIdentity } from './google-identity'
import { isPlayReviewProjectId, isPlayReviewUserId, PLAY_REVIEW_TENANT_SLUG, playReviewProjectPin, readPlayReviewAuthConfig } from './play-review-config'
import { assertProviderAccountActive, type ProviderAccountStatusReader, type ProviderIdentity } from './provider-account-status'
import { requireCurrentPhone, type CustomerAccountStatus } from './google-customer-account'

const SESSION_MS = 8 * 60 * 60 * 1000
const E164 = /^\+[1-9]\d{7,14}$/
const STORED_E164_MATCH = "btrim(coalesce(p.phone,'')) LIKE '+%' AND '+'||regexp_replace(p.phone,'[^0-9]','','g')=$1"
const ELIGIBLE_PHONE_ACCOUNT = `(p.role='customer' AND coalesce(p.must_change_password,false)=false AND NOT EXISTS (
  SELECT 1 FROM public.app_identity_bindings b WHERE b.user_id=p.id AND b.disabled_at IS NULL))`
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
export type BindingProof = 'legacy-session' | 'owned-session' | 'native-registration' | 'google-subject' | 'phone-match' | 'operator-recovery'
export type AccountRef = { userId: string; disabled: boolean }

async function transaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally { client.release() }
}

/**
 * Backend-only store. The caller supplies a pool for the explicitly selected
 * target and must prove account ownership BEFORE bind(). It never creates an
 * application account, promotes a role, or matches an email/phone.
 */
export class IdentityStore {
  constructor(private readonly pool: Pool, private readonly accountStatus: ProviderAccountStatusReader,
    private readonly customerAccount?: (identity: ProviderIdentity) => Promise<CustomerAccountStatus>) {}

  private async readProviderStatus(identity: ProviderIdentity) {
    try { return await this.accountStatus(identity) }
    catch { throw new Error('Identity provider account status unavailable') }
  }

  async issueChallenge(): Promise<string> {
    const token = randomBytes(32).toString('base64url')
    await this.pool.query(`WITH expired AS (
      DELETE FROM public.app_identity_challenges WHERE token_hash IN (
        SELECT token_hash FROM public.app_identity_challenges WHERE expires_at<=now() ORDER BY expires_at LIMIT 500
      )
    ) INSERT INTO public.app_identity_challenges(token_hash,expires_at) VALUES($1,now()+interval '2 minutes')`, [digest(token)])
    return token
  }

  async consumeChallenge(token: string): Promise<boolean> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false
    const result = await this.pool.query('DELETE FROM public.app_identity_challenges WHERE token_hash=$1 AND expires_at>now() RETURNING token_hash', [digest(token)])
    return result.rowCount === 1
  }

  private async verifyActive(identity: VerifiedGoogleIdentity | VerifiedPlayReviewIdentity, recent: boolean): Promise<void> {
    const age = Date.now() / 1000 - identity.authenticatedAt
    if (!Number.isSafeInteger(identity.authenticatedAt) || identity.authenticatedAt <= 0
      || age < -5 || (recent && age > 300)) throw new Error('Recent authentication required')
    assertProviderAccountActive(await this.readProviderStatus(identity), identity.authenticatedAt)
  }

  async owner(identity: Pick<VerifiedGoogleIdentity, 'projectId' | 'subject'>): Promise<string | null> {
    const result = await this.pool.query<{ user_id: string }>(
      `SELECT b.user_id FROM public.app_identity_bindings b JOIN public.app_accounts a ON a.id=b.user_id
       WHERE b.project_id=$1 AND b.subject=$2 AND b.disabled_at IS NULL AND a.disabled_at IS NULL`, [identity.projectId, identity.subject])
    return result.rows[0]?.user_id ?? null
  }

  /** Imported Google subject -> account. Exact value only; never e-mail. */
  async googleClaim(googleSub: string): Promise<AccountRef | null> {
    if (!googleSub || googleSub.length > 255) return null
    const result = await this.pool.query<{ account_id: string; disabled_at: Date | null }>(
      `SELECT c.account_id,a.disabled_at FROM public.identity_google_subject_claims c
       JOIN public.app_accounts a ON a.id=c.account_id WHERE c.google_sub=$1`, [googleSub])
    const row = result.rows[0]
    return row ? { userId: row.account_id, disabled: row.disabled_at !== null } : null
  }

  /**
   * Accounts whose stored profile phone equals this verified number as E.164.
   * Only a stored number with an explicit "+" can match: a national number
   * never matches another country's international one. Only a customer
   * account with no active binding and no forced password change is eligible
   * (staff/admin/superadmin phones are public business data, not proof);
   * a lone ineligible match yields no owner, several matches stay ambiguous.
   */
  async phoneOwners(phone: string): Promise<AccountRef[]> {
    if (!E164.test(phone)) return []
    const result = await this.pool.query<{ id: string; disabled_at: Date | null; eligible: boolean }>(
      `SELECT p.id,a.disabled_at,${ELIGIBLE_PHONE_ACCOUNT} AS eligible FROM public.profiles p JOIN public.app_accounts a ON a.id=p.id
       WHERE ${STORED_E164_MATCH} ORDER BY p.id LIMIT 2`, [phone])
    if (result.rows.length === 1 && !result.rows[0].eligible) return []
    return result.rows.map(row => ({ userId: row.id, disabled: row.disabled_at !== null }))
  }

  async bind(identity: VerifiedGoogleIdentity, userId: string, proof: BindingProof): Promise<void> {
    if (isPlayReviewUserId(userId) || isPlayReviewProjectId(identity.projectId)) throw new Error('Account linking unavailable')
    await this.verifyActive(identity, true)
    if (proof === 'phone-match') {
      if (identity.provider !== 'phone' || !identity.phone || !this.customerAccount) throw new Error('Independent phone proof required')
      requireCurrentPhone(await this.customerAccount(identity), identity.authenticatedAt, identity.phone)
    }
    await transaction(this.pool, async client => {
      // One lock per provider identity, even when two different app accounts
      // try the first association concurrently. Lock releases on rollback too.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([identity.projectId, identity.subject])])
      const account = await client.query(`SELECT id FROM public.app_accounts WHERE id=$1 AND disabled_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.app_identity_bindings
          WHERE user_id=$1 AND (provider='password' OR project_id=$2)) FOR UPDATE`,
        [userId, playReviewProjectPin() ?? ''])
      if (!account.rowCount) throw new Error('Account unavailable')
      if (proof === 'google-subject') {
        if (identity.provider !== 'google.com' || !identity.googleSubject) throw new Error('Google subject required')
        const claim = await client.query('SELECT 1 FROM public.identity_google_subject_claims WHERE google_sub=$1 AND account_id=$2', [identity.googleSubject, userId])
        if (!claim.rowCount) throw new Error('Google subject is not claimed by this account')
      }
      if (proof === 'phone-match') {
        const owners = await client.query<{ id: string; eligible: boolean }>(`SELECT p.id,${ELIGIBLE_PHONE_ACCOUNT} AS eligible FROM public.profiles p JOIN public.app_accounts a ON a.id=p.id
          WHERE ${STORED_E164_MATCH} LIMIT 2`, [identity.phone])
        if (owners.rowCount !== 1 || owners.rows[0].id !== userId || !owners.rows[0].eligible) throw new Error('Phone does not identify exactly this eligible account')
      }
      const bound = await client.query<{ user_id: string; disabled_at: Date | null; provider: string }>('SELECT user_id,disabled_at,provider FROM public.app_identity_bindings WHERE project_id=$1 AND subject=$2 FOR UPDATE', [identity.projectId, identity.subject])
      if (bound.rows[0] && bound.rows[0].user_id !== userId) throw new Error('Identity already belongs to another account')
      if (bound.rows[0]?.disabled_at || bound.rows[0]?.provider === 'password') throw new Error('Identity binding unavailable')
      if (bound.rows[0]?.provider === 'google.com' && identity.provider === 'phone') {
        // The caller has independently proved this exact app UID through an
        // owned/source session. A fresh phone token plus current Google account
        // coherence may add phone provenance, never a role or another UUID.
        if (!['legacy-session','owned-session'].includes(proof) || !identity.phone || !this.customerAccount) throw new Error('Independent phone proof required')
        requireCurrentPhone(await this.customerAccount(identity),identity.authenticatedAt,identity.phone)
        const promoted = await client.query(`UPDATE public.app_identity_bindings SET provider='phone'
          WHERE project_id=$1 AND subject=$2 AND user_id=$3 AND provider='google.com' AND disabled_at IS NULL`,[identity.projectId,identity.subject,userId])
        if (promoted.rowCount !== 1) throw new Error('Phone provenance unavailable')
      }
      await client.query(
        `INSERT INTO public.app_identity_bindings(project_id,subject,user_id,provider,binding_proof)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT (project_id,subject) DO NOTHING`,
        [identity.projectId, identity.subject, userId, identity.provider, proof])
    })
  }

  private async reviewAccount(
    database: Pick<Pool, 'query'>,
    identity: ProviderIdentity,
    provider: string,
    userId?: string,
    lock = false,
  ) {
    const review = readPlayReviewAuthConfig()
    if (!review || identity.projectId !== review.projectId) return null
    const guest = provider === 'phone' ? review.guest : null
    const binding = provider === 'password' ? review : guest
    if (!binding || identity.subject !== binding.subject ||
      (userId !== undefined && userId !== binding.userId)) return null
    const result = await database.query<{ id: string; session_version: number }>(
      `SELECT a.id,a.session_version FROM public.app_accounts a
       JOIN public.app_identity_bindings b ON b.user_id=a.id
       JOIN public.profiles p ON p.id=a.id
       JOIN public.tenants t ON t.id=p.tenant_id
       WHERE a.id=$1 AND b.project_id=$2 AND b.subject=$3 AND b.provider=$6
         AND b.binding_proof='operator-recovery' AND a.disabled_at IS NULL AND b.disabled_at IS NULL
         AND p.role=$7 AND p.must_change_password IS FALSE
         AND t.id=$4 AND t.slug=$5 AND t.is_active IS TRUE AND t.is_demo IS TRUE
         AND NOT EXISTS (SELECT 1 FROM public.app_identity_bindings other
           WHERE other.user_id=a.id AND (other.project_id,other.subject)<>($2,$3))
       ${lock ? 'FOR UPDATE OF a,b FOR SHARE OF p,t' : ''}`,
      [binding.userId, review.projectId, binding.subject, review.tenantId, PLAY_REVIEW_TENANT_SLUG, provider, guest ? 'customer' : 'store-admin'])
    return result.rows[0] ?? null
  }

  async createSession(identity: VerifiedGoogleIdentity): Promise<{ token: string; expiresAt: Date }> {
    if (isPlayReviewProjectId(identity.projectId)) throw new Error('Account unavailable')
    return this.issueSession(identity, false)
  }

  async createPlayReviewSession(identity: VerifiedPlayReviewIdentity): Promise<{ token: string; expiresAt: Date }> {
    const review = readPlayReviewAuthConfig()
    if (!review || identity.provider !== 'password' || identity.email !== review.email ||
      identity.projectId !== review.projectId || identity.subject !== review.subject) throw new Error('Reviewer sign-in unavailable')
    return this.issueSession(identity, true)
  }

  async createPlayReviewGuestSession(identity: VerifiedPlayReviewGuestIdentity): Promise<{ token: string; expiresAt: Date }> {
    const review = readPlayReviewAuthConfig()
    if (!review?.guest || identity.provider !== 'phone' || identity.projectId !== review.projectId ||
      identity.subject !== review.guest.subject || identity.phone !== review.guest.phone) throw new Error('Guest reviewer sign-in unavailable')
    return this.issueSession(identity, true)
  }

  private async issueSession(identity: VerifiedGoogleIdentity | VerifiedPlayReviewIdentity, reviewSession: boolean) {
    await this.verifyActive(identity, true)
    const token = randomBytes(32).toString('base64url')
    const expiresAt = new Date(Date.now() + SESSION_MS)
    await transaction(this.pool, async client => {
      const account = reviewSession
        ? await this.reviewAccount(client, identity, identity.provider, undefined, true)
        : (await client.query<{ id: string; session_version: number; provider: string }>(
          `SELECT a.id,a.session_version,b.provider FROM public.app_accounts a
           JOIN public.app_identity_bindings b ON b.user_id=a.id
           WHERE b.project_id=$1 AND b.subject=$2 AND b.disabled_at IS NULL AND a.disabled_at IS NULL FOR UPDATE OF a,b`,
          [identity.projectId, identity.subject])).rows[0]
      if (!account || (!reviewSession &&
        (isPlayReviewUserId(account.id) || ('provider' in account && account.provider === 'password')))) throw new Error('Account unavailable')
      await client.query(
        `INSERT INTO public.app_sessions(token_hash,user_id,session_version,authenticated_at,expires_at,project_id,subject)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [digest(token), account.id, account.session_version, new Date(identity.authenticatedAt * 1000), expiresAt, identity.projectId, identity.subject])
    })
    return { token, expiresAt }
  }

  async session(token: string): Promise<{ userId: string; authenticatedAt: Date } | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null
    const result = await this.pool.query<{ user_id: string; authenticated_at: Date; project_id: string; subject: string; provider: string }>(
      `SELECT s.user_id,s.authenticated_at,s.project_id,s.subject,b.provider FROM public.app_sessions s JOIN public.app_accounts a ON a.id=s.user_id
       JOIN public.app_identity_bindings b ON b.project_id=s.project_id AND b.subject=s.subject AND b.user_id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>now() AND a.disabled_at IS NULL AND s.session_version=a.session_version
         AND b.disabled_at IS NULL`, [digest(token)])
    const row = result.rows[0]
    if (!row) return null
    const identity = { projectId: row.project_id, subject: row.subject }
    if (row.provider === 'password' || isPlayReviewUserId(row.user_id) || isPlayReviewProjectId(row.project_id)) {
      if (!await this.reviewAccount(this.pool, identity, row.provider, row.user_id)) return null
    }
    assertProviderAccountActive(await this.readProviderStatus(identity), Math.floor(row.authenticated_at.getTime() / 1000))
    return { userId: row.user_id, authenticatedAt: row.authenticated_at }
  }

  async logout(token: string): Promise<void> {
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) await this.pool.query('DELETE FROM public.app_sessions WHERE token_hash=$1', [digest(token)])
  }

  async revokeAll(userId: string): Promise<void> {
    // Atomic version increment invalidates concurrent/old sessions; createSession
    // serializes on this same account row before recording its version.
    await this.pool.query('UPDATE public.app_accounts SET session_version=session_version+1 WHERE id=$1', [userId])
  }
}
