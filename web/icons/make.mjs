// Draws every icon size from the two SVGs. Run `npm run icons` after changing them.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const big = readFileSync('icons/icon.svg', 'utf8');
const small = readFileSync('public/favicon.svg', 'utf8');
// Only the version Android crops needs the wide margin, so the others fill more of the tile.
const full = big.replace('id="mark"', 'transform="translate(256 256) scale(1.14) translate(-256 -252)"');
const rounded = full.replace('id="tile"', 'rx="112"');

const browser = await chromium.launch();
async function draw(svg, size) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  const png = await page.screenshot({ omitBackground: true });
  await page.close();
  return png;
}
const save = async (name, svg, size) => writeFileSync(`public/${name}`, await draw(svg, size));
await save('icon-192.png', rounded, 192);
await save('icon-512.png', rounded, 512);
// Phones cut these to their own shape, so the background goes right to the edge.
await save('icon-maskable-512.png', big, 512);
await save('apple-touch-icon.png', full, 180);

// An .ico is a short index followed by ordinary PNGs.
const sizes = [16, 32, 48];
const pngs = await Promise.all(sizes.map((s) => draw(small, s)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((s, i) => {
  const o = 6 + 16 * i;
  head.set([s, s], o);
  head.writeUInt16LE(1, o + 4);
  head.writeUInt16LE(32, o + 6);
  head.writeUInt32LE(pngs[i].length, o + 8);
  head.writeUInt32LE(at, o + 12);
  at += pngs[i].length;
});
writeFileSync('public/favicon.ico', Buffer.concat([head, ...pngs]));
await browser.close();
