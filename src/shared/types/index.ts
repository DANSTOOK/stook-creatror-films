/**
 * Serializable project data schema.
 *
 * Everything in this file must survive `JSON.stringify` / `JSON.parse` without
 * loss: the project file, the undo/redo history snapshots and the IPC bridge to
 * the export pipeline all move these structures across process boundaries.
 */

/**
 * `captions` holds subtitles: timed text drawn over everything, made by
 * transcribing the sound (renderer/captions) or read from an .srt / .vtt.
 */
export type TrackType = 'video' | 'audio' | 'text' | 'adjustment' | 'captions';

export interface Vector2D {
  x: number;
  y: number;
}

export interface BezierCurve {
  cp1: Vector2D; // Control Point 1
  cp2: Vector2D; // Control Point 2
}

/** Values a keyframe track is allowed to animate. */
export type KeyframeValue = Vector2D | number;

/**
 * How a stretch between two keyframes moves (renderer/keyframes/easing): the
 * beziers - eased in, out, both, or a curve of one's own - a hold, and the
 * springy ones the keyframe editor offers. A project from before them uses
 * only the first ones, and reads the same.
 */
export type Easing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold' | 'back' | 'elastic' | 'bounce' | 'bezier';

export interface Keyframe<T extends KeyframeValue = number> {
  id: string;
  frame: number;
  value: T;
  easing: Easing;
  bezierParams?: BezierCurve;
}

export interface ClipTransform {
  position: Keyframe<Vector2D>[];
  scale: Keyframe<Vector2D>[];
  rotation: Keyframe<number>[]; // In degrees
  opacity: Keyframe<number>[]; // 0.0 to 1.0
  anchorPoint: Vector2D;
}

export interface MaskConfig {
  enabled: boolean;
  type: 0 | 1 | 2; // 0 = Off, 1 = Rectangle, 2 = Ellipse
  center: Vector2D; // Normalized (0.0 to 1.0)
  size: Vector2D; // Normalized (0.0 to 1.0)
  rotation: number; // Radians
  cornerRadius: number; // Normalized
  feather: number; // Pixels
  invert: boolean;
}

/** A point on a grading curve: input across, output (or offset) up. */
export interface CurvePoint {
  x: number;
  y: number;
}

/**
 * The curves of a grade (colour phase 3). Units and interpolation in
 * src/renderer/color/curves.ts. Projects saved before them open neutral.
 */
export interface GradeCurves {
  master: CurvePoint[];
  red: CurvePoint[];
  green: CurvePoint[];
  blue: CurvePoint[];
  hueVsHue: CurvePoint[];
  hueVsSat: CurvePoint[];
  hueVsLuma: CurvePoint[];
  lumaVsSat: CurvePoint[];
}

/** A vignette centred on the frame. `amount` 0 is none. */
export interface VignetteConfig {
  /** -1 darkens the edges to black, +1 lightens them to white. */
  amount: number;
  /** Where the darkening begins, 0 (the centre) to 1 (past the corners). */
  size: number;
  /** -1 squarish, 0 the frame's own shape, +1 a circle. */
  roundness: number;
  /** How soft the edge is, 0 hard to 1 very soft. */
  feather: number;
}

/**
 * The HSL qualifier: where a grade lands.
 *
 * A secondary, as every colour tool has one - Resolve calls it the Qualifier,
 * Premiere HSL Secondary. The grade applies only where the picture, as it
 * arrives, falls inside a band of hue, of saturation and of brightness: the
 * red of a jacket, the green of grass, the highlights alone. Showing the
 * matte on screen in black and white is the only sane way to set one up.
 */
export interface HslQualifier {
  enabled: boolean;
  /** The hue at the middle of the band, 0-1 round the circle. */
  hue: number;
  /** Half the width of the hue band, 0-0.5. At 0.5 every hue is taken: a grey or a brightness is keyed that way. */
  hueWidth: number;
  satLow: number;
  satHigh: number;
  lumaLow: number;
  lumaHigh: number;
  /** How far outside each edge the matte fades away, 0-1. */
  softness: number;
  /** Everything BUT the band. */
  invert: boolean;
  /** Show the matte instead of the picture. */
  showMask: boolean;
}

export interface ColorGradingConfig {
  enabled: boolean;
  exposure: number; // -2.0 to 2.0
  contrast: number; // 0.0 to 2.0
  saturation: number; // 0.0 to 2.0
  temperature: number; // -1.0 to 1.0
  tint: number; // -1.0 to 1.0
  /**
   * The level contrast turns about, 0-1 on the encoded picture. 0.5, the
   * fixed pivot before it could be moved.
   */
  pivot: number;
  /**
   * The primaries wheels - lift, gamma, gain, offset - as R, G, B each, 0
   * neutral, -1..1. Carried to the GPU as one ASC CDL; the units are in
   * src/renderer/color/grade.ts. Projects saved before them open neutral.
   */
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  offset: [number, number, number];
  curves: GradeCurves;
  vignette: VignetteConfig;
  /** Blob URL for this session. Does not survive a reload. */
  lutUri?: string;
  /**
   * Path on disk the LUT came from. This is what makes a look survive being
   * saved and reopened; `lutUri` is rebuilt from it.
   */
  lutSourcePath?: string;
  /** Shown in the inspector so a loaded look is identifiable. */
  lutName?: string;
  lutIntensity: number; // 0.0 to 1.0
  /**
   * Where this grade lands (HslQualifier). Absent means everywhere, which is
   * what every project saved before the qualifier existed means.
   */
  qualifier?: HslQualifier;
}

/** Green / blue screen removal, applied before masking. */
export interface ChromaKeyConfig {
  enabled: boolean;
  keyColor: [number, number, number]; // Linear RGB, 0.0 to 1.0
  similarity: number; // 0.0 to 1.0
  smoothness: number; // 0.0 to 1.0
  spill: number; // 0.0 to 1.0 - desaturation of the key hue in edge pixels
}

/**
 * The models that can remove a background: 'precise' (BiRefNet-lite, any
 * subject, slow) or 'fast' (MODNet, people only). See main/matting/catalog.
 */
export type MatteModelId = 'precise' | 'fast';

export const MATTE_MODEL_IDS: readonly MatteModelId[] = ['precise', 'fast'];

/**
 * Remove background: the subject kept, everything else made transparent,
 * from mattes a model computed ahead of time for the clip's file (they are
 * kept in a cache by file and model, not in the project).
 */
