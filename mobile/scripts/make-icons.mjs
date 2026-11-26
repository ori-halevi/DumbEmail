// Generate the Android launcher icons from the app's own brand mark.
//
// The source of truth is public/icon.svg — the same envelope the web app shows
// in its tab and on a home screen. Generating from it rather than hand-exporting
// PNGs means the launcher icon cannot drift from the brand, and a change to the
// mark is one `npm run icons` away from being everywhere.
//
// WHAT ANDROID ACTUALLY WANTS, and why there are three shapes here:
//
//   * ADAPTIVE (API 26+, which is almost everything): two 108dp layers, which
//     the launcher masks to whatever shape the device uses — circle, squircle,
//     teardrop. Only the central 72dp is guaranteed visible, so the foreground
//     art is scaled to keep the same proportion INSIDE that area as the mark has
//     inside its own square. The rounded corners come off: the mask draws them,
//     and baking them in would show as corners inside corners.
//   * LEGACY (API 24-25): a single flat PNG per density, rounded corners and
//     all, because there is no mask.
//   * ROUND: the same flat icon on a circle, for launchers that ask for one.
//
// The notification small icon is NOT here: Android draws it as a silhouette, so
// it is a hand-written vector (res/drawable/ic_stat_mail.xml) rather than a
// scaled-down colour icon, which would arrive as a white blob.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = join(HERE, "..", "..");
const RES = join(HERE, "..", "android", "app", "src", "main", "res");

const SOURCE = join(PROJECT, "public", "icon.svg");

/** Android's density ladder for a 48dp launcher icon. */
const LEGACY = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
/** The adaptive layers are 108dp on the same ladder. */
const ADAPTIVE = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };

/**
 * How much of the adaptive canvas the envelope should cover.
 *
 * In the mark, the envelope spans about 68% of the square. The launcher only
 * guarantees the central 72 of 108dp, so keeping that same 68% INSIDE the safe
 * zone gives 0.68 x 72/108 = 0.45 of the full canvas. Scaling the art to fill
 * the canvas instead would look right in the preview and clipped on a phone.
 */
const FOREGROUND_COVERAGE = 0.45;
/** The envelope's own extent in the 512 viewBox, stroke included. */
const ART_SPAN = 348;

const svg = readFileSync(SOURCE, "utf8");

/** The envelope on its own: everything but the rounded background plate. */
function artwork() {
  // Fail loudly if the mark is ever re-exported in a shape this does not
  // recognise. `indexOf` returns -1 on a miss and `slice(-1)` then yields a
  // one-character body, so the script would cheerfully write blank launcher
  // icons and report success — in a tree whose other scripts fail on purpose.
  const start = svg.indexOf('<g stroke-width="30"');
  const end = svg.lastIndexOf("</svg>");
  if (start < 0 || end < start) {
    throw new Error(
      `cannot find the envelope group in ${SOURCE}.
` +
        "  The mark was re-exported in a different shape; update this slice.",
    );
  }
  const body = svg.slice(start, end);
  const scale = (FOREGROUND_COVERAGE * 512) / ART_SPAN;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <g transform="translate(256 256) scale(${scale.toFixed(4)}) translate(-256 -256)">
    ${body}
  </g>
</svg>`;
}

/** The full mark, with the plate's corner radius replaced. 256 = a circle. */
function plated(radius) {
  return svg.replace('rx="112"', `rx="${radius}"`);
}

async function emit(name, source, sizes) {
  for (const [density, px] of Object.entries(sizes)) {
    const dir = join(RES, `mipmap-${density}`);
    mkdirSync(dir, { recursive: true });
    const png = await sharp(Buffer.from(source), { density: 600 })
      .resize(px, px)
      .png()
      .toBuffer();
    writeFileSync(join(dir, `${name}.png`), png);
  }
  console.log(`  ${name}.png       ${Object.values(sizes).join(", ")} px`);
}

console.log("generating launcher icons from public/icon.svg");
await emit("ic_launcher", plated(112), LEGACY);
await emit("ic_launcher_round", plated(256), LEGACY);
await emit("ic_launcher_foreground", artwork(), ADAPTIVE);
console.log("done");

// No splash art is generated: the launch screen uses the launcher icon itself
// (res/values/styles.xml), so there is nothing here that could fall out of step
// with it.
