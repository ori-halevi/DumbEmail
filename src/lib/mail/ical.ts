// A small, dependency-free iCalendar (RFC 5545) reader/writer — just enough to
// turn a meeting invite (text/calendar, METHOD:REQUEST) into a card and to send
// back an RSVP (METHOD:REPLY). Handles line folding, the common DATE/DATE-TIME
// forms, and TEXT escaping. TZID times are treated as local (good enough for
// display); UTC ("Z") times are exact.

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

function parseDate(value: string, params: string): { ms: number | null; allDay: boolean } {
  const v = value.trim();
  if (/VALUE=DATE(?![-A-Z])/i.test(params) || /^\d{8}$/.test(v)) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    return m ? { ms: Date.UTC(+m[1], +m[2] - 1, +m[3]), allDay: true } : { ms: null, allDay: true };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(v);
  if (!m) return { ms: null, allDay: false };
  const [, y, mo, d, h, mi, s, z] = m;
  const ms =
    z === "Z"
      ? Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)
      : new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime();
  return { ms, allDay: false };
}

/** Parse the first VEVENT out of an iCalendar document. Null if it isn't one. */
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

/**
 * Build a METHOD:REPLY iCalendar acknowledging an invite, with the attendee's
 * PARTSTAT (ACCEPTED/DECLINED/TENTATIVE). Echoes the original UID/SEQUENCE/
 * DTSTART so the organizer's calendar matches it to the event.
 */
export function buildReplyIcs(
  event: IcsEvent,
  selfEmail: string,
  partstat: "ACCEPTED" | "DECLINED" | "TENTATIVE",
  dtstamp: string,
): string {
  return [
    "BEGIN:VCALENDAR",
    "PRODID:-//DumbEmail//RSVP//EN",
    "VERSION:2.0",
    "METHOD:REPLY",
    "BEGIN:VEVENT",
    `UID:${event.uid ?? "dumbemail-unknown"}`,
    `SEQUENCE:${event.sequence}`,
    `DTSTAMP:${dtstamp}`,
    event.organizer ? `ORGANIZER:mailto:${event.organizer}` : "",
    `ATTENDEE;PARTSTAT=${partstat}:mailto:${selfEmail}`,
    event.summary ? `SUMMARY:${escapeText(event.summary)}` : "",
    event.rawStart ? `DTSTART${event.startParams ?? ""}:${event.rawStart}` : "",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
}
