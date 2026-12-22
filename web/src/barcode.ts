import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) } });

const OPTIONS: ReaderOptions = { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE'], maxNumberOfSymbols: 1, tryHarder: true };

/** Shop barcodes, with the shorter American kind padded so both forms match. */
export const tidy = (code: string) => (code.length === 12 ? `0${code}` : code);

export async function readFrom(source: ImageData | Blob): Promise<string | null> {
  const [hit] = await readBarcodes(source, OPTIONS);
  return hit?.isValid ? tidy(hit.text) : null;
}

/** Watches the video until it sees the same barcode twice running, which rules out misreads. */
export function watch(video: HTMLVideoElement, found: (code: string) => void) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  let live = true;
  let last: string | null = null;
  const look = async () => {
    if (!live) return;
    if (video.videoWidth && !video.paused) {
      const k = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = video.videoWidth * k;
      canvas.height = video.videoHeight * k;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const code = await readFrom(ctx.getImageData(0, 0, canvas.width, canvas.height)).catch(() => null);
      if (!live) return;
      if (code && code === last) return found(code);
      if (code) last = code;
    }
    setTimeout(look, 120);
  };
  void look();
  return () => {
    live = false;
  };
}
