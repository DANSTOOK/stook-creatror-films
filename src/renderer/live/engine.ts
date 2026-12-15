import type { StreamSettings } from '@shared/types/ipc';
import {
  TRANSITION_DEFAULT_MS,
  TRANSITION_MAX_MS,
  TRANSITION_MIN_MS,
  drawOrder,
  fitted,
  peakOf,
  rectOf,
  soundsOf,
  transitionMix,
  type LiveScene,
  type LiveSource,
  type TransitionKind,
} from './model';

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
  /**
   * For a sound: the one node that reads this stream, made once and kept.
   *
   * A SECOND MediaStreamAudioSourceNode over a stream that already has one
   * does not read it twice - it can leave both silent. So a capture gets one
   * reader for as long as it is open, and rewiring reconnects that reader
   * rather than making another.
   */
  from?: MediaStreamAudioSourceNode;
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
  /** The scene being faded out of, while a fade lasts, and when it began. */
  private previous: LiveScene | undefined;
  private fadeFrom = 0;
  private transition: { kind: TransitionKind; ms: number } = { kind: "cut", ms: TRANSITION_DEFAULT_MS };
  /** How often the programme is drawn, and when the next frame is due. */
  private fps = 30;
  private nextDraw = 0;
  /** A level meter per sound source id. */
  private readonly meters = new Map<string, { analyser: AnalyserNode; block: Float32Array<ArrayBuffer>; from: GainNode }>();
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
    // Only a REFRESH of the scene on the programme - the same scene with a
    // source moved or switched off. Changing which scene is on is show(),
    // which is what fades; assigning it here would swallow the fade.
    if (!this.scene || !active || this.scene.id === active.id) this.scene = active;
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
    // Mid-fade this must not snap the sound to the new scene.
    this.rebuildAudio(this.previous ? this.transition.ms : 0);
    if (this.drawing === 0) this.loop();
    this.onChange({ ...this.status, failed: new Map(this.status.failed) });
  }

  /** Which scene is on the programme now. Switching is instant: nothing reopens. */
  show(scene: LiveScene | undefined): void {
    const leaving = this.scene;
    // A fade only between two different scenes: fading a scene into itself
    // would dip the picture for no reason when a source is switched on.
    const fading = this.transition.kind === 'fade' && leaving && scene && leaving.id !== scene.id;
    this.previous = fading ? leaving : undefined;
    this.fadeFrom = fading ? performance.now() : 0;
    this.scene = scene;
    this.rebuildAudio(fading ? this.transition.ms : 0);
  }

  /** How scenes give way to each other from now on. */
  setTransition(kind: TransitionKind, ms: number): void {
    this.transition = { kind, ms: Math.max(TRANSITION_MIN_MS, Math.min(TRANSITION_MAX_MS, Math.round(ms))) };
  }

  /**
   * How often the programme is composited, which is the rate it is sent at.
   *
   * The browser offers 60 frames a second whether or not the stream wants
   * them; compositing at 60 to send at 30 is half the drawing thrown away,
   * and on a machine that is also encoding it is the half that makes the
   * encoder late. The loop still runs on requestAnimationFrame - it is the
   * only clock that stops when the window is hidden - but it draws only when
   * a frame is due.
   */
  rate(fps: number): void {
    this.fps = Math.max(1, Math.min(60, Math.round(fps)));
  }

  /**
   * What the sound side is made of right now: the state of the context, how
   * many sounds are wired, and what each capture's own audio track says.
   *
   * For the live test, which has to tell a meter that does not work from a
   * microphone that never arrived - two faults that look the same on screen.
   */
  audioState(): { context: string; gains: number; meters: number; tracks: Array<{ key: string; live: boolean; muted: boolean }> } {
    return {
      context: this.audio?.context.state ?? "none",
      gains: this.audio?.gains.size ?? 0,
      meters: this.meters.size,
      tracks: [...this.captures].flatMap(([key, capture]) =>
        capture.stream.getAudioTracks().map((track) => ({ key, live: track.readyState === "live" && track.enabled, muted: track.muted })),
      ),
    };
  }

  /** The loudest each sound has been since this was last asked, by source id: the meters. */
  levels(): Map<string, number> {
    const levels = new Map<string, number>();
    for (const [id, meter] of this.meters) {
      meter.analyser.getFloatTimeDomainData(meter.block);
      levels.set(id, peakOf(meter.block));
    }
    return levels;
  }

  private loop = (): void => {
    this.drawing = requestAnimationFrame(this.loop);
    const now = performance.now();
    // A frame is due on a deadline that moves by one frame at a time, not by
    // "has a frame passed since the last draw": the screen offers frames at
    // its own rate, which is rarely a multiple of the stream's, and
    // measuring from the last draw lands the rate anywhere between the two.
    // A deadline that is pushed forward by exactly one frame each time -
    // and resynced if the machine falls a whole frame behind - holds the
    // rate asked for on any screen.
    if (now < this.nextDraw) return;
    const interval = 1000 / this.fps;
    this.nextDraw = this.nextDraw + interval < now ? now + interval : this.nextDraw + interval;
    const { width, height } = this.canvas;
    this.context.fillStyle = '#000';
    this.context.fillRect(0, 0, width, height);
    const elapsed = this.previous ? now - this.fadeFrom : 0;
    const mix = this.previous ? transitionMix(elapsed, this.transition.ms) : { from: 0, to: 1 };
    if (this.previous && mix.from <= 0) this.previous = undefined;
    let drawn = 0;
    if (this.previous) drawn += this.drawScene(this.previous, mix.from);
    drawn += this.drawScene(this.scene, this.previous ? mix.to : 1);
    this.context.globalAlpha = 1;
    this.status.drawn = drawn;
    this.status.frames += 1;
  };

  /** One scene's pictures onto the canvas at `alpha`. Returns how many were drawn. */
  private drawScene(scene: LiveScene | undefined, alpha: number): number {
    const { width, height } = this.canvas;
    this.context.globalAlpha = Math.max(0, Math.min(1, alpha));
    let drawn = 0;
    for (const source of drawOrder(scene)) {
      const capture = this.captures.get(captureKey(source));
      const video = capture?.video;
      if (!video || video.videoWidth === 0) continue;
      const box = fitted({ width: video.videoWidth, height: video.videoHeight }, rectOf(source), width, height);
      this.context.drawImage(video, box.x, box.y, box.width, box.height);
      drawn += 1;
    }
    return drawn;
  }

  /**
   * Everything wired to the mix, built again from nothing.
   *
   * Needed because a source wired to a SUSPENDED audio context can stay
   * silent after the context is resumed: the graph is there, the gain is
   * open, and no samples ever arrive - which shows as a stream with no sound
   * and a meter that never moves. The context is suspended until the page has
   * had a click, and a stream can be set up before anyone clicks inside the
   * workspace, so this is not a rare corner. Resuming and wiring again is
   * cheap and certain.
   */
  private rewire(): void {
    if (!this.audio) return;
    for (const [, meter] of this.meters) meter.from.disconnect(meter.analyser);
    this.meters.clear();
    for (const [key, gain] of this.audio.gains) {
      this.captures.get(key)?.from?.disconnect(gain);
      gain.disconnect();
    }
    this.audio.gains.clear();
    this.rebuildAudio(0);
  }

  /**
   * The sounds of the active scene, mixed into one track for the recorder.
   *
   * `fade` ms ramps a sound in instead of switching it on, so a scene change
   * does not land as a click; a sound that is leaving ramps away over the
   * same time and is let go afterwards. Each sound also gets a meter.
   */
  private rebuildAudio(fade = 0): void {
    if (!this.audio) {
      const context = new AudioContext({ sampleRate: 48000 });
      this.audio = { context, destination: context.createMediaStreamDestination(), gains: new Map() };
    }
    // A context made before the person has clicked anything starts suspended,
    // and a suspended context delivers neither sound nor meter readings. What
    // was wired while it slept is wired again once it wakes (rewire).
    if (this.audio.context.state !== "running") {
      void this.audio.context.resume().then(() => this.rewire()).catch(() => undefined);
    }
    const { context, destination, gains } = this.audio;
    const now = context.currentTime;
    const seconds = Math.max(0, fade / 1000);
    const wanted = new Map(soundsOf(this.scene).map((source) => [captureKey(source), source]));
    for (const [key, gain] of gains) {
      if (wanted.has(key)) continue;
      gains.delete(key);
      if (seconds > 0) {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(0, now + seconds);
        window.setTimeout(() => gain.disconnect(), fade + 50);
      } else {
        gain.disconnect();
      }
    }
    const keep = new Set<string>();
    for (const [key, source] of wanted) {
      const capture = this.captures.get(key);
      if (!capture || capture.stream.getAudioTracks().length === 0) continue;
      const target = source.muted ? 0 : (source.volume ?? 1);
      let gain = gains.get(key);
      if (!gain) {
        gain = context.createGain();
        gain.gain.value = seconds > 0 ? 0 : target;
        capture.from ??= context.createMediaStreamSource(capture.stream);
        capture.from.connect(gain);
        gain.connect(destination);
        gains.set(key, gain);
      }
      // One meter per source, not per capture: the same microphone in two
      // scenes is one gain and two entries in the list that shows it.
      if (!this.meters.has(source.id)) {
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        gain.connect(analyser);
        this.meters.set(source.id, { analyser, block: new Float32Array(analyser.fftSize), from: gain });
      }
      keep.add(source.id);
      if (seconds > 0) {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(target, now + seconds);
      } else {
        gain.gain.value = target;
      }
    }
    // A meter for a sound no longer in the mix would hold its last reading.
    for (const [id, meter] of [...this.meters]) {
      if (keep.has(id)) continue;
      meter.from.disconnect(meter.analyser);
      this.meters.delete(id);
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
    this.rate(settings.fps);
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
