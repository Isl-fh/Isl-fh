// Draws every profile card as an animated SVG (light + dark) into profile/cards/,
// then writes README.md and a local preview page (profile/preview.html).
// Everything is made of squares, like the GitHub contribution graph.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const cardsDir = join(here, 'cards');
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));

// ---------------------------------------------------------------- theme
const THEMES = {
  light: {
    card: '#F4FAF5', border: '#D3E8D8', text: '#0B1E10', muted: '#5A7A62', accent: '#1A7F37',
    ramp: ['#E3EFE6', '#9BE9A8', '#40C463', '#30A14E', '#216E39'],
  },
  dark: {
    card: '#0B140D', border: '#1C3022', text: '#EEF8F0', muted: '#8FA996', accent: '#39D353',
    ramp: ['#132118', '#0E4429', '#006D32', '#26A641', '#39D353'],
  },
};
let ACCENT = THEMES.light.accent; // set per theme while drawing
const CYCLE = 12; // seconds per build / hold / clear loop
const FULL = 1280;
const HALF = 630;

// ---------------------------------------------------------------- fonts
const fontDir = dirname(require.resolve('@fontsource/jetbrains-mono/package.json'));
const FONTS = {
  400: await readFile(join(fontDir, 'files', 'jetbrains-mono-latin-400-normal.woff2')),
  700: await readFile(join(fontDir, 'files', 'jetbrains-mono-latin-700-normal.woff2')),
};

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n) => Math.round(n * 10) / 10;

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
const rgbToHex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex(A.map((v, i) => v + (B[i] - v) * t));
}
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
// n shades going from ramp[1] to ramp[4] (the non-empty colours)
function shades(ramp, n) {
  const stops = ramp.slice(1);
  return Array.from({ length: n }, (_, i) => {
    const p = (i / (n - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(p), stops.length - 2);
    return mix(stops[k], stops[k + 1], p - k);
  });
}
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shortHash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 7);
function wrap(text, max) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if ((line + ' ' + word).trim().length > max && line) {
      lines.push(line);
      line = word;
    } else line = (line + ' ' + word).trim();
  }
  if (line) lines.push(line);
  return lines;
}
const fmtNum = (n) => (n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1).replace('.0', '') + 'k' : String(n));
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const fmtDate = (iso) => {
  const d = new Date(iso + 'T00:00:00Z');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

// ---------------------------------------------------------------- icons
const ICONS = new Map(Object.values(simpleIcons).filter((i) => i && i.slug).map((i) => [i.slug, i]));
// Simple line icons (24x24, stroked) for anything simple-icons doesn't have.
const LINE_ICONS = {
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>',
  linkedin: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 10.5V17M8 7.2v.1M12 17v-6.5M12 13.3c0-1.8 1.2-2.8 2.6-2.8 1.5 0 2.4 1 2.4 2.8V17"/>',
  arrow: '<path d="M7 17 17 7M8 7h9v9"/>',
  code: '<path d="M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5"/>',
};
function icon(slug, x, y, size, t) {
  const si = ICONS.get(slug);
  const s = size / 24;
  if (si) {
    let color = '#' + si.hex;
    if (contrast(color, t.ramp[0]) < 1.7) color = t.text;
    return `<path transform="translate(${r1(x)} ${r1(y)}) scale(${r1(s * 1000) / 1000})" fill="${color}" d="${si.path}"/>`;
  }
  const body = LINE_ICONS[slug] ?? LINE_ICONS.code;
  return `<g transform="translate(${r1(x)} ${r1(y)}) scale(${r1(s * 1000) / 1000})" fill="none" stroke="${t.text}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
}

// ---------------------------------------------------------------- pixel font (5x7)
const GLYPHS = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 10001 11001 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00010 00100 01000 11111', 3: '11111 00010 00100 00010 00001 10001 01110',
  4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '00110 01000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00010 01100',
  '-': '00000 00000 00000 11111 00000 00000 00000', ' ': '00000 00000 00000 00000 00000 00000 00000',
};
function pixelText(str) {
  const chars = [...str.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')].map((c) => GLYPHS[c] ?? GLYPHS[' ']);
  const width = chars.length * 6 - 1;
  const on = new Set();
  chars.forEach((g, ci) => g.split(' ').forEach((row, y) => [...row].forEach((b, x) => b === '1' && on.add(`${ci * 6 + x},${y}`))));
  return { width, height: 7, on };
}

// ---------------------------------------------------------------- data
async function loadData() {
  const file = join(here, 'data', 'github.json');
  if (existsSync(file)) return { ...JSON.parse(await readFile(file, 'utf8')), sample: false };
  // Sample data: clearly labelled on the cards, replaced by real numbers once fetch.mjs runs.
  const rand = rng(42);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - 364 - start.getUTCDay());
  const calendar = [];
  for (let d = new Date(start); d <= today; d.setUTCDate(d.getUTCDate() + 1)) {
    const busy = Math.sin(calendar.length / 23) * 0.3 + 0.45;
    const count = rand() < busy ? Math.floor(rand() ** 1.6 * 14) + 1 : 0;
    calendar.push({ date: d.toISOString().slice(0, 10), count });
  }
  // a visible streak for the sample
  for (let i = 200; i < 223; i++) calendar[i].count ||= 3;
  return {
    sample: true,
    totals: { commits: 412, prs: 38, issues: 21, stars: 57, repos: 14, followers: 23 },
    languages: [
      { name: 'JavaScript', size: 42000 }, { name: 'Python', size: 31000 }, { name: 'HTML', size: 14000 },
      { name: 'CSS', size: 8000 }, { name: 'TypeScript', size: 4000 }, { name: 'Shell', size: 1000 },
    ],
    calendar,
  };
}

// ---------------------------------------------------------------- card builder
class Card {
  constructor(name, width, height, theme, title) {
    Object.assign(this, { name, width, height, t: THEMES[theme], theme, title });
    this.parts = [];
    this.chars = { 400: new Set(), 700: new Set() };
    this.delays = new Set();
    this.anims = new Set();
    // only the cards listed in config.animate loop; the others stay still, fully drawn
    this.animated = (config.animate ?? ['header']).includes(name);
    this.extraCss = '';
  }
  add(s) { this.parts.push(s); }
  // animation class + delay class; delays are bucketed in 20ms steps
  anim(kind, delay = 0) {
    if (!this.animated) return '';
    this.anims.add(kind);
    const n = Math.max(0, Math.round(delay * 50));
    this.delays.add(n);
    return `${kind} d${n}`;
  }
  text(x, y, str, { size = 16, weight = 400, fill = this.t.text, anchor = 'start', cls = '', extra = '' } = {}) {
    [...String(str)].forEach((c) => this.chars[weight].add(c));
    const a = anchor === 'start' ? '' : ` text-anchor="${anchor}"`;
    const w = weight === 700 ? ' font-weight="700"' : '';
    const c = cls ? ` class="${cls}"` : '';
    this.add(`<text x="${r1(x)}" y="${r1(y)}" font-size="${size}"${w} fill="${fill}"${a}${c}${extra}>${esc(str)}</text>`);
  }
  sq(x, y, s, fill, cls = '', rx = s * 0.2) {
    const c = cls ? ` class="${cls}"` : '';
    this.add(`<rect x="${r1(x)}" y="${r1(y)}" width="${r1(s)}" height="${r1(s)}" rx="${r1(rx)}" fill="${fill}"${c}/>`);
  }
  rect(x, y, w, h, fill, cls = '', rx = 3) {
    const c = cls ? ` class="${cls}"` : '';
    this.add(`<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="${r1(rx)}" fill="${fill}"${c}/>`);
  }
  sampleLabel() {
    this.text(this.width - 28, 34, 'Données d\'exemple', { size: 12, fill: this.t.muted, anchor: 'end' });
  }
  prompt(x, y, cmd, size = 18) {
    this.text(x, y, '$', { size, weight: 700, fill: ACCENT });
    this.text(x + size * 0.9, y, cmd, { size, weight: 700 });
  }
  async render() {
    const t = this.t;
    let fontCss = '';
    for (const w of [400, 700]) {
      if (!this.chars[w].size) continue;
      const text = [...this.chars[w]].join('') + ' ';
      const sub = await subsetFont(FONTS[w], text, { targetFormat: 'woff2' });
      fontCss += `@font-face{font-family:JBM;font-weight:${w};src:url(data:font/woff2;base64,${sub.toString('base64')}) format('woff2')}`;
    }
    const K = {
      // build, hold, clear: hidden from 84% to 100% of the cycle
      pop: '0%{opacity:0;transform:scale(.2)}4%{opacity:1;transform:scale(1.18)}7%,78%{opacity:1;transform:scale(1)}84%,100%{opacity:0;transform:scale(.2)}',
      fade: '0%{opacity:0;transform:translateX(-14px)}5%,78%{opacity:1;transform:translateX(0)}84%,100%{opacity:0;transform:translateX(0)}',
      flip: '0%{opacity:0;transform:scaleX(0)}5%{opacity:1;transform:scaleX(1.06)}8%,78%{opacity:1;transform:scaleX(1)}84%,100%{opacity:0;transform:scaleX(0)}',
      drop: '0%{opacity:0;transform:translateY(-70px)}5%{opacity:1;transform:translateY(3px)}7%,78%{opacity:1;transform:translateY(0)}84%,100%{opacity:0;transform:translateY(0)}',
      draw: '0%{stroke-dashoffset:var(--len)}20%,78%{stroke-dashoffset:0}86%,100%{stroke-dashoffset:var(--len)}',
      // header only: random graph shows first, then gives way to the name
      rnd: '0%,26%{opacity:1}34%,90%{opacity:0}97%,100%{opacity:1}',
      sweep: '0%,24%{opacity:0;transform:translateX(0)}26%{opacity:1}40%{opacity:1;transform:translateX(var(--dist))}42%,100%{opacity:0;transform:translateX(var(--dist))}',
      blink: '0%,49%{opacity:1}50%,100%{opacity:0}',
    };
    let css = `${fontCss}text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre}`;
    for (const a of this.anims) {
      const timing = a === 'draw' || a === 'sweep' || a === 'rnd' ? 'ease-in-out' : 'cubic-bezier(.2,.8,.2,1)';
      const dur = a === 'blink' ? '1.1s' : `${CYCLE}s`;
      const box = a === 'draw' || a === 'rnd' || a === 'blink' ? '' : 'transform-box:fill-box;transform-origin:center;';
      css += `.${a}{animation:k${a} ${dur} ${timing} infinite both;${box}}@keyframes k${a}{${K[a]}}`;
    }
    css += '.rnd,.sweep{opacity:0}';
    for (const n of [...this.delays].sort((a, b) => a - b)) css += `.d${n}{animation-delay:${r1(n / 50 * 100) / 100}s}`;
    // still cards: a soft light band glides left to right, nothing disappears
    let shine = '';
    if (!this.animated && config.shine !== false) {
      const W = this.width, H = this.height;
      const bw = Math.max(140, Math.round(W * 0.3));
      const slant = Math.round(H * 0.33);
      const dist = W + bw + slant;
      const peak = this.theme === 'dark' ? 0.09 : 0.5;
      const order = ['about', 'stack', 'terminal', 'languages', 'streak', 'projects', 'project-1', 'project-2', 'project-3', 'project-4', 'link-1', 'link-2', 'link-3', 'link-4', 'footer'];
      const delay = Math.max(0, order.indexOf(this.name)) * 0.2;
      css += `.shine{animation:kshine 7s ease-in-out ${r1(delay * 10) / 10}s infinite both}@keyframes kshine{0%{transform:translateX(0)}32%,100%{transform:translateX(${dist}px)}}`;
      shine = `<defs><linearGradient id="shg" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity="${peak}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
        `<clipPath id="shc"><rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="14"/></clipPath></defs>` +
        `<g clip-path="url(#shc)" pointer-events="none"><g transform="skewX(-18)"><rect x="${-bw}" y="0" width="${bw}" height="${H}" fill="url(#shg)" class="shine"/></g></g>`;
    }
    css += this.extraCss;
    css += '@media (prefers-reduced-motion:reduce){*{animation:none!important}.shine{display:none}}';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.width}" height="${this.height}" viewBox="0 0 ${this.width} ${this.height}" role="img" aria-label="${esc(this.title)}">` +
      `<title>${esc(this.title)}</title><style>${css}</style>` +
      `<rect x="1" y="1" width="${this.width - 2}" height="${this.height - 2}" rx="14" fill="${t.card}" stroke="${t.border}" stroke-width="2"/>` +
      this.parts.join('') + shine + '</svg>';
  }
}

