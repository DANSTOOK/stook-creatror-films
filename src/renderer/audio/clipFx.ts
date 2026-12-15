import { Chorus, Context as ToneContext, FeedbackDelay, Freeverb, Phaser, PitchShift, connect as toneConnect } from 'tone';
import type { ClipAudioFx } from '@shared/types';
import type { MessageKey } from '@shared/i18n';

/**
 * What a clip's sound can be put through: a high voice, a robot, a telephone,
 * distortion, an echo, a room.
 *
 * ONE chain, built here, used by both ends of the app - the live mix
 * (AudioEngine) and the export (renderMix). Both are Web Audio graphs, the
 * export's being an `OfflineAudioContext`, so the same nodes serve both and
 * what is exported is what was heard. That is the whole reason these are Web
 * Audio and not ffmpeg filters: an ffmpeg filter is only heard after a render,
 * and an effect you cannot hear while you drag its slider is not an effect, it
 * is a guess.
 *
 * The voices in the Voice tab have their own characters (main/tts/finish.ts),
 * applied by ffmpeg when the voice is made. Those are baked into the file on
 * purpose - a generated voice is a file from then on. These are different:
 * they sit on a clip, they move with it, and they can be taken off again.
 *
 * Tone.js (MIT, github.com/Tonejs/Tone.js) does the four that are real work:
 * the pitch shifter, the chorus, the feedback delay and the Freeverb. The
 * rest are native Web Audio nodes, because a band-pass IS a band-pass and
 * wrapping one in a library would add a dependency and no quality. Tone's
 * BitCrusher is deliberately not used: it is an AudioWorklet, and in an
 * offline context with no module loaded it renders silence - measured, not
 * assumed, which is why `bitcrush` below is a wave-shaper of this app's own.
 */

export type AudioFxType = 'pitch' | 'robot' | 'distortion' | 'telephone' | 'megaphone' | 'echo' | 'reverb' | 'chorus' | 'phaser' | 'bitcrush';

export interface AudioFxParamDef {
  name: string;
  label: MessageKey;
  default: number;
  min: number;
  max: number;
  step: number;
  /** How the number is shown: a percentage, semitones, hertz, seconds, plain. */
  format: 'percent' | 'semitones' | 'hz' | 'seconds' | 'plain';
}

export interface AudioFxDef {
  type: AudioFxType;
  label: MessageKey;
  /** One line on what it does, for the chooser. */
  hint: MessageKey;
  params: readonly AudioFxParamDef[];
}

const p = (name: string, label: MessageKey, value: number, min: number, max: number, step: number, format: AudioFxParamDef['format']): AudioFxParamDef => ({
  name,
  label,
  default: value,
  min,
  max,
  step,
  format,
});

/** The mix between the sound as it was and the sound through the effect. */
const mix = (value: number): AudioFxParamDef => p('mix', 'afxp.mix', value, 0, 1, 0.01, 'percent');

/**
 * Every effect, in the order the chooser shows them: the voices first, since
 * those are what the list is for, then the rooms and the colour.
 */
