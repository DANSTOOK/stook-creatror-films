import { describe, expect, it } from 'vitest';
import { AUDIO_FX, activeAudioFx, audioFxDef, defaultAudioFxParams, sanitiseAudioFx } from '@renderer/audio/clipFx';

/**
 * The catalogue of sound effects a clip can carry, and what is made of one
 * read back from a file.
 *
 * The building itself - the Web Audio nodes - is checked where it can be
 * heard: tests/ui/audio-fx.mjs renders the real mix and measures the pitch,
 * the band and the echo that come out of it. What is checked here is
 * everything that has to be true before a node is built at all.
 */

describe('the sound effects catalogue', () => {
  it('offers the ones a person asks for by name', () => {
    const types = AUDIO_FX.map((def) => def.type);
    for (const wanted of ['pitch', 'robot', 'distortion', 'telephone', 'megaphone', 'echo', 'reverb', 'chorus']) {
      expect(types, wanted).toContain(wanted);
    }
  });

  it('gives every effect a name, a line of its own, and settings that make sense', () => {
    for (const def of AUDIO_FX) {
      expect(def.label, def.type).toBe(`afx.${def.type}`);
      expect(def.hint, def.type).toBe(`afx.${def.type}Hint`);
      expect(def.params.length, def.type).toBeGreaterThan(0);
      for (const param of def.params) {
        expect(param.min, `${def.type}.${param.name}`).toBeLessThan(param.max);
        expect(param.default, `${def.type}.${param.name}`).toBeGreaterThanOrEqual(param.min);
        expect(param.default, `${def.type}.${param.name}`).toBeLessThanOrEqual(param.max);
        expect(param.step, `${def.type}.${param.name}`).toBeGreaterThan(0);
      }
    }
  });

  it('starts each one where it can be heard, not at nothing', () => {
    // A default that does nothing teaches a person that the effect does
    // nothing. Every mix starts above a third, and the pitch starts moved.
    for (const def of AUDIO_FX) {
      const mix = def.params.find((param) => param.name === 'mix');
      if (mix) expect(mix.default, def.type).toBeGreaterThanOrEqual(0.35);
    }
    expect(defaultAudioFxParams(audioFxDef('pitch')!).semitones).not.toBe(0);
  });

  it('keeps the telephone inside the band a telephone has', () => {
    const phone = audioFxDef('telephone')!;
    const low = phone.params.find((param) => param.name === 'low')!;
    const high = phone.params.find((param) => param.name === 'high')!;
    expect(low.default).toBeGreaterThanOrEqual(200);
    expect(low.default).toBeLessThanOrEqual(400);
    expect(high.default).toBeGreaterThanOrEqual(3000);
    expect(high.default).toBeLessThanOrEqual(4000);
  });
});

describe('reading one back from a file', () => {
  it('fills in a setting that is missing, and holds one that is out of range', () => {
    const read = sanitiseAudioFx({ id: 'a', type: 'echo', enabled: true, params: { time: 99 } });
    expect(read).not.toBeNull();
    expect(read!.params.time).toBe(1);
    expect(read!.params.feedback).toBe(0.35);
    expect(read!.params.mix).toBe(0.35);
  });

  it('refuses an effect this build does not have, rather than carrying it into the mix', () => {
    expect(sanitiseAudioFx({ id: 'a', type: 'teleporter', enabled: true, params: {} })).toBeNull();
    expect(sanitiseAudioFx(null)).toBeNull();
    expect(sanitiseAudioFx('echo')).toBeNull();
  });

  it('keeps a stored id, and makes one for an effect that has none', () => {
    expect(sanitiseAudioFx({ id: 'kept', type: 'robot', params: {} })!.id).toBe('kept');
    expect(sanitiseAudioFx({ type: 'robot', params: {} })!.id).toBeTruthy();
  });

  it('counts as on unless it says otherwise', () => {
    expect(sanitiseAudioFx({ type: 'robot', params: {} })!.enabled).toBe(true);
    expect(sanitiseAudioFx({ type: 'robot', enabled: false, params: {} })!.enabled).toBe(false);
  });
});

describe('what the mix actually builds', () => {
  it('leaves out the ones switched off and the ones it does not know', () => {
    const list = [
      { id: '1', type: 'pitch', enabled: true, params: {} },
      { id: '2', type: 'robot', enabled: false, params: {} },
      { id: '3', type: 'teleporter', enabled: true, params: {} },
    ];
    expect(activeAudioFx(list).map((one) => one.id)).toEqual(['1']);
    expect(activeAudioFx(undefined)).toEqual([]);
  });
});
