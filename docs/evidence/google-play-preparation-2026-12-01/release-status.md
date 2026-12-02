# Xprout Google Play release evidence

Snapshot from December 1, 2026, Eastern time.

## Build and Play Console

The release for package `com.xprout.app` uses version `0.1.0` and version code `1`. Google Play received the signed bundle and saved an internal release draft. The **Xprout internal testers** list was saved with one owner tester selected. The internal track was inactive and version code 1 remained a draft. Internal rollout, review submission, public availability, and the Play-installed device test were pending. The [signed build receipt](android-build.json) records the bundle and signing fingerprints.

The Play Console listing showed **Ready to send for review** with English (United States), Portuguese (Brazil), Spanish (Latin America), and six phone screenshots saved. App content showed 8 of 11 items complete. The store settings had Business saved as the category, `support@xprout.app` as support email, and `https://xprout.app` as the website. [Play Console app record](https://play.google.com/console/u/0/developers/9003252933054961379/app/4976204207380736633/app-dashboard)

## Web runtime and review fixture

- Production readback confirmed `9059ab16db336300726959a5d92c9f7fcf23da56` live after the main branch CI passed. [Main CI run](https://github.com/Skale-Club/xprout/actions/runs/46808906596)
- The owned production schema workflow applied three migrations covering the reviewer identity provider, account deletion, and content reporting. [Schema apply run](https://github.com/Skale-Club/xprout/actions/runs/46811417822)
- The fixture merchant and guest each signed in through the real Google Identity Platform and received an Xprout app session. Browser sign-in succeeded for both roles. The guest completed the configured invisible reCAPTCHA flow with its production configuration unchanged.
- The guest used the sample menu assistant to ask the price of the Harvest grain bowl. The live answer displayed 14 USD, the price in the fixture menu. The screenshot shows the visible **Report answer** control.
- The assistant scope and reporting hotfix `a8bf22c0f176b55ed518e6abf50cce3c03a8832f` had a separate main CI run in progress at this snapshot. Its production verification remained pending. [Hotfix CI run](https://github.com/Skale-Club/xprout/actions/runs/46812543069)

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