export const AUDIO_FX: readonly AudioFxDef[] = [
  {
    type: 'pitch',
    label: 'afx.pitch',
    hint: 'afx.pitchHint',
    // Up five semitones to start with, which is plainly a different voice and
    // still a voice - a whole octave is a cartoon, and a default should show
    // what the thing does rather than its extreme.
    params: [p('semitones', 'afxp.semitones', 5, -12, 12, 1, 'semitones'), mix(1)],
  },
  {
    type: 'robot',
    label: 'afx.robot',
    hint: 'afx.robotHint',
    params: [p('frequency', 'afxp.frequency', 60, 20, 300, 1, 'hz'), mix(0.85)],
  },
  {
    type: 'distortion',
    label: 'afx.distortion',
    hint: 'afx.distortionHint',
    params: [p('drive', 'afxp.drive', 0.4, 0, 1, 0.01, 'percent'), mix(0.8)],
  },
  {
    type: 'telephone',
    label: 'afx.telephone',
    hint: 'afx.telephoneHint',
    // The band a call actually carries, and the two edges are the setting:
    // there is nothing else to a telephone.
    params: [p('low', 'afxp.low', 300, 100, 900, 10, 'hz'), p('high', 'afxp.high', 3400, 1500, 6000, 50, 'hz')],
  },
  {
    type: 'megaphone',
    label: 'afx.megaphone',
    hint: 'afx.megaphoneHint',
    params: [p('drive', 'afxp.drive', 0.5, 0, 1, 0.01, 'percent'), mix(0.9)],
  },
  {
    type: 'echo',
    label: 'afx.echo',
    hint: 'afx.echoHint',
    params: [p('time', 'afxp.time', 0.25, 0.02, 1, 0.01, 'seconds'), p('feedback', 'afxp.feedback', 0.35, 0, 0.85, 0.01, 'percent'), mix(0.35)],
  },
  {
    type: 'reverb',
    label: 'afx.reverb',
    hint: 'afx.reverbHint',
    params: [p('size', 'afxp.size', 0.7, 0, 1, 0.01, 'percent'), mix(0.35)],
  },
  {
    type: 'chorus',
    label: 'afx.chorus',
    hint: 'afx.chorusHint',
    params: [p('rate', 'afxp.rate', 2, 0.1, 8, 0.1, 'hz'), p('depth', 'afxp.depth', 0.7, 0, 1, 0.01, 'percent'), mix(0.5)],
  },
  {
    type: 'phaser',
    label: 'afx.phaser',
    hint: 'afx.phaserHint',
    params: [p('rate', 'afxp.rate', 0.6, 0.05, 4, 0.05, 'hz'), p('octaves', 'afxp.octaves', 3, 1, 6, 1, 'plain'), mix(0.6)],
  },
  {
    type: 'bitcrush',
    label: 'afx.bitcrush',
    hint: 'afx.bitcrushHint',
    params: [p('bits', 'afxp.bits', 6, 2, 12, 1, 'plain'), mix(0.8)],
  },
];

const BY_TYPE = new Map(AUDIO_FX.map((def) => [def.type, def]));

export const audioFxDef = (type: string): AudioFxDef | undefined => BY_TYPE.get(type as AudioFxType);

export const defaultAudioFxParams = (def: AudioFxDef): Record<string, number> =>
  Object.fromEntries(def.params.map((param) => [param.name, param.default]));

/** A stored effect read back, with every setting present and in range. */
export function sanitiseAudioFx(source: unknown): ClipAudioFx | null {
  if (!source || typeof source !== 'object') return null;
  const raw = source as Partial<ClipAudioFx>;
  const def = audioFxDef(String(raw.type));
  if (!def) return null;
  const params: Record<string, number> = {};
  const stored = (raw.params ?? {}) as Record<string, unknown>;
  for (const param of def.params) {
    const value = Number(stored[param.name]);
    params[param.name] = Number.isFinite(value) ? Math.min(param.max, Math.max(param.min, value)) : param.default;
  }
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `afx-${def.type}`,
    type: def.type,
    enabled: raw.enabled !== false,
    params,
  };
}

/** The effects on a clip that are switched on and known. */
export const activeAudioFx = (fx: readonly ClipAudioFx[] | undefined): ClipAudioFx[] =>
  (fx ?? []).filter((one) => one.enabled !== false && audioFxDef(one.type) !== undefined);

/* Building the chain --------------------------------------------------------- */

/**
 * One Tone context per audio context, kept.
 *
 * Tone wraps a native context to build its nodes against; making a new wrapper
 * for every clip would be a new clock and a new scheduler each time. A
 * WeakMap, so closing a context lets go of its wrapper with it.
 */
const toneContexts = new WeakMap<BaseAudioContext, ToneContext>();
const toneContextFor = (context: BaseAudioContext): ToneContext => {
  let wrapper = toneContexts.get(context);
  if (!wrapper) {
    wrapper = new ToneContext(context as AudioContext);
    toneContexts.set(context, wrapper);
  }
  return wrapper;
};

/**
 * How many semitones to put back when a clip is played at `rate`.
 *
 * Playing at half the rate drops everything an octave; that is twelve
 * semitones per halving, which is what a logarithm of base two counts.
 * Nothing to correct at rate 1, and the shifter is only asked for what it
 * can do: past its range the correction is held, and the panel says the
 * speed is beyond keeping the pitch rather than quietly doing half of it.
 */
export const RETIME_SEMITONE_LIMIT = 12;

