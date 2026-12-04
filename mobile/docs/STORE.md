# Store publishing: Multies

Updated 4 December 2026. Follows the Fintex publishing playbook; store copy and compliance answers live in `mobile/store/`.

## Identifiers

| Item | Value |
| --- | --- |
| Publisher | Fintex Australia Pty Ltd, ABN 60 688 406 108, contact@fintex.au |
| Store name | Multies (fallback if Apple refuses it: Multies: Email and Tasks) |
| Bundle id (iOS) and package (Android) | au.fintex.multies (final; registered as App Store Connect resource 287MW3DW82) |
| SKU | multies-ios-1 |
| Primary language | English (Australia) |
| Apple team | B85KQRQZW7 |
| App Store Connect API key | Key ID GQ43YP4N5K, Issuer de0b7491-5b63-4b19-b34f-f7cea7fe5395, Admin |
| Native store binary versions | 1.10.0 (`ios.buildNumber` 20 local / TestFlight build 21 uploaded, `android.versionCode` 16) |
| Production OTA JS stream | 1.10.24+ (production channel; compatible with native runtimes `fe703a98` iOS and `5c9046a2` Android) |
| Android SDK | target 36, minSdk 24, compile 37 |
| Guideline 3.1.1 (IAP) | Zero in-app purchases (`mobile/src/app/billing.tsx` is read only, no purchase or web checkout links) |
| Copyright | © 2026 Fintex Australia Pty Ltd |

## Live public legal pages (HTTP 200 verified)

- Privacy: https://multies.si/privacy/
- Terms: https://multies.si/terms/
- Support: https://multies.si/support/
- Account deletion: https://multies.si/delete-account/

All four legal and support URLs are live on production `multies.si` with Fintex Australia Pty Ltd details (ABN 60 688 406 108, `contact@fintex.au`), matching `mobile/store/privacy-policy.md`, `terms.md`, `support.md`, and `delete-account.md`.

## Building and submitting with EAS (`multies` Owner account)

EAS Build and EAS Update run on the authenticated `multies` Expo account (`eas.json` `production` profile for store binaries; `preview` and `production` channels for JS OTA updates verified via `npm run ota:check`).

## Owner store review checklist

1. Confirm Apple developer entity conversion shows FINTEX AUSTRALIA PTY LTD in App Store Connect before tapping Submit for Review.
2. Upload the regenerated 7-screen screenshot sets from `store/screenshots/ios-6.9/` (1320 x 2868), `store/screenshots/ios-6.5/` (1284 x 2778), and `store/screenshots/play-phone/` (1080 x 1920), alongside `store/icons/app-store-icon-1024.png` and `store/play/feature-graphic-1024x500.png`.
3. Paste updated What's New and Review Notes from `store/apple/listing.md` and `store/google/listing.md`, and supply the App Review demo credentials from `CREDENTIALS.local.md`.
4. Ensure Play Console App Content declares Data safety (`store/google/data-safety.md`), IARC 12+ (`store/google/content-rating.md`), and Permissions (`store/google/permissions.md`).
5. Approve Submit for Review in App Store Connect and Google Play Console.