export interface BackgroundRemovalConfig {
  enabled: boolean;
  model: MatteModelId;
  /** Keep the background and take the subject away instead: the same matte, turned inside out. */
  invert: boolean;
}

/** Nearest-neighbour / pixelization pass used for sprite authoring. */
export interface PixelArtConfig {
  enabled: boolean;
  pixelSize: number; // Source pixels collapsed into one output pixel
  paletteSteps: number; // 0 = no quantization, otherwise levels per channel
  alphaThreshold: number; // Alpha below this is cut to 0 to keep sprites crisp
}

/**
 * One effect in a clip's stack: blur, glitch, film grain and the rest (see
 * renderer/fx/effects/catalog.ts for the types and their settings). The
 * stack runs top to bottom, after the grade and its LUT and before the mask
 * and pixel art.
 */
/**
 * One effect on a clip's SOUND: a high voice, a robot, a telephone, an echo.
 *
 * The same shape as a picture effect (ClipEffect) and deliberately so, but a
 * separate list: these are built as Web Audio nodes in the mix
 * (renderer/audio/clipFx.ts), not as shader passes, and nothing good comes of
 * one list that two different engines have to pick through.
 */
export interface ClipAudioFx {
  id: string;
  /** Which effect; one this build does not know is dropped when the project opens. */
  type: string;
  enabled: boolean;
  /** Every setting, by name, as a number. */
  params: Record<string, number>;
}

export interface ClipEffect {
  id: string;
  /** Which effect; one this build does not know is dropped when the project opens. */
  type: string;
  enabled: boolean;
  /** Every setting, by name, as a number (a switch is 0 or 1). */
  params: Record<string, number>;
  /**
   * Settings that animate: keyframes in timeline frames, as the transform's
   * are, moved with the clip. Absent for a setting that holds still.
   */
  keyframes?: Record<string, Keyframe<number>[]>;
}

/* -------------------------------------------------------------------------- */
/* Audio                                                                      */
/* -------------------------------------------------------------------------- */

/** Three-band shelving/peaking EQ, in dB of gain per band. */
export interface EqSettings {
  low: number; // dB at 120 Hz (low shelf)
  mid: number; // dB at 1 kHz (peaking)
  high: number; // dB at 8 kHz (high shelf)
}

export const NEUTRAL_EQ: EqSettings = { low: 0, mid: 0, high: 0 };

/**
 * Which sub-bus a track feeds.
 *
 * This used to be sniffed from the track name (anything containing "dialog"
 * went to the dialogue bus), which meant renaming a track silently re-routed
 * it and there was no way to duck against a track called "VO". It is an
 * explicit property now.
 */
export type AudioBus = 'music' | 'dialogue';

/** Sidechain compression ("auto ducking") parameters. */
export interface DuckingParams {
  /** Level above which ducking engages, in dBFS. */
  thresholdDb: number;
  /** How far the music is pulled down at full duck, in dB (positive number). */
  rangeDb: number;
  /** Seconds to reach full duck. */
  attackSeconds: number;
  /** Seconds to recover to unity. */
  releaseSeconds: number;
}

export const DEFAULT_DUCKING: DuckingParams = {
  thresholdDb: -32,
  rangeDb: 12,
  attackSeconds: 0.08,
  releaseSeconds: 0.45,
};

export interface DuckingSettings extends DuckingParams {
  enabled: boolean;
}

/** Mixer state that belongs to the project rather than to the session. */
export interface ProjectAudioState {
  /** Linear gain on the master bus, 0.0 to 2.0. */
  masterVolume: number;
  ducking: DuckingSettings;
}

export const DEFAULT_PROJECT_AUDIO: ProjectAudioState = {
  masterVolume: 1,
  ducking: { ...DEFAULT_DUCKING, enabled: false },
};

/* -------------------------------------------------------------------------- */
/* Timeline                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * A named point on the timeline.
 *
 * Markers live in the project, not in the editor's UI state: they are authored
 * content, they survive a save, and moving one is an undoable edit like any
 * other.
 */
export interface Marker {
  id: string;
  frame: number;
  label: string;
  /** Hex colour of the ruler flag. */
  color: string;
}

export const DEFAULT_MARKER_COLOR = '#facc15';

/* -------------------------------------------------------------------------- */
/* Titles                                                                     */
/* -------------------------------------------------------------------------- */

/** The three templates a title starts from. */
export type TitlePreset = 'title' | 'lowerThird' | 'credits';

export type TitleAlign = 'left' | 'center' | 'right';

/** Which point of the title-safe area the block of text is pinned to. */
export type TitleAnchor =
  | 'topLeft'
  | 'top'
  | 'topRight'
  | 'left'
  | 'center'
  | 'right'
  | 'bottomLeft'
  | 'bottom'
  | 'bottomRight';

/**
 * How a title looks. Every length is in pixels of a 1080-line frame, so a
 * title keeps its composition when the project changes resolution: on a 4K
 * project the renderer doubles them. Colours are sRGB `#rrggbb`.
 */
export interface TitleStyle {
  fontFamily: string;
  /** 100 (thin) to 900 (black). */
  fontWeight: number;
  fontSize: number;
  color: string;
  align: TitleAlign;
  /** Distance from one baseline to the next, as a multiple of the size. */
  lineHeight: number;
  /** Extra space between letters, in percent of the size. */
  letterSpacing: number;
  /**
   * Size of every line after the first, as a share of the first: a lower
   * third's role under the name. 1 keeps them all the same.
   */
  secondaryScale: number;
  /** Longest a line may be before it wraps, as a share of the title-safe width. */
  maxWidth: number;
  anchor: TitleAnchor;
  stroke: { enabled: boolean; color: string; width: number };
  shadow: { enabled: boolean; color: string; opacity: number; distance: number; angle: number; blur: number };
  box: { enabled: boolean; color: string; opacity: number; padding: number; radius: number };
  /*
   * The rest came with the title library. Each is optional, and absent on
   * every title made before it, which therefore draws exactly as it did.
   */
  /** Every line after the first in this colour, `#rrggbb`: a lower third's role in an accent colour. */
  secondaryColor?: string;
  /** The first line's letters shade from `color` at their top to this at their foot. */
  gradientColor?: string;
  /** Drawn in capitals, whatever was typed: the text itself keeps its case. */
  uppercase?: boolean;
  /**
   * Shrunk - never grown - until no word has to be broken across lines and
   * the whole title fits the title-safe area, so any text a user types into
   * a template stays legible and inside the frame.
   */
  fit?: boolean;
  /** A shape drawn with the text: an accent bar, a rule, a frame, an icon. */
  shape?: TitleShape;
}