// ---------------------------------------------------------------- photo
async function photoGrid(n = 40) {
  const p = config.photo ?? {};
  const file = join(here, p.file ?? 'avatar.jpg');
  if (!existsSync(file)) return null;
  let img = sharp(file).rotate();
  const meta = await img.metadata();
  if (p.crop) {
    img = img.extract({ left: p.crop.left, top: p.crop.top, width: p.crop.size, height: p.crop.size });
  } else {
    // square crop, biased upwards where faces usually are
    const size = Math.min(meta.width, meta.height);
    const left = Math.round((meta.width - size) / 2);
    const top = Math.round(Math.max(0, (meta.height - size) * 0.25));
    img = img.extract({ left, top, width: size, height: size });
  }
  const { data } = await img.resize(n, n, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = [];
  for (let i = 0; i < n * n; i++) px.push([data[i * 3], data[i * 3 + 1], data[i * 3 + 2]]);
  const lum = px.map(([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255);
  // background = colour of the border pixels; anything close to it becomes an empty square
  const empty = new Array(n * n).fill(false);
  if ((p.background ?? 'auto') === 'auto') {
    const border = [];
    for (let i = 0; i < n; i++) border.push(px[i], px[(n - 1) * n + i], px[i * n], px[i * n + n - 1]);
    const med = [0, 1, 2].map((c) => border.map((b) => b[c]).sort((a, b) => a - b)[border.length >> 1]);
    const tol = (p.backgroundTolerance ?? 0.16) * 441;
    // flood fill from the edges so only background connected to the border is removed
    const close = (i) => Math.hypot(px[i][0] - med[0], px[i][1] - med[1], px[i][2] - med[2]) < tol;
    const stack = [];
    for (let i = 0; i < n; i++) stack.push(i, (n - 1) * n + i, i * n, i * n + n - 1);
    while (stack.length) {
      const i = stack.pop();
      if (empty[i] || !close(i)) continue;
      empty[i] = true;
      const x = i % n, y = (i / n) | 0;
      if (x > 0) stack.push(i - 1);
      if (x < n - 1) stack.push(i + 1);
      if (y > 0) stack.push(i - n);
      if (y < n - 1) stack.push(i + n);
    }
  }
  // stretch contrast over the subject only
  const subj = lum.filter((_, i) => !empty[i]).sort((a, b) => a - b);
  const lo = subj[Math.floor(subj.length * 0.03)] ?? 0;
  const hi = subj[Math.floor(subj.length * 0.97)] ?? 1;
  return lum.map((l, i) => (empty[i] ? null : Math.min(1, Math.max(0, (l - lo) / (hi - lo || 1)))));
}

// ---------------------------------------------------------------- cards
async function header(theme, photo) {
  const c = new Card('header', FULL, 420, theme, `${config.name} — ${config.role}, ${config.location}`);
  const t = c.t;
  // photo: 40x40 squares in 7 shades, flipped between light and dark so it always reads as a face
  const n = 40, cell = 9, ox = 40, oy = 30, s = cell - 1.5;
  const seven = shades(t.ramp, 7);
  if (photo) {
    photo.forEach((v, i) => {
      const x = i % n, y = (i / n) | 0;
      const delay = ((x + y) / (2 * n - 2)) * 2.2;
      if (v === null) return c.sq(ox + x * cell, oy + y * cell, s, t.ramp[0], '', 1.5);
      const level = theme === 'light' ? 1 - v : v; // light: dark ink on paper; dark: light on black
      const k = Math.min(6, Math.floor(level * 7));
      c.sq(ox + x * cell, oy + y * cell, s, seven[k], c.anim('pop', delay), 1.5);
    });
  } else {
    // no photo yet: initials drawn in squares
    const g = pixelText(config.name.slice(0, 2));
    const sc = Math.floor(30 / Math.max(g.width, 7));
    const gx = Math.floor((n - g.width * sc) / 2), gy = Math.floor((n - 7 * sc) / 2);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const on = g.on.has(`${Math.floor((x - gx) / sc)},${Math.floor((y - gy) / sc)}`) && x >= gx && y >= gy;
      c.sq(ox + x * cell, oy + y * cell, s, on ? t.ramp[4] : t.ramp[0], on ? c.anim('pop', ((x + y) / 78) * 2.2) : '', 1.5);
    }
  }
  // name: starts as a random contribution graph, then its squares light up left to right
  const g = pixelText(config.name.slice(0, 8));
  const pad = 2, cols = g.width + pad * 2, rows = g.height + pad * 2;
  const nx = 460, ny = 34;
  const ncell = Math.min(28, Math.floor((FULL - nx - 40) / cols));
  const ns = ncell - 4;
  const rand = rng(7);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const X = nx + x * ncell, Y = ny + y * ncell;
    c.sq(X, Y, ns, t.ramp[0]);
    const r = rand();
    if (r > 0.45) c.sq(X, Y, ns, t.ramp[1 + Math.floor(rand() * 3)], c.anim('rnd', 0));
  }
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    if (!g.on.has(`${x - pad},${y - pad}`)) continue;
    c.sq(nx + x * ncell, ny + y * ncell, ns, t.ramp[4], c.anim('pop', 3.2 + (x / cols) * 1.6));
  }
  // soft light sweeping across the name
  const gw = cols * ncell;
  c.add(`<defs><linearGradient id="sw" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity="${theme === 'dark' ? 0.35 : 0.55}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><clipPath id="nc"><rect x="${nx}" y="${ny}" width="${gw}" height="${rows * ncell}"/></clipPath></defs>`);
  c.add(`<g clip-path="url(#nc)"><rect x="${nx - 160}" y="${ny}" width="160" height="${rows * ncell}" fill="url(#sw)" class="${c.anim('sweep', 0)}" style="--dist:${gw + 160}px"/></g>`);
  const ty = ny + rows * ncell;
  c.text(nx, ty + 42, config.role, { size: 21, weight: 700 });
  c.text(nx, ty + 74, `${config.location}  ·  github.com/${config.username}`, { size: 16, fill: t.muted });
  return c;
}

