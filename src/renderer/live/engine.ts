import type { StreamSettings } from '@shared/types/ipc';
import { drawOrder, fitted, placementRect, soundsOf, type LiveScene, type LiveSource } from './model';

/**
 * The live engine: what is captured, how it is drawn, and how it leaves.
 *
 * One canvas is the programme. Every frame it is cleared and the active
 * scene's pictures are drawn onto it in order; that canvas and the mixed
 * sound are handed to a `MediaRecorder`, and each piece it produces goes
 * straight to the main process, which has one ffmpeg sending to the service
 * (main/live/StreamPipe.ts).
 *
 * Captures are opened ONCE and kept while the engine runs, not opened per
 * scene: asking Windows for the same screen again when a scene is switched
 * takes a moment and shows as a black frame on the stream, which is the one
 * moment nobody wants a black frame. Switching a scene here is choosing
 * which already-running captures to draw.
 *
 * The drawing is a 2-D canvas rather than the editor's WebGL compositor on
 * purpose. The compositor is built around a timeline - clips, frames, a
 * playhead - and a stream has none of those; what it needs is "put these
 * live pictures in these boxes, now", which is `drawImage`. It also leaves
 * the GPU to the encoder.
 */

export interface EngineStatus {
  /** Pictures being drawn each frame. */
  drawn: number;
  /** Frames the engine has composited. */
  frames: number;
  /** Sources that could not be opened, by id, with why. */
  failed: Map<string, string>;
}

type Capture = {
  stream: MediaStream;
  /** For a picture: the element it is drawn from. */
  video?: HTMLVideoElement;
};

const captureKey = (source: LiveSource): string => `${source.kind}:${source.captureId ?? source.deviceId ?? 'default'}`;

/** Ask for one source's media. Throws with something a person can act on. */
async function openCapture(source: LiveSource): Promise<MediaStream> {
  if (source.kind === 'camera') {
    return navigator.mediaDevices.getUserMedia({
      video: source.deviceId ? { deviceId: { exact: source.deviceId }, width: 1280, height: 720 } : { width: 1280, height: 720 },
      audio: false,
    });
  }
  if (source.kind === 'microphone') {
    return navigator.mediaDevices.getUserMedia({
      audio: source.deviceId ? { deviceId: { exact: source.deviceId }, echoCancellation: false, noiseSuppression: false } : { echoCancellation: false, noiseSuppression: false },
      video: false,
    });
  }
  if (source.kind === 'desktopAudio') {
    // What the computer itself is playing. Chromium takes it through the
    // same desktop capture as the picture, with the video side left out.
    return navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'desktop' } } as unknown as MediaTrackConstraints,
      video: false,
    });
  }
  if (!source.captureId) throw new Error('No screen or window chosen');
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: source.captureId, maxFrameRate: 60 } } as unknown as MediaTrackConstraints,
  });
}

export class LiveEngine {
  private readonly captures = new Map<string, Capture>();
  private readonly canvas = document.createElement('canvas');
  private readonly context: CanvasRenderingContext2D;
  private audio: { context: AudioContext; destination: MediaStreamAudioDestinationNode; gains: Map<string, GainNode> } | null = null;
  private recorder: MediaRecorder | null = null;
  private drawing = 0;
  private scene: LiveScene | undefined;
  private readonly status: EngineStatus = { drawn: 0, frames: 0, failed: new Map() };
  private onChange: (status: EngineStatus) => void = () => undefined;

  constructor(width = 1280, height = 720) {
    this.canvas.width = width;
    this.canvas.height = height;
    const context = this.canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('No 2D canvas for the live preview');
    this.context = context;
  }

  /** The picture being made, for the preview to show. */
  get surface(): HTMLCanvasElement {
    return this.canvas;
  }

  watch(listener: (status: EngineStatus) => void): void {
    this.onChange = listener;
  }

  size(width: number, height: number): void {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
  }

