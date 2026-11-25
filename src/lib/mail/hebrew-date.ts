// Hebrew date formatting for text that goes INTO outgoing mail, written without
// Intl/ICU on purpose.
//
// The attribution lines we compose in Hebrew ("בתאריך …, … כתב/ה:" on a reply's
// history quote, and the forward header) need a Hebrew-looking date beside the
// Hebrew words. `toLocaleString("he-IL")` is the obvious way to get one and the
// wrong way to rely on one: it needs Hebrew locale data, and a runtime built with
// **small-icu** carries English only. There it falls back to en-US *silently* —
// emitting "בתאריך 11/24/2025, 6:00:00 PM, … כתב/ה:", the exact mixed-script mess
// the he-IL call was chosen to avoid, with no error to notice.
//
// That is not hypothetical: nodejs-mobile's `full` flavor (the on-device relay for
// the Android app) is small-icu, so the bug would appear there and on no developer
// machine. Since he-IL's format for this is purely numeric, no locale data is
// needed to produce it — so we don't ask for any.

/** `he-IL`'s `toLocaleString()` output, produced without Intl/ICU: `D.M.YYYY, H:MM:SS`.
 *
 *  Day, month and hour are unpadded; minutes and seconds are padded to two digits
 *  (so 5 Jan 2026 04:03:02 → `5.1.2026, 4:03:02`). Verified byte-for-byte against
 *  real `he-IL` on a full-icu host — `npm test` guards the equivalence. */
export function formatHebrewDateTime(d: Date): string {
  const p2 = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`;
  const time = `${d.getHours()}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  return `${date}, ${time}`;
}
