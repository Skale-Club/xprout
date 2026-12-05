# Xprout restaurant POS delivery plan

**Proposal for the owner · December 4, 2026 · Baseline `04f38da0`.**

The first commercial milestone is a cashier opening a drawer, selling through a full shift and explaining the difference between expected and counted cash. The second is a table that orders from a QR code and a waiter, receives several rounds, splits its bill and closes with the same balance on every device. Digital menus, guest checkout, existing restaurant settings and incoming Stripe orders must continue to work throughout the rollout.

## Development implementation

The initial implementation fixes actionable kitchen queues, retention of outstanding scheduled orders, payment evidence on kitchen tickets, table and location continuity, and recovery of a waiter submission after reload. It also adds the first native cash-register workflow for selected locations. Complete the tests and field acceptance below before expanding service.

To rehearse on an isolated development database, apply the owned payment-confirmation, table-location, cash-register and cash-refund schema files in order. Enable the existing owned identity and orders paths. Set `POS_CASH_PILOTS` to a comma-separated list of `tenant-uuid:location-uuid` pairs for fake locations. Staff ordering must be enabled for the restaurant. Managers can remove cash, refund a prior cash collection and close the shift. Staff can open a shift, add cash and collect an existing order's full balance in cash. The register appears at `/orders/register`. The waiter screen offers a counter sale for the selected pilot location and links the confirmed order to the register.

A suitable rehearsal is to open with 10.00, send a counter sale priced at 12.50, receive 20.00 and check change of 7.50. Add 3.00, remove 5.00 and refund 2.00 with reasons. The drawer should show 18.50 expected. Close with 18.00 and record the reason for the −0.50 difference. Exercise a lost response after collection and retry in the same tab after reloading. The original receipt should return and the drawer should increase only once. Use synthetic tender amounts and a disposable database. Run the same walkthrough in USD and BRL with separate restaurant fixtures. Show the kitchen ticket and the buyer's receipt as independent print actions.

### Shared table checks

For the development rehearsal, apply `20261204175000_pos_table_checks.sql`, `20261204175100_pos_table_check_invite_replay.sql` and `20261204175200_pos_table_check_cash_refunds.sql` after the cash schema. Configure `POS_TABLE_CHECK_PILOTS` with explicit `tenant-uuid:location-uuid` entries already in `POS_CASH_PILOTS`. Assign active tables to the location and enable waiter and guest dine-in capabilities to test both channels.

Open a check from the waiter screen and share its guest QR for the current party. Place guest and waiter rounds, then compare the table balance in both flows. Receive part of the balance at the register, using an exact amount or the equal split between people who still owe. A manager can reverse all or part of a cash receipt while the check is open. The register records the withdrawal against the original receipt and restores the same amount to the balance due. Transfer to another available table in the same location. The kitchen uses the destination for handoff and retains the original table on the ticket. New orders require the rotated guest invite. A repeated submission under the former invite can only recover its original accepted round. Collect the rest and close the check. On a new seating, the old invite cannot add a round. Exercise the same sequence for USD and BRL.

For cash splits by item, apply `20261204180000_pos_check_item_split.sql` after the shared check and cash refund migrations. Select units from the open check in the register. Their amounts come from the recorded total of each round, apportioned by recorded unit price so the sum includes that round's discounts and charges. The register shows which units have been paid and records the selected units on the original receipt. A manager can reverse that entire receipt while the check is open, returning its units to the available list. If a payment by amount leaves some cash unassigned, settle the remaining balance by amount or refund the unassigned payment before returning to item splits.

Combining separate checks, adjustments after a check closes, electronic tender and full offline operation remain rollout work. Regular cash order refunds continue through the existing single-order procedure.

## United States and Brazil

The owner requested the United States and Brazil for the initial commercial scope. Use USD and English for the US demo and BRL and Brazilian Portuguese for the Brazil demo. Keep restaurants, subscriptions, price references, settlement, taxes and receipts scoped to their market. Subscription parity still requires an authoritative offer and matching test prices for each market.

