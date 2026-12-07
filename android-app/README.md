# MovieStream BD Android App

This is a separate Capacitor Android wrapper for the existing MovieStream BD website. It loads the live site at https://moviestreambd.fun, so website/API updates remain independent from Android app releases.

## Build locally

Requires Node.js 20+ and Java 17.

```bash
cd android-app
npm install
npx cap add android
npx cap sync android
cd android
./gradlew assembleDebug
```

The APK is generated at `android/app/build/outputs/apk/debug/app-debug.apk`.

## GitHub Actions

The workflow at `.github/workflows/android-apk.yml` builds a debug APK when Android app files change, and can also be started manually from the Actions tab.

## Important

- The website repository and production backend files are not changed by this app scaffold.
- This first version is a Capacitor hybrid app shell, not a fully native Kotlin/Compose rewrite.
- Do not commit signing keys or passwords. A signed Play Store release build needs a separate secure signing setup.
