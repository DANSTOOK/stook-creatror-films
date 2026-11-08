import type { AnimationLayer, Clip, DrawnAnimation, Stroke } from '@shared/types';
import { celAt, DEFAULT_ONION, exposureCount, newId, stepOf } from './model';
import { placeOf } from './motion';

/**
 * Lottie out.
 *
 * This is the payment for a decision taken on the first day: strokes were
 * stored as DATA and not as pixels. A drawing kept as pixels could only ever
 * be exported as pixels; kept as points, it becomes a shape layer that After
 * Effects, Figma, a web page or a phone can all read and scale.
 *
 * The two models line up closely, which is why this is a translation and not
 * an invention:
 *
 *  - Their keyframes are `t` the frame, `s` the value, `h` to hold, and `i`/`o`
 *    as bézier handles - the same shape as this app's own, hold included.
 *  - Their shape layer (`ty: 4`) carries groups of a path, a stroke style and
 *    a transform, which is exactly a drawn stroke.
 *  - Shapes within a group are drawn in REVERSE order, and a style applies to
 *    the shapes before it. Both are honoured below; getting either wrong is
 *    the usual reason a Lottie file opens looking inside out.
 *
 * What is NOT exported, said plainly rather than fudged: the eraser. Lottie
 * has no "take away what is under this on the same layer" that survives a
 * round trip through every player, so an erased stroke is left out and the
 * caller is told how many were dropped.
 */

export interface LottieResult {
  json: string;
  /** Strokes left out because they cannot be expressed; the panel says so. */
  dropped: number;
  layers: number;
}

