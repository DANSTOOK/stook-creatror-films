/**
 * Scenes and sources for going live.
 *
 * A SCENE is a named arrangement - "camera", "screen with me in the corner",
 * "be right back" - and a SOURCE is one thing inside it: a screen, a window,
 * the camera, a microphone, the computer's own sound. Switching scene is the
 * whole act of directing a stream, which is why OBS puts the two lists side
 * by side and why they are the first thing built here.
 *
 * Everything in this file is data and arithmetic: where each source sits in
 * the frame, in fractions of it, so a layout holds at 720p and at 1080p
 * alike. The drawing, the capturing and the sending are elsewhere
 * (live/engine.ts) and none of it can be tested without a machine; this can.
 */

export type SourceKind = 'screen' | 'window' | 'camera' | 'microphone' | 'desktopAudio';

/** Where a source sits in the frame, in fractions (0-1) of its width and height. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The places a picture can be put without dragging it.
 *
 * These are the arrangements people actually use, and naming them means a
 * scene can be built in two clicks instead of by nudging a box into a corner.
 * Dragging is there as well (LiveSource.rect): a source that has been dragged
 * keeps its own box and ignores the named place until one is chosen again.
 */
export type Placement = 'full' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight' | 'leftHalf' | 'rightHalf';

export const PLACEMENTS: readonly Placement[] = ['full', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight', 'leftHalf', 'rightHalf'];

/** How wide a corner picture is, as a share of the frame. */
export const CORNER_SHARE = 0.28;
/** And how far it sits from the edges. */
export const CORNER_MARGIN = 0.025;

export interface LiveSource {
  id: string;
  kind: SourceKind;
  /** What to call it in the list. */
  name: string;
  /** A screen or window's id from `captureSources`. */
  captureId?: string;
  /** A camera's or microphone's device id; absent means the default one. */
  deviceId?: string;
  /** Off sources stay in the scene and are not drawn or heard. */
  enabled: boolean;
  /** Pictures only. */
  placement?: Placement;
  /**
   * Pictures only: the box it was dragged to, in fractions of the frame.
   * Set, it wins over placement - which is what dragging a source away from
   * its corner means. Choosing a named place again clears it.
   */
  rect?: Rect;
  /** Sound only: 0-2, and whether it is muted. */
  volume?: number;
  muted?: boolean;
}

export interface LiveScene {
  id: string;
  name: string;
  /** Back to front: the last one is drawn on top. */
  sources: LiveSource[];
}

/**
 * How one scene gives way to the next.
 *
 * A cut is honest and instant. A fade is what a stream wants between a camera
 * and a screen, and it costs nothing here because both scenes' captures are
 * already open and running: the fade is two draws with an alpha, not a
 * restart. Anything fancier (stingers, wipes) is not here and is not hinted
 * at in the panel.
 */
export type TransitionKind = 'cut' | 'fade';

/** How long a fade may last, in milliseconds. Longer than two seconds reads as a fault. */
export const TRANSITION_MIN_MS = 100;
export const TRANSITION_MAX_MS = 2000;
export const TRANSITION_DEFAULT_MS = 300;

/**
 * How much of each scene to draw, `elapsed` ms into a fade of `length`.
 *
 * Equal power, not linear: two pictures at half opacity each read as a dip to
 * grey in the middle of a linear cross-fade, the same way two sounds at half
 * gain read as a dip in volume. The square roots keep the picture's weight
 * even all the way across.
 */
export function transitionMix(elapsed: number, length: number): { from: number; to: number } {
  if (!(length > 0)) return { from: 0, to: 1 };
  const progress = Math.max(0, Math.min(1, elapsed / length));
  return { from: Math.sqrt(1 - progress), to: Math.sqrt(progress) };
}

/** The box a picture occupies: the one it was dragged to, or the named place. */
export function rectOf(source: Pick<LiveSource, 'rect' | 'placement'>): Rect {
  return source.rect ?? placementRect(source.placement);
}

/** The smallest a dragged box may be made, as a share of the frame. */
export const MIN_RECT = 0.06;

/** `rect` moved by `dx`/`dy` (fractions of the frame), kept inside it. */
export function movedRect(rect: Rect, dx: number, dy: number): Rect {
  return {
    ...rect,
    x: Math.max(0, Math.min(1 - rect.width, rect.x + dx)),
    y: Math.max(0, Math.min(1 - rect.height, rect.y + dy)),
  };
}

/**
 * `rect` with its bottom-right corner dragged by `dx`/`dy`, its own shape
 * kept: a source stretched out of shape is the other thing that makes a
 * stream look homemade, so the handle scales it rather than stretching it.
 */
export function resizedRect(rect: Rect, dx: number, dy: number): Rect {
  const shape = rect.height > 0 ? rect.width / rect.height : 1;
  // The bigger of the two movements leads, so the drag follows the pointer.
  const wanted = Math.abs(dx) > Math.abs(dy * shape) ? rect.width + dx : rect.width + dy * shape;
  const width = Math.max(MIN_RECT, Math.min(1 - rect.x, wanted));
  const height = Math.max(MIN_RECT, Math.min(1 - rect.y, width / shape));
  return { ...rect, width: height * shape, height };
}

/**
 * Where the frame is really drawn inside a box of `boxWidth` by `boxHeight`.
 *
 * The programme keeps its shape inside the panel, so there are black bars at
 * the sides or above it. A click at a pixel of the panel means nothing until
 * those bars are taken off, which is what this does.
 */
export function contentBox(boxWidth: number, boxHeight: number, frameWidth: number, frameHeight: number): Rect {
  if (boxWidth <= 0 || boxHeight <= 0 || frameWidth <= 0 || frameHeight <= 0) return { x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.min(boxWidth / frameWidth, boxHeight / frameHeight);
  const width = frameWidth * scale;
  const height = frameHeight * scale;
  return { x: (boxWidth - width) / 2, y: (boxHeight - height) / 2, width, height };
}

/** The topmost switched-on picture of `scene` under the point (fractions of the frame), if any. */
export function pictureAt(scene: LiveScene | undefined, x: number, y: number): LiveSource | undefined {
  const pictures = drawOrder(scene);
  for (let index = pictures.length - 1; index >= 0; index -= 1) {
    const rect = rectOf(pictures[index]);
    if (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height) return pictures[index];
  }
  return undefined;
}

/**
 * A sound level as a share of a meter, 0 to 1.
 *
 * Meters are read in decibels, not in amplitude: half the amplitude is -6 dB,
 * which is most of the way up a meter, not half of it. -60 dB is the floor,
 * below which nothing is worth showing.
 */
export const METER_FLOOR_DB = -60;

export function meterShare(peak: number): number {
  if (!(peak > 0)) return 0;
  const db = 20 * Math.log10(Math.min(1, peak));
  if (db <= METER_FLOOR_DB) return 0;
  return Math.min(1, (db - METER_FLOOR_DB) / -METER_FLOOR_DB);
}

/** The loudest sample in a block, which is what a meter shows. */
export function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (const sample of samples) {
    const size = Math.abs(sample);
    if (size > peak) peak = size;
  }
  return peak;
}

export const isPicture = (source: LiveSource): boolean => source.kind === 'screen' || source.kind === 'window' || source.kind === 'camera';
export const isSound = (source: LiveSource): boolean => source.kind === 'microphone' || source.kind === 'desktopAudio';

/** Where a placement puts a picture, in fractions of the frame. */
export function placementRect(placement: Placement = 'full'): Rect {
  const size = CORNER_SHARE;
  const margin = CORNER_MARGIN;
  switch (placement) {
    case 'topLeft':
      return { x: margin, y: margin, width: size, height: size };
    case 'topRight':
      return { x: 1 - margin - size, y: margin, width: size, height: size };
    case 'bottomLeft':
      return { x: margin, y: 1 - margin - size, width: size, height: size };
    case 'bottomRight':
      return { x: 1 - margin - size, y: 1 - margin - size, width: size, height: size };
    case 'leftHalf':
      return { x: 0, y: 0.25, width: 0.5, height: 0.5 };
    case 'rightHalf':
      return { x: 0.5, y: 0.25, width: 0.5, height: 0.5 };
    default:
      return { x: 0, y: 0, width: 1, height: 1 };
  }
}

/**
 * The box a picture is drawn in, in pixels, keeping its own shape.
 *
 * A camera is 16:9 and a window may be anything; stretching either to fill a
 * square corner is the thing that makes a stream look homemade. The picture
 * is fitted inside its place and centred there, the way `object-fit: contain`
 * does it.
 */
export function fitted(source: { width: number; height: number }, place: Rect, frameWidth: number, frameHeight: number): Rect {
  const box = {
    x: place.x * frameWidth,
    y: place.y * frameHeight,
    width: place.width * frameWidth,
    height: place.height * frameHeight,
  };
  if (source.width <= 0 || source.height <= 0 || box.width <= 0 || box.height <= 0) return box;
  const scale = Math.min(box.width / source.width, box.height / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
}

/** A new source of `kind`, named for the list. */
export function makeSource(kind: SourceKind, over: Partial<LiveSource> = {}): LiveSource {
  return {
    id: `src-${Math.random().toString(36).slice(2, 10)}`,
    kind,
    name: over.name ?? kind,
    enabled: true,
    placement: isPicture({ kind } as LiveSource) ? 'full' : undefined,
    volume: isSound({ kind } as LiveSource) ? 1 : undefined,
    muted: false,
    ...over,
  };
}

/** A scene with nothing in it yet. */
export function makeScene(name: string): LiveScene {
  return { id: `scene-${Math.random().toString(36).slice(2, 10)}`, name, sources: [] };
}

/**
 * What to draw for a scene, in the order it is drawn.
 *
 * Only the pictures, only the ones switched on, back to front - so a camera
 * added after a screen is drawn over it, which is what adding it on top
 * means. Sizes are asked of the caller because only it knows how big each
 * source's picture really is.
 */
export function drawOrder(scene: LiveScene | undefined): LiveSource[] {
  return (scene?.sources ?? []).filter((source) => source.enabled && isPicture(source));
}

/** The sounds a scene carries, switched on and not muted. */
export function soundsOf(scene: LiveScene | undefined): LiveSource[] {
  return (scene?.sources ?? []).filter((source) => source.enabled && isSound(source) && !source.muted);
}

/** Every capture a set of scenes needs, so one screen used twice is opened once. */
export function neededCaptures(scenes: readonly LiveScene[]): LiveSource[] {
  const seen = new Map<string, LiveSource>();
  for (const scene of scenes) {
    for (const source of scene.sources) {
      if (!source.enabled) continue;
      const key = `${source.kind}:${source.captureId ?? source.deviceId ?? 'default'}`;
      if (!seen.has(key)) seen.set(key, source);
    }
  }
  return [...seen.values()];
}