| Area | United States | Brazil |
| --- | --- | --- |
| Cash register | USD in English. Start with a single register and complete a simulated shift, including correction and close. | BRL in Portuguese. Rehearse with equivalent values and show that amounts, original receipt and drawer close agree in reais. |
| Hardware reference | Epson TM-T20IV USB/Ethernet, 80 mm thermal roll. Install the OS driver, select the 80 mm roll and print at actual size with browser headers and footers disabled. | Same paper profile and printable width. Test accented item names and currency on the installed driver. |
| Card and electronic tenders | Integrate Stripe Terminal's server-driven API using a simulated reader first. A BBPOS WisePOS E or Stripe Reader S700/S710 is a candidate for physical verification. Verify approved, declined, uncertain and retried payments with a single immutable transaction record. | Certify a provider that offers domestic BRL card-present payments. The reviewed Stripe Terminal regional matrix does not list Brazil. Evaluate Pix independently with a BRL test account, dynamic QR, signed confirmation, expiration and refund reconciliation. |
| Receipt and sales setup | Confirm taxes, tips and receipt fields against the pilot jurisdiction. Card receipts and settlement remain part of terminal acceptance. | Cash output is a payment acknowledgement. Before a fiscal rollout, confirm the UF and taxpayer setup, then test authorized NFC-e, cancellation, rejection, contingency and DANFE in homologation. |

