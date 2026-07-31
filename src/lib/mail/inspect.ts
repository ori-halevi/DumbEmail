// Per-message inspectors: is the sender's identity authenticated, does the
// message carry a one-time code, and how do we act on a List-Unsubscribe header.
// Pure functions — no DB, no network.

/** True if Authentication-Results shows the sender's identity passed DKIM/DMARC. */
export function isVerified(authResults: string | null): boolean {
  if (!authResults) return false;
  const s = authResults.toLowerCase();
  return /dmarc=pass/.test(s) || /dkim=pass/.test(s);
}

// These scanners run on untrusted, unbounded body_text for EVERY message. The
// signals they look for (codes, tracking numbers, receipt totals) sit near the
// top, so cap the input — keeps them cheap and bounded on a multi-MB body.
const MAX_SCAN = 50_000;
const clip = (t: string) => (t.length > MAX_SCAN ? t.slice(0, MAX_SCAN) : t);

// Words that signal "this number is a login/verification code", in EN + HE.
const OTP_KEYWORDS =
  /(otp|one[-\s]?time|verification|verify|passcode|security code|access code|\bcode\b|קוד|אימות|סיסמ|חד[-\s]?פעמ)/i;

/**
 * Pull a 4–8 digit one-time code out of a message, but only when a code-ish
 * keyword sits near the digits — so prices, years and phone numbers don't match.
 * Returns the digits only (grouping like "123 456" is collapsed).
 */
export function extractOtp(text: string | null): string | null {
  if (!text || !OTP_KEYWORDS.test(text)) return null;
  text = clip(text);
  const re = /(?<!\d)(\d[\d\s-]{2,9}\d)(?!\d)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const digits = m[1].replace(/[\s-]/g, "");
    if (digits.length < 4 || digits.length > 8) continue;
    const around = text.slice(Math.max(0, m.index - 40), m.index + m[1].length + 40);
    if (OTP_KEYWORDS.test(around)) return digits;
  }
  return null;
}

export interface UnsubscribeTargets {
  mailto: { to: string; subject: string; body: string } | null;
  http: string | null;
  /** The https target when RFC 8058 licenses a silent POST to it (see below). */
  oneClick: string | null;
}

/** RFC 8058 defines exactly one legal List-Unsubscribe-Post value. */
const ONE_CLICK_POST = /list-unsubscribe\s*=\s*one-click/i;
/** …and the body that POST must carry, verbatim. */
export const ONE_CLICK_BODY = "List-Unsubscribe=One-Click";

/**
 * Parse a List-Unsubscribe header (`<mailto:...>, <https://...>`) into the ways
 * we can act on it: a mailto (we send the unsubscribe mail) and/or an https URL
 * (we open it). Returns nulls when nothing usable is present.
 *
 * `post` is the message's List-Unsubscribe-Post header. Only when it carries the
 * RFC 8058 token does the https target become `oneClick` — a URL we may POST to
 * on the user's behalf, with no page to visit and no form to fill in. The
 * distinction matters: POSTing to a plain link would be us guessing that the
 * sender treats it as a complete unsubscribe, and a GET-only link may instead be
 * a preferences page, a confirmation step, or a tracker.
 */
export function parseListUnsubscribe(
  raw: string | null,
  post?: string | null,
): UnsubscribeTargets {
  const out: UnsubscribeTargets = { mailto: null, http: null, oneClick: null };
  if (!raw) return out;
  for (const match of raw.matchAll(/<([^>]+)>/g)) {
    const uri = match[1].trim();
    if (/^mailto:/i.test(uri) && !out.mailto) {
      const rest = uri.slice("mailto:".length);
      const [addr, query = ""] = rest.split("?");
      const params = new URLSearchParams(query);
      out.mailto = {
        to: addr.trim(),
        subject: params.get("subject") || "unsubscribe",
        body: params.get("body") || "Please unsubscribe me from this list.",
      };
    } else if (/^https?:/i.test(uri) && !out.http) {
      out.http = uri;
    }
  }
  // Never POST to a bare http:// endpoint: a one-click unsubscribe carries the
  // user's identity to a third party, so it must at least be encrypted.
  if (out.http && /^https:/i.test(out.http) && post && ONE_CLICK_POST.test(post)) {
    out.oneClick = out.http;
  }
  return out;
}

export interface Tracking {
  carrier: string;
  number: string;
  url: string;
}

// Shipment signals — so a long number is read as a tracking code, not an order
// id / phone / price.
const SHIP_KEYWORDS =
  /(tracking|track your|track my|shipped|on its way|out for delivery|in transit|מעקב|נשלח(?:ה)?|משלוח|חבילה|למעקב)/i;

const CARRIER_URL: Record<string, (n: string) => string> = {
  UPS: (n) => `https://www.ups.com/track?tracknum=${n}`,
  FedEx: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  USPS: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`,
  DHL: (n) => `https://www.dhl.com/en/express/tracking.html?AWB=${n}`,
};

/**
 * Detect a package tracking number → a one-tap "track" card. Gated on a shipping
 * keyword plus either UPS's distinctive 1Z code or a named carrier next to a
 * long number, to keep false positives low.
 */
export function extractTracking(text: string | null): Tracking | null {
  if (!text || !SHIP_KEYWORDS.test(text)) return null;
  text = clip(text);
  const ups = /\b(1Z[0-9A-Z]{16})\b/i.exec(text);
  if (ups) {
    const n = ups[1].toUpperCase();
    return { carrier: "UPS", number: n, url: CARRIER_URL.UPS(n) };
  }
  const carrier = /fedex/i.test(text)
    ? "FedEx"
    : /\bu\.?p\.?s\b/i.test(text)
      ? "UPS"
      : /usps|postal service/i.test(text)
        ? "USPS"
        : /\bdhl\b/i.test(text)
          ? "DHL"
          : null;
  if (carrier) {
    const num = /\b(\d{10,22})\b/.exec(text);
    if (num) return { carrier, number: num[1], url: CARRIER_URL[carrier](num[1]) };
  }
  return null;
}

// A "this is a payment total" keyword next to a real currency amount (symbol or
// code — never a bare number), so receipts surface their total without matching
// "5 items" or "total savings". EN + HE.
const TOTAL_KEYWORDS =
  /(grand total|order total|total|amount (?:due|paid|charged)|you paid|סה["׳]?\s?כ|סכום ?לתשלום|לתשלום|שולם|חויב)/i;
const MONEY =
  /([$€£₪]\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{2})\s?(?:USD|EUR|GBP|ILS|NIS))/i;

/** Pull a payment total out of a receipt → a small amount card (incoming only). */
export function extractReceiptTotal(text: string | null): string | null {
  if (!text) return null;
  text = clip(text);
  const re = new RegExp(TOTAL_KEYWORDS.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const money = MONEY.exec(text.slice(m.index, m.index + 40));
    if (money) return money[0].replace(/\s+/g, " ").trim();
  }
  return null;
}
