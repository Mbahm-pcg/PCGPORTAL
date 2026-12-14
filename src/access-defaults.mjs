// @ts-check
// src/access-defaults.mjs — v23.52: Access Matrix entries that start switched OFF for some roles until
// someone turns them on in Admin · Access (user 2026-12-04: "I may turn it off for the managers and DM
// and DO for now because I would test it before it goes to their side"). Everything else starts ON, as
// before. One rule for the app (accessSubOn, the Access screen) and the server (tax-forms.mjs).

/** `${hub}:${sub}` → the roles that start switched off. */
export const ACCESS_DEFAULT_OFF = {
  'tools-hub:tax-forms': ['manager', 'dm', 'director'],
  // v23.79: phone Deposit slip starts OFF for them; turn on in Admin · Access › Tools.
  'tools-hub:deposit-slip': ['manager', 'dm', 'director'],
};
/** On unless someone switched it off — or, for the entries above, off until someone switches it on. */
export function accessDefaultOn(role, key) {
  return !(ACCESS_DEFAULT_OFF[key] || []).includes(role);
}
/** The saved choice (true / false) wins; nothing saved → the default above. */
export function accessKeyOn(overrides, role, key) {
  const v = overrides?.[role]?.[key];
  return v === undefined ? accessDefaultOn(role, key) : v !== false;
}
export const accessAllowed = (overrides, role, hubId, subId) => accessKeyOn(overrides, role, `${hubId}:${subId}`);
/** What to save when the switch is flipped: undefined = "back to the default" (removed). */
export function accessToggleValue(overrides, role, key) {
  const next = !accessKeyOn(overrides, role, key);
  return next === accessDefaultOn(role, key) ? undefined : next;
}