/**
 * The shapes a title can carry, all drawn from paths (text/shapes.ts): no
 * picture files, so they scale to any frame and recolour with one value.
 *
 * Lines and frames: `bar` (beside the text), `underline`, `rules` (above
 * and below), `brackets` (corners), `frame` (all round), `band` (a stripe
 * across the title-safe width behind the text), `tail` (a speech bubble's
 * point under the background). Marks before the text: `arrow`, `dot`, and
 * the icons `play`, `bell`, `heart`, `pin` and `star`.
 */
export type TitleShapeKind =
  | 'bar'
  | 'underline'
  | 'rules'
  | 'brackets'
  | 'frame'
  | 'band'
  | 'tail'
  | 'arrow'
  | 'dot'
  | 'play'
  | 'bell'
  | 'heart'
  | 'pin'
  | 'star';

export interface TitleShape {
  kind: TitleShapeKind;
  color: string;
  /** Thickness of a line or frame, in pixels of a 1080-line frame; marks and icons size with the text. */
  size: number;
}

/**
 * How a title comes on. The first nine move the whole title; `blur`,
 * `typewriter`, `letters`, `words`, `bounce`, `tracking` and `lines` redraw
 * its letters for each frame of the entrance (text/textMotion.ts).
 */
export type TitleEntrance =
  | 'none'
  | 'fade'
  | 'rise'
  | 'pop'
  | 'wipe'
  | 'fall'
  | 'fromLeft'
  | 'fromRight'
  | 'zoom'
  | 'blur'
  | 'typewriter'
  | 'letters'
  | 'words'
  | 'bounce'
  | 'tracking'
  | 'lines';
/** How it goes off: shorter than coming on, and never with a bounce. */
export type TitleExit =
  | 'none'
  | 'fade'
  | 'drop'
  | 'vanish'
  | 'lift'
  | 'toLeft'
  | 'toRight'
  | 'zoom'
  | 'blur'
  | 'typewriter'
  | 'letters'
  | 'words'
  | 'tracking'
  | 'lines';

/**
 * A title's own animation, worked out per frame by the compositor (see
 * renderer/text/animation.ts). It rides on top of the clip's keyframes -
 * opacity and scale multiply, movement adds - and is counted from the clip's
 * ends, so trimming the clip keeps the exit at the end.
 */
export interface TitleAnimation {
  in: TitleEntrance;
  inSeconds: number;
  out: TitleExit;
  outSeconds: number;
  /**
   * End credits: the text rolls up through the frame at one speed over the
   * whole clip, from just below it to just above it. The entrance and exit
   * are not used while it rolls.
   */
  roll: boolean;
}

/**
 * What a title scales and turns about. `text`: the centre of its text (and
 * box). `frame`: the centre of the frame, which is how titles made before
 * this choice existed were drawn; a saved title keeps it only where moving
 * to the text's centre would change the picture (see normalizeProject).
 */
export type TitleOrigin = 'text' | 'frame';

/**
 * What makes a clip a title: generated text instead of a file. A title clip
 * has no media asset; its `sourceUri` only names it (see isTitleUri).
 */
export interface TitleContent {
  preset: TitlePreset;
  text: string;
  style: TitleStyle;
  /** Absent on titles made before animations: none. */
  animation?: TitleAnimation;
  /** Absent on titles made before it existed: see TitleOrigin. */
  origin?: TitleOrigin;
  /**
   * The library template it was made from (text/templates.ts), whose look a
   * reset goes back to. Absent on titles from before the library; one this
   * build does not know - from a newer one - is kept and treated as `preset`.
   */
  template?: string;
}

/* -------------------------------------------------------------------------- */
/* Captions                                                                   */
/* -------------------------------------------------------------------------- */

/** The languages captions are made in: the two the interface speaks. */
export type CaptionLanguage = 'es' | 'en';

/**
 * How captions are cut: `classic`, up to two lines of 42 characters (the
 * Netflix Spanish guide's numbers); `social`, one short line, as captions on
 * phone video are.
 */
export type CaptionPreset = 'classic' | 'social';

/**
 * How the captions of a track look. Lengths are pixels of a 1080-line frame,
 * as a title's are; colours are sRGB `#rrggbb`.
 */
export interface CaptionLook {
  fontFamily: string;
  /** 100 to 900. */
  fontWeight: number;
  /**
   * Letter size, or null for the size at which a full line of the preset
   * just fits the title-safe width - which is what a new track has.
   */
  fontSize: number | null;
  color: string;
  outline: { enabled: boolean; color: string; width: number };
  /** A band behind the text, for pictures an outline is not enough on. */
  box: { enabled: boolean; color: string; opacity: number };
  /** Against the bottom or the top of the title-safe area. */
  position: 'bottom' | 'top';
}

/**
 * How the captions of a track move, word by word, as the words are said:
 *
 * - `highlight`: every word is there; the one being said takes the colour;
 * - `box`: every word is there; a box in the colour sits behind the one
 *   being said and moves from word to word;
 * - `karaoke`: every word is there; the colour fills them in as they are
 *   said, the one being said from its left edge to its right;
 * - `appear`: each word comes on as it is said, and stays;
 * - `words`: a few words at a time, large - the look of phone video.
 */
export type CaptionAnimationKind = 'highlight' | 'box' | 'karaoke' | 'appear' | 'words';

export interface CaptionAnimation {
  kind: CaptionAnimationKind;
  /** The colour of the word being said: its letters, its fill, or the box behind it. sRGB `#rrggbb`. */
  color: string;
  /**
   * The word being said springs to its size, with the bounce the interface
   * uses (motion tokens, `standardBounce`); for `box`, the box springs across.
   */
  bounce: boolean;
  /** `words` only: how many are on screen at a time, 1 to 3. */
  perPage: number;
}

/** A subtitle stream put inside an export: a temporary .srt, its language (ISO 639-2) and, with several, a name. */
export interface SubtitleStream {
  path: string;
  language: 'spa' | 'eng';
  title?: string;
}

/** What a captions track says about all of its captions. */
export interface CaptionTrackSettings {
  preset: CaptionPreset;
  language: CaptionLanguage;
  /** Absent: the preset's own look. */
  look?: CaptionLook;
  /** Absent: the captions stand still, as subtitles do. */
  animation?: CaptionAnimation;
}

