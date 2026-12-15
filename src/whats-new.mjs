// @ts-check
// src/whats-new.mjs — "What's new" pop-up (v23.94, user 2026-12-15).
//
// After sign-in, each person gets a short slide preview of what was added that matters to THEIR role,
// and acknowledges it on the last slide. No version numbers are shown. Claude writes a new release
// here with each push that adds something people will notice (user's choice: "I write them each push").
//
// Each release: { id, title, date, slides: [{ title, text, roles, art }] }
//   id     — never changes once shipped (acknowledgments are keyed on it)
//   roles  — who sees the slide (userType values); a release with no slide for someone isn't shown to them
//   art    — which drawn preview to show (src/screens/WhatsNew.jsx ART map)
//   when   — optional flag the slide needs (e.g. 'depositSlip' = the Deposit Slip tool is switched on for
//            this person in the Access Matrix); without it the slide is skipped, so nobody is taught a
//            button they can't use. A release with `keep: true` has no 30-day limit — it waits until the
//            switch is turned on, however long that takes.
// Acknowledgments: localStorage + the cloud dismissed map (same as announcements, so it follows the
// person to every device) + ann-ack `whatsnew_<id>` for Admin › Announcement Acknowledgments.

const ADMIN = ['executive', 'it'];

const LEADERS = ['manager', 'dm', 'director'];

/** Newest first. */
export const WHATS_NEW = [
  {
    // user 2026-12-15: managers / DMs / DOs need to see how to do the deposit. Shown once the
    // Deposit Slip tool is switched on for their role (Admin › Access → Tools → Deposit Slip).
    id: '2026-12-15-deposit-slip-phone',
    title: 'Bank deposits from your phone',
    date: '2026-12-15',
    keep: true,
    slides: [
      {
        title: 'Send your bank deposit from your phone',
        text: 'After you make the deposit at the bank, open the portal on your phone and tap Deposit.',
        roles: LEADERS, when: 'depositSlip', art: 'depositOpen',
      },
      {
        title: 'Take a photo of the bank slip',
        text: 'Lay the slip flat in good light and take the photo straight on. Already took one? Choose it from your photos.',
        roles: LEADERS, when: 'depositSlip', art: 'depositPhoto',
      },
      {
        title: 'Check the numbers and submit',
        text: "The amount, date and time are read from the slip for you. Check them against the slip, pick the cash day it's for, and tap Submit. Each day's cash is its own deposit: on Monday, send Saturday's slip, then Sunday's.",
        roles: LEADERS, when: 'depositSlip', art: 'depositCheck',
      },
      {
        title: 'See which stores are done',
        text: 'Your stores are listed by district: green has deposited, amber is short or part done, red is missing. A store with an older day still open says so.',
        roles: ['dm', 'director'], when: 'depositSlip', art: 'depositStores',
      },
    ],
  },
  {
    id: '2026-12-15-deposits-violations',
    title: 'Deposits and Violation Notices',
    date: '2026-12-15',
    slides: [
      {
        title: "Violation Notices: 3 days to sign",
        text: "After HR approves a notice, the employee has 3 days to sign it from the link. If they don't sign, decline, or refuse in person, it goes back to HR.",
        roles: ADMIN, // user 2026-12-15: managers / DMs / DOs don't see the Violation Notice changes
        art: 'violationFlow',
      },
      {
        title: 'HR decides what happens next',
        text: 'For a notice that wasn\'t signed, HR either files it as "No witness" or sends it to a witness to sign. Either way it ends up in Drive.',
        roles: ADMIN, // user 2026-12-15: managers / DMs / DOs don't see the Violation Notice changes
        art: 'violationHr',
      },
      {
        title: 'Every deposit slip in one place',
        text: 'Cash Management › Deposit Slips shows each bank slip photographed on a phone, next to the POS cash for those days. Green means it matches.',
        roles: [...ADMIN, 'office_staff'],
        art: 'depositReview',
      },
      {
        title: 'Missing and short deposits, every evening',
        text: 'At 8 PM the portal can email the end-of-day deposit list and remind stores that are missing or short until it\'s fixed. It starts switched off: turn it on in Deposit Slips.',
        roles: ADMIN,
        art: 'depositEmail',
      },
    ],
  },
];

/** Releases older than this are never shown (a new account isn't walked through the back catalog). */
export const MAX_AGE_DAYS = 30;

/** The slides of `release` this role sees (and whose `when` flag is on). */
export function slidesFor(release, role, flags = {}) {
  return (release?.slides || []).filter(s => (!s.roles || s.roles.includes(role)) && (!s.when || !!flags[s.when]));
}

/**
 * The oldest release this person still has to see (with only their slides), or null.
 * @param {typeof WHATS_NEW} releases
 * @param {{ role: string, today: string, isAcked: (id: string) => boolean, flags?: Record<string, boolean> }} p
 */
export function pendingRelease(releases, { role, today, isAcked, flags = {} }) {
  const cutoff = Date.parse(today + 'T12:00:00Z') - MAX_AGE_DAYS * 86400000;
  const open = releases
    .filter(r => (r.keep || Date.parse(r.date + 'T12:00:00Z') >= cutoff) && !isAcked(r.id))
    .map(r => ({ ...r, slides: slidesFor(r, role, flags) }))
    .filter(r => r.slides.length > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  return open[0] || null;
}

/** Releases shaped like announcements, for Admin › Announcement Acknowledgments. */
export function releasesAsAnnouncements(releases) {
  return releases.map(r => ({
    id: `whatsnew_${r.id}`,
    title: `What's new: ${r.title}`,
    createdAt: r.date + 'T12:00:00Z',
    active: true,
    forceAll: true, // exec / IT see it too
    targets: { roles: [...new Set(r.slides.flatMap(s => s.roles || []))] },
  }));
}