export function retimeSemitones(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0 || rate === 1) return 0;
  const wanted = -12 * Math.log2(rate);
  return Math.max(-RETIME_SEMITONE_LIMIT, Math.min(RETIME_SEMITONE_LIMIT, wanted));
}

/**
 * Two crossfaded delay lines sum to about the square root of two at the worst
 * moment for a sound that correlates with itself - a held note, a vowel.
 * Measured on a sine: a peak of 1.41 going in at 1.0. Taken off here so a
 * shifted voice does not clip what was not clipping before; the fader is
 * there for anyone who wants it louder.
 */
const PITCH_HEADROOM = 1 / Math.SQRT2;

export interface BuiltChain {
  input: AudioNode;
  output: AudioNode;
  /** Anything that must be let go when the clip goes. */
  dispose(): void;
}

interface Unit {
  input: AudioNode;
  output: AudioNode;
  dispose?(): void;
}

/** The curve of a wave-shaper that distorts, as Tone's own does. */
function driveCurve(amount: number, samples = 1024): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const k = Math.max(0, Math.min(1, amount)) * 100;
  for (let index = 0; index < samples; index += 1) {
    const x = (index * 2) / samples - 1;
    curve[index] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

/** The curve of a wave-shaper that quantises to `bits`, which is what 8-bit sounds like. */
function crushCurve(bits: number, samples = 2048): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const steps = Math.pow(2, Math.max(1, Math.round(bits))) / 2;
  for (let index = 0; index < samples; index += 1) {
    const x = (index * 2) / samples - 1;
    curve[index] = Math.round(x * steps) / steps;
  }
  return curve;
}

/**
 * Dry and wet around one effect, so every effect has a mix even when the node
 * inside it has no idea what a mix is.
 */
function wetDry(context: BaseAudioContext, effect: Unit, amount: number): Unit {
  const input = context.createGain();
  const output = context.createGain();
  const dry = context.createGain();
  const wet = context.createGain();
  dry.gain.value = 1 - amount;
  wet.gain.value = amount;
  input.connect(dry);
  dry.connect(output);
  input.connect(effect.input);
  effect.output.connect(wet);
  wet.connect(output);
  return { input, output, dispose: effect.dispose };
}

