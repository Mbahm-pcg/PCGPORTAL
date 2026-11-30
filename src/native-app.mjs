// native-app.mjs — is the portal running inside the PCG Portal iPhone app? (v23.41)
//
// The iOS app (capacitor.config.json ios.appendUserAgent) adds "PCGPortalApp/1" to its user agent.
// Inside the app a few browser-only features can't work, and Apple's review rejects broken buttons,
// so the portal hides them there:
//   • Google sign-in — Google blocks OAuth inside embedded web views.
//   • Browser (web) push — no service workers in the app's web view; native push comes later.
//   • Face ID / passkey sign-in — until the apple-app-site-association file with PCG's Apple Team ID
//     is deployed. Flip IOS_PASSKEYS_READY to true in the same deploy that adds that file.
export const IN_IOS_APP = typeof navigator !== 'undefined' && /\bPCGPortalApp\//.test(navigator.userAgent || '');
export const IOS_PASSKEYS_READY = false;
