# Clover Sandbox expiring OAuth

Xprout implements Clover's high-trust authorization code flow for its North
American Sandbox private Web app. The authorization and callback routes,
merchant verification, encrypted grant storage and durable credential refresh
are covered by mocked tests. The U.S. test merchant has the installed app.
Credentialed acceptance requires a registered HTTPS development site and
callback, an active order type linked to `TAKE-OUT-TYPE`, and a real OAuth test.
The direct merchant API token remains a separate developer-assisted path.
[Clover high-trust flow](https://docs.clover.com/dev/docs/high-trust-app-auth-flow)

## Platform setup

- Set `CLOVER_SANDBOX_PUBLIC_URL` to the operator-approved HTTPS development
  origin and register it as the site URL in the Web app's REST configuration. Set the
  Alternate Launch Path for the private app. The registered site URL must
  allow `/api/admin/pos/clover/callback` as a redirect subpath. The Xprout
  server supplies that exact canonical callback from its operator-configured
  public origin. [Clover redirect and CORS settings](https://docs.clover.com/dev/docs/using-cors)
- Configure **Merchant Read**, **Inventory Read**, and **Orders Read and Write**
  in Clover's app settings. The merchant grants those configured permissions
  by installing or authorizing the app. The authorization request carries no
  scope parameter. [Clover permissions](https://docs.clover.com/dev/docs/permissions)
- Set `CLOVER_SANDBOX_APPLICATION_ID` and
  `CLOVER_SANDBOX_APPLICATION_SECRET` server-side. The owner rotated the app
  secret, and the App ID and rotated secret were stored and verified in the
  ignored, owner-linked `.env.local`. Restrict development API egress
  to `apisandbox.dev.clover.com`. The merchant's browser opens
  `sandbox.dev.clover.com` for authorization. The module blocks production.
  [Clover environment hosts](https://docs.clover.com/dev/docs/use-oauth)

## Wire contract

| Step | Request | Evidence |
| --- | --- | --- |
| Authorize | Browser GET `https://sandbox.dev.clover.com/oauth/v2/authorize` with `client_id`, `response_type=code`, the exact `redirect_uri` and `state` | Clover returns a code, a merchant ID and the supplied state on the callback. The high-trust example also shows the client ID. The Xprout caller must verify the provider-bound single-use state, same browser session and configured app before exchange. |
| Exchange | Server JSON POST `https://apisandbox.dev.clover.com/oauth/v2/token` with `client_id`, `client_secret` and `code` | Returns the access token, refresh token and the two absolute expiration fields in Unix seconds. |
| Refresh | Server JSON POST `https://apisandbox.dev.clover.com/oauth/v2/refresh` with `client_id` and the current `refresh_token` | Returns a new token pair and its expirations. The submitted refresh token is single-use. |
| Verify merchant | Bearer GET `https://apisandbox.dev.clover.com/v3/merchants/{mId}` | The token must authorize the merchant-scoped request and the returned `id` must equal `mId`. The token endpoints do not attest merchant identity in their response bodies. Verify the connection's pickup type and currency through the Clover order adapter before enabling dispatch. |

[Clover state and redirects](https://docs.clover.com/dev/docs/oauth-flows-in-clover),
[code exchange](https://docs.clover.com/dev/docs/generate-expiring-tokens-using-v2-oauth-flow),
[refresh](https://docs.clover.com/dev/docs/refresh-access-tokens),
[merchant endpoint](https://docs.clover.com/dev/reference/merchantgetmerchant).

## State, rotation and disconnect

The app sends a signed Clover nonce and its expiration in the public state.
Its database row binds the nonce hash to the tenant, actor and browser session.
The callback verifies the signature, claims the row once before code exchange,
verifies the merchant by authenticated readback, and checks the originating
session again before storing the grant. AES-GCM binds the encrypted grant to
the tenant and Clover provider. The grant contains the expiring token pair,
verified merchant ID and both ISO expiration timestamps. Its serialized
content is limited to 8,000 UTF-8 bytes.

Xprout commits a credential refresh lease before calling Clover. A successful
refresh writes the rotated pair and clears the lease only when the active
connection revision, merchant, previous ciphertext and lease still match.
An expired lease still records the attempt. After a timeout or lost response,
the merchant reconnects before using a new token. Clover documents a separate
recovery endpoint for eligible high-trust
apps and only advertises recovery for the immediately preceding token via a
specific response header. Xprout does not call that endpoint.
[Clover refresh and recovery](https://docs.clover.com/dev/docs/refresh-access-tokens)

Clover's published expiring OAuth flow gives no app-token revocation endpoint.
Disconnect removes the local grant. The operator must handle Clover-side app
access independently. The OAuth helper does not call legacy migration,
payment-source revocation, or merchant uninstall operations.
[Clover OAuth overview](https://docs.clover.com/dev/docs/use-oauth)

The incremental development migration `20261124121000_pos_clover_oauth.sql`
is applied and recorded. A repeat plan reported it already applied, and the
development schema/RLS/browser privilege probe passed. The guarded owned
production counterpart remains unapplied. See [integration status](pos-integrations.md#measured-local-checks).
