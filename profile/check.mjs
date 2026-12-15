// Checks every card: valid SVG that a real renderer can draw, a reasonable size, and no outside files.
// Also writes a PNG of each card's finished state to profile/preview/ (not committed).
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, 'cards');
const out = join(here, 'preview');
await mkdir(out, { recursive: true });

let failed = 0;
const files = (await readdir(dir)).filter((f) => f.endsWith('.svg')).sort();
for (const f of files) {
  const path = join(dir, f);
  const svg = await readFile(path, 'utf8');
  const problems = [];
  if (!/^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(svg)) problems.push('no svg root');
  if (/<script|\son[a-z]+=|href="http|url\(http/i.test(svg)) problems.push('script or outside file');
  if (!/<title>/.test(svg)) problems.push('no title');
  try {
    // librsvg parses strictly: a malformed SVG throws here
    await sharp(Buffer.from(svg)).png().toFile(join(out, f.replace('.svg', '.png')));
  } catch (e) {
    problems.push('render failed: ' + e.message.split('\n')[0]);
  }
  const kb = (await stat(path)).size / 1024;
  if (kb > 1500) problems.push(`too big (${kb.toFixed(0)} KB)`);
  if (problems.length) failed++;
  console.log(`${problems.length ? 'FAIL' : ' ok '}  ${f.padEnd(24)} ${kb.toFixed(0).padStart(5)} KB  ${problems.join('; ')}`);
}
console.log(`\n${files.length - failed}/${files.length} cards valid.`);
process.exit(failed ? 1 : 0);
