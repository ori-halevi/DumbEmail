// A small, dependency-free iCalendar (RFC 5545) reader/writer — just enough to
// turn a meeting invite (text/calendar, METHOD:REQUEST) into a card and to send
// back an RSVP (METHOD:REPLY). Handles line folding, the common DATE/DATE-TIME
// forms, and TEXT escaping. TZID times are converted from their named zone via
// Intl; UTC ("Z") times are exact; a floating time (no zone) falls back to local.

export interface IcsEvent {
  uid: string | null;
  summary: string | null;
  location: string | null;
  organizer: string | null; // email address
  start: number | null; // epoch ms
  end: number | null; // epoch ms
  allDay: boolean;
  sequence: number;
  rawStart: string | null; // DTSTART value, echoed verbatim into the REPLY
  startParams: string | null; // DTSTART params (e.g. ";TZID=...") for the REPLY
}

export interface ParsedIcs {
  method: string | null; // REQUEST | REPLY | CANCEL | PUBLISH
  event: IcsEvent | null;
}

// Unfold (a CRLF/CR/LF followed by space or tab continues the previous line).
function unfold(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

function parseLine(line: string): { name: string; params: string; value: string } | null {
  const colon = line.indexOf(":");
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const semi = head.indexOf(";");
  return {
    name: (semi < 0 ? head : head.slice(0, semi)).toUpperCase(),
    params: semi < 0 ? "" : head.slice(semi), // keeps the leading ";"
    value: line.slice(colon + 1),
  };
}

function unescapeText(s: string): string {
  return s
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function escapeText(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

function mailtoOf(value: string): string | null {
  const m = /mailto:([^;,\s]+)/i.exec(value);
  return m ? m[1].trim().toLowerCase() : null;
}

// Convert a wall-clock time in a named IANA zone to epoch ms — dependency-free via
// Intl. Take the naive-UTC guess, ask what wall time that instant shows in the
// zone, and correct by the difference. (A single DST-transition hour is the only
// fuzz; fine for invite display.) Returns null for an unknown/invalid zone.
function zonedWallTimeToUtc(
  y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string,
): number | null {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(guess));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    if (!Number.isFinite(wall)) return null;
    return guess - (wall - guess); // subtract the zone's offset at that instant
  } catch {
    return null; // unknown TZID → caller falls back
  }
}

function parseDate(value: string, params: string): { ms: number | null; allDay: boolean } {
  const v = value.trim();
  if (/VALUE=DATE(?![-A-Z])/i.test(params) || /^\d{8}$/.test(v)) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    return m ? { ms: Date.UTC(+m[1], +m[2] - 1, +m[3]), allDay: true } : { ms: null, allDay: true };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(v);
  if (!m) return { ms: null, allDay: false };
  const [, y, mo, d, h, mi, s, z] = m;
  let ms: number;
  if (z === "Z") {
    ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s); // explicit UTC — exact
  } else {
    // A TZID-qualified time is a wall clock in that zone — convert it properly
    // instead of guessing the SERVER's zone (the old bug: meeting at the wrong
    // hour). A truly floating time (no TZID) still falls back to local.
    const tzid = /TZID=([^;:]+)/i.exec(params)?.[1]?.trim();
    const zoned = tzid ? zonedWallTimeToUtc(+y, +mo, +d, +h, +mi, +s, tzid) : null;
    ms = zoned ?? new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime();
  }
  return { ms, allDay: false };
}

/** Parse the first VEVENT out of an iCalendar document. Null if it isn't one. */
/**
 * Is this .ics the MECHANISM of an invitation, rather than a file someone sent?
 *
 * iMIP (RFC 6047) is what makes a mail BE an invitation: REQUEST asks, REPLY
 * answers, CANCEL withdraws. Those parts belong to the card the app draws, and
 * showing the raw .ics beside it is clutter — so there, and only there, the card
 * replaces the file.
 *
 * Everything else carrying text/calendar is an ordinary attachment: a calendar
 * export, one event saved out of an app, a file shared from a file manager. A
 * PUBLISH (or a part with no METHOD at all) is not asking anybody anything, so
 * hiding it loses a file the person meant to send. When in doubt we keep the
 * file: a visible attachment is never a lie, a vanished one is a loss.
 */
export function isInvitationMethod(method: string | null): boolean {
  if (!method) return false;
  const m = method.trim().toUpperCase();
  return m === "REQUEST" || m === "REPLY" || m === "CANCEL";
}