/** #rrggbb to Lottie's 0..1 triple. */
export function toRgb(hex: string): [number, number, number] {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return [1, 1, 1];
  const value = parseInt(match[1], 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

/**
 * A stroke's points as a Lottie path.
 *
 * Lottie wants vertices with in and out tangents. Straight segments are used -
 * `i` and `o` both zero - because that is exactly what this app draws: a run
 * of short straight segments with round caps. Inventing curves here would
 * make the export differ from what is on screen.
 *
 * Coordinates go from fractions of the frame to Lottie's pixels.
 */
export function toPath(stroke: Stroke, width: number, height: number): { i: number[][]; o: number[][]; v: number[][]; c: boolean } {
  const vertices: number[][] = [];
  for (let index = 0; index < stroke.points.length; index += 3) {
    vertices.push([stroke.points[index] * width, stroke.points[index + 1] * height]);
  }
  const zeroes = vertices.map(() => [0, 0]);
  // Closed when it ends where it began, which is what a rectangle or an
  // ellipse from the shape tool does.
  const first = vertices[0];
  const last = vertices[vertices.length - 1];
  const closed = vertices.length > 2 && Math.abs(first[0] - last[0]) < 0.01 && Math.abs(first[1] - last[1]) < 0.01;
  return { i: zeroes, o: zeroes, v: vertices, c: closed };
}

/** One stroke as a Lottie group: the path, then the style that paints it. */
function strokeGroup(stroke: Stroke, width: number, height: number): object {
  const shorter = Math.min(width, height);
  return {
    ty: 'gr',
    nm: stroke.id,
    it: [
      { ty: 'sh', ind: 0, ks: { a: 0, k: toPath(stroke, width, height) } },
      {
        // The style comes AFTER the path it paints: Lottie applies a style to
        // the shapes before it in the group.
        ty: 'st',
        c: { a: 0, k: [...toRgb(stroke.color), 1] },
        o: { a: 0, k: Math.round(stroke.opacity * 100) },
        w: { a: 0, k: Math.max(0.5, stroke.size * shorter) },
        lc: 2,
        lj: 2,
      },
      { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
    ],
  };
}

/**
 * A drawing layer as a Lottie shape layer.
 *
 * Frame-by-frame drawing is expressed the way a camera expresses it: every
 * exposure is its own shape layer, shown for exactly the frames that drawing
 * is held. A player then shows one at a time, which is the animation.
 */
function celLayers(
  layer: AnimationLayer,
  anim: DrawnAnimation,
  clip: Pick<Clip, 'durationFrames'>,
  width: number,
  height: number,
  index: { value: number },
): { layers: object[]; dropped: number } {
  const step = stepOf(anim);
  const total = exposureCount(anim, clip);
  const layers: object[] = [];
  let dropped = 0;

  for (const cel of layer.cels) {
    if (cel.at >= total) continue;
    const drawable = cel.strokes.filter((one) => one.brush !== 'eraser');
    dropped += cel.strokes.length - drawable.length;
    if (drawable.length === 0) continue;

    // Shown from this drawing's first frame until the next drawing begins.
    const nextAt = layer.cels.find((other) => other.at > cel.at)?.at ?? total;
    const inPoint = cel.at * step;
    const outPoint = Math.min(nextAt * step, Math.max(1, Math.floor(clip.durationFrames)));
    // A drawing moved as a whole is placed at the frame it appears on; a
    // moving layer is sampled per drawing rather than animated, which is
    // honest about what a per-cel layer can carry.
    const place = placeOf(layer.motion, inPoint);

    layers.push({
      ddd: 0,
      ind: (index.value += 1),
      ty: 4,
      nm: `${layer.name} ${cel.at + 1}`,
      sr: 1,
      ks: {
        o: { a: 0, k: Math.round(layer.opacity * 100) },
        r: { a: 0, k: place.rotation },
        p: { a: 0, k: [place.x * width + width / 2, place.y * height + height / 2] },
        a: { a: 0, k: [width / 2, height / 2] },
        s: { a: 0, k: [place.scaleX * 100, place.scaleY * 100] },
      },
      ao: 0,
      // Reverse: Lottie draws a group's shapes back to front, so the stroke
      // drawn first must come last to end up underneath.
      shapes: drawable.map((one) => strokeGroup(one, width, height)).reverse(),
      ip: inPoint,
      op: outPoint,
      st: 0,
      bm: 0,
    });
  }
  return { layers, dropped };
}

/** The whole animation as a Lottie document. */
export function toLottie(anim: DrawnAnimation, clip: Pick<Clip, 'durationFrames' | 'name'>, width: number, height: number, fps: number): LottieResult {
  const index = { value: 0 };
  const out: object[] = [];
  let dropped = 0;
  // Bottom layer first here, because Lottie draws its layer list TOP first -
  // so the list is reversed at the end and the bottom one ends up last.
  for (const layer of anim.layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const made = celLayers(layer, anim, clip, width, height, index);
    out.push(...made.layers);
    dropped += made.dropped;
  }

  const document = {
    v: '5.7.4',
    fr: fps,
    ip: 0,
    op: Math.max(1, Math.floor(clip.durationFrames)),
    w: width,
    h: height,
    nm: clip.name,
    ddd: 0,
    assets: [],
    layers: out.reverse(),
  };
  return { json: JSON.stringify(document), dropped, layers: out.length };
}

/** Whether there is anything to export, for enabling the button. */
export function hasDrawings(anim: DrawnAnimation | undefined): boolean {
  if (!anim) return false;
  return anim.layers.some((layer) => layer.cels.some((cel) => cel.strokes.some((one) => one.brush !== 'eraser')));
}

/** The exposure a layer shows at a frame, re-exported so callers need one import. */
export { celAt };

/* Lottie in ------------------------------------------------------------- */

/** Why a Lottie file cannot be read, in words the panel can translate. */
export type LottieRefusal = 'notJson' | 'notLottie' | 'nothingDrawable';

export interface LottieImport {
  anim: DrawnAnimation;
  /** Frames the file runs for, so the clip can be made the right length. */
  frames: number;
  fps: number;
  /** Layers that carried nothing this app can draw. */
  skipped: number;
  /** What those layers were, so the message can name them instead of counting. */
  left: { images: number; text: number; other: number };
}

/**
 * A Lottie file read back into drawings.
 *
 * What is read: shape layers, solid layers, and precompositions, which are
 * walked into and flattened - a nested animation's shapes are shapes. Inside
 * them, free paths (`sh`) and the primitives most files are actually made of:
 * rectangles (`rc`), ellipses (`el`) and stars or polygons (`sr`), each turned
 * into the same kind of polyline this app's own shape tool draws. The static
 * transform of a layer and of each group it sits in is applied to the points,
 * so a shape arrives where the file puts it rather than at the origin.
 *
 * What is NOT read, and why: an image layer is a picture this app would have
 * to fetch and store, and a text layer is type it would have to set with a
 * font it may not have. Both are features of their own. They are counted and
 * named, because a half-read file that silently loses half a character is
 * worse than one that says what it left behind.
 *
 * Two honest approximations, rather than a refusal: a rounded rectangle comes
 * in with square corners, and a shape with only a FILL comes in as an outline
 * in the fill's colour - this app's strokes have no fill, and an outline in
 * the right colour is something a person can see and edit, where nothing at
 * all would just be a missing shape.
 *
 * Everything that IS read becomes ordinary strokes, so from that point on an
 * imported animation is indistinguishable from a drawn one - it can be erased,
 * tweened, moved and exported again.
 */
export function fromLottie(text: string): LottieImport | LottieRefusal {
  let document: Record<string, unknown>;
  try {
    document = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return 'notJson';
  }
  if (!document || typeof document !== 'object' || !Array.isArray(document.layers)) return 'notLottie';

  const width = Number(document.w) || 1920;
  const height = Number(document.h) || 1080;
  const fps = Number(document.fr) || 24;
  const frames = Math.max(1, Math.round(Number(document.op) || fps));
  const shorter = Math.min(width, height);

  // Precompositions are looked up here by the refId their layer carries.
  const assets = new Map<string, unknown[]>();
  if (Array.isArray(document.assets)) {
    for (const raw of document.assets as unknown[]) {
      const asset = raw as Record<string, unknown>;
      if (typeof asset.id === 'string' && Array.isArray(asset.layers)) assets.set(asset.id, asset.layers as unknown[]);
    }
  }

  // One layer of this app's per Lottie layer, named after it, so a file that
  // came from somewhere else keeps its own structure.
  const layers: AnimationLayer[] = [];
  const left = { images: 0, text: 0, other: 0 };

  const read = (list: unknown[], outer: Matrix, depth: number, prefix: string): void => {
    for (const raw of list) {
      const layer = raw as Record<string, unknown>;
      const kind = Number(layer.ty);
      const name = typeof layer.nm === 'string' && layer.nm ? layer.nm : 'Layer';
      const at = Math.max(0, Math.round(Number(layer.ip) || 0));
      // The layer's own transform, on top of whatever precomp it sits in.
      const here = multiply(outer, transformOf(layer.ks as Record<string, unknown> | undefined));

      if (kind === 2) {
        left.images += 1;
        continue;
      }
      if (kind === 5) {
        left.text += 1;
        continue;
      }
      if (kind === 0) {
        // A precomposition: its layers, with this layer's transform carried in.
        // The depth guard is not paranoia - a composition can reference itself,
        // and a file that does would otherwise never finish loading.
        const inner = typeof layer.refId === 'string' ? assets.get(layer.refId) : undefined;
        if (!inner || depth >= MAX_PRECOMP_DEPTH) {
          left.other += 1;
          continue;
        }
        read(inner, here, depth + 1, prefix ? `${prefix} / ${name}` : name);
        continue;
      }

      const strokes =
        kind === 4 && Array.isArray(layer.shapes)
          ? strokesOfShapes(layer.shapes as unknown[], width, height, shorter, here)
          : kind === 1
            ? [solidStroke(layer, width, height, shorter, here)]
            : null;
      if (!strokes) {
        // A null layer (ty 3) holds nothing by design: it is a parent for
        // other layers, and is not a loss worth reporting.
        if (kind !== 3) left.other += 1;
        continue;
      }
      const real = strokes.filter((stroke): stroke is Stroke => stroke !== null);
      if (real.length === 0) {
        left.other += 1;
        continue;
      }
      // Lottie's layer list runs top first; this app draws bottom first.
      layers.unshift({
        id: newId('layer'),
        name: prefix ? `${prefix} / ${name}` : name,
        visible: true,
        opacity: 1,
        // At the exposure its in-point falls on. Read on ones, because a file
        // from elsewhere has no notion of this app's exposure step.
        cels: [{ id: newId('cel'), at, strokes: real }],
      });
    }
  };

  read(document.layers as unknown[], IDENTITY, 0, '');

  if (layers.length === 0) return 'nothingDrawable';
  return { anim: { layers, step: 1, onion: { ...DEFAULT_ONION } }, frames, fps, skipped: left.images + left.text + left.other, left };
}

/**
 * How deep a precomposition is followed.
 *
 * Three is past anything hand-made; the limit is there because a composition
 * may reference itself, directly or round a ring of others, and following that
 * is an endless loop rather than a deep file.
 */
const MAX_PRECOMP_DEPTH = 3;

/* The static transforms -------------------------------------------------- */

/**
 * A 2-D affine transform, as the six numbers that matter.
 *
 * Lottie positions a shape by its layer's transform and by the transform of
 * every group it is inside. Ignoring those - which this did - put every shape
 * at the origin at its drawn size, so a file made anywhere else arrived as a
 * heap in the top-left corner. Only the STILL value is read (or the first
 * keyframe of an animated one): a transform that moves over time would be this
 * app's layer motion, and guessing it from one frame would be worse than
 * placing the shape where it starts.
 */
export interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** `outer` applied after `inner`, as nesting means. */
export function multiply(outer: Matrix, inner: Matrix): Matrix {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}

export const apply = (matrix: Matrix, x: number, y: number): [number, number] => [
  matrix.a * x + matrix.c * y + matrix.e,
  matrix.b * x + matrix.d * y + matrix.f,
];

/** A property's still value: `k`, or the first keyframe's `s` when it is animated. */
export function staticValue(property: unknown): number[] | null {
  const prop = property as Record<string, unknown> | undefined;
  if (!prop || typeof prop !== 'object') return null;
  const value = prop.a === 1 && Array.isArray(prop.k) ? (prop.k as Record<string, unknown>[])[0]?.s : prop.k;
  if (typeof value === 'number') return [value];
  if (Array.isArray(value) && value.every((one) => typeof one === 'number')) return value as number[];
  return null;
}

/**
 * A transform block (a layer's `ks`, or a group's `tr`) as a matrix:
 * the anchor taken off, then scale, then rotation, then the position.
 */
export function transformOf(block: Record<string, unknown> | undefined): Matrix {
  if (!block) return IDENTITY;
  const position = staticValue(block.p) ?? [0, 0];
  const anchor = staticValue(block.a) ?? [0, 0];
  const scale = staticValue(block.s) ?? [100, 100];
  const rotation = (staticValue(block.r) ?? [0])[0] ?? 0;
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const scaleX = (scale[0] ?? 100) / 100;
  const scaleY = (scale[1] ?? scale[0] ?? 100) / 100;
  // position · rotate · scale · (-anchor)
  const rotateScale: Matrix = { a: cos * scaleX, b: sin * scaleX, c: -sin * scaleY, d: cos * scaleY, e: 0, f: 0 };
  const moved = multiply({ ...IDENTITY, e: position[0] ?? 0, f: position[1] ?? 0 }, rotateScale);
  return multiply(moved, { ...IDENTITY, e: -(anchor[0] ?? 0), f: -(anchor[1] ?? 0) });
}

/** How many segments an imported ellipse is drawn with, as the shape tool uses. */
const ELLIPSE_STEPS = 64;

/**
 * The strokes inside a Lottie shape list.
 *
 * Groups are walked into, because that is where a path and its style live - and
 * a group's own transform (`tr`) is picked up on the way in and carried down to
 * the points. A group's shapes are reversed on the way in, undoing the
 * reversal the export does, so a file this app wrote comes back with its
 * strokes in the order they were drawn.
 *
 * Besides free paths, the primitives a file is usually made of are read:
 * rectangle, ellipse, star and polygon. They are the same polylines this app's
 * own shape tool draws, which is why they need no new storage.
 */
function strokesOfShapes(shapes: unknown[], width: number, height: number, shorter: number, into: Matrix): Stroke[] {
  const out: Stroke[] = [];
  const style = styleNear(shapes);
  const place = (pixels: number[]): number[] => {
    const points: number[] = [];
    for (let index = 0; index < pixels.length; index += 2) {
      const [x, y] = apply(into, pixels[index], pixels[index + 1]);
      points.push(x / width, y / height, 1);
    }
    return points;
  };
  const add = (pixels: number[]): void => {
    const points = place(pixels);
    if (points.length < 3) return;
    out.push({
      id: newId('stroke'),
      brush: 'pencil',
      color: style.color,
      // The width is in the file's pixels, and a scaled group scales it too.
      size: (style.width * Math.abs(into.a || 1)) / shorter,
      opacity: style.opacity,
      points,
    });
  };

  for (const raw of [...shapes].reverse()) {
    const shape = raw as Record<string, unknown>;
    const kind = String(shape.ty ?? '');
    if (kind === 'gr' && Array.isArray(shape.it)) {
      const inner = (shape.it as unknown[]).find((one) => String((one as Record<string, unknown>).ty ?? '') === 'tr') as Record<string, unknown> | undefined;
      out.push(...strokesOfShapes(shape.it as unknown[], width, height, shorter, multiply(into, transformOf(inner))));
      continue;
    }

    if (kind === 'sh') {
      const value = staticShape(shape.ks);
      const vertices = Array.isArray(value?.v) ? (value?.v as unknown[]) : null;
      if (!vertices || vertices.length < 1) continue;
      const pixels: number[] = [];
      for (const vertex of vertices) {
        if (!Array.isArray(vertex) || vertex.length < 2) continue;
        const x = Number(vertex[0]);
        const y = Number(vertex[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        pixels.push(x, y);
      }
      // A closed path comes back to its start, as this app's shapes do.
      if (value?.c === true && pixels.length >= 4) pixels.push(pixels[0], pixels[1]);
      add(pixels);
      continue;
    }

    if (kind === 'rc') {
      // Position is the CENTRE in Lottie, and the roundness (`r`) is dropped:
      // a stroke has no corner radius, so it arrives square. Said in the
      // comment above the function rather than pretended away.
      const centre = staticValue(shape.p) ?? [0, 0];
      const size = staticValue(shape.s) ?? [0, 0];
      const halfX = (size[0] ?? 0) / 2;
      const halfY = (size[1] ?? size[0] ?? 0) / 2;
      if (halfX <= 0 || halfY <= 0) continue;
      const left = (centre[0] ?? 0) - halfX;
      const right = (centre[0] ?? 0) + halfX;
      const top = (centre[1] ?? 0) - halfY;
      const bottom = (centre[1] ?? 0) + halfY;
      add([left, top, right, top, right, bottom, left, bottom, left, top]);
      continue;
    }

    if (kind === 'el') {
      const centre = staticValue(shape.p) ?? [0, 0];
      const size = staticValue(shape.s) ?? [0, 0];
      const radiusX = (size[0] ?? 0) / 2;
      const radiusY = (size[1] ?? size[0] ?? 0) / 2;
      if (radiusX <= 0 || radiusY <= 0) continue;
      const pixels: number[] = [];
      for (let step = 0; step <= ELLIPSE_STEPS; step += 1) {
        const angle = (step / ELLIPSE_STEPS) * Math.PI * 2;
        pixels.push((centre[0] ?? 0) + Math.cos(angle) * radiusX, (centre[1] ?? 0) + Math.sin(angle) * radiusY);
      }
      add(pixels);
      continue;
    }

    if (kind === 'sr') {
      // A star (sy 1) alternates outer and inner radius; a polygon (sy 2) has
      // only the outer one. Lottie measures its rotation from straight up,
      // which is -90 degrees in screen terms.
      const centre = staticValue(shape.p) ?? [0, 0];
      const corners = Math.max(3, Math.round((staticValue(shape.pt) ?? [5])[0] ?? 5));
      const outer = (staticValue(shape.or) ?? [0])[0] ?? 0;
      const inner = (staticValue(shape.ir) ?? [outer / 2])[0] ?? outer / 2;
      const turn = (((staticValue(shape.r) ?? [0])[0] ?? 0) - 90) * (Math.PI / 180);
      const star = Number(shape.sy ?? 1) === 1;
      if (outer <= 0) continue;
      const pixels: number[] = [];
      const steps = star ? corners * 2 : corners;
      for (let step = 0; step <= steps; step += 1) {
        const angle = turn + (step / steps) * Math.PI * 2;
        const radius = star && step % 2 === 1 ? inner : outer;
        pixels.push((centre[0] ?? 0) + Math.cos(angle) * radius, (centre[1] ?? 0) + Math.sin(angle) * radius);
      }
      add(pixels);
      continue;
    }
  }
  return out;
}

/** A path property's still value, or the first keyframe of an animated one. */
function staticShape(property: unknown): { v?: unknown; c?: unknown } | undefined {
  const keyed = property as Record<string, unknown> | undefined;
  return (keyed?.a === 1 && Array.isArray(keyed.k) ? (keyed.k as Record<string, unknown>[])[0]?.s : keyed?.k) as { v?: unknown; c?: unknown } | undefined;
}

/**
 * A solid layer as the rectangle it is: `sw` by `sh` in its colour.
 *
 * Lottie's solid is a plain block of colour, which is a rectangle and nothing
 * more - so it comes in as one, outlined in its own colour. These are usually
 * a background, and losing the background of an imported animation is the kind
 * of absence a person notices and cannot explain.
 */
function solidStroke(layer: Record<string, unknown>, width: number, height: number, shorter: number, into: Matrix): Stroke | null {
  const solidWidth = Number(layer.sw);
  const solidHeight = Number(layer.sh);
  if (!Number.isFinite(solidWidth) || !Number.isFinite(solidHeight) || solidWidth <= 0 || solidHeight <= 0) return null;
  const corners = [0, 0, solidWidth, 0, solidWidth, solidHeight, 0, solidHeight, 0, 0];
  const points: number[] = [];
  for (let index = 0; index < corners.length; index += 2) {
    const [x, y] = apply(into, corners[index], corners[index + 1]);
    points.push(x / width, y / height, 1);
  }
  const colour = typeof layer.sc === 'string' && /^#[0-9a-f]{6}$/i.test(layer.sc) ? layer.sc : '#ffffff';
  return { id: newId('stroke'), brush: 'pencil', color: colour, size: 4 / shorter, opacity: 1, points };
}

/**
 * How a path is painted: its stroke style if it has one, else its fill.
 *
 * A stroke style says both colour and width, so it is preferred. Failing that,
 * a FILL at least says the colour, and an outline in the right colour is a
 * shape a person recognises - where the plain white line this used to draw
 * turned a red circle into a white ring for no reason they could see. This
 * app's strokes have no fill of their own, which is the actual limit; the
 * colour is the part worth keeping.
 */
function styleNear(shapes: unknown[]): { color: string; width: number; opacity: number } {
  const colourOf = (shape: Record<string, unknown>): string | null => {
    const colour = staticValue((shape.c as Record<string, unknown> | undefined) ?? undefined);
    return colour && colour.length >= 3 ? fromRgb(colour) : null;
  };
  const opacityOf = (shape: Record<string, unknown>): number => {
    const opacity = (staticValue(shape.o) ?? [100])[0] ?? 100;
    return Math.min(1, Math.max(0.05, opacity / 100));
  };
  for (const raw of shapes) {
    const shape = raw as Record<string, unknown>;
    if (String(shape.ty ?? '') !== 'st') continue;
    const width = (staticValue(shape.w) ?? [6])[0] ?? 6;
    return {
      color: colourOf(shape) ?? '#ffffff',
      width: Number.isFinite(width) && width > 0 ? width : 6,
      opacity: opacityOf(shape),
    };
  }
  for (const raw of shapes) {
    const shape = raw as Record<string, unknown>;
    if (String(shape.ty ?? '') !== 'fl') continue;
    // A fill has no width; the outline is drawn at the same weight a plain
    // path gets, so a filled shape is as visible as any other.
    return { color: colourOf(shape) ?? '#ffffff', width: 6, opacity: opacityOf(shape) };
  }
  return { color: '#ffffff', width: 6, opacity: 1 };
}

/** Lottie's 0..1 triple back to #rrggbb. */
export function fromRgb(values: number[]): string {
  const byte = (value: unknown): string => {
    const number = Number(value);
    const clamped = Number.isFinite(number) ? Math.min(255, Math.max(0, Math.round(number * 255))) : 255;
    return clamped.toString(16).padStart(2, '0');
  };
  return `#${byte(values[0])}${byte(values[1])}${byte(values[2])}`;
}
