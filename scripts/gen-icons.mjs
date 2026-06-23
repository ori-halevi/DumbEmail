// One-off: rasterize public/icon.svg into the PNG sizes the PWA manifest +
// Apple need. Run with `node scripts/gen-icons.mjs` after `npm i -D sharp`
// (sharp is a dev-only tool; the generated PNGs are committed, sharp is not a
// runtime dependency). Safe to re-run.
import sharp from "sharp";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const svg = readFileSync(join(root, "public", "icon.svg"));
const out = join(root, "public", "icons");

const targets = [
  { file: "icon-192.png", size: 192 },
  { file: "icon-512.png", size: 512 },
  { file: "apple-touch-icon.png", size: 180 },
];

for (const { file, size } of targets) {
  await sharp(svg, { density: 384 })
    .resize(size, size)
    .png()
    .toFile(join(out, file));
  console.log("wrote", `public/icons/${file}`, `(${size}px)`);
}