function about(theme) {
  const items = config.about;
  const c = new Card('about', FULL, 96 + items.length * 58 + 26, theme, 'À propos : ' + items.map((i) => i.message).join(' ; '));
  const t = c.t;
  c.prompt(40, 52, 'git log --graph --oneline');
  t.ramp.slice(2).forEach((col, i) => c.sq(FULL - 40 - (3 - i) * 22, 38, 14, col));
  const x0 = 64, y0 = 112;
  const lastY = y0 + (items.length - 1) * 58;
  const len = lastY - y0 + 10;
  c.add(`<line x1="${x0}" y1="${y0 - 5}" x2="${x0}" y2="${lastY + 5}" stroke="${t.ramp[2]}" stroke-width="3" stroke-dasharray="${len}" style="--len:${len}" class="${c.anim('draw', 0.1)}"/>`);
  items.forEach((it, i) => {
    const y = y0 + i * 58;
    const d = 0.3 + i * 0.45;
    c.sq(x0 - 8, y - 8, 16, i === 0 ? ACCENT : t.ramp[3], c.anim('pop', d), 3);
    const g = c.anim('fade', d + 0.1);
    c.add(`<g class="${g}">`);
    c.text(x0 + 30, y + 6, shortHash(it.message + it.date), { size: 17, fill: ACCENT });
    let x = x0 + 30 + 8 * 11;
    if (i === 0) {
      c.text(x, y + 6, '(HEAD -> main)', { size: 17, weight: 700, fill: ACCENT });
      x += 15 * 10.6;
    }
    c.text(x, y + 6, it.message, { size: 17 });
    c.text(FULL - 40, y + 6, it.date, { size: 15, fill: t.muted, anchor: 'end' });
    c.add('</g>');
  });
  return c;
}