The reference printer supports an 80 mm roll and a 72 mm printable area. Browser printing uses the installed driver. A successful dialog provides no physical confirmation of printing. [Epson printer specification](https://epson.com/For-Work/Printers/POS/TM-T20IV-Thermal-Receipt-Printer/p/C31CL47002) · [Printable area](https://files.support.epson.com/pdf/pos/bulk/tm-t20iv_trg_en_rev_d.pdf#page=90)

Stripe's server-driven Terminal path supports a reader simulator and expects an online connection for card-present payment. Acknowledgement from the reader means the request was received. Verify final PaymentIntent state before showing collection. [Terminal payments](https://docs.stripe.com/terminal/payments/collect-card-payment?terminal-sdk-platform=server-driven) · [Reader testing](https://docs.stripe.com/terminal/references/testing) · [Regional availability](https://docs.stripe.com/terminal/payments/regional)

### US Terminal counter rehearsal

Set up a fictional US restaurant with USD, staff ordering and an active branch in an isolated owned development database. Apply `20261204190000_pos_terminal_attempts.sql` after the owned pricing, cash and shared-check schemas. Run `node scripts/pos-terminal-fixture.mjs 4510` and keep that loopback process running for the rehearsal. Use `POS_TERMINAL_SANDBOX_PORT=4510` and `POS_TERMINAL_SANDBOX_PILOTS=<tenant-uuid>:<location-uuid>:tml_rehearsal:tmr_rehearsal` with that same location in `POS_CASH_PILOTS`. Enable the native auth, orders and payment data paths. The register sends its requests to `127.0.0.1` using a fictional SDK key.

1. On the waiter screen, start a simulated card sale, add items and save it for payment at the register. Find the reserved order by its reference in the register. The card section is available when the cash drawer is closed.
2. Select **Pay with simulated card**. The register sends the order's exact USD total to the simulated reader and waits. The kitchen sees the order after capture confirmation.
3. Submit `{"outcome":"approved"}` to `POST http://127.0.0.1:4510/__simulate` with `Content-Type: application/json`, then select **Check payment** in the register. Repeat with `declined`, choose **Retry this payment**, and approve the same intent. The register preserves the sale when a browser or reader response is lost. A stale command uses the current record. An overdue ambiguous provider write requires reconciliation after the local retry window expires.
4. Test cancellation before sending a reserved sale to the reader. To simulate a provider cancellation while the reader awaits a card, send `{"outcome":"canceled"}` to the fixture and check the payment. A reservation holds the sale for the card flow until its outcome is recorded.

Run `npx vitest run tests/unit/pos-terminal-sandbox.test.ts tests/unit/pos-terminal-checkout.test.ts tests/unit/pos-terminal-route.test.ts` for local SDK and API checks. The disposable Terminal PostgreSQL test runs in CI and covers the same-intent retry from a real durable reservation. Validate an actual Stripe sandbox account, connected-account routing, commercial card receipts, refunds, settlement and a physical reader before rollout.

### Brazil Pix counter rehearsal

Use a fictional Brazil restaurant with BRL, native staff ordering and an active branch in an isolated development database. Apply `20261204200000_pos_pix_attempts.sql` after the Terminal and other owned POS migrations. Run `node scripts/pos-pix-fixture.mjs 4511` and keep the local fixture running throughout the rehearsal. Configure `POS_PIX_SANDBOX_PORT=4511` and `POS_PIX_SANDBOX_PILOTS=<tenant-uuid>:<location-uuid>` with the same branch in `POS_CASH_PILOTS`. Enable the native auth, orders and payment data paths.

1. Start a simulated Pix sale on the waiter screen, add items and save it for the register. Generate the QR Code in the Pix section, even with the cash drawer closed. The code and copyable string are designed exclusively for the local fixture. The register renders one QR at a time on a 240×240 canvas with an exact bounded synthetic payload and a four-module quiet zone. No image file, upload or external URL is involved.
2. While awaiting confirmation, send `{"outcome":"paid"}` with `Content-Type: application/json` to `POST http://127.0.0.1:4511/charges/<order-uuid>/simulate`. Use **Consultar pagamento Pix**. The original order enters the kitchen after the server verifies its identifier, BRL amount and capture time.
3. Rehearse `expired` and `canceled` on distinct orders. Check the outcome in the register and confirm the QR disappears and the kitchen queue excludes those orders. Replay a lost create response and recover the original charge. Reservations keep other tenders from collecting that sale.

Commercial Pix still needs an eligible real provider and merchant account, signed confirmation, settlement reconciliation and refunds. Fiscal acceptance is independent of payment collection and requires jurisdiction-specific NFC-e homologation. São Paulo is an example with its own guidance. [Banco Central Pix Cobrança](https://www.bcb.gov.br/estabilidadefinanceira/pix-cobranca) · [Stripe Pix](https://docs.stripe.com/payments/pix) · [National NFC-e documentation](https://www.nfe.fazenda.gov.br/pOrtaL/listaConteudo.aspx?AspxAutoDetectCookieSupport=1&tipoConteudo=ndIjl+iEFdE%3D) · [São Paulo NFC-e](https://portal.fazenda.sp.gov.br/servicos/nfce)

## Delivery assumptions

The estimate assumes two engineers working substantially full time, a restaurant manager who can validate weekly, and scheduled QA and operations support around each release. Assume one pilot location, one currency, one register, two staff devices, one kitchen screen, one receipt printer and one integrated terminal. Use a second synthetic location in development to test isolation. Confirm the country, currency, local tax and receipt requirements, service style, tip practices, device models, processor access, connectivity and current shift procedure with the pilot manager in week 1. A multi-country launch needs its own validation.

| Milestone | Indicative window | Depends on | Acceptance owner |
| --- | --- | --- | --- |
| Baseline and hardware selection | First 2 working days | Restaurant and engineering availability | Product owner and shift manager |
| Current ordering fixes | Weeks 1–2 | Baseline fixtures | Kitchen lead and QA |
| Financial records and migration rehearsal | Weeks 3–4 | Interviews and current order behavior | Backend lead and finance/operations reviewer |
| Counter, drawer and terminal in development | Weeks 5–7 | Financial records, test terminal and processor access | Cashier and payments engineer |
| Supervised counter pilot | Target week 8 | Hardware rehearsal, agreed business rules and authorized activation | Shift manager and on-call engineer |
| Shared table checks and split tenders | Weeks 9–11 | Check/payment foundation and counter pilot learning | Floor manager and waiter |
| Busy-service rehearsal and limited expansion | Weeks 12–13 | Table acceptance and physical recovery tests | Product owner, shift manager and operations |
| External connector pilots | Separate schedule by vendor | Accessible source, commercial access, real authorization and kitchen acceptance | Integrations lead and pilot restaurant |

These are planning ranges from kickoff. Reader delivery, processor approval, local receipt requirements and restaurant availability can move the live dates. Re-estimate at the end of weeks 2 and 4. Price, calendar commitments, provider selection and production activation remain owner decisions.

## 0. Observe a shift and secure the test environment

- Watch one opening, one rush and one close. Collect anonymized examples of a ticket, a sale, a refund, a drawer count and a settlement report. Record how often staff cross-check paper, how long a simple sale takes and how the restaurant resumes after an outage.
- Map cashier, waiter, kitchen, manager and support permissions. Identify who can discount, void, refund, move money, reopen a shift and explain an exception. Record the business-day cutoff and who owns a check across shift changes.
- Build synthetic development fixtures for cash, online card, pay-at-counter, cancelled, scheduled, partial, refunded and uncertain payments. Include two locations with a “Table 1”, concurrent devices and a shift crossing midnight. Use the owned PostgreSQL path for browser-to-database acceptance. Keep external effects confined to simulators or approved sandboxes.
- Inventory the pilot hardware and available payment integration. Set a primary terminal candidate and an alternate implementation path for rehearsal with a simulator. Validate terminal connectivity, printer protocol and drawer control on the intended devices before committing a live pilot date. Assign one technical owner and one restaurant sign-off owner per milestone.

## 1. Stabilize the orders restaurants already take

| Work item | Implementation target | Test that closes the item |
| --- | --- | --- |
| Kitchen intake and handoff | Use the shared fulfillment rules for the default queue and for list, grid and detail actions. Give ready orders a discoverable handoff view. Keep orders requiring unconfirmed online payment out of preparation. | A confirmed online payment appears after login, after refresh and when the confirmation arrives while the board is open. Both a paid order and a pay-at-counter order can start preparation. A ready pickup can be handed over. |
| Truthful tickets | Read known collection evidence separately from preparation. Where history cannot establish payment, show an explicit unverified state and access to review. | The same unpaid order remains unpaid on the printed ticket through preparation and handoff. A confirmed payment prints correctly. Cancelling a ticket alone cannot mark it paid or refunded. |
| Scheduled orders | Query outstanding work by fulfillment state and service time. Page active work deterministically, separate completed history, and distinguish future bookings from orders due for preparation. | On the service day a fresh kitchen device finds an order created three to seven days earlier, even when more than 500 newer records exist. Exercise local opening hours and a daylight-saving transition where applicable. |
| Tables, locations and device freshness | Carry validated IDs through existing printed QR URLs, branch choice, menu changes, dish links and waiter submission. Keep public canonical URLs clean. Resolve legacy unassigned tables explicitly. Refresh table state across devices. | Two locations with identical table names receive only their own tickets. A guest can change menu and return to the table. A waiter sees a second device's order and kitchen completion. |
| Action outcomes | Show last successful refresh, failed changes and retry status. Preserve stable submission IDs across uncertain responses and reloads. | Disconnect after the server receives a round. Reopen the screen and recover its original result. The kitchen receives a single round and the operator can see its outcome. |

First pull-sized changes can ship independently on the development path: failing queue/ticket regressions, queue/action parity, ticket labels, scheduled query and pagination, then table identity and visible synchronization errors. Follow the [kitchen board](../../src/app/(admin)/orders/OrdersClient.tsx), [ticket](../../src/app/(admin)/orders/KitchenTicket.tsx), [order transitions](../../src/lib/orders/status-machine.ts), [owned order reads](../../src/lib/data/orders.ts) and [waiter entry point](../../src/app/(public)/[slug]/waiter/WaiterPage.tsx).

## 2. Build the financial foundation

1. Introduce a persistent check and balance. A counter sale can create a one-order check. A table check can later hold multiple rounds. Keep the kitchen lifecycle on orders and lines, the guest balance on the check and collection evidence on payment records. Preserve existing order IDs, receipt links and API callers.
2. Record tenders, applied amounts, cash received and change, provider references, refunds and reversals. Store integer minor units with currency, tax, discounts and tip snapshots. Define rounding allocation for a split so that the last share absorbs the remainder and totals agree exactly. Distinguish authorization, collection, unsettled provider payout and refund. Record reversals as linked entries with actor, time, reason and approval.
3. Scope operations to restaurant, location, operator and register/shift as applicable. Give submissions stable operation IDs. Make duplicate webhooks, repeated taps and lost responses converge on a single result. When a terminal times out after authorization, retrieve the known operation before another collection. Use the existing server-side amount checks, signed webhooks and provider idempotency logic. Keep payment credentials and raw card details out of POS storage, receipts and logs.
4. Migrate additively on owned PostgreSQL. Rehearse on fake data; backfill only verifiable facts. Stage ambiguous historical records for review, preserve previous totals, compare counts and amounts per tenant/location/currency, and run old and new read calculations side by side. Start financial shift reporting from an explicit opening balance. Exercise concurrent receipt and refund operations. Adapt the [reconciliation command](../../scripts/reconcile-payments.ts) to the production data path.
5. Deliver a manager exception list with order, check, tender, provider reference, expected amount, observed amount, age and resolution history. Compare card collections and refunds to provider transactions; compare payouts separately, allowing for fees and settlement delays. Retain evidence of retries and partial failures.

**Exit test.** An independently calculated fixture register agrees to the smallest currency unit after cash, card, mixed tender, tip, partial refund, duplicate callback and simultaneous attempts to collect the same balance. Each historical unknown is visible. A manager can trace an exception from the receipt to its source and correction.

## 3. Deliver the counter and a full shift

- Give the cashier a touch-friendly counter screen with fast search, categories, item options, notes, basket editing, service mode and accessible keyboard/touch controls. Reuse catalog prices, availability and tenant capabilities. Preserve existing guest and read-only menu experiences.
- Support opening float, cash sale, change calculation, integrated present-card sale, receipt, authorized void before collection, full or partial refund after collection, drawer cash-in/out and recorded reason. Attribute activity to the operator. Keep receipt reprints identifiable; allow the manager to investigate uncertain printer delivery before reprinting.
- Close by restaurant business date and register. Collect the physical count, compare with expected cash, identify open checks and unsettled/unknown tenders, and record the manager's explanation. Display cash sales, card sales, tips, tax, discounts, refunds and provider settlement separately. Preserve the signed-off close and record subsequent adjustments.
- Use the physical drawer equation: opening float + cash collected net of change + drawer additions − cash refunds − drawer withdrawals. Include tips or tip payouts exactly once according to their recorded cash movement. Test with a known worksheet and a deliberately short drawer. A card sale or card refund must leave drawer cash unchanged.
- Ship searchable receipt history, a close report/export, operator guidance and support lookup by receipt ID. Record service promises and escalation contacts for terminal, printer and settlement issues.

**Counter pilot.** First rehearse with the team and synthetic transactions. Compare a supervised shift against the restaurant's current recordkeeping using one actual collection per sale. Expand to another shift only after the manager explains every difference, the kitchen accounted for every accepted order, and uncertain terminal responses can be recovered on real hardware.

## 4. Share a check between QR, waiter and counter

- Use an explicit table-service session tied to the location and current seating. Keep each submitted round as an identifiable order; route only the new lines to preparation. A newly seated party receives a fresh session. Scope guest access to its allowed actions and keep staff controls restricted.
- Implement check review, movement of open items, table transfer/merge, and split by seat, item or amount. Support mixed tender and reopen/correct operations with permissions. Preserve item ownership, previously paid amounts, taxes, discounts, tips and the reason for corrections. Make the effect of a transfer visible to both operators.
- Publish confirmed changes to each device; recover from stale versions by refreshing and showing the outstanding balance. Handle two waiters moving the same item, two guests paying the last balance, and an item becoming unavailable during a round. Give the operator an explicit resolution for a disputed or pending charge.

**Exit test.** Two guests and a waiter add three rounds to the same table. One guest pays cash, another pays by card and a third takes an item onto a separate bill. The sum of allocations, receipts and remaining balances agrees across devices, and preparation counts each submitted item once. Closing and reseating the table isolates the next party.

## 5. Handle the rush, failures and rollout

| Scenario | Required behavior and evidence |
| --- | --- |
| Lost network, restart or device replacement | Persist the draft and submission identity with bounded retention and tenant/user isolation. Show queued, acknowledged, failed or unknown state. On reconnect retrieve the server result and reconcile before retry. Define which actions can be taken offline on the chosen hardware. Treat delayed card results as pending until confirmed. |
| Different kitchen stations | Configure per-location routing and a default route for uncategorized items. Route drinks to bar and food to kitchen, track readiness separately and assemble final handoff. An edit after firing sends an identifiable change ticket. |
| Printer runs out of paper or disconnects | Record queued, sent, failed or uncertain delivery as the hardware supports. Show outstanding work on the kitchen screen and support an operator-marked reprint. Exercise power loss after dispatch and avoid automatic duplicate preparation. |
| Last portion sells | Apply the restaurant's sold-out rule at order confirmation, propagate availability to QR, cashier and waiter, and tell an affected guest which item to replace. |
| Rush volume and a failed deployment | Replay representative peak traffic and simultaneous check changes on the owned data path. Review latency and backlog against the pilot baseline. Rehearse per-restaurant feature disablement and restore. After real takings, preserve new financial records, reconcile pending work and provide read access to receipts during fallback. |

**Proposed expansion criteria.** Review three consecutive pilot shifts including one busy period. Require zero unexplained missing accepted orders, zero duplicate collections, zero unexplained close differences and a traceable outcome for every terminal or printer exception. Log every discrepancy, including explained cash-count errors. Track time to first kitchen visibility, time to complete a counter sale, oldest unsynced action, outstanding funds, support calls and time to close. Set latency targets from the restaurant's baseline in week 1. Compare like service periods. An unresolved money or order-loss issue pauses expansion; the shift manager and on-call engineer own recovery and reconciliation.

## Parallel product work and provider dependencies

| Stream | Deliverable | Priority and test |
| --- | --- | --- |
| Subscription currency | Make the public offer, authenticated offer and provider price agree for each market, currency and period. | Address alongside the first fixes. Compare a selected test offer end to end with the sandbox checkout. |
| Guest checkout | Surface targeted actions for sold-out items, delivery eligibility and loyalty rejection. Keep user selections through recovery. | Schedule alongside table work. Complete each recovery flow on a phone. |
| Analytics | Distinguish QR entries from ordinary visits; apply menu/location filters consistently to attribution. Label marketing revenue and financial takings independently. | Deliver with management reporting. Reconcile the sales report to the payment records and test QR/direct traffic separately. |
| Media, access and Android | Enforce encoded video byte caps and a poster before publication, handle converter failures and bound ongoing work. Check touch and keyboard flow, error announcements, translations and the installed Android experience. | Plan media hardening with the existing [media policy](media-policy.md). Verify on actual pilot devices and exercise large and invalid inputs in development. |
| Existing external POS | Start by locating the historical branch and verifying it against current schemas. Square has the strongest recorded sandbox evidence. Test browser authorization and credential renewal, catalog/modifier mapping, tax/tip rounding, provider ticket creation, kitchen acknowledgment, replay, cancellation, refund ownership and disconnect. | Run independently of the native counter. Each restaurant chooses which system owns collection and which sends kitchen tickets. Require one charge and one kitchen dispatch for a purchase. |
| Other providers | Keep Toast, Clover, Lightspeed Restaurant K-Series, Aloha/NCR Voyix, Oracle Simphony and PAR in the existing scope. Maintain a per-provider checklist covering access, commercial approval, contract mapping, sandbox, physical kitchen confirmation and a named pilot. | Select the next provider from actual customer demand and access readiness. Recheck outstanding approvals with the owner before external submissions or commitments. [Integration history](https://app.notion.com/p/422b7a68612181c1be90d8065b8539b5) |

## Verification, rollout and ownership

| Level | Evidence |
| --- | --- |
| Unit and component | Queue and action matrix, receipt labels, remaining balance, rounding, tip and tax allocation, tender/refund transitions, drawer arithmetic, and error feedback. |
| Database and concurrency | Real disposable PostgreSQL tests for atomic writes, isolation across restaurants and branches, duplicate events, races, backfill parity and rollback compatibility. |
| End to end | Browser journey through QR, waiter, kitchen, terminal sandbox, receipt and shift close using the owned runtime. Preserve guest-only and menu-only behavior. Include multi-device and translated flows. |
| Hardware and field | Pilot manager signs off on physical counts, kitchen tickets, printer failures, terminal recovery, busy service and receipts. Compare the close against an independent worksheet and provider transaction evidence. |
| Release operations | Start on dev with fake restaurant data. Use a restaurant/location feature switch and additive schemas. Verify backup/restore readiness, observe queue age and financial exceptions, and obtain the owner's existing approval before production migration or activation. Extend to a second location after the pilot criteria are met. |

**First work package.** Engineering and the kitchen lead can start with four regression cases on the current code: a newly paid order on the default board and its detail action, a pay-at-counter ticket after preparation starts, a seven-day booking loaded on service day with a busy history, and a table QR switching menus in a two-location restaurant. These four cases protect transactions the product already accepts while the owner selects the pilot site and hardware.
