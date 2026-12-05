# UI Explorer

Local interface workbench for Xprout, adapted from the earlier studio Explorers
at the owner's request on 2026-11-29. Its chrome uses neutral grey surfaces and
Skale Club blue details. Real restaurant/menu components retain their own
configured colour, typography, price and capability rules.

## Run

From this Xprout checkout:

```powershell
npm run ui:explorer:open
```

Open http://127.0.0.1:5194/ui-explorer/. The launcher reuses only a matching
checkout's local instance or starts Node hidden. Pass `-NoBrowser` to
`scripts/open-ui-explorer.ps1` to start/check without opening a browser, and
`-Port 5195` to choose another port. `npm run ui:explorer` runs in the foreground.
PID/logs are in `.local/ui-explorer/`; stop only that identified process.
The ordinary Next development server and its environment are unnecessary.

Uses the existing installed dependencies and free `agent-browser` CLI. Override
its executable with `AGENT_BROWSER_CLI`. Vite/PostCSS are explicit development
dependencies at the versions already present in the lock. No new download,
paid service, database or provider configuration is needed on this machine.

## Workspace

- Screens: automatically discover actual route modules, plus explicit real
  client renderers composed with fictional restaurant/menu/order data. Modules
  without an independent adapter are honestly Source only; this does not claim
  to mount authenticated Next Server Components.
- Components: discover actual exported shared UI automatically; dedicated
  fixtures expose realistic controls and states. Remaining exports are Source
  only rather than receiving separately drawn replacement artwork.
- Inspect: actual desktop1440x900, tablet768x1024 and phone390x844 frames, or
  one device with zoom, reload, separate opening and original source inspection.
  The gallery uses serial cached screenshots, retaining the prior completed
  image while a refresh is queued. Only inspection mounts live applications.
- Tokens: experiment with actual first-unconditional-root colour declarations
  in `src/app/globals.css`; native pickers retain syntax/alpha. Save edits shared
  source and preserves comments, derived `@supports` rules, responsive blocks
  and Tailwind mappings. Restaurant colours supplied through the real component
  context remain restaurant configuration, not a tool-specific product fork.
- Files: read/edit the enumerated page/component TSX/CSS and explicit shared
  design sources. Save validates syntax/current revision, keeps exact previous
  bytes and atomically replaces source. Undo is another checked save. Source
  editing does not provide freeform dragging or edit native design documents.

Refresh the catalog after external source edits. Revisions follow local fixture,
client and shared design dependencies. Saved product changes still require the
ordinary related-surface review and authorized release.

## Boundaries and media

The service binds to loopback, rejects foreign hosts/origins, and requires a
per-process key and JSON for writes. Server/API/secret modules, traversal and
linked/hard-linked paths are outside the inventory. Cache, logs, evidence and
backups remain under ignored `.local/ui-explorer/`.

Explicit development adapters replace Next navigation/images/lazy loading and
server actions. Server-only imports fail closed. Fixtures use deterministic
local state; mutations, unknown requests, external connections and hardware
effects are unavailable. CSP and Permissions Policy add browser boundaries.
No normal Next server, environment file, database, authentication, live order,
Stripe, POS, AI, upload, tracking, messaging or AR/camera session is started.

The current installed Next guides, Xprout media policy, shared customer-menu
design contract and registered-design-variant rules were read before adaptation.
Read-only menus keep their capabilities, and there is no slug-based fork or
tenant data write. Existing local WebP assets, when used by a fixture, must pass
the actual byte/dimension/profile rules and accepted-source helper. The tool
does not generate/upload media or publish an unoptimized original. Media
readback for reused assets belongs to the evidence, not an invented global
media-compliance claim.

The top-level development entry is excluded from ordinary application routes.
Its isolated build is verification output and requires the local editing API.
A tool build/source save is not a hosted editor or a product publication.

## Verify, decision and roadmap

```powershell
npm run ui:explorer:test
npm run ui:explorer:check
npm run ui:explorer:build
npm run ui:explorer:verify
npm run ui:explorer:fixtures
```

Browser checks require the service. Evidence lives in
`.local/ui-explorer/evidence/`; the dated journal records actual commands and
results. Ordinary Next builds, live integrations and physical-device/AR/media
publication remain distinct.

Owner-approved scope: the same local UI Explorer workflow and neutral/blue
chrome. The explicit Vite fixture implementation is Under Evaluation. Reusing
actual shared renderers avoids a duplicated gallery; running the full app adds
unrelated account/database/provider state; an external editor adds infrastructure
without replacing safe local source edits. Trade-off: more independent screen
states require explicit adapters. Preserve source-only labels, extend fixtures
as needed, and review related menu/admin surfaces when product edits are saved.
Stop the identified tool process to remove its runtime effect; preserve backups
and use ordinary history-aware reversal for source edits already made.
