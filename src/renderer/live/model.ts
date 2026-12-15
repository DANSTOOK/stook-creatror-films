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
 * Dragging comes later; these are the arrangements people actually use, and
 * naming them means a scene can be built in two clicks instead of by nudging
 * a box into a corner.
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
