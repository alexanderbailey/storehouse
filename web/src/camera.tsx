import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './ui';

type State = 'starting' | 'live' | 'blocked';

/** The rear camera, with a torch where the phone allows it. */
export function useCamera() {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack>(undefined);
  const [state, setState] = useState<State>('starting');
  const [torch, setTorch] = useState<boolean>();
  const [visible, setVisible] = useState(!document.hidden);

  useEffect(() => {
    const f = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, []);

  // Phones stop the camera when the app is in the background, so start afresh each time.
  useEffect(() => {
    if (!visible) return;
    let stream: MediaStream | undefined;
    let live = true;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
        if (!live) return stream.getTracks().forEach((t) => t.stop());
        track.current = stream.getVideoTracks()[0];
        const can = track.current?.getCapabilities?.() as { torch?: boolean } | undefined;
        setTorch(can?.torch ? false : undefined);
        video.current!.srcObject = stream;
        await video.current!.play();
        if (live) setState('live');
      } catch (e) {
        if (live && (e as Error).name !== 'AbortError') setState('blocked');
      }
    })();
    return () => {
      live = false;
      stream?.getTracks().forEach((t) => t.stop());
      setState('starting');
    };
  }, [visible]);

  const flip = useCallback(async () => {
    const on = !torch;
    try {
      await track.current?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      setTorch(on);
    } catch {
      setTorch(undefined);
    }
  }, [torch]);

  return { video, state, torch, flip };
}
type Camera = ReturnType<typeof useCamera>;

export const Torch = ({ cam }: { cam: Camera }) =>
  cam.torch === undefined ? null : (
    <button type="button" className={`ib round ${cam.torch ? 'on' : ''}`} aria-label="Torch" aria-pressed={cam.torch} onClick={cam.flip}>
      <Icon name="torch" />
    </button>
  );

export const View = ({ cam, children, blocked }: { cam: Camera; children?: ReactNode; blocked: ReactNode }) => (
  <div className="view">
    <video ref={cam.video} playsInline muted />
    {cam.state === 'live' && children}
    {cam.state === 'blocked' && blocked}
  </div>
);

export const Corners = ({ w, h }: { w: number; h: number }) => (
  <svg className="frame" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
    <path d={`M4 48V4h44M${w - 48} 4h44v44M${w - 4} ${h - 48}v44h-44M48 ${h - 4}H4v-44`} fill="none" stroke="#fff" strokeWidth="6" />
  </svg>
);

const LONG_EDGE = 1400;
async function shrink(source: CanvasImageSource, w: number, h: number): Promise<Blob> {
  const k = Math.min(1, LONG_EDGE / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d')!.drawImage(source, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Couldn’t save the photo'))), 'image/jpeg', 0.82));
}
export const snap = (v: HTMLVideoElement) => shrink(v, v.videoWidth, v.videoHeight);
export async function fromFile(f: File) {
  const img = await createImageBitmap(f, { imageOrientation: 'from-image' });
  return shrink(img, img.width, img.height);
}

/** Takes a photo with the phone's own camera app, for when ours isn't allowed. */
export const PhotoFile = ({ onPhoto, children, className = 'b b1' }: { onPhoto: (f: File) => void; children: ReactNode; className?: string }) => (
  <label className={className} style={{ cursor: 'pointer' }}>
    {children}
    <input
      type="file"
      accept="image/*"
      capture="environment"
      style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }}
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) onPhoto(f);
      }}
    />
  </label>
);
