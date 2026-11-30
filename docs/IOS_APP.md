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
| Status bar / home bar | The web view has a real frame from just below the status bar to the bottom of the screen (`ios/App/App/MainViewController.swift`, `contentInset: "never"`), so the portal's bottom tab bar always sits low above the home indicator and never jumps. The strip behind the status bar is painted with the colour the page shows at its top edge (light/dark aware) |

`/ios/*` and `/ios-shell/*` return 404 on the website (`netlify.toml`) — they're app source, not site pages.

## Commands

```bash
npx cap sync ios    # after changing capacitor.config.json, ios-shell/ or adding a Capacitor plugin
npx cap open ios    # open the project in Xcode (Xcode must be installed)
```

## Sales widget (v23.40)

Home-screen (small / medium / large) and lock-screen widget **PCG Sales**: today's sales, vs the
same time last week, labor % (portal colours), week to date, and the top 5 stores.

- **Who sees what** — decided by the portal (`netlify/functions/widget.mjs`, same rule as the Joy
  leaderboard): Store Manager → their store, DM / Director → their districts, exec / IT / office →
  the network. Other roles get a "not available" widget.
- **Sign-in** — after the person signs in, the app swaps their 12-hour portal session for a 90-day
  read-only *widget key* and keeps it in the Keychain shared with the widget (App Group
  `group.com.peoplecapitalgroup.uop`). Signing out in the app removes it from the phone **and revokes
  it on the server** (`widget.mjs` action `revoke` → `widget_revoked_devices`, per device; retried on
  next app open if the phone was offline). Deactivating the user or "sign out everywhere" stops every
  device at its next refresh.
- **Refresh** — about every 15 minutes (iOS decides exactly); the data itself updates every 30.
- **Code** — `ios/App/PCGWidget/PCGWidget.swift` (widget), `ios/App/Shared/PCGWidgetShared.swift`
  (key storage, data model, API — compiled into app and widget), `ios/App/App/MainViewController.swift`
  (gets the key after sign-in).
- **Needs on the Apple developer account** — App Group `group.com.peoplecapitalgroup.uop` on both
  `com.peoplecapitalgroup.uop` and `com.peoplecapitalgroup.uop.widget` (Xcode → Signing &
  Capabilities adds it automatically once the team is selected).
- **Testing before deploy** — Debug builds read an override endpoint from the App Group defaults key
  `debugWidgetEndpoint`, so the widget can be pointed at a local test server. Release builds ignore it.

## Time clock widget + live timer (v23.40)

For office staff linked to Paycor (the same people who see the portal's Time Clock tab).

- **Clock in / Clock out only** — PCG office staff don't record meals. (A meal started on the
  portal's own Time Clock screen still shows as "On meal" with End meal, so nobody gets stuck.)
- **Widget** (small / medium / lock screen): status (clocked out / on the clock), a live
  "worked today" timer, today's punches and pay-period hours (medium), and one button for the next
  punch. Clock out needs a second tap ("Confirm out").
- **Siri, Action Button, Control Center** (`ClockInIntent` / `ClockOutIntent` in
  `Shared/PCGClockIntents.swift`, phrases in `App/PCGAppShortcuts.swift`): "Hey Siri, clock in with
  PCG Portal" / "clock out with PCG Portal" (Apple requires the app name in the phrase; for an exact
  "Hey Siri, clock me in", make a personal shortcut with that name in the Shortcuts app that runs
  Clock In). Siri answers out loud; Clock out always asks "Clock out now? You've worked …" first.
  Stored with `source = 'siri'`.
- **Punches** go to `widget.mjs` `POST {action:'punch'}`: server time, office_staff + linked
  checks like `office-clock-punch.mjs`, out-of-order punches refused, stored with
  `source = 'widget'` or `'siri'` so IT can see where a punch came from in review. The phone must be unlocked
  (`PunchIntent.authenticationPolicy`).
- **Lock screen / Dynamic Island timer** (`ClockLiveActivity` in `Shared/PCGClockIntents.swift`):
  runs while on the clock or on a meal, ends at clock out, restarts itself before iOS's 8-hour
  limit, and re-syncs whenever the app opens (covers punches made on the portal screen).

## Approvals widget (v23.40)

Counts of what's waiting for the signed-in person's approval, by type, plus how many have waited
3+ hours. Same items as the sign-in "Waiting for your approval" popup —
`approval-inbox.mjs collectApprovalItems`, shared so the two can never disagree.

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
