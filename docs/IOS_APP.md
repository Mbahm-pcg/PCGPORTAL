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

## iPhone Duo (foldable)

Checked in the iPhone Duo simulator, closed / half-open / open. Nothing forces full screen and the app uses
the scene life cycle, so the portal simply re-lays out: phone layout on the outer screen, wide layout on the
inner one. On the Duo the status bar is a column on one side (a left/right safe-area inset, in every fold
position), so `MainViewController` paints side strips too (`GradientStrip`), from the page's own side edge
top to bottom, and picks light/dark status-bar text from that column. Insets are read fresh on every layout.

## App Review readiness (v23.41)

- **The portal knows it is inside the app:** the app adds `PCGPortalApp/1.0` to its user agent
  (`capacitor.config.json` → `ios.appendUserAgent`); `src/native-app.mjs` exports `IN_IOS_APP`.
  Inside the app the portal hides what can't work there, so the reviewer never hits a dead button:
  - **Google sign-in** (Google blocks OAuth in embedded web views) — button and "or" divider hidden.
  - **Web push** — `isPushSupported()` is false; the profile toggle says "Coming soon in the app".
  - **Face ID / passkeys** — `webauthnAvailable()` is false until `IOS_PASSKEYS_READY` is true
    (flip it in the same deploy that adds the apple-app-site-association file, below).
- **Privacy Policy** link on the sign-in screen and in the profile (next to the account-deletion
  link). Links with `target="_blank"` open in Safari from the app (Capacitor's default).
- **Privacy manifests:** `ios/App/App/PrivacyInfo.xcprivacy` and `ios/App/PCGWidget/PrivacyInfo.xcprivacy`
  (no tracking; UserDefaults reasons CA92.1 / 1C8F.1 for the App Group; the app declares name, email
  and user ID collected for app functionality). Keep them in line with the App Privacy answers.
- **iPhone only, iOS 17+** (both targets).
- **Demo account for Apple's reviewer:** create a normal portal user with a limited role, and put its
  username in the Netlify env var `WIDGET_DEMO_USERNAMES` (comma separated). For that account the
  widgets show **sample** sales and approvals (`src/widget-demo.mjs`), and the time clock always works
  but writes only to `widget_demo_punches` — never `office_clock_punches`, never Paycor. The portal's own
  screens still follow the account's real role, so pick one that shows nothing sensitive.

## Still to do before App Store submission

1. Join the PCG Apple developer team with certificate access; in Xcode → target **App** and
   **PCGWidgetExtension** → Signing & Capabilities: pick the PCG team and note the **Team ID**.
   Register the App Group `group.com.peoplecapitalgroup.uop`.
2. **Passkeys in the app:** add `/.well-known/apple-app-site-association` to the site with
   `{"webcredentials":{"apps":["<TEAMID>.com.peoplecapitalgroup.uop"]}}`, served as
   `application/json` (add a `[[headers]]` rule in `netlify.toml`), and set `IOS_PASSKEYS_READY = true`
   in `src/native-app.mjs` in the same deploy.
3. **Native push notifications** (`@capacitor/push-notifications` + APNs key + a send path in
   `push.mjs`). Web push in the PWA keeps working separately.
4. **App icon:** currently `icon-512.png` upscaled to 1024px. Replace
   `ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` with a true 1024×1024 PNG
   (no transparency) for a sharp icon.
5. App Store Connect listing: screenshots, description, privacy policy (`/privacy-policy.html`),
   account deletion (`/delete-account.html`), App Privacy answers, and the demo login above in the
   review notes. Distribution: **Unlisted** is recommended for an internal staff app.
