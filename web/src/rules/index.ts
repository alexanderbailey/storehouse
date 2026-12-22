import wasmUrl from './rules.wasm?url';

/** The sticker rules. Written in Rust (crates/rules) so the phone and server always agree. */
export type Colour = { id: string; name: string; bg: string; months: number };
export type StickerConfig = { start: string; colours: Colour[] };
export type Sticker = { id: string; name: string; bg: string; ink: string; start: string; end: string };
export type Choice = { status: 'ok'; sticker: Sticker } | { status: 'past' } | { status: 'too_far' };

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