/**
 * What a caption is tied to: the piece of a clip's footage it was heard in.
 * Times are seconds of that footage, so the tie survives the clip being
 * moved, trimmed, cut, sped up, or the project changing frame rate. See
 * renderer/captions/follow.ts.
 */
export interface CaptionLink {
  /** The clip it follows; another clip of the same footage takes over if this one stops showing it. */
  clipId: string;
  /** The footage, by its URI, for finding that other clip. */
  sourceUri: string;
  /** The stretch of footage the caption covers when all of it is in the edit. */
  from: number;
  to: number;
  /** The moment of footage the caption's own content starts counting from (its words' zero). */
  origin: number;
  /**
   * Seconds of timeline the caption is up before `from` and after `to`: a
   * caption stays up a little after its last word. Kept only while that end
   * of its words is in the edit.
   */
  lead?: number;
  hold?: number;
}

/**
 * One recognised word. Times are seconds of the caption's content, counted
 * like a file's: the word shows at timeline frame
 * `startFrame + (start * fps - sourceOffsetFrames) / speed`. So a caption
 * keeps its words when it is moved, trimmed or cut, as a clip keeps its
 * footage.
 */
export interface CaptionWord {
  text: string;
  start: number;
  end: number;
}

/**
 * What makes a clip a caption: its text, lines separated by `\n`. `words`
 * are there when the caption was transcribed, and let a cut fall between
 * words; an imported or retyped caption may have none.
 */
export interface CaptionContent {
  text: string;
  words?: CaptionWord[];
  /**
   * The line breaks are the author's (typed with Enter, or read from a
   * file) and are left alone. Absent: lines are laid out again by the rules
   * whenever the text changes.
   */
  manualBreaks?: boolean;
  /** The footage this caption follows; absent on one that stays where it is put. */
  link?: CaptionLink;
  /**
   * This caption's own look over its track's, to make one line stand out:
   * absent on a caption that looks like the rest of its track.
   */
  style?: CaptionStyleOverride;
}

/** What one caption changes about its track's look; anything left out is the track's. */
export interface CaptionStyleOverride {
  /** Letter colour, `#rrggbb`. */
  color?: string;
  /** Heavier letters than the track's. */
  bold?: boolean;
  /** A factor on the track's letter size, 0.5 to 2. */
  scale?: number;
  /** A band behind it in this colour, `#rrggbb`. */
  band?: string;
}

/**
 * How a clip mixes with the picture under it.
 *
 * The separable set from W3C Compositing and Blending Level 1, which is
 * what Photoshop, Premiere and Resolve offer under these names. In the
 * order the inspector lists them: normal, then the ones that darken, the
 * ones that lighten, the contrast pair, and the two that compare.
 */
export const BLEND_MODES = [
  'normal',
  'multiply',
  'darken',
  'color-burn',
  'screen',
  'lighten',
  'color-dodge',
  'overlay',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
] as const;

export type BlendMode = (typeof BLEND_MODES)[number];

/**
 * A screen move as chosen: which one, how strong, and where it zooms to.
 * `amount` multiplies the preset's own zoom and drift (1 as it comes);
 * `focus` is the point of the frame a zoom closes in on, 0..1 from the
 * top left - the centre unless a zone was picked in the viewer.
 */
export interface ClipMotionChoice {
  preset: string;
  amount: number;
  focus: Vector2D;
}

/** An In or Out animation as chosen: which one, and how long it plays. */
export interface ClipAnimationChoice {
  id: string;
  seconds: number;
}

export interface ClipMotionFx {
  motion?: ClipMotionChoice;
  in?: ClipAnimationChoice;
  out?: ClipAnimationChoice;
  /** A loop plays over the whole clip; it has no length of its own. */
  loop?: { id: string };
  /**
   * The clip's transform before any of the above: what each change is made
   * again from, and what the clip goes back to when all of it is taken off.
   */
  base?: ClipTransform;
}

export type SpeedRampPreset =
  | 'montage'
  | 'hero'
  | 'bullet'
  | 'jump'
  | 'flashIn'
  | 'flashOut'
  | 'dropIn'
  | 'impact'
  | 'whip'
  | 'breathe'
  | 'stutter'
  | 'runUp';

export interface ClipTracking {
  fromFrame: number;
  before: Keyframe<Vector2D>[];
  /** Its size keyframes before, when the follow took size too. */
  beforeScale?: Keyframe<Vector2D>[];
  /** Its rotation keyframes before, when the follow took the turn too. */
  beforeRotation?: Keyframe<number>[];
}

/** One camera of a multicam clip. */
export interface MulticamAngle {
  name: string;
  sourceUri: string;
  /** How many frames further into its file than the first angle's the same moment is. */
  syncFrames: number;
  hasAlphaChannel?: boolean;
}

