# PCG Portal — iOS app (Capacitor)

The iPhone/iPad app is a thin native shell around the live portal. It loads
`https://uop.peoplecapitalgroup.com` (see `capacitor.config.json` → `server.url`), so every
Netlify deploy shows up in the app immediately — no App Store resubmission for web changes.

| Thing | Value |
|---|---|
| Bundle ID | `com.peoplecapitalgroup.uop` (matches the Android TWA `com.peoplecapitalgroup.uop.twa`) |
| App name | PCG Portal |
| Native project | `ios/App/App.xcodeproj` (Swift Package Manager, no CocoaPods) |
| Offline screen | `ios-shell/offline.html` (shown when the site can't load) |
| Min iOS | 15.0 |
| Status bar / home bar | Page starts below the status bar (`contentInset: "always"`); `ios/App/App/MainViewController.swift` paints the strips above and below it with the colour the page is showing at its edges, so the app looks edge to edge in light and dark mode |

`/ios/*` and `/ios-shell/*` return 404 on the website (`netlify.toml`) — they're app source, not site pages.

## Commands

```bash
npx cap sync ios    # after changing capacitor.config.json, ios-shell/ or adding a Capacitor plugin
npx cap open ios    # open the project in Xcode (Xcode must be installed)
```

## Still to do before App Store submission

1. **Install Xcode** (Mac App Store) and join the **Apple Developer Program** as an organization.
2. In Xcode → target **App** → Signing & Capabilities: pick the PCG team. Note the **Team ID**.
3. **Passkeys in the app:** add `/.well-known/apple-app-site-association` to the site with
   `{"webcredentials":{"apps":["<TEAMID>.com.peoplecapitalgroup.uop"]}}`, served as
   `application/json` (add a `[[headers]]` rule in `netlify.toml`). The entitlement is already in
   `ios/App/App/App.entitlements`.
4. **Google sign-in will not work inside the app** — Google blocks OAuth in embedded web views
   (`disallowed_useragent`). Users sign in with username/password or passkey/Face ID instead; hide
   the Google button when `window.Capacitor?.isNativePlatform()` is true.
5. **Native push notifications** (`@capacitor/push-notifications` + APNs key + a send path in
   `push.mjs`). Web push in the PWA keeps working separately. This is also the main "native
   feature" that helps with App Review guideline 4.2.
6. **App icon:** currently `icon-512.png` upscaled to 1024px. Replace
   `ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` with a true 1024×1024 PNG
   (no transparency) for a sharp icon.
7. App Store Connect listing: screenshots, description, privacy policy (`/privacy-policy.html`),
   account deletion (`/delete-account.html`), and a demo login for Apple's reviewers.
   Distribution: **Unlisted** is recommended for an internal staff app.
