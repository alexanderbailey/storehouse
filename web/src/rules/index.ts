import wasmUrl from './rules.wasm?url';

/** The sticker rules. Written in Rust (crates/rules) so the phone and server always agree. */
export type Colour = { id: string; name: string; bg: string; months: number; gap?: boolean };
export type StickerConfig = { start: string; colours: Colour[] };
export type Sticker = { id: string; name: string; bg: string; ink: string; start: string; end: string };
export type Choice = { status: 'ok'; sticker: Sticker } | { status: 'past' } | { status: 'too_far' } | { status: 'gap' };

type Exports = {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  free(ptr: number, len: number): void;
  call(ptr: number, len: number): bigint;
};
let wasm: Exports;

export async function loadRules(source?: BufferSource) {
  const bytes = source ?? (await (await fetch(wasmUrl)).arrayBuffer());
  wasm = (await WebAssembly.instantiate(bytes, {})).instance.exports as Exports;
}

function call<T>(input: object): T {
  const json = new TextEncoder().encode(JSON.stringify(input));
  const ptr = wasm.alloc(json.length);
  new Uint8Array(wasm.memory.buffer, ptr, json.length).set(json);
  const packed = BigInt.asUintN(64, wasm.call(ptr, json.length));
  wasm.free(ptr, json.length);
  const [at, len] = [Number(packed >> 32n), Number(packed & 0xffffffffn)];
  const out = JSON.parse(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, at, len)));
  wasm.free(at, len);
  if ('error' in out) throw new Error(out.error);
  return out.ok;
}

export const defaultStickers = (today: string) => call<StickerConfig>({ fn: 'default', today });
export const stickerProblem = (config: StickerConfig) => call<string | null>({ fn: 'validate', config });
export const chooseSticker = (config: StickerConfig, date: string, today: string) => call<Choice>({ fn: 'choose', config, date, today });
export const stickerWindows = (config: StickerConfig, today: string) => call<Sticker[]>({ fn: 'windows', config, today });
/** Like `stickerWindows`, but with the gaps left by removed colours too. */
export const stickerSchedule = (config: StickerConfig, today: string) => call<Sticker[]>({ fn: 'schedule', config, today });

/**
 * The same colours and dates, stored in the order they're shown. As time passes, the first colours
 * in the list are shown last, for their next turn. Changing one of those in place would move every
 * colour after it, so always edit this version.
 */
export function asShown(config: StickerConfig, today: string): StickerConfig {
  const periods = stickerSchedule(config, today);
  if (periods.length !== config.colours.length) return config;
  return { start: periods[0]!.start, colours: periods.map((p) => config.colours.find((c) => c.id === p.id)!) };
}

/** Without any gaps after the last colour, which do nothing. */
export function trimEnd(config: StickerConfig): StickerConfig {
  return { ...config, colours: config.colours.slice(0, config.colours.findLastIndex((c) => !c.gap) + 1) };
}

/** Takes one colour out and leaves the rest on the dates they had. Needs `asShown` first. */
export function withoutColour(config: StickerConfig, id: string, today: string): StickerConfig {
  const colours = config.colours.map((c) => (c.id === id ? { ...c, gap: true } : c));
  const first = colours.findIndex((c) => !c.gap);
  if (first < 0) return config;
  // Nothing before the start gets a sticker, so gaps at the beginning just make it start later.
  const start = stickerSchedule(config, today)[first]!.start;
  return trimEnd({ start, colours: colours.slice(first) });
}

export type Swap = { id: string; from: Sticker; to: Sticker | null };
type Stickered = { id: string; expiry: string | null; worn: Sticker | null };
const looksSame = (a: Sticker, b: Sticker) => a.bg === b.bg && a.name === b.name;

/**
 * What changing the colours means for things already stickered. `ask` is those wearing a colour that
 * their date no longer gets, which is up to the household. `redate` still have the right colour, but
 * it now covers different months. Anything given another colour before is left alone.
 */
export function affected(before: StickerConfig, after: StickerConfig, items: Stickered[], today: string): { ask: Swap[]; redate: Swap[] } {
  const ask: Swap[] = [];
  const redate: Swap[] = [];
  for (const { id, expiry, worn } of items) {
    if (!expiry || !worn) continue;
    const was = chooseSticker(before, expiry, today);
    const now = chooseSticker(after, expiry, today);
    const to = now.status === 'ok' ? now.sticker : null;
    if (to && looksSame(to, worn)) {
      if (to.start !== worn.start || to.end !== worn.end) redate.push({ id, from: worn, to });
    } else if (was.status === 'ok' && looksSame(was.sticker, worn)) ask.push({ id, from: worn, to });
  }
  return { ask, redate };
}
