# Xprout Android packaging

Xprout's Play build wraps the existing merchant dashboard at `https://xprout.app/dashboard?source=twa` using Bubblewrap. The package is `com.xprout.app`, with min SDK 24 and compile and target SDK 36. The browser PWA keeps its existing home screen. The Android launcher marks all same-origin HTTPS deep links as Play requests and sends unsupported launch URLs to the dashboard. The wrapper uses the existing Xprout maskable art and leaves Android notification delegation off.

## Generate and inspect

Use Node.js 22.18 or later and Bubblewrap CLI and Core 1.27.0. The versioned icons live in `public/brand/xprout/v1`. The generator reads those images and the tracked platform manifest snapshot without contacting production. Install the required CLI version or set `BUBBLEWRAP_CORE_DIR` to the directory containing Core's `package.json` and `dist`.

```powershell
npm run android:test
npm run android:check
npm run android:inputs -- --out .cache/android/inputs
npm run android:generate -- --out .cache/android/project
```

Choose a new output directory for each run. To compile with JDK 17 and Android SDK Platform 36, set `JAVA_HOME` and `ANDROID_HOME` and run the generated wrapper.

```powershell
./gradlew.bat --no-daemon --max-workers=1 '-Dorg.gradle.jvmargs=-Xmx768m -Dfile.encoding=UTF-8' :app:bundleRelease :app:assembleRelease
```

The unsigned bundle is at `app/build/outputs/bundle/release/app-release.aab`. Increase `appVersionCode` for each subsequent release. Keep outputs in the ignored cache or outside the checkout.

## Sign and verify

Use a dedicated Xprout PKCS12 keystore outside the checkout with alias `upload`. Record its public SHA-256 fingerprint in the `upload` role of `release.config.json` before signing. The script checks the compiled identity and that the password-protected key matches the public certificate. It prompts in PowerShell 7 and uses the installed JDK, Build Tools 36.1.0 and bundletool 1.18.3.

```powershell
keytool -list -v -storetype PKCS12 -keystore 'C:/path/to/xprout-upload.p12' -alias upload
./android/build-signed.ps1 -Keystore 'C:/path/to/xprout-upload.p12' -BundletoolJar 'C:/path/to/bundletool-all-1.18.3.jar'
```

Add the Google Play App Signing certificate SHA-256 to the separate `playAppSigning` role after enrollment. The canonical web route `/.well-known/assetlinks.json` uses the same release configuration. After deploying the association, verify public preflight with `npm run android:check-web` and check the installed internal-track app on a device. Test existing merchant sign-in, blocked digital payment paths and tenant food-order payments separately. The TWA context cookie is only a commerce-mode hint and cannot grant access.

## Upload key recovery

The dedicated upload key has an independently verified local recovery copy in
%USERPROFILE%/.skaleclub/android/xprout/recovery: the encrypted PKCS12 and an
AES-256-GCM password vault. Its separate portable recovery key is in the protected
Xprout credential store. Owner/SYSTEM permissions, exact copied bytes and the
recovered keystore's public certificate were verified against the signed release.
Both recovery components are required and stay outside Git. No off-device copy
or external transfer was performed. The original DPAPI signing credential remains
the normal build input.