export interface Clip {
  id: string;
  trackId: string;
  name: string;
  sourceUri: string;
  startFrame: number; // In Timeline space
  durationFrames: number; // In Timeline space
  sourceOffsetFrames: number; // In Source Media space
  hasAlphaChannel: boolean; // Support for transparent PNG/WebM sprites
  /**
   * How it mixes with what is under it. Absent means 'normal', which is
   * what every clip made before blend modes existed meant.
   */
  blendMode?: BlendMode;
  transform: ClipTransform;
  mask: MaskConfig;
  colorGrading: ColorGradingConfig;
  chromaKey: ChromaKeyConfig;
  backgroundRemoval: BackgroundRemovalConfig;
  pixelArt: PixelArtConfig;
  /**
   * The effect stack, top first. Absent (or empty) on a clip with none,
   * which is every clip made before effects existed.
   */
  effects?: ClipEffect[];
  /**
   * The screen move and the animations put on from the Effects panel, as they
   * were chosen - what the inspector's Effects tab lists and edits. The
   * keyframes they wrote are in `transform`; this is how to write them again
   * when a setting changes. Absent on a clip with none.
   */
  fx?: ClipMotionFx;
  /**
   * Following a thing in the video under it (edit/track.ts): from which
   * frame, and the position keyframes the clip had before, to go back to
   * when the following is taken off. The followed path itself is in the
   * position keyframes (in fx.base when there is a move or animation).
   */
  tracking?: ClipTracking;
  /** Linear gain for audio-bearing clips, 0.0 to 2.0. */
  volume: number;
  /**
   * The gain over time, when it was animated: timeline frames, like every
   * other keyframe track here, so it moves with the clip. Absent or empty
   * means the gain is just `volume`, which is how every project saved before
   * this reads. When the curve IS there it is the gain, and `volume` steps
   * aside: these are one parameter, as in any mixer, not two multiplied. The
   * fader stays useful because moving it shifts the whole curve.
   */
  volumeKeyframes?: Keyframe<number>[];
  /** Stereo position, -1 hard left to +1 hard right. */
  pan: number;
  /** The stereo position over time; absent means it is just `pan`. */
  panKeyframes?: Keyframe<number>[];
  /** Per-clip corrective EQ, applied before the track strip. */
  eq: EqSettings;
  /**
   * What the clip's sound is put through, in order, after the EQ and before
   * the pan: a high voice, a robot, a telephone, distortion, an echo, a room
   * (renderer/audio/clipFx.ts). Absent means none, which is what every clip
   * saved before these existed means.
   */
  audioFx?: ClipAudioFx[];
  /**
   * Playback speed, 1 being the footage's own. Absent on clips saved before
   * retiming existed, which means the same thing.
   */
  speed?: number;
  /**
   * A speed ramp (timing/clipSpeed.ts): the clip speeds up and slows down
   * along this curve, its footage and length as `speed` makes them - only
   * which frame shows when changes. Silent while ramped, as its sound cannot
   * follow. Absent: one speed all through.
   */
  speedRamp?: SpeedRampPreset;
  /**
   * A speed curve of the clip’s own, which takes the place of `speedRamp`:
   * relative speeds along the clip, joined by straight lines, as the
   * ready-made ramps are (timing/clipSpeed). Two points at least.
   *
   * The two cannot both apply, and this one wins: a curve dragged by hand is
   * a deliberate act and a preset is a starting point.
   */
  speedCurve?: number[];
  /**
   * An adjustment layer: no picture of its own - its colour grade and its
   * effects are put on everything drawn under it while it lasts, its
   * opacity how much (engine/Compositor). Its sourceUri is ADJUSTMENT_URI.
   */
  adjustment?: boolean;
  /**
   * A compound clip (edit/compound.ts): it plays a render of these clips and
   * keeps them, to break apart again - back where they were, moved with it.
   */
  compound?: { clips: Clip[]; spanStart: number };
  /**
   * A multicam clip (edit/multicam.ts): the cameras it can show, lined up,
   * and the one this piece shows - its sourceUri is that camera's file.
   */
  multicam?: { angles: MulticamAngle[]; angle: number };
  /** Play the footage backwards. The picture only; see audioFollowsSpeed. */
  reversed?: boolean;
  /**
   * Keep the voice at its own pitch when the clip is retimed - Premiere's
   * "Maintain Audio Pitch". Off, as it has always been, a clip at half
   * speed speaks an octave down, because the sound is played at half the
   * rate. On, the pitch is put back by exactly what the rate took
   * (renderer/audio/clipFx.ts), so a slowed shot still sounds like the
   * person who was filmed.
   *
   * Absent means off, which is what every clip saved before this means.
   */
  keepPitch?: boolean;
  /**
   * Frames of fade at each end, taking the picture and the sound together.
   *
   * Absent means none, which is what every clip made before fades existed
   * meant. See renderer/timing/clipFades.
   */
  fadeInFrames?: number;
  fadeOutFrames?: number;
  /**
   * Derived for the sound only, never saved: an equal-power crossfade at
   * this end, in frames, where a transition's crossfade takes the place of
   * the fade (see timing/transitions withAudioCrossfades).
   */
  crossfadeInFrames?: number;
  crossfadeOutFrames?: number;
  /**
   * Clips sharing this id are linked: selecting one selects them all, so
   * they move, trim and are deleted as one. Absent on a clip that stands
   * alone, which is nearly all of them.
   */
  linkGroup?: string;
  /**
   * On a picture clip whose sound was separated onto a clip of its own
   * (Detach audio): its own sound is not played, scrubbed or exported - the
   * separated clip plays it instead, so it is heard exactly once. Absent on
   * every clip that still carries its sound, which is every clip made before
   * the feature. See components/Timeline/detachAudio.ts.
   */
  audioDetached?: boolean;
  /**
   * On that separated sound: a clip of a video file that is only its sound,
   * and so belongs on an audio track. Absent on every other clip.
   */
  audioOnly?: boolean;
  /**
   * Present on a title: the text and how it looks. Absent on every clip that
   * comes from a file, which is every clip made before titles existed.
   */
  title?: TitleContent;
  /** Present on a caption, which lives on a captions track. */
  caption?: CaptionContent;
  /**
   * Present on a clip of spoken text: what it was asked to say, and how.
   *
   * The voice itself is a WAV like any other, so the clip would otherwise
   * be a sound with no memory of where it came from - and a voice you do
   * not like could only be deleted and done again from the panel, with the
   * script retyped. With this the inspector can offer the words back.
   */
  speech?: ClipSpeech;
  /**
   * Present on a clip the app DREW - a background or a frame. Without it the
   * clip is a PNG like any other and the only way to change its colour is to
   * delete it and add another; with it the inspector can draw it again.
   */
  drawn?: ClipDrawn;
  /**
   * A drawn animation, when this clip is one: its layers and their
   * drawings. Like a title, a clip with this has no file - its picture is
   * drawn from this data for each frame (renderer/animation).
   */
  anim?: DrawnAnimation;
}

/** A background or a frame this app drew, and how. */
/**
 * A drawn 2D animation.
 *
 * Kept as STROKES rather than pixels, on purpose. It keeps a project small
 * (a stroke is a few hundred numbers, a 1080p drawing is megabytes), it lets
 * a drawing be redrawn at any size, and it is the only shape from which
 * in-betweens and a Lottie export are possible later. Pixels would close
 * those doors for good: see docs/animacion-2d.md.
 */
export interface DrawnAnimation {
  /** The layers, BOTTOM first, as they are drawn. */
  layers: AnimationLayer[];
  /**
   * How many timeline frames each drawing is held for: 1 is "on ones", 2 is
   * "on twos", which is what most hand-drawn animation is shot at.
   */
  step: number;
  /** Seeing the neighbouring drawings through the current one, while editing. */
  onion?: OnionSkin;
}