/** One effect as nodes, or null for one this build cannot make. */
function buildOne(context: BaseAudioContext, fx: ClipAudioFx): Unit | null {
  const values = fx.params ?? {};
  const amount = values.mix ?? 1;

  switch (fx.type) {
    case 'pitch': {
      const shift = new PitchShift({ context: toneContextFor(context), pitch: values.semitones ?? 0, windowSize: 0.1 });
      const input = context.createGain();
      const trim = context.createGain();
      trim.gain.value = PITCH_HEADROOM;
      toneConnect(input, shift);
      shift.connect(trim);
      return wetDry(context, { input, output: trim, dispose: () => shift.dispose() }, amount);
    }
    case 'robot': {
      // Ring modulation: the voice multiplied by a low tone. Every syllable
      // keeps its rhythm and loses its pitch, which is the robot of every
      // film since the sixties.
      const input = context.createGain();
      const ring = context.createGain();
      ring.gain.value = 0;
      const carrier = context.createOscillator();
      carrier.frequency.value = values.frequency ?? 60;
      carrier.connect(ring.gain);
      input.connect(ring);
      carrier.start();
      return wetDry(context, { input, output: ring, dispose: () => carrier.stop() }, amount);
    }
    case 'distortion': {
      const shaper = context.createWaveShaper();
      shaper.curve = driveCurve(values.drive ?? 0.4);
      shaper.oversample = '4x';
      return wetDry(context, { input: shaper, output: shaper }, amount);
    }
    case 'telephone': {
      // Two of each, for an edge steep enough to sound like a line rather
      // than like a tone control.
      const low = context.createBiquadFilter();
      low.type = 'highpass';
      low.frequency.value = values.low ?? 300;
      const low2 = context.createBiquadFilter();
      low2.type = 'highpass';
      low2.frequency.value = values.low ?? 300;
      const high = context.createBiquadFilter();
      high.type = 'lowpass';
      high.frequency.value = values.high ?? 3400;
      const high2 = context.createBiquadFilter();
      high2.type = 'lowpass';
      high2.frequency.value = values.high ?? 3400;
      const squash = context.createDynamicsCompressor();
      squash.threshold.value = -20;
      squash.ratio.value = 4;
      low.connect(low2);
      low2.connect(high);
      high.connect(high2);
      high2.connect(squash);
      // No dry path: a telephone with the room still in it is not a telephone.
      return { input: low, output: squash };
    }
    case 'megaphone': {
      const low = context.createBiquadFilter();
      low.type = 'highpass';
      low.frequency.value = 600;
      const high = context.createBiquadFilter();
      high.type = 'lowpass';
      high.frequency.value = 3200;
      const shaper = context.createWaveShaper();
      shaper.curve = driveCurve(values.drive ?? 0.5);
      shaper.oversample = '4x';
      const horn = context.createBiquadFilter();
      horn.type = 'peaking';
      horn.frequency.value = 1800;
      horn.Q.value = 1.4;
      horn.gain.value = 6;
      low.connect(high);
      high.connect(shaper);
      shaper.connect(horn);
      return wetDry(context, { input: low, output: horn }, amount);
    }
    case 'echo': {
      const delay = new FeedbackDelay({
        context: toneContextFor(context),
        delayTime: values.time ?? 0.25,
        feedback: values.feedback ?? 0.35,
        wet: 1,
      });
      const input = context.createGain();
      const output = context.createGain();
      toneConnect(input, delay);
      delay.connect(output);
      return wetDry(context, { input, output, dispose: () => delay.dispose() }, amount);
    }
    case 'reverb': {
      const room = new Freeverb({ context: toneContextFor(context), roomSize: values.size ?? 0.7, dampening: 2200, wet: 1 });
      const input = context.createGain();
      const output = context.createGain();
      toneConnect(input, room);
      room.connect(output);
      return wetDry(context, { input, output, dispose: () => room.dispose() }, amount);
    }
    case 'chorus': {
      const chorus = new Chorus({ context: toneContextFor(context), frequency: values.rate ?? 2, depth: values.depth ?? 0.7, wet: 1 });
      chorus.start();
      const input = context.createGain();
      const output = context.createGain();
      toneConnect(input, chorus);
      chorus.connect(output);
      return wetDry(context, { input, output, dispose: () => chorus.dispose() }, amount);
    }
    case 'phaser': {
      const phaser = new Phaser({ context: toneContextFor(context), frequency: values.rate ?? 0.6, octaves: values.octaves ?? 3, baseFrequency: 350, wet: 1 });
      const input = context.createGain();
      const output = context.createGain();
      toneConnect(input, phaser);
      phaser.connect(output);
      return wetDry(context, { input, output, dispose: () => phaser.dispose() }, amount);
    }
    case 'bitcrush': {
      const shaper = context.createWaveShaper();
      shaper.curve = crushCurve(values.bits ?? 6);
      return wetDry(context, { input: shaper, output: shaper }, amount);
    }
    default:
      return null;
  }
}

/**
 * The clip's effects as one piece of graph, in order, or null when there are
 * none to build - and the caller then wires what it had straight through, so a
 * clip with no effects costs exactly nothing.
 */
export function buildAudioFxChain(
  context: BaseAudioContext,
  fx: readonly ClipAudioFx[] | undefined,
  options: { correctSemitones?: number } = {},
): BuiltChain | null {
  const wanted = activeAudioFx(fx);
  // The retime correction is an effect like any other, built first so the
  // clip's own effects work on a voice that is already at its right pitch.
  const correction = options.correctSemitones ?? 0;
  if (wanted.length === 0 && Math.abs(correction) < 0.01) return null;

  const units: Unit[] = [];
  if (Math.abs(correction) >= 0.01) {
    const unit = buildOne(context, { id: 'retime', type: 'pitch', enabled: true, params: { semitones: correction, mix: 1 } });
    if (unit) units.push(unit);
  }
  for (const one of wanted) {
    const unit = buildOne(context, one);
    if (unit) units.push(unit);
  }
  if (units.length === 0) return null;

  for (let index = 1; index < units.length; index += 1) {
    units[index - 1].output.connect(units[index].input);
  }
  return {
    input: units[0].input,
    output: units[units.length - 1].output,
    dispose: () => {
      for (const unit of units) unit.dispose?.();
    },
  };
}
