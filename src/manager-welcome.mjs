// src/manager-welcome.mjs — the welcome email for a store manager account the labor job creates on
// its own (manager sync, labor-cron.mjs autoApplyManagerReplace). v23.73.
// managerWelcomeBody() is the inside of the email; managerWelcomeHtml() puts it in the same orange
// "People Capital Group" frame notify.mjs uses, so it looks like the welcome email sent by hand.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const PORTAL_URL = 'https://pcg-ops.netlify.app/';

export function managerWelcomeBody({ name, username, password }) {
  return `
    <h2 style="color:#333;margin-bottom:8px;">Welcome, ${esc(name)}! 👋</h2>
    <p style="color:#555;font-size:15px;">Your account has been created on the <strong>PCG Company Portal</strong>.</p>
    <div style="background:#f8f8f8;border-radius:8px;padding:16px 20px;margin:16px 0;">
      <p style="margin:4px 0;font-size:14px;"><strong>Portal URL:</strong> <a href="${PORTAL_URL}" style="color:#FF671F;">${PORTAL_URL}</a></p>
      <p style="margin:4px 0;font-size:14px;"><strong>Username:</strong> ${esc(username)}</p>
      <p style="margin:4px 0;font-size:14px;"><strong>Password:</strong> ${esc(password)}</p>
    </div>
    <p style="color:#555;font-size:14px;">On your first login, you'll be asked to change your password and set up your profile.</p>
    <div style="background:#FFF3E0;border:1px solid #FFE0B2;border-radius:8px;padding:16px 20px;margin:16px 0;">
      <h3 style="margin:0 0 8px;font-size:14px;color:#E65100;">Add to Home Screen (use it like an app)</h3>
      <p style="margin:4px 0;font-size:13px;color:#555;"><strong>iPhone/iPad:</strong> Open the link in Safari, tap <strong>Share</strong> (box with arrow), then <strong>Add to Home Screen</strong></p>
      <p style="margin:4px 0;font-size:13px;color:#555;"><strong>Android:</strong> Open the link in Chrome, tap the <strong>⋮ menu</strong>, then <strong>Add to Home Screen</strong></p>
    </div>
    <p style="color:#999;font-size:12px;">If you have any issues, contact IT for help.</p>
  `;
}

/** The whole email, in notify.mjs's frame (keep the two in step). */
export function managerWelcomeHtml(v) {
  return `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #FF671F; padding: 16px 24px; border-radius: 8px 8px 0 0;">
          <h2 style="color: #fff; margin: 0; font-size: 18px;">People Capital Group</h2>
        </div>
        <div style="padding: 24px; border: 1px solid #e5e5e5; border-top: none; border-radius: 0 0 8px 8px;">
          ${managerWelcomeBody(v)}
          <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;" />
          <p style="color: #999; font-size: 12px;">This is an automated notification from People Capital Group Portal.</p>
        </div>
      </div>
    `;
}
