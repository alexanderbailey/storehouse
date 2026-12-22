// Stand-ins for the camera, the product database and the AI service.
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const flip = (s) => s.replace(/./g, (c) => (c === '0' ? '1' : '0'));
const rev = (s) => [...s].reverse().join('');
function bars(ean) {
  const p = PARITY[+ean[0]];
  const left = [...ean.slice(1, 7)].map((d, i) => (p[i] === 'L' ? L[d] : rev(flip(L[d])))).join('');
  return `101${left}01010${[...ean.slice(7)].map((d) => flip(L[d])).join('')}101`;
}

/** A still video of a barcode, in the raw format Chromium accepts as a camera. */
export function barcodeVideo(file, ean) {
  const [w, h] = [640, 480];
  const code = bars(ean);
  const y = Buffer.alloc(w * h, 235);
  const x0 = (w - code.length * 4) >> 1;
  for (let r = 140; r < 340; r++) for (let i = 0; i < code.length * 4; i++) if (code[i >> 2] === '1') y[r * w + x0 + i] = 16;
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, Buffer.alloc((w * h) / 2, 128)]);
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F10:1 Ip A1:1 C420\n`), ...Array(10).fill(frame)]));
}

export function services(port) {
  const state = { product: null, label: null, date: null, requests: [], strict: true };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (v, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      // Where a connecting app would be sent back to after someone allows it.
      if (req.url.startsWith('/callback')) return res.writeHead(200, { 'content-type': 'text/plain' }).end('connected');
      if (req.url.startsWith('/api/v2/product/')) return state.product ? send({ product: state.product, status: 1 }) : send({ status: 0 }, 404);
      const ask = JSON.parse(body);
      state.requests.push({ auth: req.headers.authorization, ask });
      if (!state.strict && ask.response_format) return send({ error: 'unsupported' }, 400);
      const isDate = ask.messages[0].content.includes('expiry dates');
      const text = JSON.stringify(isDate ? state.date : state.label);
      send({ choices: [{ message: { content: state.strict ? text : `Sure!\n\`\`\`json\n${text}\n\`\`\`` } }] });
    });
  });
  return new Promise((ok) => server.listen(port, () => ok({ state, close: () => server.close() })));
}
