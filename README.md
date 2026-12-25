# OpenDir Downloader

Expo (React Native) app for scraping open directories and downloading them.

## Build an iOS IPA on GitHub

The workflow in `.github/workflows/build-ios.yml` builds an iOS IPA with EAS Build.

Prerequisites:

1. Create an Expo account and an EAS project for this app:
   - `npx eas-cli@latest init` (creates the project and writes `extra.eas.projectId` into `app.json`)
   - `npx eas-cli@latest build:configure` (creates/updates `eas.json`)
2. Create an Expo access token at https://expo.dev/settings/access-tokens and add it as the repository secret `EXPO_TOKEN`.
3. For iOS signing, run `npx eas-cli@latest build --platform ios --profile preview` once locally so EAS can set up credentials (Apple Developer account required). Ad-hoc/internal builds also need tester device UDIDs registered via `eas device:create`.
4. Push to `main` or run the workflow manually from the Actions tab. Pick the profile (`development`, `preview`, or `production`).
5. The finished `.ipa` is available as a workflow artifact named `opendir-downloader-ios-<profile>`.

Notes:

- `preview` uses internal distribution and produces an installable `.ipa` (ad hoc).
- `production` produces an App Store build; use `submit: true` to upload to TestFlight.
- Native iOS builds cannot be verified in this VM (no Xcode); run the workflow on GitHub.
- A second workflow, `.github/workflows/build-ios-unsigned.yml`, builds an unsigned IPA on a macOS runner with code signing disabled. It needs no Expo or Apple secrets and produces an IPA you can sign locally.
