// pm-calendar.mjs — Property Management: one person's critical dates as a calendar feed (iCalendar),
// for Google Calendar / Apple Calendar / Outlook "subscribe by URL". No sign-in: calendar apps can't
// sign in, so the link itself is the credential.
//
//   GET /.netlify/functions/pm-calendar?t=<64 hex>   → text/calendar
//
// The link is made in Property Management › Alert settings › Calendar feed (pm.mjs `createCalendarFeed`,
// exec / IT only), one per person, and can be replaced or turned off there. Only a hash of it is stored.
// On EVERY request the person's role is re-read: a link whose owner is deactivated or no longer exec / IT
// stops working at once. A bad link gets a plain 404 with no reason. A database error serves nothing.
// The feed holds only the dates that person owns (their own owner list, else the default owners).
// Logic: pm-lib/calendar-feed.mjs and pm-lib/ics.mjs.
import { sql } from './_shared/db.mjs';
import { ensureTables } from './pm-lib/schema.mjs';
import { feedForToken, isToken } from './pm-lib/calendar-feed.mjs';

const plain = (status, text) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
const notFound = () => plain(404, 'Not found');

export default async (request) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method Not Allowed');
  const token = new URL(request.url).searchParams.get('t');
  if (!isToken(token)) return notFound();
  try {
    const db = sql();
    await ensureTables(db);
    const ics = await feedForToken(db, token);
    if (ics === null) return notFound();
    return new Response(request.method === 'HEAD' ? null : ics, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'inline; filename="pcg-property-dates.ics"',
        'Cache-Control': 'private, max-age=900',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex',
        'Referrer-Policy': 'no-referrer',
      },
    });
  } catch (e) {
    // Never the token, never anything from the database.
    console.error('[pm-calendar] failed:', e?.message || e);
    return plain(503, 'Unavailable');
  }
};
