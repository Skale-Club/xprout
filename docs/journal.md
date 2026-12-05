# Xprout development journal

## 2026-11-29 - Add the local UI Explorer

Owner requested the same UI Explorer after the Simula Gol, Xtimator and Xpot
tools. Preserved neutral grey chrome and Skale Club blue details. Read Xprout's
agent files, bounded Notion history, actual installed Next server/client,
image/navigation guides, media policy and shared menu/design-variant contracts.

Implemented a separate React19/Vite entry, importing real shared renderers.
Ten explicit screen states cover read-only/ordering/empty menus, the visual
feed, dish details/options and populated/empty admin menu and kitchen lists.
Twenty component fixtures cover shared sheets, dialogs, menu controls, cart,
photos, headings and administrative controls. Unadapted modules are Source only.
The observed catalog contains155 page/state modules,86 exported components,
233 editable files and9 base platform colour tokens.

Dense gallery screenshots are rendered serially and cached; inspection compares
actual desktop1440x900, tablet768x1024 and phone390x844 viewports. The source
inspector reads/edits original UI files with syntax/revision checks, exact
backups and atomic writes. Undo is another checked save. Native token pickers
preserve colour formats/alpha and conditional/derived declarations. The same
renderer appears in each applicable context; no per-restaurant UI fork exists.

Fixtures use fictional tenant/menu/order data. Next image/link/navigation/lazy
adapters preserve presentation inside a dedicated Vite entry. Only explicit
kitchen GETs return local fixture data; mutations, unknown/external requests,
clipboard, geolocation, camera/media, NFC/USB/serial, print and XR effects are
disabled. Fresh in-memory storage per preview prevents cart/selection leakage
across frames or scenarios. Suspense/feed readiness prevents captures of an
unfinished lazy client. No ordinary Next server, environment file, auth, data
store, Stripe/POS, AI, upload or real order is initialized by the tool.

Readonly menus use the actual no-order capabilities. Real product/tenant colour,
price, typography and registered-variant behavior remain in their shared
components. Reused media is one existing accepted local WebP:
public/marketing/v3/dish-tiramisu.webp, decoded914x686 and27,554 encoded bytes,
within the photo profile1200px/102400bytes. The list/cart/option fixtures use
native no-image states. Feed uses its native main-photo fallback, with no
portrait-composition acceptance claim. No media was generated, uploaded or
published and no media budget bypass was added.

Observed verification:18 focused workspace/cache/HTTP tests pass; root Explorer
TypeScript including the real model-viewer ambient declaration passes; isolated
Vite build passes with use-client/sourcemap/chunk warnings. Actual30 fixtures
at three widths pass90 cases, including no cart controls in read-only menus.
Browser search/reset, cached gallery, representative12 comparison frames,
original shared source, three standalone-menu widths and phone fit pass.
Local mutation/external-request denial and9 native pickers pass. Additional
interaction/storage and installed-worktree receipts follow in the evidence.

The first fixture typecheck exposed a local DishPhoto fit mismatch and missing
root coverage of the existing model-viewer declaration; both were corrected
without modifying product sources. A delegated backend tool remained stalled
on an earlier approval; root took over and adapted/tested the existing safe
backend directly. No work was discarded. Studio validator invoked and bounded
at45 seconds: Incomplete; no global pass. Ordinary Next build, live provider,
physical device/AR and product publication Not run.

Delivery is a separate feat/ui-explorer worktree from dev64cc6b1. Original dev
and all earlier Explorers are preserved. Existing Vite7.3.7/PostCSS8.5.28 lock
entries become explicit dev dependencies; no new download. Guide, decision
and roadmap: docs/ui-explorer.md. Owner approved adaptation/palette; explicit
local fixture engineering remains Under Evaluation. More screen states need
adapters. No push, merge, feature activation or publication.

Routing: GPT-6 handled architecture, backend takeover, isolation/security,
installation and final verification. gpt-6.2-sol workers drafted the frontend,
catalog mapping and cache/browser harness; root reran observed checks.
Estimate: around10:00 New York/~30min. Final timing, installed checks and
verified Notion readback are recorded in the completion receipt.


Completion receipt: all90 fixture/viewport cases, read-only no-cart, native quick-add/storage, denied mutations/external requests and9 native pickers pass. Installed browser acceptance,18 repeated focused tests, types and isolated build pass.25 source/document hashes and declared lock versions verified; reused media matches the independently audited original. Studio validator Incomplete45s, no global pass. Journal XMM-196 and affected Current State synchronized and both read back: https://app.notion.com/p/427b7a686121812ea92fe38a3cefffd2. Evidence: .local/ui-explorer/evidence/delivery.json. Estimated30min, actual about25min. Local/uncommitted; dev preserved, no publication.
