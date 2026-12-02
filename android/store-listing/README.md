# Xprout Google Play listing

## Store content

[English (United States)](en-US.json), [Portuguese (Brazil)](pt-BR.json) and [Spanish (Latin America)](es-419.json) describe the merchant Android experience. Xprout is free to install for existing restaurant accounts. Some restaurant features require an active plan. The Android listing directs people to sign in through the app. Restaurant order and payment options vary by restaurant.

[Metadata](metadata.json) includes the package, Business category, contact, privacy policy and deletion URL. The support mailbox passed a delivery check. The [Data safety record](data-safety.md) summarizes the saved Console answers and their source evidence.

## Graphics

| File | Decoded size and format | Encoded bytes | Local budget |
| --- | --- | ---: | ---: |
| [Feature graphic](feature-graphic.png) | 1024 × 500, 24-bit RGB PNG | 54,633 | 180 KiB |
| [Store icon](store-icon.png) | 512 × 512, 32-bit RGBA PNG | 12,202 | 40 KiB |

The feature graphic illustrates a restaurant place setting and a menu card with a decorative QR motif. It uses the approved outlined Xprout wordmark and forest, ivory and wine palette. The illustration uses no translated text and can be reused for the three locales. The icon reuses the square approved asset with the alpha channel Play requires. The illustration is separate from the screenshot slots.

Render from the repository root with `node android/store-listing/render-assets.mjs`. The Sharp script validates both encoded sizes, dimensions and channel counts before saving either asset. The tighter budgets use the existing [Xprout media policy](../../docs/product/media-policy.md) banner and icon limits. [Google Play preview asset requirements](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en)

Run `node --test android/store-listing/listing.test.mjs` to validate the copy, dimensions, PNG encoding and budgets.

## Phone screenshots

The six phone screenshots in [metadata.json](metadata.json) show the live browser experience at phone size using the fictional review restaurant. They cover the dashboard, product catalog, kitchen order queue, waiter tables, guest menu, and menu assistant. Each original is a JPEG within the 100 KiB budget. The captures are 422 × 750 or 432 × 768 and meet Play's baseline size limits. They are below the 1080 × 1920 recommendation for large-format promotions. The [release evidence](../../docs/evidence/google-play-preparation-2026-12-01/release-status.md) records the exact dimensions and file hashes. [Google Play screenshot requirements](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en)
