# Xprout Google Play release evidence

Publication verified on December 2, 2026, Eastern time. Production version 0.1.0 (1) was released at 00:28 EST (05:28 UTC).

## Build and Play Console

Package `com.xprout.app` uses version `0.1.0` and version code `1`. The [signed build receipt](android-build.json) records the artifact hashes, signing fingerprints, and track details.

| Track | Version | Observed state |
| --- | --- | --- |
| Internal testing `4700956019258008663` | `1 (0.1.0)` | Available from December 1 at 23:53 EST (December 2 at 04:53 UTC) to the one owner tester in **Xprout internal testers**. |
| Production `4697812884764109270` | `1 (0.1.0)` | Full rollout configured for Brazil and the United States. Play confirmed submission of 13 changes on December 2 at approximately 00:20 EST (05:20 UTC). Submission 1 is **Published** and the active production release is **Available on Google Play**, released at 00:28 EST (05:28 UTC). |

Managed publishing was off and publication completed automatically. The Console confirmed submission 1 as Published and production as Available on Google Play. The public store page displayed the correct title, developer, six screenshots and Install button. Independent requests without cookies returned HTTP 200 and the title, developer and Install markup in both BR and US. Physical-device testing through a Play-installed build was not performed: ADB listed no connected devices, and no emulator was launched. [Public listing](https://play.google.com/store/apps/details?id=com.xprout.app) · [Submission activity](https://play.google.com/console/u/0/developers/9003252933054961379/app/4976204207380736633/publishing/submission-activity)

Play accepted six phone screenshots and showed the English (United States), Portuguese (Brazil), and Spanish (Latin America) listings ready for review. All 11 App content items were complete. The Business category had `support@xprout.app` and the HTTPS website saved. The adult audience was 18 and over. Ads, Advertising ID, government, and health declarations were negative. The Financial features declaration identified rewards. IARC assigned **12** in Brazil and **Teen** in the United States.

Two restricted App access entries were saved for the merchant and guest. Full reviewer access was attested after the role tests. Optional trusted-partner feedback was off. The [Data safety record](../../../android/store-listing/data-safety.md) summarizes the saved disclosure.

## Web runtime and review fixture

- Production readback confirmed `a8bf22c0f176b55ed518e6abf50cce3c03a8832f`. Main CI passed 2,387 unit tests, 133 Playwright tests, 36 SEO checks, Lighthouse, and the PostgreSQL gates. [Main CI run](https://github.com/Skale-Club/xprout/actions/runs/46812543069)
- The owned production schema workflow applied the three migrations for reviewer identity, account deletion, and content reporting. [Schema apply run](https://github.com/Skale-Club/xprout/actions/runs/46811417822)
- The release checks verified normal browser sign-in through the real Google Identity Platform and an Xprout app session for both fixture roles. The guest completed the configured invisible reCAPTCHA without a production configuration change.
- All 58 browser-session smoke checks passed on `a8bf22c0`. They covered readiness, both Digital Asset Links certificates, privacy and deletion pages, merchant menus, products, settings, tables and kitchen display, the sample cash order and idempotent replay, the order transition and guest history, assistant response and reporting, cross-tenant denials, restricted support roles, and blocked Android digital billing. The local readback is `.cache/ops/xprout-live-checks-receipt.json`.
- The guest used the live text assistant to ask the price of the Harvest grain bowl. It displayed 14 USD and accepted the answer report on the deployed hotfix. A live voice transcription also passed during the earlier `9059ab16` fixture verification. [Earlier main CI run](https://github.com/Skale-Club/xprout/actions/runs/46808906596)
- Six additional loyalty checks passed after enabling the sample restaurant's program. The fixture earns one point per 500 cents and offers 1,000 cents off at 20 points. The settings and guest Rewards card agreed. Other store settings and the guest's zero balance were preserved. The local readback is `.cache/ops/xprout-loyalty-receipt.json`.

## Remaining device coverage and recommendations

No physical Play installation, toolbar-free TWA, microphone permission, hardware Back or AR hardware claim is made. The published production dashboard recommends checking edge-to-edge behavior, deprecated edge-to-edge APIs and R8 optimization. These are non-blocking recommendations for a subsequent Android maintenance release; no new artifact was substituted after approval.

## Legal and support

The release legal update was published using a compare-and-swap check against the prior settings. The readback at `.cache/ops/xprout-legal-inspect.json` verified that the stored legal update matched the prepared payload and that unrelated settings stayed unchanged. The Terms and Privacy Policy use `support@xprout.app`. The Privacy Policy links to the public account deletion page. The Xmail inboxes `support@xprout.app` and `play-review@xprout.app` passed delivery checks. [Terms](https://xprout.app/terms) · [Privacy Policy](https://xprout.app/privacy) · [Account deletion](https://xprout.app/delete-account) · [Release legal source](../../legal/google-play-legal-update-2026-12-01.json)

| Compare-and-swap stage | SHA-256 recorded in the receipt |
| --- | --- |
| Before | `3915051f8ff29a7545e191ff1856e38eb8e63c7b2beea142efc2b6455b962c5f` |
| Prepared and stored readback | `f94a8663f657bdc6c5ccae8cf5a6424e4d1bcecff76f7c5944332e9196be4118` |

| Published document | SHA-256 of the Markdown body in the release source |
| --- | --- |
| Terms of Service | `7a76b20f5cf5f8040be4cb054099b4532005ccb2b0783cc169b5aad8f0af070f` |
| Privacy Policy | `1a4c3e617f67898ee2c7236f48d6d3a1988de3301f0dd631194b5753e16b81f6` |

## Phone screenshot inventory

The six captures show the live app in a phone-sized browser view with the fictional review restaurant. Each original is an 8-bit RGB JPEG without alpha. The repository copies match the original capture bytes. The listing budget is 100 KiB per image, consistent with the ordinary raster photo budget. Together the six files are 140,017 bytes. [Listing metadata](../../../android/store-listing/metadata.json) · [Media policy](../../product/media-policy.md)

The two 432 × 768 captures are exactly 9:16. The four 422 × 750 captures differ by 0.125 pixels from exact 9:16 at their captured height. All six meet Google's baseline dimension and side-ratio requirements for phone screenshots. They are below the 1080 × 1920 recommendation for placement in large-format promotions. [Google Play screenshot requirements](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en)

| Screen | Original file | Encoded dimensions | Bytes | SHA-256 |
| --- | --- | ---: | ---: | --- |
| Merchant dashboard | [xprout-phone-01-dashboard.jpg](../../../android/store-listing/screenshots/xprout-phone-01-dashboard.jpg) | 422 × 750 | 25,100 | `9acf9411460136b3e5d16e2f8e823addd739cce00edee95d4e4147d9f321f437` |
| Product catalog | [xprout-phone-02-products.jpg](../../../android/store-listing/screenshots/xprout-phone-02-products.jpg) | 422 × 750 | 22,961 | `58c1c9b7a125d3deb64699a0c2a9f05901cf3c7117f6cb0af076b5c712f82051` |
| Kitchen order queue | [xprout-phone-03-orders.jpg](../../../android/store-listing/screenshots/xprout-phone-03-orders.jpg) | 422 × 750 | 25,613 | `e17c625c1ccb25dd779f186088d445fdad0572374ceb6248c757d9dc6f11bd9f` |
| Waiter tables | [xprout-phone-04-tables.jpg](../../../android/store-listing/screenshots/xprout-phone-04-tables.jpg) | 432 × 768 | 13,229 | `ead7c73eaf4b846e08658bd13bcf4a2ca8603ee59ef751a61075ceaca348694d` |
| Guest menu | [xprout-phone-05-menu.jpg](../../../android/store-listing/screenshots/xprout-phone-05-menu.jpg) | 422 × 750 | 24,905 | `d1f190039050b3a69265a0f2b081fff9e63cacfdee38bca13ecb82c2bd67ae42` |
| Guest menu assistant | [xprout-phone-06-assistant.jpg](../../../android/store-listing/screenshots/xprout-phone-06-assistant.jpg) | 432 × 768 | 28,209 | `074feab31950cab6c130c3a37a2e2fef8c62ad798aa1121173be8147caecbf8f` |

The listing tests passed 6 of 6. A separate local check verified the six metadata paths, original and copied SHA-256 digests, full pixel decode, channels, dimensions, ratios, and encoded sizes.

The upload-key recovery copy also passed an independent AES-GCM password recovery and copied-keystore fingerprint check. Both components are protected locally outside Git; no off-device recovery is claimed. The reusable skale-google-play-release skill was updated with this release's reviewer and Console lessons and passed skill-creator validation.
