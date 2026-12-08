# Oracle Simphony Cloud Lab connector

Status on 2026-11-24: implemented for narrow, operator-confirmed nonproduction
STS Gen2 Cloud Labs. Mocked contract tests pass; no Oracle credentials, lab,
token renewal, real check or commercial approval has been verified.

## Provisioning and connection

Oracle must supply the isolated Cloud Lab, its exact HTTPS API origin, an issued
OIDC ID token and configured organization, location, revenue center, menu,
training employee and takeout order type. Cloud and on-premises authentication
are different; this adapter does not implement on-premises authentication or
the merchant's complete authorization/renewal journey. Consult the
[Oracle integration program](https://www.oracle.com/europe/food-beverage/restaurant-pos-systems/pos-integrations/partners/)
and [STS Gen2 authentication](https://docs.oracle.com/cd/F32325_01/doc.192/f32335/c_overview_stsgen2_authentication.htm).

The platform operator configures `SIMPHONY_SANDBOX_ORIGIN` with the exact
Oracle-issued `https://...oraclecloud.com` origin and sets
`SIMPHONY_SANDBOX_CONFIRMED=true` only after confirming the environment is a
test lab. `POS_SANDBOX_ENABLED=true` and the normal development egress policy
also apply. Production is refused. A restaurant cannot submit a host URL.

Superadmin grants Simphony to the test restaurant; its owner follows the
provider guide under Settings → POS integrations. An authorized developer
supplies credential JSON containing `idToken`, `orgShortName`, `locRef`,
`rvcRef`, `menuId`, `checkEmployeeRef`, `takeoutOrderTypeRef` and
`pickupConfigurationVerified: true`. Numeric identifiers are JSON numbers.
The location field is `locRef:rvcRef`. The explicit pickup assertion must come
from the POS administrator's configuration review, not a guessed order-type
number or name. Credentials remain encrypted with tenant/provider binding.

The adapter reads the location's actual currency (USD/CAD), location/revenue
center identities and configured order-type membership before accepting a
connection. Menu identity is verified on catalog load and before submission.
No unused universal organization or arbitrary URL is accepted.

## Supported order contract

The v2 menu and v1 unavailable-item APIs supply simple fixed-price items.
Definition and price sequences may be zero. Items with default condiments,
condiment rules, alcohol, multiple definitions/prices or combo membership are
excluded. Catalog content and availability produce a bounded version hash;
stale mappings and cursors fail closed. Provider media is not imported.

Only pending, immediate pickup orders with a frozen exact total are eligible.
The adapter validates current prices, invokes the check calculator, validates
its line identities/quantities and totals, creates one training check, then
reads that check by its provider reference. Every receipt must match the
organization/location/revenue center, training employee, takeout type, native
UUID reference and its 32-hex idempotency representation. The API's full
check-name echo must be confirmed with real Lab evidence; its POS display is
documented to truncate names to 20 characters.

Training evidence is required in quote/create/read receipts. Taxes, discounts,
service charges, tenders, partial payments, condiments, combos and modified
receipts are refused. Decimal monetary values must represent exact cents.
This connector does not send payments, cancel checks, import customer data or
register a webhook. A later externally paid/modified check can require operator
review rather than pass the narrow receipt contract.

Oracle duplicate detection is limited in time and scoped to a workstation;
the native durable delivery therefore consumes one attempt before network
access and never reclaims an expired attempt into another create. The
`Simphony-Features: detect-duplicate-request` header is sent only when creating
the check. A failure before the create also consumes the conservative attempt;
there is no automatic reset or delete/requeue bypass.

For an uncertain result, the administrator locates the original check in
Simphony and enters its `checkRef` under **Verify existing order**. This only
reads and validates that receipt against the frozen delivery, then saves the
result with current tenant/provider/connection revision guards. It never
creates a replacement check. A running attempt must finish first.

`open`/`closed` check state and Oracle's `Uninitialized`, `Submitted`, `Prepared`,
`AllPrepared` and `Packaged` preparation states stay distinct. Missing
preparation status is `NOT_VERIFIED`. Returning a preparation state in a mock
does not prove actual workstation, printer or KDS delivery.

## Reproducible API acceptance

In ignored `.env.local`, provision `SIMPHONY_SANDBOX_CREDENTIAL_JSON` and
`SIMPHONY_SANDBOX_LOCATION_ID` in addition to the operator flags above. The
credential JSON must be one dotenv value. Never send the token in chat.
Optionally select an exact simple fixture with `SIMPHONY_SANDBOX_FIXTURE_NAME`.

```sh
node --import tsx scripts/pos-simphony-sandbox-check.mjs
node --import tsx scripts/pos-simphony-sandbox-check.mjs --apply
```

The default performs provider reads only. `--apply` persists a frozen attempted
record before a single synthetic training check with two units. The local
exclusive lock has no expiry; ensure an abandoned process has stopped before
removing it. Reruns with a saved provider reference perform GET reconciliation
only, even with `--apply`. A saved attempt without a reference refuses another
create: locate the original check and set
`SIMPHONY_SANDBOX_ACCEPTANCE_ORDER_ID` for read-only verification. Preserve
`SIMPHONY_SANDBOX_ACCEPTANCE_STATE`; do not reset it to force another attempt.
Changes to the environment/store configuration invalidate the saved scope.

## Primary contracts

- [Location and currency](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v1-organizations-orgshortname-locations-locref-get.html)
- [Revenue center and order types](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v1-organizations-orgshortname-locations-locref-revenuecenters-rvcref-get.html)
- [Menu v2](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v2-menus-menuid-get.html)
- [Unavailable items](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v1-menus-items-unavailable-get.html)
- [Calculator](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v1-checks-calculator-post.html)
- [Create a check](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v1-checks-post.html)
- [Read a check](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/op-api-v1-checks-checkref-get.html)
- [Duplicate detection limits](https://docs.oracle.com/en/industries/food-beverage/simphony/omsstsg2api/detect_dup_requests.html)
