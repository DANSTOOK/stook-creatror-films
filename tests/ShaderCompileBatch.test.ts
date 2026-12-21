import { describe, expect, it } from 'vitest';
import { compileBatchSize } from '@renderer/fx/transitions/shaders';

/**
 * Why this has a test of its own: the number is small and the reason is not.
 *
 * `shaderThumbs.compileNext` asks for this many programs in one frame. Where
 * the driver has KHR_parallel_shader_compile, asking costs nothing - it
 * compiles in the background and the frame only polls. Where it does not, and
 * the Adreno 840 of an Android 17 phone does not, every ask is a blocking
 * link of about 130 ms. Six of those in one frame is most of a second with
 * the window frozen, the moment the Transitions panel opens.
 */
describe('how many shader programs to compile in one frame', () => {
  it('asks for six where the driver compiles in the background', () => {
    expect(compileBatchSize(true)).toBe(6);
  });

  it('asks for one where every compile blocks the frame', () => {
    expect(compileBatchSize(false)).toBe(1);
  });

  it('never asks for none, or the queue would never drain', () => {
    expect(compileBatchSize(true)).toBeGreaterThan(0);
    expect(compileBatchSize(false)).toBeGreaterThan(0);
  });

  it('keeps the blocking case to a single frozen link at a time', () => {
    // 130 ms a link, measured on this project's own transition shader: one is
    // a slow frame, six is a freeze.
    expect(compileBatchSize(false) * 130).toBeLessThanOrEqual(200);
  });
});