function stack(theme) {
  const tools = config.stack.slice(0, 16);
  const rowsN = Math.ceil(tools.length / 8);
  const tw = (FULL - 80 - 7 * 16) / 8, th = 118;
  const c = new Card('stack', FULL, 84 + rowsN * (th + 16) + 22, theme, 'Stack : ' + tools.map((x) => x.name).join(', '));
  const t = c.t;
  c.prompt(40, 52, 'ls ~/stack');
  c.text(FULL - 40, 52, `${tools.length} outils`, { size: 15, fill: t.muted, anchor: 'end' });
  tools.forEach((tool, i) => {
    const x = 40 + (i % 8) * (tw + 16), y = 80 + Math.floor(i / 8) * (th + 16);
    c.add(`<g class="${c.anim('flip', i * 0.13)}">`);
    c.add(`<rect x="${r1(x)}" y="${y}" width="${r1(tw)}" height="${th}" rx="10" fill="${t.ramp[0]}"/>`);
    c.add(icon(tool.icon, x + tw / 2 - 21, y + 18, 42, t));
    c.text(x + tw / 2, y + 96, tool.name, { size: 15, weight: 700, anchor: 'middle' });
    c.add('</g>');
  });
  return c;
}

// hacker terminal: random-looking code scrolling up forever, nothing disappears
function terminal(theme) {
  const c = new Card('terminal', HALF, 380, theme, 'Terminal : du code qui défile en continu');
  const t = c.t;
  c.prompt(32, 52, './decrypt --live');
  // blinking status dot + label, top right
  c.add(`<circle cx="${HALF - 120}" cy="46" r="5" fill="${ACCENT}" class="live"/>`);
  c.text(HALF - 108, 51, 'EN DIRECT', { size: 12, weight: 700, fill: ACCENT });
  const rand = rng(1337);
  const hex = (n) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(rand() * 16)]).join('');
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const ops = ['mov', 'xor', 'push', 'pop', 'call', 'jmp', 'lea', 'cmp', 'and', 'shl'];
  const regs = ['eax', 'ebx', 'ecx', 'edx', 'rsi', 'rdi', 'r8', 'r12'];
  const words = ['payload', 'cipher', 'token', 'buffer', 'socket', 'kernel', 'handshake', 'proxy', 'shard', 'vector'];
  const kinds = [
    () => [`0x${hex(8)}  ${pick(ops).padEnd(5)}${pick(regs)}, 0x${hex(4)}`, 2],
    () => [Array.from({ length: 10 }, () => hex(2)).join(' '), 1],
    () => [`> decrypt ${pick(words)} [${hex(4)}] ... OK`, 3],
    () => [`fn ${pick(words)}_${hex(3)}() { return 0x${hex(4)} ^ k; }`, 2],
    () => [`[${String(Math.floor(rand() * 24)).padStart(2, '0')}:${String(Math.floor(rand() * 60)).padStart(2, '0')}:${String(Math.floor(rand() * 60)).padStart(2, '0')}] port ${Math.floor(rand() * 9000) + 1000} ouvert`, 1],
    () => [`sha256 ${hex(24)}...`, 1],
    () => [`import { ${pick(words)} } from './${pick(words)}'`, 2],
    () => [`while (${pick(regs)} != 0x${hex(2)}) ${pick(regs)} <<= 1;`, 2],
  ];
  const lines = [];
  for (let i = 0; i < 36; i++) {
    if (i % 12 === 11) lines.push(['>>> ACCÈS AUTORISÉ', 4]);
    else lines.push(pick(kinds)());
  }
  const lh = 19, top = 74, bottom = 352;
  const block = lines.length * lh;
  const shade = (k) => (k === 4 ? ACCENT : k === 3 ? t.ramp[4] : k === 2 ? t.ramp[3] : t.muted);
  c.add(`<defs><clipPath id="tw"><rect x="20" y="${top}" width="${HALF - 40}" height="${bottom - top}"/></clipPath>` +
    `<linearGradient id="fadeT" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.card}"/><stop offset="1" stop-color="${t.card}" stop-opacity="0"/></linearGradient>` +
    `<linearGradient id="fadeB" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.card}" stop-opacity="0"/><stop offset="1" stop-color="${t.card}"/></linearGradient></defs>`);
  c.add(`<g clip-path="url(#tw)"><g class="scrollup">`);
  for (const copy of [0, 1]) {
    lines.forEach(([txt, k], i) => c.text(32, top + 14 + i * lh + copy * block, txt, { size: 13, weight: k === 4 ? 700 : 400, fill: shade(k) }));
  }
  c.add('</g></g>');
  c.add(`<rect x="20" y="${top}" width="${HALF - 40}" height="34" fill="url(#fadeT)"/>`);
  c.add(`<rect x="20" y="${bottom - 34}" width="${HALF - 40}" height="34" fill="url(#fadeB)"/>`);
  c.extraCss += `.scrollup{animation:kscroll ${Math.round(block / 30)}s linear infinite}@keyframes kscroll{from{transform:translateY(0)}to{transform:translateY(-${block}px)}}` +
    `.live{animation:klive 1.4s ease-in-out infinite}@keyframes klive{0%,100%{opacity:1}50%{opacity:.25}}`;
  return c;
}