export interface AnimationLayer {
  id: string;
  name: string;
  visible: boolean;
  /** 0..1, over the clip’s own opacity. */
  opacity: number;
  /**
   * The layer moved about as a whole, over time: cut-out animation. Absent
   * on a layer that only holds drawings, which is most of them.
   *
   * It uses the SAME keyframes as everything else in this app - the same nine
   * easings, the same curve editor - so a drawn arm swings with the easing a
   * title comes on with. Nothing new had to be invented for it.
   */
  motion?: LayerMotion;
  /**
   * The layer this one hangs from, by id: a hand follows its arm. The parent's
   * motion is applied first, then this one, as a joint works. A layer whose
   * parent is missing, is itself, or would make a loop simply has none.
   */
  parentId?: string;
  /** The drawings, by the exposure each one starts at; ascending, no two the same. */
  cels: AnimationCel[];
}

/** One drawing, and the exposure it starts at. It is held until the next one. */
export interface AnimationCel {
  id: string;
  /** Which exposure (not timeline frame) it starts at; 0 is the first. */
  at: number;
  /** Drawn in order, so a later stroke covers an earlier one. */
  strokes: Stroke[];
}

/**
 * A drawing layer moved as a whole: position, scale and rotation over time.
 *
 * Position is in fractions of the frame, like a stroke, so it holds at any
 * project size. Rotation is in degrees, as the inspector shows it. The pivot
 * is the point it scales and turns about, in the same fractions - a shoulder,
 * for an arm.
 */
export interface LayerMotion {
  position?: Keyframe<Vector2D>[];
  scale?: Keyframe<Vector2D>[];
  rotation?: Keyframe<number>[];
  /** The point it turns about, 0..1 of the frame. The middle when absent. */
  pivot?: Vector2D;
}

export type BrushKind = 'pencil' | 'marker' | 'eraser';

/** One stroke of the brush. */
export interface Stroke {
  id: string;
  brush: BrushKind;
  /** #rrggbb. An eraser ignores it.*/
  color: string;
  /** Width as a fraction of the frame’s SHORTER side, so it holds at any project size. */
  size: number;
  /** 0..1. */
  opacity: number;
  /**
   * x, y, pressure - flat, three numbers per point, because a drawing holds
   * thousands of them and a project file is JSON. x and y are 0..1 of the
   * frame, so a drawing survives a change of project size; pressure is 0..1,
   * and 0.5 from a device that does not report it.
   */
  points: number[];
}

/**
 * Onion skin: the drawings before and after shown faintly under the current
 * one. `by` is the distinction Blender’s Grease Pencil makes and most others
 * muddle: counting DRAWINGS steps from one to the next however long each is
 * held, counting FRAMES looks a fixed distance in time.
 */
export interface OnionSkin {
  enabled: boolean;
  /** How many to show behind, 0..8. */
  before: number;
  after: number;
  /** The nearest one’s opacity, 0..1; the ones beyond fade from it. */
  opacity: number;
  by: 'drawings' | 'frames';
}
export interface ClipDrawn {
  kind: 'background' | 'frame';
  /** Its id in renderer/backgrounds/catalog or renderer/frames/catalog. */
  id: string;
  /** A colour laid over it, and how strongly; absent for the colours it was drawn in. */
  tint?: { color: string; strength: number };
}

/** What a spoken clip was asked to say, kept so it can be said again. */
export interface ClipSpeech {
  text: string;
  /** The voice it was said in (main/tts/catalog.ts). */
  voice: string;
  language: 'es' | 'en';
  speed: number;
  /** Semitones, -6..6. */
  pitch: number;
  enhance: boolean;
  /** The character the voice was given (main/tts/finish.ts). */
  effect: string;
}

export interface Track {
  id: string;
  name: string;
  type: TrackType;
  muted: boolean;
  locked: boolean;
  visible: boolean;
  order: number;
  /** Linear gain of the track strip, 0.0 to 2.0. */
  volume: number;
  /** Stereo position of the track strip, -1 to +1. */
  pan: number;
  /**
   * Solo. When any track is soloed, every non-soloed track is silent - which
   * is a different thing from being muted, and has to stay separate so
   * un-soloing restores the mute states the user actually set.
   */
  solo: boolean;
  /** Sub-bus this track feeds, which is what the ducking sidechain keys off. */
  bus: AudioBus;
  /** On a captions track: how its captions are cut and in what language. */
  captions?: CaptionTrackSettings;
}

/* -------------------------------------------------------------------------- */
/* Transitions                                                                */
/* -------------------------------------------------------------------------- */

/**
 * A cross dissolve; a dip through a colour (black, white, any); a wipe (an
 * edge crossing the picture); a slide (the incoming picture moving in over
 * the outgoing one); or a push (the incoming picture pushing the outgoing
 * one out). Or a shader transition: one of the library's GL Transitions,
 * named by `shader` (renderer/fx/transitions/catalog.ts).
 */
export type TransitionKind = 'crossDissolve' | 'dip' | 'wipe' | 'slide' | 'push' | 'shader';

/** A shader transition's setting: a number, a switch, or a vector or colour (0..1 each). */
export type TransitionParamValue = number | boolean | number[];

/** Which way a wipe's edge, a slide or a push travels across the frame. */
export type TransitionDirection = 'left' | 'right' | 'up' | 'down';

/**
 * Where a transition sits on its cut: across it (half each side), all after
 * it (starts at the cut: the outgoing clip runs on), or all before it (ends
 * at the cut: the incoming clip starts early). Premiere's Center at Cut,
 * Start at Cut and End at Cut.
 */
export type TransitionAlignment = 'center' | 'start' | 'end';

/**
 * A transition, on the cut between two clips that touch on one track.
 *
 * The clips themselves never overlap: the outgoing clip is drawn past its
 * end and the incoming one before its start, from the footage beyond them
 * (their handles) - or holding their last and first frames where there is
 * none, if the editor chose that. See renderer/timing/transitions.ts.
 */
export interface Transition {
  id: string;
  /** The clip that ends at the cut. */
  fromClipId: string;
  /** The clip that starts at it. */
  toClipId: string;
  kind: TransitionKind;
  durationFrames: number;
  alignment: TransitionAlignment;
  /** A dip's colour, sRGB `#rrggbb`. */
  color: string;
  /** Which way a wipe, slide or push travels. */
  direction: TransitionDirection;
  /** A wipe's edge: 0 hard, 1 as soft as a fifth of the frame. */
  softness: number;
  /**
   * The sound crossfades with the picture, as Final Cut does: the two clips'
   * own sound, and their linked sound clips that meet at the same cut, at
   * equal power. On unless switched off in the inspector.
   */
  audioCrossfade: boolean;
  /** With kind 'shader': which one. Absent on every other kind. */
  shader?: string;
  /**
   * With kind 'shader': the settings changed from its defaults, by uniform
   * name. Absent when none are, which is every one nobody has touched.
   */
  params?: Record<string, TransitionParamValue>;
}

