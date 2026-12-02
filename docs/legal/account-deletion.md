# Xprout account deletion and support

Status: implementation and policy draft. Publish customer-facing policy only after the mailbox, deployed schema, and controlled removal have been verified.

## Customer access

- Play Console web URL: https://xprout.app/delete-account (English). Portuguese and Spanish use ?lang=pt and ?lang=es.
- The signed-in restaurant dashboard and customer order panel link to this page. Signed-in applicants can submit a request for their current account and get a reference. Signed-out applicants can email support@xprout.app. Keep the privacy contact listed in the Privacy Policy available, and route privacy email to the same trained team.
- No sign-in, purchase or existing install is required to start a request by email. Verify identity through the established account contact. A message containing an address, phone, order ID or account UUID alone is not ownership proof. Never ask for a password or verification code. When contact details are unavailable or ambiguous, use an approved account-recovery verification channel before proceeding.

## Support operation

Use /admin/account-deletions from an Xprout superadmin session. Review the queue as part of regular support monitoring. For externally received requests, verify the requester's ownership first, find their current Xprout account ID, then record the request. Store the email correspondence in the existing restricted support mailbox. The app queue stores no copy of the email body.

Use a session authenticated within the past 15 minutes for review, recording an externally verified case, or applying deletion. Sign out and sign in again when needed. Review counts and resolve any blockers. If the restaurant is active, ensure another account with verified sign-in has accepted control, is a current store administrator and has established a current session. For closure, resolve continuing subscriptions and open orders through normal authorized operations before marking the restaurant inactive. Never delete or change an entire restaurant as an account cleanup shortcut.

Resolve ambiguous phone contacts, any pending provider operations, and unusual privileged records with the requester and appropriate owners before confirming completion. For separate email-only guest submissions, prior verified phone numbers, exported restaurant contacts or provider-held copies, record the scope in the support case and use the verified data holder's deletion process as applicable. Do not delete by a guessed name, email alias, phone suffix or unknown shared phone. Reconciliation and retention exceptions need an explicit reason in the support case.

Apply in the same current operator session after reviewing the plan. Re-review if the plan expires or the scope changes. The confirmation receipt contains the case ID and counts without retaining the deleted account's ID or contact details. Communicate the result and any retention exceptions to the account holder through the verified support channel.

## Data and retention wording for review

The owned account, profile, sign-in bindings and sessions are removed. Associated application identity links, access requests, known chat conversations and their messages, contact forms and loyalty entries are removed. Order identity and unnecessary contact, notes and address fields are cleared from affected closed orders, including unlinked orders unambiguously attributable to the account's verified number. Unrelated restaurant records are preserved. Completed order and accounting facts such as item quantities, totals, payment references, statuses and business records may be kept if needed for tax, accounting, disputes or other legal obligations. Business settings, menus and published media belong to the restaurant and remain available to an authorized successor. A Google account is a separate account and is untouched.

Copies already exported by a restaurant or held by service providers such as Stripe, Telegram, Xphere and Resend follow the applicable controller/provider retention schedule and any verified deletion handoff. Existing backup copies age out under the actual backup retention schedule. Confirm current production schedules and support response commitments before publishing any numeric duration. Do not publish a blanket statement that all external copies disappear immediately.

## Release acceptance

1. Verify the migration with the existing Owned schema plan. Apply only on the approved CI-validated main release through that workflow.
2. Open the public URL without cookies in all three languages. Confirm title, text and the actual mail destination. Verify delivery and receipt with a disposable request and the approved support mailbox.
3. On a disposable deployment/database, submit as guest and as a tenant staff member. A restaurant administrator must not see the global queue. Verify operator reauthentication and plan/apply. Run the customer and sole-owner cases in the independent PostgreSQL CI gate.
4. Check that removed phone-based orders and chat stay gone on a later registration. Verify that another customer's records and both test restaurants are untouched. Record results, scope and retention exceptions in the Journal.
