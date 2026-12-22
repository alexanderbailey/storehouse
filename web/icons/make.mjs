// Draws every icon size from the two SVGs. Run `npm run icons` after changing them.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const full = readFileSync('icons/icon.svg', 'utf8');
const small = readFileSync('public/favicon.svg', 'utf8');
const FRAME = 'viewBox="117 68 1020 1020"';
if (!full.includes(FRAME)) throw new Error('icon.svg has a new viewBox, so update the crops here too');
// Android may cut this one to a circle, so it's zoomed out to keep the barn inside.
const maskable = full.replace(FRAME, 'viewBox="77 38 1100 1100"');
const rounded = full.replace('<svg ', '<svg style="border-radius:22%" ');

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
await save('icon-maskable-512.png', maskable, 512);
// iPhones round the corners themselves.
await save('apple-touch-icon.png', full, 180);
// Built into the server: the icon Claude and other MCP clients show for the connector (PNG, under 10 KB).
writeFileSync('../server/src/mcp-icon.png', await draw(rounded, 96));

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