/**
 * Frame rates offered in the project settings UI.
 *
 * 100 and 120 are here because the editor can now play them: above 60 fps the
 * preview decodes the picture ahead of the playhead with WebCodecs instead of
 * leaving it to the video element, which drops frames at those rates
 * (engine/PlaybackDecoder). A camera's high frame rate footage is 100 or 120,
 * and before this a project could only be set to one of those rates by typing
 * the number in by hand.
 */
export const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 100, 120] as const;

export interface ProjectState {
  /**
   * Timeline frame rate.
   *
   * Widened from the original `24 | 30 | 60` on purpose: 25 and 50 fps (PAL)
   * and the 23.976/29.97 pulldown rates are ordinary source material, and
   * forcing them onto one of three values resamples the footage silently -
   * which reads to the eye as the export having "lost" frames.
   */
  fps: number;
  width: number;
  height: number;
  durationFrames: number;
  currentFrame: number;
  tracks: Track[];
  clips: Record<string, Clip>;
  hasAlphaBackground: boolean; // Transparent Canvas for Godot Sprite Exports
  /**
   * The frame and the rate were chosen for this project - on the start
   * screen, in Project settings, from the viewer's shape menu - rather than
   * left at the defaults. A project whose frame was not chosen takes it from
   * the first clip imported (addAssets); one whose frame was keeps it: a
   * vertical project made for TikTok must not turn landscape because its
   * first clip was shot that way. Absent in projects saved before this, and
   * in a blank project, which means not chosen.
   */
  frameChosen?: boolean;
  /** Named points on the timeline. Sorted by frame. */
  markers: Marker[];
  /** Master bus and auto-ducking, i.e. everything the mixer owns. */
  audio: ProjectAudioState;
  /**
   * Transitions, by id, each on a cut between two touching clips. Absent in
   * projects saved before transitions existed, which means none.
   */
  transitions?: Record<string, Transition>;
  /**
   * Captions whose footage is not in the edit right now - its clip was
   * deleted, or trimmed past them. They are kept, out of sight and out of
   * every render, and come back when the footage does. See
   * renderer/captions/follow.ts.
   */
  parkedCaptions?: Record<string, Clip>;
  /**
   * Names and terms this project says, spelled as they should be written:
   * given to the speech-to-text engine as a hint, and looked for in what it
   * wrote. See renderer/captions/glossary.ts.
   */
  glossary?: string[];
}

/* -------------------------------------------------------------------------- */
/* Media library                                                              */
/* -------------------------------------------------------------------------- */

export type MediaKind = 'video' | 'audio' | 'image';

/**
 * A folder in the media library - a "bin", as DaVinci Resolve calls it.
 *
 * Bins organise what is already in the project; nothing on disk moves. The
 * top level ("Master") is not a bin: it is where anything without one sits.
 */
export interface MediaBin {
  id: string;
  name: string;
  /** The containing bin, or null for the top level. */
  parentId: string | null;
}

export interface MediaAsset {
  id: string;
  name: string;
  /**
   * Blob URL used by the renderer. Object URLs do not survive a reload, so this
   * is rebuilt from `sourcePath` when a project is reopened.
   */
  uri: string;
  /**
   * Absolute path on disk, when the file came in through a native dialog. This
   * is what makes a saved project reopenable; files dropped into a browser have
   * no path and are marked `missing` on reload.
   */
  sourcePath?: string;
  /**
   * The file would not open in the editor's decoder, so `uri` plays a copy
   * of it made by ffmpeg (main/media/playable.ts): repacked as it was, or
   * made H.264. `sourcePath` is still the original; reopening the project
   * finds the copy again by it.
   */
  playable?: 'remux' | 'transcode';
  /** Its sound played and exported with the noise taken out (main/media/denoise.ts): `audioUri` is the cleaned sound. */
  denoise?: 'light' | 'medium' | 'strong';
  /** Its sound enhanced as a voice too (main/media/denoise.ts ENHANCE_CHAIN): `audioUri` is that sound. */
  voiceEnhance?: boolean;
  /** Its picture shown and exported stabilized (main/media/stabilize.ts): its URL points at the stabilized file. */
  stabilize?: 'light' | 'medium' | 'strong';
  kind: MediaKind;
  /**
   * Length in frames at the rate the project had when this was imported.
   * Kept for older projects; use `assetLengthFrames`, which prefers
   * `durationSeconds` and so stays right after a frame rate change.
   */
  durationFrames: number;
  /** The file's own length in seconds, as measured on import. */
  durationSeconds?: number;
  width: number;
  height: number;
  hasAlphaChannel: boolean;
  /** Frame rate of the source material, when it could be determined. */
  sourceFps?: number;
  /** Data URL of a poster frame, when one has been decoded. */
  thumbnailUri?: string;
  /**
   * A small stand-in used by the preview only, when proxies are on.
   *
   * The export reads the original file, always: a proxy is a way to edit
   * heavy footage, never a thing to deliver.
   */
  proxyUri?: string;
  /**
   * The audio track alone, extracted by ffmpeg, for decoding. Decoding needs
   * the whole encoded file in memory, and for a long video the whole file is
   * gigabytes of pictures; this is megabytes. Session-only, like `uri`.
   */
  audioUri?: string;
  /**
   * Whether the file has an audio track, as the probe found at import. True
   * for a video with sound, false for a silent one (a screen recording, a
   * drone shot); absent when it was never probed. Detach audio is offered
   * unless this is explicitly false, and the sound is pulled out on demand.
   */
  hasAudio?: boolean;
  /** Set when a reopened project could not restore this asset from disk. */
  missing?: boolean;
  /** The library bin this asset is filed in; absent means the top level. */
  binId?: string;
}

/* -------------------------------------------------------------------------- */
/* Export                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Containers that carry a real alpha channel are the ones a game engine can
 * consume directly; `mp4` is listed for delivery renders and flattens alpha.
 */