function stats(theme, data) {
  const T = data.totals;
  const items = [['Commits', T.commits], ['PRs', T.prs], ['Issues', T.issues], ['Étoiles', T.stars], ['Repos', T.repos]];
  const c = new Card('stats', HALF, 380, theme, 'Stats GitHub : ' + items.map(([k, v]) => `${v} ${k}`).join(', '));
  const t = c.t;
  c.prompt(32, 52, 'git stats');
  if (data.sample) c.sampleLabel();
  const max = Math.max(...items.map(([, v]) => v), 1);
  const colW = (HALF - 64) / items.length, bw = 54, bh = 16, gap = 4, base = 318;
  items.forEach(([label, v], i) => {
    const cx = 32 + colW * i + colW / 2;
    const blocks = v > 0 ? Math.max(1, Math.round((Math.log10(v + 1) / Math.log10(max + 1)) * 10)) : 0;
    for (let b = 0; b < blocks; b++) {
      const col = t.ramp[Math.min(4, 1 + Math.floor((b / 10) * 4))];
      c.rect(cx - bw / 2, base - (b + 1) * (bh + gap), bw, bh, col, c.anim('drop', i * 0.3 + b * 0.12));
    }
    const top = base - blocks * (bh + gap) - 12;
    c.text(cx, top, fmtNum(v), { size: 22, weight: 700, anchor: 'middle', cls: c.anim('fade', i * 0.3 + blocks * 0.12) });
    c.text(cx, base + 30, label, { size: 14, fill: t.muted, anchor: 'middle' });
  });
  c.add(`<line x1="32" y1="${base + 1}" x2="${HALF - 32}" y2="${base + 1}" stroke="${t.border}" stroke-width="2"/>`);
  return c;
}