  /**
   * Open what the scenes need and start drawing.
   *
   * A source that cannot be opened - a camera another app holds, a window
   * that has closed - is recorded as failed and the rest go on. A stream
   * that stops because one source of five went away would be worse.
   */
  async open(scenes: readonly LiveScene[], active: LiveScene | undefined): Promise<void> {
    this.scene = active;
    const wanted = new Map<string, LiveSource>();
    for (const scene of scenes) for (const source of scene.sources) if (source.enabled) wanted.set(captureKey(source), source);

    for (const [key, capture] of this.captures) {
      if (wanted.has(key)) continue;
      capture.stream.getTracks().forEach((track) => track.stop());
      this.captures.delete(key);
    }

    await Promise.all(
      [...wanted].map(async ([key, source]) => {
        if (this.captures.has(key)) return;
        try {
          const stream = await openCapture(source);
          const capture: Capture = { stream };
          if (stream.getVideoTracks().length > 0) {
            const video = document.createElement('video');
            video.srcObject = stream;
            video.muted = true;
            video.playsInline = true;
            await video.play().catch(() => undefined);
            capture.video = video;
          }
          this.captures.set(key, capture);
          this.status.failed.delete(source.id);
        } catch (error) {
          this.status.failed.set(source.id, error instanceof Error ? error.message : String(error));
        }
      }),
    );
    this.rebuildAudio();
    if (this.drawing === 0) this.loop();
    this.onChange({ ...this.status, failed: new Map(this.status.failed) });
  }

  /** Which scene is on the programme now. Switching is instant: nothing reopens. */
  show(scene: LiveScene | undefined): void {
    this.scene = scene;
    this.rebuildAudio();
  }

  private loop = (): void => {
    this.drawing = requestAnimationFrame(this.loop);
    const { width, height } = this.canvas;
    this.context.fillStyle = '#000';
    this.context.fillRect(0, 0, width, height);
    let drawn = 0;
    for (const source of drawOrder(this.scene)) {
      const capture = this.captures.get(captureKey(source));
      const video = capture?.video;
      if (!video || video.videoWidth === 0) continue;
      const box = fitted({ width: video.videoWidth, height: video.videoHeight }, placementRect(source.placement), width, height);
      this.context.drawImage(video, box.x, box.y, box.width, box.height);
      drawn += 1;
    }
    this.status.drawn = drawn;
    this.status.frames += 1;
  };

  /** The sounds of the active scene, mixed into one track for the recorder. */
  private rebuildAudio(): void {
    if (!this.audio) {
      const context = new AudioContext({ sampleRate: 48000 });
      this.audio = { context, destination: context.createMediaStreamDestination(), gains: new Map() };
    }
    const { context, destination, gains } = this.audio;
    const wanted = new Map(soundsOf(this.scene).map((source) => [captureKey(source), source]));
    for (const [key, gain] of gains) {
      if (wanted.has(key)) continue;
      gain.disconnect();
      gains.delete(key);
    }
    for (const [key, source] of wanted) {
      const capture = this.captures.get(key);
      if (!capture || capture.stream.getAudioTracks().length === 0) continue;
      let gain = gains.get(key);
      if (!gain) {
        gain = context.createGain();
        context.createMediaStreamSource(capture.stream).connect(gain);
        gain.connect(destination);
        gains.set(key, gain);
      }
      gain.gain.value = source.muted ? 0 : (source.volume ?? 1);
    }
  }

  /**
   * Go live: the canvas and the mix, recorded in pieces, each piece sent on.
   *
   * The pieces are a second long. Shorter means more messages for no gain -
   * ffmpeg is buffering anyway - and much longer would make stopping feel
   * like it had hung.
   */
  async startSending(settings: StreamSettings): Promise<{ encoder: string }> {
    if (this.recorder) throw new Error('Already sending');
    this.size(settings.width, settings.height);
    const made = await window.filmora.liveStart!(settings);

    const stream = this.canvas.captureStream(settings.fps);
    for (const track of this.audio?.destination.stream.getAudioTracks() ?? []) stream.addTrack(track);
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((type) => MediaRecorder.isTypeSupported(type)) ?? 'video/webm';
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: settings.videoKbps * 1000, audioBitsPerSecond: settings.audioKbps * 1000 });
    recorder.ondataavailable = (event) => {
      if (event.data.size === 0) return;
      void event.data.arrayBuffer().then((buffer) => window.filmora.liveWrite?.(buffer));
    };
    recorder.start(1000);
    this.recorder = recorder;
    return made;
  }

  async stopSending(): Promise<void> {
    const recorder = this.recorder;
    this.recorder = null;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        recorder.stop();
      });
    }
    await window.filmora.liveStop?.();
  }

  /** Everything let go: the captures, the sound, the drawing. */
  async close(): Promise<void> {
    await this.stopSending().catch(() => undefined);
    if (this.drawing) cancelAnimationFrame(this.drawing);
    this.drawing = 0;
    for (const capture of this.captures.values()) capture.stream.getTracks().forEach((track) => track.stop());
    this.captures.clear();
    await this.audio?.context.close().catch(() => undefined);
    this.audio = null;
  }
}
