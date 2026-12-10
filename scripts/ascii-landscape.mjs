// Turns a landscape photo into the background of the content card (Plan's pages and Execute's threads): each cell
// of a grid becomes a character as heavy as the photo is dark there, in the photo's colour, and the sky, found from
// the top edge down, stays empty. The page fades it to almost nothing (globals.css, .content-landscape).
//   in:  scripts/assets/landscape.jpg   – the photo (see THIRD_PARTY_NOTICES.md for its source and licence)
//   out: public/backgrounds/landscape.webp – the characters on a clear ground
// Run with: npm run landscape (-- --preview <file.png> also writes it on white at full strength, to look at;
// -- --photo <file> converts another photo).
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(import.meta.dirname, "..");
const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : null;
};
const PHOTO = path.resolve(arg("--photo") ?? path.join(root, "scripts/assets/landscape.jpg"));
const OUT = path.join(root, "public/backgrounds/landscape.webp");

const COLS = 230;
const FONT = 10;
const CELL_W = FONT * 0.602; // Menlo's advance
const CELL_H = FONT * 1.02;

// From light to heavy: a cell's character carries the photo's darkness there.
const RAMP = " .'`-,:;~^+=*!?%#&@";

const meta = await sharp(PHOTO).metadata();
const ROWS = Math.round(COLS * (meta.height / meta.width) * (CELL_W / CELL_H));
const { data } = await sharp(PHOTO).removeAlpha().resize(COLS, ROWS, { fit: "fill", kernel: "mitchell" }).raw()
  .toBuffer({ resolveWithObject: true });
const at = (c, r) => {
  const i = (r * COLS + c) * 3;
  return [data[i], data[i + 1], data[i + 2]];
};
// The same photo four times finer, for how even each cell is inside: sky and cloud are smooth, snow and rock aren't.
const FINE = 4;
const { data: fine } = await sharp(PHOTO).removeAlpha().resize(COLS * FINE, ROWS * FINE, { fit: "fill" }).greyscale().raw()
  .toBuffer({ resolveWithObject: true });
const roughness = (c, r) => {
  let sum = 0, sq = 0;
  for (let y = 0; y < FINE; y++) for (let x = 0; x < FINE; x++) {
    const v = fine[(r * FINE + y) * COLS * FINE + c * FINE + x] / 255;
    sum += v;
    sq += v * v;
  }
  const n = FINE * FINE;
  return Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2));
};

const luma = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const saturation = ([r, g, b]) => {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max ? (max - min) / max : 0;
};

/**
 * The sky: cells reached from the top edge through light, blue or grey ones (clouds and haze too), stopping at the
 * first ridge, tree or leaf. Snow on a peak stays: it's under the ridge line the darker rock draws.
 */
function skyMask() {
  const skyLike = (c, r) => {
    const px = at(c, r);
    const [red, green, blue] = px;
    const l = luma(px);
    // Blue sky, or a bright, even cloud. Hazy peaks are greyer than the sky and snow is uneven, so both stay.
    const blueSky = l > 0.5 && blue > red + 12 && blue >= green && saturation(px) > 0.14;
    const cloud = l > 0.82 && saturation(px) < 0.14 && roughness(c, r) < 0.03;
    return blueSky || cloud;
  };
  const sky = new Uint8Array(COLS * ROWS);
  const queue = [];
  for (let c = 0; c < COLS; c++) if (skyLike(c, 0)) {
    sky[c] = 1;
    queue.push([c, 0]);
  }
  while (queue.length) {
    const [c, r] = queue.pop();
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1]]) {
      const nc = c + dc, nr = r + dr;
      if (nc < 0 || nc >= COLS || nr >= ROWS || sky[nr * COLS + nc] || !skyLike(nc, nr)) continue;
      sky[nr * COLS + nc] = 1;
      queue.push([nc, nr]);
    }
  }
  // Specks left in the sky (a cloud's ragged edge, a bird) go: land that small, with sky all round, isn't land.
  const seen = new Uint8Array(COLS * ROWS);
  for (let i = 0; i < COLS * ROWS; i++) {
    if (sky[i] || seen[i]) continue;
    const blob = [i];
    let touches = false;
    seen[i] = 1;
    for (let k = 0; k < blob.length && blob.length <= 40; k++) {
      const c = blob[k] % COLS, r = Math.floor(blob[k] / COLS);
      if (r === ROWS - 1 || c === 0 || c === COLS - 1) touches = true;
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
        const j = nr * COLS + nc;
        if (sky[j] || seen[j]) continue;
        seen[j] = 1;
        blob.push(j);
      }
    }
    if (blob.length <= 40 && !touches) for (const j of blob) sky[j] = 1;
  }
  return sky;
}

/** The photo's colour, richer and a little deeper, so thin characters still carry it once faded. */
function tone([r, g, b]) {
  const mean = (r + g + b) / 3;
  return [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, (mean + (v - mean) * 2.1) * 0.72))));
}

/** Darkness from 0 to 1 over the land's own range (its 2nd to 98th percentile), so the whole ramp is used. */
function darkness(sky) {
  const values = [];
  for (let i = 0; i < COLS * ROWS; i++) if (!sky[i]) values.push(luma(at(i % COLS, Math.floor(i / COLS))));
  values.sort((a, b) => a - b);
  const lo = values[Math.floor(values.length * 0.02)] ?? 0;
  const hi = values[Math.floor(values.length * 0.98)] ?? 1;
  return (px) => Math.pow(Math.min(1, Math.max(0, (hi - luma(px)) / Math.max(0.05, hi - lo))), 0.85);
}

const hex = (c) => "#" + c.map((v) => (Math.round(v / 8) * 8).toString(16).padStart(2, "0").slice(-2)).join("");
const escape = (ch) => (ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch);

function svg(background) {
  const sky = skyMask();
  const dark = darkness(sky);
  const width = Math.ceil(COLS * CELL_W);
  const height = Math.ceil(ROWS * CELL_H);
  const rows = [];
  for (let r = 0; r < ROWS; r++) {
    let runs = "", text = "", color = null;
    const flush = () => {
      if (text) runs += color ? `<tspan fill="${color}">${text}</tspan>` : text;
      text = "";
    };
    for (let c = 0; c < COLS; c++) {
      const px = at(c, r);
      const ch = sky[r * COLS + c] ? " " : RAMP[Math.min(RAMP.length - 1, 1 + Math.floor(dark(px) * (RAMP.length - 1)))];
      const col = ch === " " ? color : hex(tone(px));
      if (col !== color) {
        flush();
        color = col;
      }
      text += escape(ch);
    }
    flush();
    rows.push(`<text x="0" y="${((r + 0.8) * CELL_H).toFixed(1)}" xml:space="preserve">${runs}</text>`);
  }
  return {
    width, height,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
      + (background ? `<rect width="100%" height="100%" fill="${background}"/>` : "")
      + `<g font-family="Menlo, monospace" font-size="${FONT}">${rows.join("")}</g></svg>`,
  };
}

const preview = arg("--preview");
if (preview) await sharp(Buffer.from(svg("#ffffff").svg)).png().toFile(path.resolve(preview));
const out = svg(null);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
await sharp(Buffer.from(out.svg)).webp({ quality: 60, alphaQuality: 70, effort: 6 }).toFile(OUT);
console.log(`${path.relative(root, OUT)}: ${out.width}x${out.height}, ${COLS}x${ROWS} characters, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