function languages(theme, data) {
  const langs = data.languages.filter((l) => l.size > 0);
  const total = langs.reduce((s, l) => s + l.size, 0) || 1;
  let top = langs.slice(0, 4).map((l) => ({ name: l.name, pct: (l.size / total) * 100 }));
  const rest = 100 - top.reduce((s, l) => s + l.pct, 0);
  if (langs.length > 4 && rest > 0.5) top.push({ name: 'Autres', pct: rest });
  // largest remainder so the squares add up to exactly 100
  let cells = top.map((l) => Math.floor(l.pct));
  let left = 100 - cells.reduce((a, b) => a + b, 0);
  top.map((l, i) => [l.pct - cells[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { cells[i]++; left--; } });
  const c = new Card('languages', HALF, 380, theme, 'Langages : ' + top.map((l, i) => `${l.name} ${cells[i]}%`).join(', '));
  const th = c.t;
  const colours = [th.ramp[4], th.ramp[3], th.ramp[2], th.ramp[1], th.muted];
  c.prompt(32, 52, 'git languages');
  if (data.sample) c.sampleLabel();
  const owner = [];
  cells.forEach((n, i) => { for (let k = 0; k < n; k++) owner.push(i); });
  const cell = 25, gx = 32, gy = 82;
  for (let k = 0; k < 100; k++) {
    const x = gx + (k % 10) * cell, y = gy + Math.floor(k / 10) * cell;
    c.sq(x, y, cell - 5, th.ramp[0], '', 3);
    if (owner[k] !== undefined) c.sq(x, y, cell - 5, colours[owner[k]], c.anim('pop', k * 0.022), 3);
  }
  top.forEach((l, i) => {
    const y = 104 + i * 46;
    c.sq(318, y - 15, 18, colours[i], c.anim('pop', 0.2 + i * 0.2), 4);
    c.text(346, y, l.name, { size: 17, weight: 700, cls: c.anim('fade', 0.25 + i * 0.2) });
    c.text(HALF - 32, y, `${cells[i]}%`, { size: 17, fill: th.muted, anchor: 'end', cls: c.anim('fade', 0.25 + i * 0.2) });
  });
  if (!top.length) c.text(318, 110, 'Pas encore de code public', { size: 15, fill: th.muted });
  return c;
}

function streakStats(cal) {
  let longest = { len: 0, start: null, end: null }, run = 0, runStart = null;
  cal.forEach((d, i) => {
    if (d.count > 0) {
      if (!run) runStart = i;
      run++;
      if (run > longest.len) longest = { len: run, start: runStart, end: i };
    } else run = 0;
  });
  let end = cal.length - 1;
  if (cal[end]?.count === 0) end--; // today not done yet doesn't break the streak
  let cur = 0;
  while (end - cur >= 0 && cal[end - cur].count > 0) cur++;
  return { longest, current: { len: cur, start: end - cur + 1, end }, total: cal.reduce((s, d) => s + d.count, 0) };
}

function streak(theme, data) {
  const cal = data.calendar;
  const st = streakStats(cal);
  const c = new Card('streak', FULL, 300, theme, `Contributions : ${st.total} cette année, série actuelle ${st.current.len} jours, plus longue série ${st.longest.len} jours`);
  const t = c.t;
  c.prompt(40, 52, 'git streak');
  if (data.sample) c.sampleLabel();
  const max = Math.max(...cal.map((d) => d.count), 1);
  const firstDow = new Date(cal[0].date + 'T00:00:00Z').getUTCDay();
  const cell = 15, gx = 40, gy = 100;
  let lastMonth = -1;
  const pos = cal.map((d, i) => {
    const k = i + firstDow;
    return { col: Math.floor(k / 7), row: k % 7 };
  });
  cal.forEach((d, i) => {
    const { col, row } = pos[i];
    const m = new Date(d.date + 'T00:00:00Z').getUTCMonth();
    if (m !== lastMonth && row === 0 && col < 52) {
      c.text(gx + col * cell, gy - 10, MONTHS[m], { size: 11, fill: t.muted });
      lastMonth = m;
    }
    const lvl = d.count === 0 ? 0 : Math.min(4, Math.ceil((d.count / max) * 4));
    c.sq(gx + col * cell, gy + row * cell, cell - 3, t.ramp[lvl], lvl ? c.anim('pop', (col / 53) * 1.1) : '', 2);
  });
  // longest streak lights up one day at a time
  const L = st.longest;
  if (L.len) {
    const step = Math.min(0.12, 2.2 / L.len);
    for (let i = L.start; i <= L.end; i++) {
      const { col, row } = pos[i];
      c.add(`<rect x="${gx + col * cell - 1}" y="${gy + row * cell - 1}" width="${cell - 1}" height="${cell - 1}" rx="3" fill="${ACCENT}" stroke="${t.text}" stroke-width="1.5" class="${c.anim('pop', 1.3 + (i - L.start) * step)}"/>`);
    }
  }
  // legend
  const ly = gy + 7 * cell + 22;
  c.text(gx, ly + 10, 'Moins', { size: 12, fill: t.muted });
  t.ramp.forEach((col, i) => c.sq(gx + 50 + i * 15, ly, 12, col, '', 2));
  c.text(gx + 50 + 5 * 15 + 6, ly + 10, 'Plus', { size: 12, fill: t.muted });
  c.sq(gx + 180, ly, 12, ACCENT, '', 2);
  c.text(gx + 198, ly + 10, 'plus longue série', { size: 12, fill: t.muted });
  // numbers
  const range = (r) => (r.len ? `${fmtDate(cal[r.start].date)} – ${fmtDate(cal[r.end].date)}` : '—');
  const blocks = [
    [fmtNum(st.total), 'contributions sur 1 an', `${fmtDate(cal[0].date)} – aujourd'hui`],
    [`${st.current.len} j`, 'série actuelle', range(st.current)],
    [`${L.len} j`, 'plus longue série', range(L)],
  ];
  const sx = 890;
  blocks.forEach(([big, label, sub], i) => {
    const y = 96 + i * 66;
    const cls = c.anim('fade', 0.6 + i * 0.35);
    c.add(`<g class="${cls}">`);
    c.text(sx, y + 4, big, { size: 30, weight: 700, fill: i === 2 ? ACCENT : t.text });
    c.text(sx + 130, y - 8, label, { size: 15, weight: 700 });
    c.text(sx + 130, y + 12, sub, { size: 12, fill: t.muted });
    c.add('</g>');
  });
  return c;
}

const LANG_COLORS = { JavaScript: '#F1E05A', TypeScript: '#3178C6', Python: '#3572A5', HTML: '#E34C26', CSS: '#663399', Shell: '#89E051', Markdown: '#083FA1' };

function projectsHeading(theme) {
  const c = new Card('projects', FULL, 110, theme, `Projets : ${config.projects.map((p) => p.name).join(', ')}`);
  c.prompt(40, 50, 'ls ~/projects');
  c.text(40, 82, `${config.projects.length} dépôts à découvrir — clique sur une carte`, { size: 15, fill: c.t.muted });
  for (let i = 0; i < 14; i++) c.sq(FULL - 40 - (14 - i) * 22, 46, 16, c.t.ramp[1 + (i % 4)], c.anim('pop', i * 0.08), 3);
  return c;
}

function project(theme, p, idx) {
  const c = new Card(`project-${idx + 1}`, HALF, 210, theme, `${p.name} : ${p.description}`);
  const t = c.t;
  c.sq(32, 34, 22, ACCENT, c.anim('pop', 0), 4);
  c.sq(37, 39, 12, t.card, c.anim('pop', 0.1), 2);
  c.text(68, 52, p.name, { size: 22, weight: 700, cls: c.anim('fade', 0.15) });
  wrap(p.description, 62).slice(0, 2).forEach((line, i) => c.text(32, 96 + i * 24, line, { size: 15, fill: t.muted, cls: c.anim('fade', 0.3 + i * 0.1) }));
  const ly = 172;
  c.add(`<circle cx="40" cy="${ly - 5}" r="7" fill="${LANG_COLORS[p.language] ?? t.ramp[3]}" class="${c.anim('pop', 0.5)}"/>`);
  c.text(54, ly, p.language, { size: 14, cls: c.anim('fade', 0.5) });
  let x = 54 + p.language.length * 8.6 + 22;
  (p.tags ?? []).slice(0, 3).forEach((tag, i) => {
    const w = tag.length * 7.8 + 20;
    const cls = c.anim('pop', 0.6 + i * 0.12);
    c.add(`<g class="${cls}"><rect x="${r1(x)}" y="${ly - 19}" width="${r1(w)}" height="26" rx="6" fill="${t.ramp[0]}"/>`);
    c.text(x + w / 2, ly - 1, tag, { size: 13, fill: t.text, anchor: 'middle' });
    c.add('</g>');
    x += w + 8;
  });
  // arrow
  c.add(icon('arrow', HALF - 54, 32, 22, t).replace(`stroke="${t.text}"`, `stroke="${ACCENT}"`));
  return c;
}

function link(theme, l, idx) {
  const c = new Card(`link-${idx + 1}`, 300, 88, theme, `${l.label} : ${l.handle}`);
  const t = c.t;
  c.add(`<rect x="18" y="18" width="52" height="52" rx="10" fill="${t.ramp[0]}" class="${c.anim('pop', idx * 0.15)}"/>`);
  c.add(`<g class="${c.anim('pop', idx * 0.15 + 0.1)}">${icon(l.icon, 30, 30, 28, t)}</g>`);
  c.text(86, 41, l.label, { size: 18, weight: 700, cls: c.anim('fade', idx * 0.15 + 0.2) });
  c.text(86, 64, l.handle, { size: 13, fill: t.muted, cls: c.anim('fade', idx * 0.15 + 0.3) });
  return c;
}

function footer(theme) {
  const c = new Card('footer', FULL, 220, theme, 'git push origin main — Everything up-to-date');
  const t = c.t;
  c.add(`<g class="${c.anim('fade', 0)}">`);
  c.prompt(40, 56, 'git push origin main');
  c.add('</g>');
  c.text(40, 92, 'Writing objects:', { size: 15, fill: t.muted, cls: c.anim('fade', 0.4) });
  const n = 40, w = (FULL - 80 - 160) / n;
  for (let i = 0; i < n; i++) {
    c.sq(40 + i * w, 112, w - 5, t.ramp[0], '', 3);
    c.sq(40 + i * w, 112, w - 5, t.ramp[1 + Math.floor((i / n) * 4)], c.anim('pop', 0.6 + i * 0.045), 3);
  }
  c.text(FULL - 40, 132, '100%', { size: 18, weight: 700, anchor: 'end', cls: c.anim('fade', 2.4) });
  c.add(`<g class="${c.anim('fade', 2.6)}">`);
  c.text(40, 182, 'Everything up-to-date', { size: 18, weight: 700, fill: ACCENT });
  c.add(`<rect x="${40 + 21 * 10.8 + 4}" y="168" width="10" height="18" fill="${t.text}" class="${c.anim('blink', 0)}"/>`);
  c.add('</g>');
  return c;
}

// ---------------------------------------------------------------- README + preview
function picture(name, alt, width, prefix = 'profile/cards/') {
  return `<picture><source media="(prefers-color-scheme: dark)" srcset="${prefix}${name}-dark.svg"><img src="${prefix}${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
}

function layout(cards, prefix) {
  const alt = (n) => cards.find((c) => c.name === n).title;
  const full = (n) => `<p align="center">${picture(n, alt(n), '100%', prefix)}</p>`;
  const P = config.projects.map((p, i) => `<a href="${esc(p.url)}">${picture(`project-${i + 1}`, alt(`project-${i + 1}`), '49%', prefix)}</a>`);
  const L = config.links.map((l, i) => `<a href="${esc(l.url)}">${picture(`link-${i + 1}`, alt(`link-${i + 1}`), '23%', prefix)}</a>`);
  const pairs = [];
  for (let i = 0; i < P.length; i += 2) pairs.push(`<p align="center">\n${P.slice(i, i + 2).join('\n')}\n</p>`);
  return [
    full('header'), full('about'), full('stack'),
    `<p align="center">\n${picture('terminal', alt('terminal'), '49%', prefix)}\n${picture('languages', alt('languages'), '49%', prefix)}\n</p>`,
    full('streak'), full('projects'), ...pairs,
    `<p align="center">\n${L.join('\n')}\n</p>`,
    full('footer'),
  ].join('\n\n');
}

// ---------------------------------------------------------------- main
const data = await loadData();
const photo = await photoGrid();
await mkdir(cardsDir, { recursive: true });
for (const f of await readdir(cardsDir)) if (f.endsWith('.svg')) await rm(join(cardsDir, f));

const lightCards = [];
for (const theme of ['light', 'dark']) {
  ACCENT = THEMES[theme].accent;
  const cards = [
    await header(theme, photo), about(theme), stack(theme), terminal(theme), languages(theme, data),
    streak(theme, data), projectsHeading(theme),
    ...config.projects.slice(0, 4).map((p, i) => project(theme, p, i)),
    ...config.links.slice(0, 4).map((l, i) => link(theme, l, i)),
    footer(theme),
  ];
  for (const card of cards) await writeFile(join(cardsDir, `${card.name}-${theme}.svg`), await card.render());
  if (theme === 'light') lightCards.push(...cards);
}

const readme = `<!-- Generated by profile/render.mjs. Edit profile/config.json instead of this file. -->\n\n${layout(lightCards, 'profile/cards/')}\n`;
await writeFile(join(root, 'README.md'), readme);

const section = (scheme, bg) => {
  const html = layout(lightCards, 'cards/').replace(/<source media="\(prefers-color-scheme: dark\)" srcset="[^"]+">/g, '')
    .replace(/-light\.svg/g, `-${scheme}.svg`);
  return `<section style="background:${bg}"><h2 style="color:${scheme === 'dark' ? '#e6edf3' : '#1f2328'}">${scheme === 'dark' ? 'Sombre' : 'Clair'}</h2><article>${html}</article></section>`;
};
await writeFile(join(here, 'preview.html'), `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Aperçu du profil</title>
<style>body{margin:0;font-family:system-ui;display:flex;flex-wrap:wrap}section{flex:1 1 900px;padding:24px 0}h2{width:830px;margin:0 auto 12px;font-size:16px}article{width:830px;margin:auto}p{margin:0 0 16px}img{vertical-align:top}</style>
${section('light', '#ffffff')}${section('dark', '#0d1117')}</html>`);

console.log(`render: ${lightCards.length * 2} cards written (${data.sample ? 'sample data' : 'real data from ' + data.fetchedAt}${photo ? '' : ', no photo yet'}).`);