export function parseIcs(text: string): ParsedIcs | null {
  if (!text || !/BEGIN:VCALENDAR/i.test(text)) return null;
  let method: string | null = null;
  let inEvent = false;
  let found = false;
  const ev: IcsEvent = {
    uid: null,
    summary: null,
    location: null,
    organizer: null,
    start: null,
    end: null,
    allDay: false,
    sequence: 0,
    rawStart: null,
    startParams: null,
  };

  for (const raw of unfold(text)) {
    const p = parseLine(raw);
    if (!p) continue;
    const v = p.value.trim().toUpperCase();
    if (p.name === "BEGIN" && v === "VEVENT") {
      inEvent = true;
      found = true;
      continue;
    }
    if (p.name === "END" && v === "VEVENT") break; // first event only
    if (!inEvent) {
      if (p.name === "METHOD") method = v;
      continue;
    }
    switch (p.name) {
      case "UID":
        ev.uid = p.value.trim();
        break;
      case "SUMMARY":
        ev.summary = unescapeText(p.value);
        break;
      case "LOCATION":
        ev.location = unescapeText(p.value);
        break;
      case "ORGANIZER":
        ev.organizer = mailtoOf(p.value);
        break;
      case "SEQUENCE":
        ev.sequence = parseInt(p.value, 10) || 0;
        break;
      case "DTSTART": {
        const d = parseDate(p.value, p.params);
        ev.start = d.ms;
        ev.allDay = d.allDay;
        ev.rawStart = p.value.trim();
        ev.startParams = p.params || null;
        break;
      }
      case "DTEND": {
        ev.end = parseDate(p.value, p.params).ms;
        break;
      }
    }
  }

  return { method, event: found ? ev : null };
}

/** Format a Date as an iCalendar UTC stamp (YYYYMMDDTHHMMSSZ). */
export function icsStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
  );
}

// A crafted invite controls UID / ORGANIZER / DTSTART, all of which we echo back
// into the REPLY we send the organizer. unfold() already strips any CRLF (so a
// new iCal line can't be injected), but we still escape/validate so an attacker
// can't smuggle extra params or property-value confusion into our outgoing REPLY.
const ICS_EMAIL = /^[^@\s;:,]+@[^@\s;:,]+\.[^@\s;:,]+$/;

/** Keep only known, safely-formatted DTSTART params (TZID / VALUE); drop the rest. */
function sanitizeDtStartParams(params: string | null): string {
  if (!params) return "";
  const out: string[] = [];
  for (const part of params.split(";")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).toUpperCase();
    const val = part.slice(eq + 1);
    if (key === "TZID" && /^[A-Za-z0-9_/+.\- ]{1,80}$/.test(val)) out.push(`TZID=${val}`);
    else if (key === "VALUE" && /^DATE(-TIME)?$/i.test(val)) out.push(`VALUE=${val.toUpperCase()}`);
  }
  return out.length ? `;${out.join(";")}` : "";
}

/** A valid iCal DATE (YYYYMMDD) or DATE-TIME (…THHMMSS[Z]) value — anything else
 *  is dropped rather than echoed verbatim. */
function isIcsDateValue(v: string): boolean {
  return /^\d{8}(T\d{6}Z?)?$/.test(v.trim());
}

/**
 * Build a METHOD:REPLY iCalendar acknowledging an invite, with the attendee's
 * PARTSTAT (ACCEPTED/DECLINED/TENTATIVE). Echoes the original UID/SEQUENCE/
 * DTSTART so the organizer's calendar matches it to the event — each field
 * escaped/validated so a crafted invite can't shape our outgoing REPLY.
 */
export function buildReplyIcs(
  event: IcsEvent,
  selfEmail: string,
  partstat: "ACCEPTED" | "DECLINED" | "TENTATIVE",
  dtstamp: string,
): string {
  const organizer = event.organizer && ICS_EMAIL.test(event.organizer) ? event.organizer : null;
  const self = ICS_EMAIL.test(selfEmail) ? selfEmail : null;
  const dtstart =
    event.rawStart && isIcsDateValue(event.rawStart)
      ? `DTSTART${sanitizeDtStartParams(event.startParams)}:${event.rawStart.trim()}`
      : "";
  return [
    "BEGIN:VCALENDAR",
    "PRODID:-//DumbEmail//RSVP//EN",
    "VERSION:2.0",
    "METHOD:REPLY",
    "BEGIN:VEVENT",
    `UID:${escapeText(event.uid ?? "dumbemail-unknown")}`,
    `SEQUENCE:${Number.isFinite(event.sequence) ? event.sequence : 0}`,
    `DTSTAMP:${dtstamp}`,
    organizer ? `ORGANIZER:mailto:${organizer}` : "",
    self ? `ATTENDEE;PARTSTAT=${partstat}:mailto:${self}` : "",
    event.summary ? `SUMMARY:${escapeText(event.summary)}` : "",
    dtstart,
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
}