export type ExportFormat = 'png-sequence' | 'prores4444' | 'webm-vp9' | 'mp4-h264' | 'mp4-h265';

/**
 * Which encoder a render uses.
 *
 * `none` is the CPU (libx264 / libx265). `auto` is resolved at export time by
 * `resolveEncoderPlan`, never sent to ffmpeg as is.
 */
export type HardwareEncoder = 'auto' | 'none' | 'nvenc' | 'qsv' | 'videotoolbox' | 'amf';

/** A hardware encoder ffmpeg can drive, as opposed to the two pseudo-choices. */
export type GpuEncoder = Exclude<HardwareEncoder, 'auto' | 'none'>;

/* -------------------------------------------------------------------------- */
/* Graphics hardware                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Which GPU Chromium composites on.
 *
 * Applied as a command-line switch before the app is ready, so a change only
 * takes effect after a restart. `auto` leaves the choice to the OS.
 */
export type GpuPreference = 'auto' | 'high-performance' | 'low-power';

export type GpuVendor = 'nvidia' | 'intel' | 'amd' | 'apple' | 'other';

export interface GpuDevice {
  vendorId: number;
  deviceId: number;
  vendor: GpuVendor;
  /** Marketing name, e.g. "NVIDIA GeForce RTX 4060 Laptop GPU". */
  name: string;
  /** How the OS classifies it: its high-performance or its power-saving GPU. */
  kind: 'dedicated' | 'integrated' | 'unknown';
  /** True for the GPU the compositor is running on right now. */
  active: boolean;
}

/** A hardware encoder that was actually exercised and produced frames. */
export interface EncoderOption {
  encoder: GpuEncoder;
  /** The GPU that runs it, when one could be matched. */
  gpu: GpuDevice | null;
}

export interface GpuReport {
  devices: GpuDevice[];
  /** The preference saved for the next launch. */
  preference: GpuPreference;
  /** The preference this session was actually started with. */
  appliedPreference: GpuPreference;
  encoders: EncoderOption[];
}

/**
 * How frames reach ffmpeg's stdin.
 *
 * `rawvideo` sends uncompressed RGBA - the only option that preserves alpha,
 * but ~33 MB per second of 4K footage across the process boundary. The
 * `annexb-*` modes let a WebCodecs `VideoEncoder` compress on the GPU first, so
 * ffmpeg only has to mux (`-c:v copy`). Those cannot carry alpha.
 */
export type ExportPipeMode = 'rawvideo' | 'annexb-h264' | 'annexb-hevc';

/** The YUV matrix and range an encoder used, as measured. */
export interface StreamColour {
  matrix: 'bt709' | 'bt601';
  fullRange: boolean;
}

export interface ExportSettings {
  format: ExportFormat;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  startFrame: number;
  endFrame: number;
  /** "Export Alpha Channel" toggle. Ignored by formats that cannot carry it. */
  exportAlpha: boolean;
  /**
   * Godot imports straight (non-premultiplied) alpha. Leaving this off is what
   * prevents dark fringing around exported sprites.
   */
  premultiplyAlpha: boolean;
  /** Nearest-neighbour scaling for pixel-art sprite sheets. */
  pixelArtScaling: boolean;
  bitrateKbps: number;
  hardwareEncoder: HardwareEncoder;
  /**
   * Chosen automatically from the format and the browser's codec support;
   * `rawvideo` is always the safe fallback.
   */
  pipeMode: ExportPipeMode;
  /**
   * How the WebCodecs encoder converted RGB to YUV, measured before the
   * render (measureStreamColour), so the muxer can tag the stream to match.
   * Absent on the raw pipe, where ffmpeg converts with BT.709 itself.
   */
  streamColour?: StreamColour;
  /**
   * El GIF que de verdad se quiere, cuando este render sólo es el paso
   * intermedio para hacerlo.
   *
   * En el escritorio no hace falta: se renderiza un MP4 y después ffmpeg lo
   * convierte, mirándolo entero. Donde no hay ffmpeg -Android- el GIF se
   * escribe según salen los fotogramas, y eso hay que saberlo desde el
   * principio: cuáles se quedan (`fps`) y de qué ancho (`width`).
   *
   * `source` es de qué tamaño vienen esos fotogramas, y no es `width` x
   * `height` de aquí: el pintor dibuja siempre a la medida del proyecto
   * (FrameRenderer.renderExact usa su propio `frame`, que el visor pone), y en
   * el escritorio es ffmpeg quien escala después. Dando por hecho el otro
   * tamaño, cada fila se lee donde no es y el GIF sale a rayas.
   */
  gifTarget?: { fps: number; width: number; source: { width: number; height: number } };
  /**
   * Temporary WAV holding the rendered audio mix, muxed as a second input.
   * Absent for a silent timeline or a format that carries no audio.
   */
  audioPath?: string;
  audioBitrateKbps?: number;
  /**
   * Set when `audioPath` is a streamed mix: headerless interleaved float32
   * at this rate and channel count, rather than a WAV. It has no size limit,
   * which a WAV's 4 GB header does - about three hours of stereo float.
   */
  audioRawFormat?: { sampleRate: number; channels: number };
  /**
   * A subtitle file to put inside the video as a track the viewer can switch
   * on and off (MP4 and MOV: mov_text; WebM: WebVTT), with its language as
   * an ISO 639-2 code. A temporary .srt written before the encoder starts.
   */
  subtitles?: SubtitleStream;
  /**
   * Several captions tracks, each its own stream in this order, tagged with
   * its language and named after its track. When present, `subtitles` is not
   * used.
   */
  subtitleStreams?: SubtitleStream[];
  /**
   * Image embedded as the file's cover (MP4 / MOV), the thumbnail players and
   * Explorer show. Added after the encode by a stream-copy pass.
   */
  thumbnailPath?: string;
}

export interface ExportProgress {
  jobId: string;
  frame: number;
  totalFrames: number;
  fps: number;
  done: boolean;
  error?: string;
}

/* -------------------------------------------------------------------------- */
/* Shader-side types                                                          */
/* -------------------------------------------------------------------------- */

/** Resolved (non-animated) values handed to the GPU for a single frame. */
export interface ResolvedTransform {
  position: Vector2D;
  scale: Vector2D;
  rotation: number; // Degrees
  opacity: number;
  anchorPoint: Vector2D;
}

export interface CubeLUT {
  title: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** RGB triplets in x-fastest order, length === size ** 3 * 3. */
  data: Float32Array;
}
