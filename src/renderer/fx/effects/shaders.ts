/**
 * The passes that draw each effect (see ./catalog.ts for what they are).
 *
 * Every pass is a full-frame fragment shader of the compositor's kind: it
 * reads the clip as drawn so far from `u_inputTexture` (straight alpha, the
 * clip already placed in the frame) and writes straight alpha back, through
 * the compositor's ping-pong pair. `u_resolution` is the frame being drawn,
 * in pixels.
 *
 * Most are ports of glfx.js by Evan Wallace (MIT,
 * https://github.com/evanw/glfx.js), from GLSL ES 1.00 to 3.00, with three
 * changes throughout: sizes come in as pixels of a 1080-line frame and are
 * scaled to this one (so the viewer and every export resolution agree);
 * positions are fractions of the frame rather than pixels; and the alpha of
 * a clip that does not fill the frame is kept. Film grain, the light leak,
 * the glitch and the chromatic aberration are this app's own.
 *
 * Nothing here reads the clock: the effects that move by themselves take
 * the frame's time as a uniform, so a frame looks the same in the viewer, in
 * a scrub and in an export.
 */

const HEADER = `#version 300 es
precision highp float;

in vec2 v_texCoord;
out vec4 fragColor;

uniform sampler2D u_inputTexture;
uniform vec2 u_resolution;
`;

/** glfx.js's per-pixel jitter, which hides a fixed number of taps; seeded by position only. */
const RANDOM = `
float scf_random(vec3 scale, float seed) {
    return fract(sin(dot(gl_FragCoord.xyz + seed, scale)) * 43758.5453 + seed);
}
`;

const shader = (body: string, helpers = ''): string => `${HEADER}${helpers}\n${body}`;

/* glfx.js: adjust -------------------------------------------------------------- */

const BRIGHTNESS_CONTRAST = shader(`
uniform float brightness;
uniform float contrast;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    color.rgb += brightness;
    if (contrast > 0.0) {
        color.rgb = (color.rgb - 0.5) / (1.0 - contrast) + 0.5;
    } else {
        color.rgb = (color.rgb - 0.5) * (1.0 + contrast) + 0.5;
    }
    fragColor = vec4(clamp(color.rgb, 0.0, 1.0), color.a);
}`);

const HUE_SATURATION = shader(`
uniform float hue;
uniform float saturation;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    /* hue adjustment, wolfram alpha: RotationTransform[angle, {1, 1, 1}][{x, y, z}] */
    float angle = hue * 3.14159265;
    float s = sin(angle), c = cos(angle);
    vec3 weights = (vec3(2.0 * c, -sqrt(3.0) * s - c, sqrt(3.0) * s - c) + 1.0) / 3.0;
    color.rgb = vec3(
        dot(color.rgb, weights.xyz),
        dot(color.rgb, weights.zxy),
        dot(color.rgb, weights.yzx)
    );
    /* saturation adjustment */
    float average = (color.r + color.g + color.b) / 3.0;
    if (saturation > 0.0) {
        color.rgb += (average - color.rgb) * (1.0 - 1.0 / (1.001 - saturation));
    } else {
        color.rgb += (average - color.rgb) * (-saturation);
    }
    fragColor = vec4(clamp(color.rgb, 0.0, 1.0), color.a);
}`);

const VIBRANCE = shader(`
uniform float amount;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float average = (color.r + color.g + color.b) / 3.0;
    float mx = max(color.r, max(color.g, color.b));
    float amt = (mx - average) * (-amount * 3.0);
    color.rgb = mix(color.rgb, vec3(mx), amt);
    fragColor = vec4(clamp(color.rgb, 0.0, 1.0), color.a);
}`);

const SEPIA = shader(`
uniform float amount;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float r = color.r;
    float g = color.g;
    float b = color.b;
    color.r = min(1.0, (r * (1.0 - (0.607 * amount))) + (g * (0.769 * amount)) + (b * (0.189 * amount)));
    color.g = min(1.0, (r * 0.349 * amount) + (g * (1.0 - (0.314 * amount))) + (b * 0.168 * amount));
    color.b = min(1.0, (r * 0.272 * amount) + (g * 0.534 * amount) + (b * (1.0 - (0.869 * amount))));
    fragColor = color;
}`);

/**
 * glfx.js's triangle blur along `delta` (a texture-space vector). glfx always
 * takes 61 taps; here the count follows the radius - one each way per pixel,
 * up to glfx's 30 - so a small blur costs a small number of reads.
 */
const TRIANGLE_BLUR = shader(
  `
uniform vec2 delta;
uniform float taps;
void main() {
    vec4 color = vec4(0.0);
    float total = 0.0;
    /* randomize the lookup values to hide the fixed number of samples */
    float offset = scf_random(vec3(12.9898, 78.233, 151.7182), 0.0);
    for (float t = -taps; t <= taps; t++) {
        float percent = (t + offset - 0.5) / taps;
        float weight = 1.0 - abs(percent);
        vec4 sampled = texture(u_inputTexture, v_texCoord + delta * percent);
        /* switch to pre-multiplied alpha to correctly blur transparent images */
        sampled.rgb *= sampled.a;
        color += sampled * weight;
        total += weight;
    }
    fragColor = color / total;
    /* switch back from pre-multiplied alpha */
    fragColor.rgb /= fragColor.a + 0.00001;
}`,
  RANDOM,
);

const UNSHARP_COMBINE = shader(`
uniform sampler2D u_original;
uniform float strength;
void main() {
    vec4 blurred = texture(u_inputTexture, v_texCoord);
    vec4 original = texture(u_original, v_texCoord);
    vec4 sharpened = mix(blurred, original, 1.0 + strength);
    fragColor = vec4(clamp(sharpened.rgb, 0.0, 1.0), original.a);
}`);

/*
 * glfx.js's denoise weighs a 9x9 square by likeness to the centre: 81 reads a
 * pixel, twice. Here the square is walked one axis a pass (9 reads, four
 * passes: 36 instead of 162) - the usual separable approximation of such a
 * filter, the same smoothing to the eye, four times quicker to export.
 */
const DENOISE = shader(`
uniform float exponent;
uniform vec2 axis;
void main() {
    vec4 center = texture(u_inputTexture, v_texCoord);
    vec4 color = vec4(0.0);
    float total = 0.0;
    for (float t = -4.0; t <= 4.0; t += 1.0) {
        vec4 sampled = texture(u_inputTexture, v_texCoord + axis * t / u_resolution);
        float weight = 1.0 - abs(dot(sampled.rgb - center.rgb, vec3(0.25)));
        weight = pow(max(weight, 0.0), exponent);
        color += sampled * weight;
        total += weight;
    }
    fragColor = color / total;
}`);

/* glfx.js: blur ------------------------------------------------------------------ */

const ZOOM_BLUR = shader(
  `
uniform vec2 center;
uniform float strength;
uniform float taps;
void main() {
    vec4 color = vec4(0.0);
    float total = 0.0;
    vec2 toCenter = center - v_texCoord * u_resolution;
    /* randomize the lookup values to hide the fixed number of samples */
    float offset = scf_random(vec3(12.9898, 78.233, 151.7182), 0.0);
    for (float t = 0.0; t <= taps; t++) {
        float percent = (t + offset) / taps;
        float weight = 4.0 * (percent - percent * percent);
        vec4 sampled = texture(u_inputTexture, v_texCoord + toCenter * percent * strength / u_resolution);
        /* switch to pre-multiplied alpha to correctly blur transparent images */
        sampled.rgb *= sampled.a;
        color += sampled * weight;
        total += weight;
    }
    fragColor = color / total;
    /* switch back from pre-multiplied alpha */
    fragColor.rgb /= fragColor.a + 0.00001;
}`,
  RANDOM,
);

const TILT_SHIFT = shader(
  `
uniform float blurRadius;
uniform float gradientRadius;
uniform vec2 start;
uniform vec2 end;
uniform vec2 delta;
void main() {
    vec4 color = vec4(0.0);
    float total = 0.0;
    /* randomize the lookup values to hide the fixed number of samples */
    float offset = scf_random(vec3(12.9898, 78.233, 151.7182), 0.0);
    vec2 normal = normalize(vec2(start.y - end.y, end.x - start.x));
    float radius = smoothstep(0.0, 1.0, abs(dot(v_texCoord * u_resolution - start, normal)) / gradientRadius) * blurRadius;
    for (float t = -15.0; t <= 15.0; t++) {
        float percent = (t + offset - 0.5) / 15.0;
        float weight = 1.0 - abs(percent);
        vec4 sampled = texture(u_inputTexture, v_texCoord + delta / u_resolution * percent * radius);
        /* switch to pre-multiplied alpha to correctly blur transparent images */
        sampled.rgb *= sampled.a;
        color += sampled * weight;
        total += weight;
    }
    fragColor = color / total;
    /* switch back from pre-multiplied alpha */
    fragColor.rgb /= fragColor.a + 0.00001;
}`,
  RANDOM,
);

/* glfx.js: warp -------------------------------------------------------------------- */

/** glfx.js's warpShader: `warp` moves `coord` (pixels); outside the picture fades out. */
const warpShader = (uniforms: string, warp: string): string =>
  shader(`
${uniforms}
void main() {
    vec2 coord = v_texCoord * u_resolution;
    ${warp}
    fragColor = texture(u_inputTexture, coord / u_resolution);
    vec2 clampedCoord = clamp(coord, vec2(0.0), u_resolution);
    if (coord != clampedCoord) {
        /* fade to transparent if we are outside the image */
        fragColor.a *= max(0.0, 1.0 - length(coord - clampedCoord));
    }
}`);

const SWIRL = warpShader(
  `uniform float radius;
uniform float angle;
uniform vec2 center;`,
  `coord -= center;
    float distance = length(coord);
    if (distance < radius) {
        float percent = (radius - distance) / radius;
        float theta = percent * percent * angle;
        float s = sin(theta);
        float c = cos(theta);
        coord = vec2(
            coord.x * c - coord.y * s,
            coord.x * s + coord.y * c
        );
    }
    coord += center;`,
);

const BULGE_PINCH = warpShader(
  `uniform float radius;
uniform float strength;
uniform vec2 center;`,
  `coord -= center;
    float distance = length(coord);
    if (distance < radius) {
        float percent = distance / radius;
        if (strength > 0.0) {
            coord *= mix(1.0, smoothstep(0.0, radius / distance, percent), strength * 0.75);
        } else {
            coord *= mix(1.0, pow(percent, 1.0 + strength * 0.75) * radius / distance, 1.0 - percent);
        }
    }
    coord += center;`,
);

/* glfx.js: fun ----------------------------------------------------------------------- */

const INK = shader(`
uniform float strength;
void main() {
    vec2 dx = vec2(1.0 / u_resolution.x, 0.0);
    vec2 dy = vec2(0.0, 1.0 / u_resolution.y);
    vec4 color = texture(u_inputTexture, v_texCoord);
    float bigTotal = 0.0;
    float smallTotal = 0.0;
    vec3 bigAverage = vec3(0.0);
    vec3 smallAverage = vec3(0.0);
    for (float x = -2.0; x <= 2.0; x += 1.0) {
        for (float y = -2.0; y <= 2.0; y += 1.0) {
            vec3 sampled = texture(u_inputTexture, v_texCoord + dx * x + dy * y).rgb;
            bigAverage += sampled;
            bigTotal += 1.0;
            if (abs(x) + abs(y) < 2.0) {
                smallAverage += sampled;
                smallTotal += 1.0;
            }
        }
    }
    vec3 edge = max(vec3(0.0), bigAverage / bigTotal - smallAverage / smallTotal);
    fragColor = vec4(clamp(color.rgb - dot(edge, edge) * strength * 100000.0, 0.0, 1.0), color.a);
}`);

const EDGE_WORK_1 = shader(
  `
uniform vec2 delta;
void main() {
    vec2 color = vec2(0.0);
    vec2 total = vec2(0.0);
    /* randomize the lookup values to hide the fixed number of samples */
    float offset = scf_random(vec3(12.9898, 78.233, 151.7182), 0.0);
    for (float t = -15.0; t <= 15.0; t++) {
        float percent = (t + offset - 0.5) / 15.0;
        float weight = 1.0 - abs(percent);
        vec3 sampled = texture(u_inputTexture, v_texCoord + delta * percent).rgb;
        float average = (sampled.r + sampled.g + sampled.b) / 3.0;
        color.x += average * weight;
        total.x += weight;
        if (abs(t) < 7.5) {
            weight = weight * 2.0 - 1.0;
            color.y += average * weight;
            total.y += weight;
        }
    }
    fragColor = vec4(color / total, 0.0, 1.0);
}`,
  RANDOM,
);

/** The second half, which also takes the clip's own alpha back from before the first. */
const EDGE_WORK_2 = shader(
  `
uniform vec2 delta;
uniform sampler2D u_original;
void main() {
    vec2 color = vec2(0.0);
    vec2 total = vec2(0.0);
    /* randomize the lookup values to hide the fixed number of samples */
    float offset = scf_random(vec3(12.9898, 78.233, 151.7182), 0.0);
    for (float t = -15.0; t <= 15.0; t++) {
        float percent = (t + offset - 0.5) / 15.0;
        float weight = 1.0 - abs(percent);
        vec2 sampled = texture(u_inputTexture, v_texCoord + delta * percent).xy;
        color.x += sampled.x * weight;
        total.x += weight;
        if (abs(t) < 7.5) {
            weight = weight * 2.0 - 1.0;
            color.y += sampled.y * weight;
            total.y += weight;
        }
    }
    float c = clamp(10000.0 * (color.y / total.y - color.x / total.x) + 0.5, 0.0, 1.0);
    fragColor = vec4(c, c, c, texture(u_original, v_texCoord).a);
}`,
  RANDOM,
);

const HEXAGONAL_PIXELATE = shader(`
uniform vec2 center;
uniform float scale;
void main() {
    vec2 tex = (v_texCoord * u_resolution - center) / scale;
    tex.y /= 0.866025404;
    tex.x -= tex.y * 0.5;
    vec2 a;
    if (tex.x + tex.y - floor(tex.x) - floor(tex.y) < 1.0) a = vec2(floor(tex.x), floor(tex.y));
    else a = vec2(ceil(tex.x), ceil(tex.y));
    vec2 b = vec2(ceil(tex.x), floor(tex.y));
    vec2 c = vec2(floor(tex.x), ceil(tex.y));
    vec3 TEX = vec3(tex.x, tex.y, 1.0 - tex.x - tex.y);
    vec3 A = vec3(a.x, a.y, 1.0 - a.x - a.y);
    vec3 B = vec3(b.x, b.y, 1.0 - b.x - b.y);
    vec3 C = vec3(c.x, c.y, 1.0 - c.x - c.y);
    float alen = length(TEX - A);
    float blen = length(TEX - B);
    float clen = length(TEX - C);
    vec2 choice;
    if (alen < blen) {
        if (alen < clen) choice = a;
        else choice = c;
    } else {
        if (blen < clen) choice = b;
        else choice = c;
    }
    choice.x += choice.y * 0.5;
    choice.y *= 0.866025404;
    choice *= scale / u_resolution;
    fragColor = texture(u_inputTexture, choice + center / u_resolution);
}`);

const DOT_SCREEN = shader(`
uniform vec2 center;
uniform float angle;
uniform float scale;
float pattern() {
    float s = sin(angle), c = cos(angle);
    vec2 tex = v_texCoord * u_resolution - center;
    vec2 point = vec2(
        c * tex.x - s * tex.y,
        s * tex.x + c * tex.y
    ) * scale;
    return (sin(point.x) * sin(point.y)) * 4.0;
}
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float average = (color.r + color.g + color.b) / 3.0;
    fragColor = vec4(clamp(vec3(average * 10.0 - 5.0 + pattern()), 0.0, 1.0), color.a);
}`);

const COLOR_HALFTONE = shader(`
uniform vec2 center;
uniform float angle;
uniform float scale;
float pattern(float angle) {
    float s = sin(angle), c = cos(angle);
    vec2 tex = v_texCoord * u_resolution - center;
    vec2 point = vec2(
        c * tex.x - s * tex.y,
        s * tex.x + c * tex.y
    ) * scale;
    return (sin(point.x) * sin(point.y)) * 4.0;
}
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    vec3 cmy = 1.0 - color.rgb;
    float k = min(cmy.x, min(cmy.y, cmy.z));
    cmy = (cmy - k) / max(1.0 - k, 0.00001);
    cmy = clamp(cmy * 10.0 - 3.0 + vec3(pattern(angle + 0.26179), pattern(angle + 1.30899), pattern(angle)), 0.0, 1.0);
    k = clamp(k * 10.0 - 5.0 + pattern(angle + 0.78539), 0.0, 1.0);
    fragColor = vec4(clamp(1.0 - cmy - k, 0.0, 1.0), color.a);
}`);

/* This app's own ----------------------------------------------------------------------- */

/**
 * Chromatic aberration: red and blue read from either side of green. Radial,
 * the split grows from nothing at the centre to `amount` pixels at the edge,
 * as a lens's does; otherwise it is the same everywhere, along `direction`
 * (an RGB split).
 */
const CHROMATIC_ABERRATION = shader(`
uniform float amount;
uniform float radial;
uniform vec2 direction;
void main() {
    vec2 uv = v_texCoord;
    vec2 offset = radial > 0.5
        ? (uv - 0.5) * 2.0 * amount / u_resolution
        : direction * amount / u_resolution;
    vec4 red = texture(u_inputTexture, uv + offset);
    vec4 green = texture(u_inputTexture, uv);
    vec4 blue = texture(u_inputTexture, uv - offset);
    fragColor = vec4(red.r, green.g, blue.b, max(green.a, max(red.a, blue.a)));
}`);

/**
 * Glitch: bands of the picture torn sideways, a few blocks out of place and
 * the colours split, all of it re-rolled `speed` times a second from the
 * frame's time - so a frame is the same glitch every time it is drawn.
 */
const GLITCH = shader(`
uniform float amount;
uniform float blockSize;
uniform float shift;
uniform float seed;
float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
void main() {
    vec2 pixel = v_texCoord * u_resolution;
    float band = floor(pixel.y / blockSize);
    float roll = hash(vec2(band, seed));
    // About half the bands at full amount, none at zero.
    float torn = step(1.0 - amount * 0.5, roll);
    float tear = (hash(vec2(band, seed + 1.7)) - 0.5) * 8.0 * shift * torn;
    vec2 block = floor(pixel / vec2(blockSize * 2.0, blockSize));
    float moved = step(1.0 - amount * 0.25, hash(block + seed * 3.1));
    vec2 jump = (vec2(hash(block + seed), hash(block - seed)) - 0.5) * blockSize * 2.0 * moved;
    vec2 at = (pixel + vec2(tear, 0.0) + jump) / u_resolution;
    float split = shift * amount * (0.5 + roll) / u_resolution.x;
    vec4 base = texture(u_inputTexture, at);
    float red = texture(u_inputTexture, at + vec2(split, 0.0)).r;
    float blue = texture(u_inputTexture, at - vec2(split, 0.0)).b;
    fragColor = vec4(red, base.g, blue, base.a);
}`);

/**
 * Film grain: a new pattern of grains every frame, `size` pixels each,
 * strongest in the mid-tones and gentler in the shadows and highlights, as
 * film's is. Mono by default; colour grain varies each channel.
 */
const FILM_GRAIN = shader(`
uniform float amount;
uniform float grain;
uniform float seed;
uniform float colored;
float hash(vec3 p) {
    return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    vec2 cell = mod(floor(v_texCoord * u_resolution / grain), 4096.0);
    float t = mod(seed, 251.0);
    float n = hash(vec3(cell, t)) - 0.5;
    vec3 noise = colored > 0.5
        ? vec3(n, hash(vec3(cell + 31.0, t)) - 0.5, hash(vec3(cell + 67.0, t)) - 0.5)
        : vec3(n);
    float luma = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
    float weight = 1.0 - 0.7 * pow(abs(luma * 2.0 - 1.0), 2.0);
    fragColor = vec4(clamp(color.rgb + noise * amount * 0.5 * weight, 0.0, 1.0), color.a);
}`);

/**
 * Light leak: two soft glows and a broad streak of warm light drifting along
 * one side of the frame, screened over the picture as light adds to film.
 * The colour is a cosine palette around `hue`.
 */
const LIGHT_LEAK = shader(`
uniform float intensity;
uniform float hue;
uniform float position;
uniform float spread;
uniform float time;
vec3 palette(float h) {
    return 0.5 + 0.5 * cos(6.2831853 * (h + vec3(0.0, -0.3333333, 0.3333333)));
}
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float aspect = u_resolution.x / u_resolution.y;
    vec2 uv = vec2(v_texCoord.x * aspect, v_texCoord.y);
    float x = position * aspect;
    vec2 one = vec2(x + 0.15 * sin(time * 0.7), 0.75 + 0.15 * cos(time * 0.9));
    vec2 two = vec2(x + 0.3 + 0.2 * sin(time * 0.45 + 1.3), 0.3 + 0.2 * sin(time * 0.6 + 2.1));
    float s = spread * spread;
    float glowOne = exp(-dot(uv - one, uv - one) / (s * 0.5));
    float glowTwo = exp(-dot(uv - two, uv - two) / (s * 0.25));
    float band = (uv.x - (x + 0.1 * sin(time * 0.3))) / (spread * 0.6);
    float streak = exp(-band * band);
    vec3 warm = palette(hue);
    vec3 hot = palette(hue + 0.08);
    vec3 light = clamp((warm * glowOne + hot * glowTwo * 0.8 + warm * streak * 0.35) * intensity, 0.0, 1.0);
    fragColor = vec4(1.0 - (1.0 - color.rgb) * (1.0 - light), color.a);
}`);

/* Passes --------------------------------------------------------------------------------- */

export type UniformValues = Record<string, number | readonly number[]>;

/** What a pass knows about the frame: its size, and its time. */

/** A hash in 0..1, for the effects that scatter things at random but the same each frame. */
const HASH = `
float scf_hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
`;

/* This app's own: two of Premiere 27.0's new effects --------------------------------
 *
 * Adobe's November 2026 release added eight effects, of which these two are
 * the ones this app had nothing like: a RADIAL blur, which smears around a
 * point rather than away from it (zoomBlur already smears away from one), and
 * a BEVEL, which lights an edge from one side to make flat artwork sit up off
 * the picture. The other six were already here under their own names, or are
 * the same idea as something here.
 */

const RADIAL_BLUR = shader(`
uniform vec2 center;
uniform float strength;
uniform float taps;
void main() {
    vec2 pixel = v_texCoord * u_resolution;
    vec2 arm = pixel - center;
    float radius = length(arm);
    // The angle each sample steps round by: a blur of the same strength
    // sweeps a longer arc far from the middle, which is what spinning looks
    // like - the rim moves further than the hub.
    float step = strength * 0.02 / max(1.0, taps - 1.0);
    vec4 sum = vec4(0.0);
    float weight = 0.0;
    for (int index = 0; index < 24; index++) {
        if (float(index) >= taps) break;
        float turn = (float(index) - (taps - 1.0) * 0.5) * step;
        float cosine = cos(turn);
        float sine = sin(turn);
        vec2 at = center + vec2(arm.x * cosine - arm.y * sine, arm.x * sine + arm.y * cosine);
        sum += texture(u_inputTexture, at / u_resolution);
        weight += 1.0;
    }
    fragColor = weight > 0.0 ? sum / weight : texture(u_inputTexture, v_texCoord);
    // Nothing turns at the very middle, so it stays sharp on its own.
    if (radius < 1.0) fragColor = texture(u_inputTexture, v_texCoord);
}`);

const BEVEL = shader(`
uniform float amount;
uniform float size;
uniform float angle;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    vec2 pixel = 1.0 / u_resolution;
    float a = radians(angle);
    vec2 light = vec2(cos(a), -sin(a)) * size;
    // The edge is where the picture's own brightness changes: lit on the side
    // the light comes from, shadowed on the other, which is a bevel.
    vec3 ahead = texture(u_inputTexture, v_texCoord + light * pixel).rgb;
    vec3 behind = texture(u_inputTexture, v_texCoord - light * pixel).rgb;
    float slope = dot(behind - ahead, vec3(0.299, 0.587, 0.114));
    vec3 lit = color.rgb + slope * amount;
    fragColor = vec4(clamp(lit, 0.0, 1.0), color.a);
}`);

/* This app's own: overlays ----------------------------------------------------------
 *
 * Things that fall, drift or twinkle IN FRONT of the picture - snow, rain,
 * confetti, bokeh, sparkles, old-film dust. In other editors each of these is
 * a video file you lay on a track above and set to Screen; here they are
 * shaders, which is why they cost no download, no decode and no disk, work at
 * any size including 4K, and follow the clip when it is trimmed or moved.
 *
 * All six are built the same way, and it is worth saying once. The frame is
 * cut into a grid of cells; each cell holds one particle, placed and timed by
 * a hash of the cell's own coordinates, so every particle is different and
 * every one is the same on every machine and in every render. Falling is the
 * cell's contents moving and wrapping round, which is why there is no state
 * between frames - and why scrubbing backwards shows exactly what playing
 * forwards showed.
 *
 * They ADD light rather than replace it (screen: 1 - (1-a)(1-b)), so what is
 * underneath still reads through them, which is the whole point of an
 * overlay. Confetti is the exception and has to be: paper is opaque, and
 * confetti you can see the picture through looks like a stain.
 */

/** One cell of a particle grid: where in the cell the particle sits, and its phase. */
const CELL = `
vec3 scf_cell(vec2 cell) {
    return vec3(scf_hash(cell), scf_hash(cell + 17.3), scf_hash(cell - 5.1));
}
`;

const SNOW = shader(
  `
uniform float amount;
uniform float size;
uniform float speed;
uniform float wind;
uniform float time;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float aspect = u_resolution.x / u_resolution.y;
    vec2 uv = vec2(v_texCoord.x * aspect, v_texCoord.y);
    float light = 0.0;
    // Three sheets at different depths: near flakes bigger and quicker, far
    // ones small and slow. That is what reads as depth rather than as noise.
    for (int layer = 0; layer < 3; layer++) {
        float depth = 0.55 + float(layer) * 0.35;
        float columns = max(2.0, floor(14.0 * depth * (0.6 + amount)));
        vec2 grid = vec2(columns, columns / aspect);
        vec2 at = uv * grid;
        at.y += time * speed * depth * 0.6;
        at.x += sin(time * 0.6 + float(layer)) * wind * depth;
        vec2 cell = floor(at);
        vec3 r = scf_cell(cell + float(layer) * 31.0);
        if (r.z > amount) continue;
        vec2 middle = fract(at) - vec2(0.35 + r.x * 0.3, 0.35 + r.y * 0.3);
        float radius = max(0.02, size * 0.5);
        float flake = exp(-dot(middle, middle) / (radius * radius));
        light += flake * (0.35 + 0.65 * depth);
    }
    vec3 snow = vec3(clamp(light, 0.0, 1.0));
    fragColor = vec4(1.0 - (1.0 - color.rgb) * (1.0 - snow), color.a);
}`,
  HASH + CELL,
);

const RAIN = shader(
  `
uniform float amount;
uniform float speed;
uniform float angle;
uniform float streakLength;
uniform float time;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float aspect = u_resolution.x / u_resolution.y;
    vec2 uv = vec2(v_texCoord.x * aspect, v_texCoord.y);
    // The whole frame is turned, so the streaks fall at an angle without each
    // one having to be drawn at one.
    float a = radians(angle);
    mat2 turn = mat2(cos(a), -sin(a), sin(a), cos(a));
    vec2 middleOfFrame = vec2(aspect * 0.5, 0.5);
    vec2 rotated = turn * (uv - middleOfFrame) + middleOfFrame;
    float light = 0.0;
    for (int layer = 0; layer < 2; layer++) {
        float depth = 0.7 + float(layer) * 0.5;
        vec2 grid = vec2(max(4.0, floor(26.0 * (0.5 + amount))), 9.0);
        vec2 at = rotated * grid;
        at.y += time * speed * depth * 2.2;
        vec2 cell = floor(at);
        vec3 r = scf_cell(cell + float(layer) * 53.0);
        if (r.z > amount) continue;
        vec2 inside = fract(at);
        float across = (inside.x - (0.2 + r.x * 0.6)) * 40.0;
        float along = (inside.y - 0.5) / max(0.05, streakLength);
        light += exp(-across * across) * exp(-along * along * 2.0) * (0.25 + 0.3 * depth);
    }
    vec3 rain = vec3(0.82, 0.88, 1.0) * clamp(light, 0.0, 1.0);
    fragColor = vec4(1.0 - (1.0 - color.rgb) * (1.0 - rain), color.a);
}`,
  HASH + CELL,
);

const CONFETTI = shader(
  `
uniform float amount;
uniform float size;
uniform float speed;
uniform float time;
vec3 scf_confettiColour(float h) {
    return 0.5 + 0.5 * cos(6.2831853 * (h + vec3(0.0, 0.33, 0.67)));
}
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float aspect = u_resolution.x / u_resolution.y;
    vec2 uv = vec2(v_texCoord.x * aspect, v_texCoord.y);
    vec3 light = vec3(0.0);
    float cover = 0.0;
    for (int layer = 0; layer < 2; layer++) {
        float depth = 0.7 + float(layer) * 0.45;
        float columns = max(3.0, floor(12.0 * (0.5 + amount)));
        vec2 grid = vec2(columns, columns / aspect);
        vec2 at = uv * grid;
        at.y += time * speed * depth * 0.5;
        // Falling paper slips sideways as it goes, and not all at once.
        at.x += sin(time * 1.3 * depth + at.y * 0.7) * 0.25;
        vec2 cell = floor(at);
        vec3 r = scf_cell(cell + float(layer) * 11.0);
        if (r.z > amount) continue;
        vec2 middle = fract(at) - vec2(0.3 + r.x * 0.4, 0.3 + r.y * 0.4);
        // A rectangle that tumbles: its width breathes with time, which is a
        // flat piece of paper turning over, seen from the front.
        float spin = abs(cos(time * (2.0 + r.y * 3.0) * depth + r.x * 6.28));
        vec2 halfSize = vec2(size * 0.5 * (0.25 + spin), size * 0.7) * depth;
        vec2 edge = abs(middle) - halfSize;
        float piece = 1.0 - smoothstep(0.0, 0.03, max(edge.x, edge.y));
        light += scf_confettiColour(r.x) * piece;
        cover += piece;
    }
    // Paper hides what is behind it rather than lighting it up.
    fragColor = vec4(mix(color.rgb, clamp(light, 0.0, 1.0), clamp(cover, 0.0, 1.0)), color.a);
}`,
  HASH + CELL,
);

const BOKEH = shader(
  `
uniform float amount;
uniform float size;
uniform float speed;
uniform float hue;
uniform float time;
vec3 scf_bokehColour(float h) {
    return 0.6 + 0.4 * cos(6.2831853 * (h + vec3(0.0, -0.3333333, 0.3333333)));
}
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float aspect = u_resolution.x / u_resolution.y;
    vec2 uv = vec2(v_texCoord.x * aspect, v_texCoord.y);
    vec3 light = vec3(0.0);
    for (int layer = 0; layer < 3; layer++) {
        float depth = 0.5 + float(layer) * 0.4;
        float columns = max(2.0, floor(7.0 * (0.5 + amount)));
        vec2 grid = vec2(columns, columns / aspect);
        vec2 at = uv * grid;
        // Drifting upwards, the way dust in a sunbeam does.
        at.y -= time * speed * depth * 0.12;
        at.x += sin(time * 0.3 * depth + float(layer) * 2.1) * 0.15;
        vec2 cell = floor(at);
        vec3 r = scf_cell(cell + float(layer) * 7.0);
        if (r.z > amount) continue;
        vec2 middle = fract(at) - vec2(0.25 + r.x * 0.5, 0.25 + r.y * 0.5);
        float radius = max(0.02, size * (0.5 + 0.5 * (1.0 - depth)));
        float d = length(middle) / radius;
        // A lens circle: a bright rim with a softer middle, nothing outside.
        float disc = smoothstep(1.0, 0.75, d);
        float rim = smoothstep(0.55, 0.95, d) * smoothstep(1.0, 0.9, d);
        light += scf_bokehColour(hue + r.x * 0.1) * (disc * 0.35 + rim * 0.5) * (0.4 + 0.6 * (1.0 - depth));
    }
    fragColor = vec4(1.0 - (1.0 - color.rgb) * (1.0 - clamp(light, 0.0, 1.0)), color.a);
}`,
  HASH + CELL,
);

const SPARKLE = shader(
  `
uniform float amount;
uniform float size;
uniform float speed;
uniform float time;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    float aspect = u_resolution.x / u_resolution.y;
    vec2 uv = vec2(v_texCoord.x * aspect, v_texCoord.y);
    float light = 0.0;
    for (int layer = 0; layer < 2; layer++) {
        float columns = max(3.0, floor(10.0 * (0.5 + amount)));
        vec2 grid = vec2(columns, columns / aspect) * (1.0 + float(layer) * 0.7);
        vec2 at = uv * grid;
        vec2 cell = floor(at);
        vec3 r = scf_cell(cell + float(layer) * 23.0);
        if (r.z > amount) continue;
        // Each glint has its own moment and its own beat, so they twinkle
        // apart from one another instead of blinking together. The curve is
        // squared rather than cubed: cubed, so few were lit at any instant
        // that the effect was hard to see at all when applied.
        float phase = fract(time * speed * (0.25 + r.y * 0.4) + r.x);
        float on = pow(max(0.0, sin(phase * 3.14159265)), 2.0);
        vec2 middle = (fract(at) - vec2(0.3 + r.x * 0.4, 0.3 + r.y * 0.4)) / max(0.05, size);
        // A four-pointed star: two crossed needles, brightest where they meet.
        float across = exp(-abs(middle.x) * 9.0) * exp(-middle.y * middle.y * 90.0);
        float down = exp(-abs(middle.y) * 9.0) * exp(-middle.x * middle.x * 90.0);
        float core = exp(-dot(middle, middle) * 60.0);
        light += (across + down + core * 1.5) * on;
    }
    vec3 glint = vec3(1.0, 0.98, 0.9) * clamp(light, 0.0, 1.0);
    fragColor = vec4(1.0 - (1.0 - color.rgb) * (1.0 - glint), color.a);
}`,
  HASH + CELL,
);

const FILM_DUST = shader(
  `
uniform float amount;
uniform float scratches;
uniform float rate;
uniform float time;
void main() {
    vec4 color = texture(u_inputTexture, v_texCoord);
    // Everything here changes on the PROJECTOR's beat, not the screen's: film
    // dust jumps from frame to frame, and a speck that slides smoothly across
    // the picture is the one thing that never looks like film.
    float frame = floor(time * max(1.0, rate));
    vec2 uv = v_texCoord;
    float dark = 0.0;
    float light = 0.0;
    // Specks: a grid of cells, a quarter of them holding one at the default.
    // Sparser than this and the effect was invisible on a still frame, which
    // is how it is first met - as a tile in the Effects list.
    vec2 grid = vec2(56.0, 32.0);
    vec2 at = uv * grid;
    vec2 cell = floor(at);
    vec3 r = scf_cell(cell + frame * 1.7);
    if (r.z < amount * 0.5) {
        vec2 middle = fract(at) - vec2(r.x, r.y);
        float speck = exp(-dot(middle, middle) * 300.0);
        // Some specks are dirt on the print (dark), some are holes (light).
        if (r.x > 0.5) {
            dark += speck;
        } else {
            light += speck * 0.7;
        }
    }
    // A scratch stays for a few frames and then moves on, as one does.
    //
    // There is always one faint scratch while this is on, and sometimes a
    // second, stronger one. Always: a worn print has a line down it, and a
    // speck of dust is a fraction of a frame wide - on a small picture, the
    // Effects tile for instance, it falls below a pixel and the effect looks
    // as if it did nothing at all. A line runs the whole height and reads at
    // any size.
    float held = floor(frame / 3.0);
    float line = scf_hash(vec2(held, 9.0));
    float width = 0.0012 + scf_hash(vec2(held, 4.0)) * 0.002;
    float showing = max(0.35, step(1.0 - scratches, scf_hash(vec2(held, 1.0)))) * step(0.001, scratches);
    float across = (uv.x - line) / width;
    float scratch = exp(-across * across) * showing;
    light += scratch * 0.5;
    dark += scratch * 0.2 * step(0.5, scf_hash(vec2(held, 7.0)));
    // And the thing that says "film" before any speck does: the exposure
    // breathing from frame to frame, because no two frames of a print are
    // lit exactly alike. It is small - a few per cent - and it is everywhere,
    // which is why dust alone never looked like film.
    float flicker = 1.0 + (scf_hash(vec2(frame, 2.0)) - 0.5) * 0.12 * amount;
    vec3 result = color.rgb * flicker * (1.0 - clamp(dark, 0.0, 1.0) * 0.9);
    result = 1.0 - (1.0 - result) * (1.0 - clamp(light, 0.0, 1.0));
    fragColor = vec4(clamp(result, 0.0, 1.0), color.a);
}`,
  HASH + CELL,
);

/* This app's own: camera ------------------------------------------------------------ */

/**
 * The frame moved as a camera would move it: pushed by `offset` pixels,
 * turned by `angle` and enlarged by `zoom` about `center` - enough that a
 * full-frame clip never shows an edge. The shake, the handheld drift and the
 * zoom punch work their motion out on the CPU (cameraMotion below), so the
 * shader stays one read a pixel.
 */
const CAMERA = shader(`
uniform vec2 offset;
uniform float angle;
uniform float zoom;
uniform vec2 center;
void main() {
    vec2 p = v_texCoord * u_resolution - center - offset;
    float c = cos(angle);
    float s = sin(angle);
    p = vec2(c * p.x - s * p.y, s * p.x + c * p.y) / zoom;
    vec2 uv = (p + center) / u_resolution;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    fragColor = texture(u_inputTexture, clamp(uv, 0.0, 1.0)) * inside.x * inside.y;
}`);

/* This app's own: glitch ------------------------------------------------------------ */

/** A worn tape: lines that wobble, a tracking band rolling down, colour bleeding sideways, scanlines and noise. */
const VHS = shader(
  `
uniform float amount;
uniform float noise;
uniform float tracking;
uniform float time;
uniform float lineSpacing;
void main() {
    vec2 uv = v_texCoord;
    float line = floor(uv.y * u_resolution.y / lineSpacing);
    float frame = floor(time * 30.0);
    uv.x += (scf_hash(vec2(line * 0.37, frame)) - 0.5) * 0.004 * amount;
    float bandY = 1.0 - fract(time * (0.08 + 0.2 * tracking));
    float band = smoothstep(0.07, 0.0, abs(uv.y - bandY)) * tracking;
    uv.x += band * 0.03 * (scf_hash(vec2(line, frame + 3.0)) - 0.5);
    float bleed = (2.0 + 7.0 * amount) * lineSpacing / 3.0 / u_resolution.x;
    vec4 base = texture(u_inputTexture, uv);
    vec3 color = vec3(texture(u_inputTexture, uv + vec2(bleed, 0.0)).r, base.g, texture(u_inputTexture, uv - vec2(bleed, 0.0)).b);
    color = mix(color, vec3(dot(color, vec3(0.299, 0.587, 0.114))), 0.2 * amount);
    color *= 1.0 - 0.14 * amount * step(0.5, fract(v_texCoord.y * u_resolution.y / lineSpacing));
    float grain = scf_hash(floor(v_texCoord * u_resolution / max(1.0, lineSpacing / 2.0)) + frame * 1.37);
    color += (grain - 0.5) * 0.22 * noise + band * 0.3 * grain;
    color *= vec3(1.04, 1.0, 0.94);
    fragColor = vec4(clamp(color, 0.0, 1.0), base.a);
}`,
  HASH,
);

/** Blocks torn out of place, their channels swapped and their colours crushed, with a stray line now and then. */
const BLOCK_GLITCH = shader(
  `
uniform float amount;
uniform float blockSize;
uniform float seed;
void main() {
    vec2 pixel = v_texCoord * u_resolution;
    vec2 block = floor(pixel / vec2(blockSize * 3.0, blockSize));
    float on = step(1.0 - amount * 0.35, scf_hash(block + seed));
    vec2 shift = (vec2(scf_hash(block * 1.3 + seed), scf_hash(block * 2.1 - seed)) - 0.5) * vec2(blockSize * 6.0, blockSize) * on;
    vec4 base = texture(u_inputTexture, (pixel + shift) / u_resolution);
    vec3 color = base.rgb;
    if (on > 0.5) {
        float swap = scf_hash(block + seed * 7.0);
        color = swap < 0.33 ? color.brg : swap < 0.66 ? color.gbr : color;
        color = floor(color * 4.0 + 0.5) / 4.0;
    }
    float stray = step(0.992 - amount * 0.02, scf_hash(vec2(floor(pixel.y / max(1.0, blockSize * 0.1)), seed)));
    color = mix(color, vec3(scf_hash(vec2(seed, pixel.y))), stray * 0.7);
    fragColor = vec4(color, base.a);
}`,
  HASH,
);

/** An old tube: the picture curved, its lines and its red-green-blue columns showing, darker at the corners. */
const CRT = shader(`
uniform float spacing;
uniform float strength;
uniform float curvature;
void main() {
    vec2 uv = v_texCoord * 2.0 - 1.0;
    uv *= 1.0 + curvature * 0.12 * dot(uv.yx, uv.yx);
    vec2 at = uv * 0.5 + 0.5;
    float alpha = texture(u_inputTexture, v_texCoord).a;
    if (any(lessThan(at, vec2(0.0))) || any(greaterThan(at, vec2(1.0)))) {
        fragColor = vec4(0.0, 0.0, 0.0, alpha);
        return;
    }
    vec4 base = texture(u_inputTexture, at);
    float scan = 0.5 + 0.5 * cos(6.2831853 * v_texCoord.y * u_resolution.y / spacing);
    vec3 color = base.rgb * (1.0 - strength * 0.6 * scan);
    float column = mod(floor(v_texCoord.x * u_resolution.x / max(1.0, spacing * 0.6)), 3.0);
    vec3 mask = vec3(column == 0.0 ? 1.0 : 0.8, column == 1.0 ? 1.0 : 0.8, column == 2.0 ? 1.0 : 0.8);
    color *= mix(vec3(1.0), mask, strength * 0.7) * (1.0 + strength * 0.3);
    color *= clamp(1.0 - curvature * 0.35 * dot(uv, uv), 0.0, 1.0);
    fragColor = vec4(clamp(color, 0.0, 1.0), base.a);
}`);

/** Red one way, blue the other, by `split` pixels - which the CPU makes pulse. */
const RGB_SPLIT = shader(`
uniform vec2 split;
void main() {
    vec2 d = split / u_resolution;
    vec4 base = texture(u_inputTexture, v_texCoord);
    vec4 right = texture(u_inputTexture, v_texCoord + d);
    vec4 left = texture(u_inputTexture, v_texCoord - d);
    fragColor = vec4(right.r, base.g, left.b, max(base.a, max(right.a, left.a)));
}`);

/** A television between stations: snow over the picture and a brighter bar rolling down it. */
const STATIC_NOISE = shader(
  `
uniform float amount;
uniform float grain;
uniform float seed;
void main() {
    vec4 base = texture(u_inputTexture, v_texCoord);
    float snow = scf_hash(floor(v_texCoord * u_resolution / grain) + seed);
    float roll = 1.0 - fract(seed * 0.0173);
    float bar = smoothstep(0.1, 0.0, abs(v_texCoord.y - roll));
    vec3 color = mix(base.rgb, vec3(snow), clamp(amount * 0.8 + bar * amount * 0.4, 0.0, 1.0));
    color *= 1.0 - 0.18 * amount * step(0.5, fract(v_texCoord.y * u_resolution.y / (grain * 2.0)));
    fragColor = vec4(color, base.a);
}`,
  HASH,
);

/** The picture cut into horizontal slices, some slid sideways and tinted. */
const SLICE_GLITCH = shader(
  `
uniform float amount;
uniform float slices;
uniform float seed;
uniform float maxShift;
void main() {
    float slice = floor(v_texCoord.y * slices);
    // Some slices torn at random - and always one, so no moment of it is a clean frame.
    float on = max(step(1.0 - amount * 0.6, scf_hash(vec2(slice + seed * 13.37, seed * 0.71 + 1.3))), step(abs(slice - floor(scf_hash(vec2(seed, 4.1)) * slices)), 0.5) * step(0.01, amount));
    // Each torn slice slides at least a third of the way, one way or the other.
    float pull = scf_hash(vec2(slice * 1.7, seed + 3.0)) * 2.0 - 1.0;
    float shift = sign(pull) * (0.35 + 0.65 * abs(pull)) * maxShift * on / u_resolution.x;
    vec4 base = texture(u_inputTexture, v_texCoord + vec2(shift, 0.0));
    vec3 color = mix(base.rgb, base.rgb * vec3(1.25, 0.8, 1.3), 0.45 * on * scf_hash(vec2(slice, seed + 9.0)));
    fragColor = vec4(clamp(color, 0.0, 1.0), base.a);
}`,
  HASH,
);

/* This app's own: light ------------------------------------------------------------- */

/** What glows: the picture where it is brighter than `threshold`, the rest let go. */
const BRIGHT_PASS = shader(`
uniform float threshold;
void main() {
    vec4 base = texture(u_inputTexture, v_texCoord);
    float light = dot(base.rgb, vec3(0.2126, 0.7152, 0.0722));
    fragColor = vec4(base.rgb * smoothstep(threshold, threshold + 0.2, light), base.a);
}`);

/** The blurred highlights laid over the picture they came from (screen), `intensity` strong. */
const GLOW_COMBINE = shader(`
uniform sampler2D u_original;
uniform float intensity;
void main() {
    vec4 original = texture(u_original, v_texCoord);
    vec3 glow = clamp(texture(u_inputTexture, v_texCoord).rgb * intensity, 0.0, 1.0);
    fragColor = vec4(1.0 - (1.0 - original.rgb) * (1.0 - glow), original.a);
}`);

/** The picture taken toward white by `flash`, which the CPU makes strike in time. */
const FLASH = shader(`
uniform float flash;
uniform vec3 tint;
void main() {
    vec4 base = texture(u_inputTexture, v_texCoord);
    fragColor = vec4(mix(base.rgb, tint, flash), base.a);
}`);

/* This app's own: stylize ------------------------------------------------------------ */

const POSTERIZE = shader(`
uniform float levels;
void main() {
    vec4 base = texture(u_inputTexture, v_texCoord);
    fragColor = vec4(floor(base.rgb * (levels - 1.0) + 0.5) / (levels - 1.0), base.a);
}`);

/** Two colours for the whole picture: the shadows one, the highlights the other. */
const DUOTONE = shader(`
uniform vec3 shadows;
uniform vec3 highlights;
uniform float amount;
void main() {
    vec4 base = texture(u_inputTexture, v_texCoord);
    float light = dot(base.rgb, vec3(0.2126, 0.7152, 0.0722));
    fragColor = vec4(mix(base.rgb, mix(shadows, highlights, smoothstep(0.0, 1.0, light)), amount), base.a);
}`);

/** One half of the picture, and its reflection in place of the other. */
const MIRROR = shader(`
uniform float flip;
uniform float vertical;
void main() {
    vec2 uv = v_texCoord;
    float along = vertical > 0.5 ? 1.0 - uv.y : uv.x;
    if ((flip < 0.5 && along > 0.5) || (flip > 0.5 && along < 0.5)) along = 1.0 - along;
    if (vertical > 0.5) uv.y = 1.0 - along; else uv.x = along;
    fragColor = texture(u_inputTexture, uv);
}`);

/** A wide lens: the middle swells and the corners stay put (or, below zero, pinches in). */
const FISHEYE = shader(`
uniform float strength;
void main() {
    float aspect = u_resolution.x / u_resolution.y;
    vec2 p = (v_texCoord * 2.0 - 1.0) * vec2(aspect, 1.0);
    float corner = aspect * aspect + 1.0;
    vec2 q = p * (1.0 + strength * dot(p, p) * 0.25) / (1.0 + strength * corner * 0.25);
    vec2 uv = q / vec2(aspect, 1.0) * 0.5 + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
        fragColor = vec4(0.0);
        return;
    }
    fragColor = texture(u_inputTexture, uv);
}`);

/* This app's own: hiding a part of the picture ------------------------------------------- */

/**
 * A face, a number plate, a screen: blurred or pixelated inside a box (or the
 * oval in it), with a soft edge, the rest of the picture untouched - and the
 * box can follow the thing as it moves (components/Inspector/CensorFollow).
 * The blur is a disc of 48 reads on a golden-angle spiral, enough to make a
 * face unreadable in one pass; the pixels are the colour of their cell's
 * middle. Outside the box nothing is read twice.
 */
const CENSOR = shader(`
uniform vec2 center;
uniform vec2 halfSize;
uniform float oval;
uniform float feather;
uniform float pixelate;
uniform float amount;
void main() {
    vec2 pixel = v_texCoord * u_resolution;
    vec2 d = (pixel - center) / max(halfSize, vec2(1.0));
    // Inside the box (or the oval in it): 1, falling to 0 across the feather.
    float edge = oval > 0.5 ? length(d) : max(abs(d.x), abs(d.y));
    float reach = feather / max(1.0, min(halfSize.x, halfSize.y));
    float inside = 1.0 - smoothstep(1.0 - reach, 1.0, edge);
    vec4 base = texture(u_inputTexture, v_texCoord);
    if (inside <= 0.0) {
        fragColor = base;
        return;
    }
    vec4 hidden;
    if (pixelate > 0.5) {
        vec2 cell = (floor(pixel / amount) + 0.5) * amount;
        hidden = texture(u_inputTexture, cell / u_resolution);
    } else {
        vec4 sum = vec4(0.0);
        for (float i = 0.0; i < 48.0; i += 1.0) {
            float r = sqrt((i + 0.5) / 48.0) * amount;
            float a = i * 2.39996323;
            vec4 sampled = texture(u_inputTexture, (pixel + vec2(cos(a), sin(a)) * r) / u_resolution);
            sampled.rgb *= sampled.a;
            sum += sampled;
        }
        hidden = sum / 48.0;
        hidden.rgb /= hidden.a + 0.00001;
    }
    fragColor = mix(base, hidden, inside);
}`);

/* The CPU side of the moving ones ------------------------------------------------------ */

const fract = (value: number): number => value - Math.floor(value);
const hash1 = (value: number): number => fract(Math.sin(value * 127.1 + 311.7) * 43758.5453);
/** Smooth noise in -1..1: the same for the same time, so a frame looks the same in the viewer and the export. */
const smoothNoise = (x: number, seed: number): number => {
  const i = Math.floor(x);
  const t = x - i;
  const u = t * t * (3 - 2 * t);
  return (hash1(i + seed * 57.3) * (1 - u) + hash1(i + 1 + seed * 57.3) * u) * 2 - 1;
};

/** A camera's wander at `seconds`: `speed` changes a second, two octaves, `intensity` px and `turn` degrees at most. */
function cameraMotion(seconds: number, intensity: number, speed: number, turn: number, context: PassContext) {
  const t = seconds * speed;
  const wander = (seed: number): number => 0.7 * smoothNoise(t, seed) + 0.3 * smoothNoise(t * 2.3, seed + 11);
  const reach = px(intensity, context);
  const radians = (turn * Math.PI) / 180;
  // Enough enlargement that the frame never shows an edge as it moves and turns.
  const zoom = 1 + (2 * reach) / context.height + Math.abs(Math.sin(radians)) * (context.width / context.height);
  return {
    offset: [reach * wander(1), reach * wander(2)],
    angle: radians * wander(3),
    zoom,
    center: [context.width / 2, context.height / 2],
  };
}

/** A hue (degrees) as a bright, saturated colour. */
const hueColour = (degrees: number): [number, number, number] => {
  const h = fract(degrees / 360) * 6;
  const channel = (offset: number): number => Math.min(1, Math.max(0, Math.abs(fract((h + offset) / 6) * 6 - 3) - 1));
  return [channel(0), channel(4), channel(2)];
};

export interface PassContext {
  width: number;
  height: number;
  /** Seconds into the timeline, for effects that move by themselves. */
  seconds: number;
}

export interface EffectPass {
  /** The fragment shader; the same text is compiled once whatever uses it. */
  source: string;
  uniforms(values: Record<string, number>, context: PassContext): UniformValues;
  /**
   * Keep a copy of what this pass reads, for a later pass of the same effect
   * that reads it as `u_original` (sharpen's blend, edge work's alpha).
   */
  keep?: boolean;
  /** Reads the copy the last `keep` pass made, as `u_original`. */
  original?: boolean;
}

/** Pixels of a 1080-line frame, in this frame's pixels. */
const px = (value: number, context: PassContext): number => (value * context.height) / 1080;

/** A position across the frame, top-left origin (as the inspector shows it), in texture pixels (bottom-left). */
const pointPx = (x: number, y: number, context: PassContext): [number, number] => [x * context.width, (1 - y) * context.height];

const blurPasses = (radius: (values: Record<string, number>) => number, keepFirst = false, maxTaps = 16): EffectPass[] => {
  // At most 16 a side (30 used to be): past that the reads are further apart
  // than a pixel and the bilinear filter blends between them - the same blur,
  // half the reads of a wide one.
  const taps = (r: number): number => Math.min(maxTaps, Math.max(1, Math.ceil(r)));
  return [
    {
      source: TRIANGLE_BLUR,
      keep: keepFirst,
      uniforms: (values, context) => {
        const r = px(radius(values), context);
        return { delta: [r / context.width, 0], taps: taps(r) };
      },
    },
    {
      source: TRIANGLE_BLUR,
      uniforms: (values, context) => {
        const r = px(radius(values), context);
        return { delta: [0, r / context.height], taps: taps(r) };
      },
    },
  ];
};

const tiltPass = (perpendicular: boolean): EffectPass => ({
  source: TILT_SHIFT,
  uniforms: (values, context) => {
    // The focus line crosses the frame at `position` (from the top), turned by `angle`.
    const radians = (values.angle * Math.PI) / 180;
    const along: [number, number] = [Math.cos(radians), -Math.sin(radians)];
    const [cx, cy] = pointPx(0.5, values.position, context);
    const reach = context.width;
    const start = [cx - along[0] * reach, cy - along[1] * reach];
    const end = [cx + along[0] * reach, cy + along[1] * reach];
    return {
      blurRadius: px(values.blur, context),
      gradientRadius: px(values.falloff, context),
      start,
      end,
      delta: perpendicular ? [-along[1], along[0]] : along,
    };
  },
});

/** Each effect's passes, by type. */
export const EFFECT_PASSES: Record<string, readonly EffectPass[]> = {
  brightnessContrast: [{ source: BRIGHTNESS_CONTRAST, uniforms: (v) => ({ brightness: v.brightness, contrast: v.contrast }) }],
  hueSaturation: [{ source: HUE_SATURATION, uniforms: (v) => ({ hue: v.hue, saturation: v.saturation }) }],
  vibrance: [{ source: VIBRANCE, uniforms: (v) => ({ amount: v.amount }) }],
  sepia: [{ source: SEPIA, uniforms: (v) => ({ amount: v.amount }) }],
  gaussianBlur: blurPasses((v) => v.radius),
  // Two passes instead of one of 41 reads: 12 along the whole streak, then 8
  // along a twelfth of it, which fill the first's gaps - 22 reads, smoother.
  zoomBlur: [
    {
      source: ZOOM_BLUR,
      uniforms: (v, c) => ({ center: pointPx(v.centerX, v.centerY, c), strength: (v.strength * 12) / 13, taps: 12 }),
    },
    {
      source: ZOOM_BLUR,
      uniforms: (v, c) => ({ center: pointPx(v.centerX, v.centerY, c), strength: v.strength / 13, taps: 8 }),
    },
  ],
  tiltShift: [tiltPass(false), tiltPass(true)],
  unsharpMask: [
    ...blurPasses((v) => v.radius, true),
    { source: UNSHARP_COMBINE, original: true, uniforms: (v) => ({ strength: v.strength }) },
  ],
  // glfx.js runs it twice, for a stronger result.
  denoise: [
    { source: DENOISE, uniforms: (v) => ({ exponent: v.smoothing, axis: [1, 0] }) },
    { source: DENOISE, uniforms: (v) => ({ exponent: v.smoothing, axis: [0, 1] }) },
    { source: DENOISE, uniforms: (v) => ({ exponent: v.smoothing, axis: [1, 0] }) },
    { source: DENOISE, uniforms: (v) => ({ exponent: v.smoothing, axis: [0, 1] }) },
  ],
  swirl: [
    {
      source: SWIRL,
      uniforms: (v, c) => ({ center: pointPx(v.centerX, v.centerY, c), radius: v.radius * c.height, angle: (v.angle * Math.PI) / 180 }),
    },
  ],
  bulgePinch: [
    {
      source: BULGE_PINCH,
      uniforms: (v, c) => ({ center: pointPx(v.centerX, v.centerY, c), radius: v.radius * c.height, strength: v.strength }),
    },
  ],
  chromaticAberration: [
    {
      source: CHROMATIC_ABERRATION,
      uniforms: (v, c) => {
        const radians = (v.angle * Math.PI) / 180;
        return { amount: px(v.amount, c), radial: v.radial, direction: [Math.cos(radians), Math.sin(radians)] };
      },
    },
  ],
  glitch: [
    {
      source: GLITCH,
      uniforms: (v, c) => ({
        amount: v.amount,
        blockSize: Math.max(1, px(v.blockSize, c)),
        shift: px(v.shift, c),
        // A new glitch `speed` times a second; at 0 it holds one.
        seed: v.speed > 0 ? Math.floor(c.seconds * v.speed) % 997 : 0,
      }),
    },
  ],
  ink: [{ source: INK, uniforms: (v) => ({ strength: v.strength ** 5 }) }],
  edgeWork: [
    { source: EDGE_WORK_1, keep: true, uniforms: (v, c) => ({ delta: [px(v.radius, c) / c.width, 0] }) },
    { source: EDGE_WORK_2, original: true, uniforms: (v, c) => ({ delta: [0, px(v.radius, c) / c.height] }) },
  ],
  hexagonalPixelate: [{ source: HEXAGONAL_PIXELATE, uniforms: (v, c) => ({ center: pointPx(0.5, 0.5, c), scale: Math.max(1, px(v.size, c)) }) }],
  dotScreen: [
    {
      source: DOT_SCREEN,
      uniforms: (v, c) => ({ center: pointPx(0.5, 0.5, c), angle: (v.angle * Math.PI) / 180, scale: Math.PI / Math.max(0.5, px(v.size, c)) }),
    },
  ],
  colorHalftone: [
    {
      source: COLOR_HALFTONE,
      uniforms: (v, c) => ({ center: pointPx(0.5, 0.5, c), angle: (v.angle * Math.PI) / 180, scale: Math.PI / Math.max(0.5, px(v.size, c)) }),
    },
  ],
  filmGrain: [
    {
      source: FILM_GRAIN,
      uniforms: (v, c) => ({
        amount: v.amount,
        grain: Math.max(1, px(v.size, c)),
        // A new pattern each frame: the frame's time at 1/1000 s steps is a fine seed.
        seed: Math.round(c.seconds * 1000) % 251,
        colored: v.color,
      }),
    },
  ],
  lightLeak: [
    {
      source: LIGHT_LEAK,
      uniforms: (v, c) => ({ intensity: v.intensity, hue: v.hue / 360, position: v.position, spread: v.spread, time: c.seconds * v.speed * 4 }),
    },
  ],
  /* Camera: the frame moves */
  cameraShake: [
    { source: CAMERA, uniforms: (v, c) => cameraMotion(c.seconds, v.intensity, v.speed, v.rotation, c) },
  ],
  handheld: [
    { source: CAMERA, uniforms: (v, c) => cameraMotion(c.seconds, v.intensity, v.speed, v.rotation, c) },
  ],
  zoomPulse: [
    {
      source: CAMERA,
      uniforms: (v, c) => {
        // A punch on each beat, eased back out before the next.
        const phase = fract(c.seconds * v.rate);
        return { offset: [0, 0], angle: 0, zoom: 1 + v.amount * Math.exp(-phase * 7), center: pointPx(v.centerX, v.centerY, c) };
      },
    },
  ],
  /* Glitch */
  vhs: [
    {
      source: VHS,
      uniforms: (v, c) => ({ amount: v.amount, noise: v.noise, tracking: v.tracking, time: c.seconds, lineSpacing: Math.max(1, px(3, c)) }),
    },
  ],
  blockGlitch: [
    {
      source: BLOCK_GLITCH,
      uniforms: (v, c) => ({ amount: v.amount, blockSize: Math.max(2, px(v.blockSize, c)), seed: v.speed > 0 ? Math.floor(c.seconds * v.speed) % 997 : 0 }),
    },
  ],
  crt: [{ source: CRT, uniforms: (v, c) => ({ spacing: Math.max(1.5, px(v.spacing, c)), strength: v.strength, curvature: v.curvature }) }],
  rgbSplit: [
    {
      source: RGB_SPLIT,
      uniforms: (v, c) => {
        const radians = (v.angle * Math.PI) / 180;
        const pulse = v.speed > 0 ? 0.35 + 0.65 * Math.abs(smoothNoise(c.seconds * v.speed, 5)) : 1;
        const reach = px(v.amount, c) * pulse;
        return { split: [Math.cos(radians) * reach, Math.sin(radians) * reach] };
      },
    },
  ],
  staticNoise: [
    { source: STATIC_NOISE, uniforms: (v, c) => ({ amount: v.amount, grain: Math.max(1, px(v.size, c)), seed: Math.round(c.seconds * 30) % 9973 }) },
  ],
  sliceGlitch: [
    {
      source: SLICE_GLITCH,
      uniforms: (v, c) => ({ amount: v.amount, slices: v.slices, seed: v.speed > 0 ? Math.floor(c.seconds * v.speed) % 997 : 0, maxShift: px(120, c) * v.amount }),
    },
  ],
  /* Light */
  glow: [
    { source: BRIGHT_PASS, keep: true, uniforms: (v) => ({ threshold: v.threshold }) },
    // A glow is soft by nature: six reads a side, the bilinear filter between them.
    ...blurPasses((v) => v.radius, false, 6),
    { source: GLOW_COMBINE, original: true, uniforms: (v) => ({ intensity: v.intensity }) },
  ],
  flash: [
    {
      source: FLASH,
      uniforms: (v, c) => {
        const phase = fract(c.seconds * v.rate);
        return { flash: v.intensity * Math.max(0, 1 - phase * 5), tint: [1, 1, 1] };
      },
    },
  ],
  radialBlur: [
    {
      source: RADIAL_BLUR,
      uniforms: (v, c) => ({ center: pointPx(v.centerX, v.centerY, c), strength: v.strength, taps: 16 }),
    },
  ],
  bevel: [
    {
      source: BEVEL,
      uniforms: (v, c) => ({ amount: v.amount, size: Math.max(1, px(v.size, c)), angle: v.angle }),
    },
  ],
  /* Overlays: things in front of the picture */
  snow: [
    {
      source: SNOW,
      uniforms: (v, c) => ({ amount: v.amount, size: v.size, speed: v.speed, wind: v.wind, time: c.seconds }),
    },
  ],
  rain: [
    {
      source: RAIN,
      uniforms: (v, c) => ({ amount: v.amount, speed: v.speed, angle: v.angle, streakLength: v.streakLength, time: c.seconds }),
    },
  ],
  confetti: [
    {
      source: CONFETTI,
      uniforms: (v, c) => ({ amount: v.amount, size: v.size, speed: v.speed, time: c.seconds }),
    },
  ],
  bokeh: [
    {
      source: BOKEH,
      uniforms: (v, c) => ({ amount: v.amount, size: v.size, speed: v.speed, hue: v.hue / 360, time: c.seconds }),
    },
  ],
  sparkle: [
    {
      source: SPARKLE,
      uniforms: (v, c) => ({ amount: v.amount, size: v.size, speed: v.speed, time: c.seconds }),
    },
  ],
  filmDust: [
    {
      source: FILM_DUST,
      uniforms: (v, c) => ({ amount: v.amount, scratches: v.scratches, rate: v.rate, time: c.seconds }),
    },
  ],
  /* Stylize */
  posterize: [{ source: POSTERIZE, uniforms: (v) => ({ levels: Math.max(2, Math.round(v.levels)) }) }],
  duotone: [{ source: DUOTONE, uniforms: (v) => ({ shadows: hueColour(v.shadowHue).map((x) => x * 0.25), highlights: hueColour(v.highlightHue).map((x) => 0.55 + x * 0.45), amount: v.amount }) }],
  mirror: [{ source: MIRROR, uniforms: (v) => ({ flip: v.flip, vertical: v.vertical }) }],
  fisheye: [{ source: FISHEYE, uniforms: (v) => ({ strength: v.strength }) }],
  censor: [
    {
      source: CENSOR,
      uniforms: (v, c) => ({
        center: pointPx(v.centerX, v.centerY, c),
        halfSize: [(v.width * c.width) / 2, (v.height * c.height) / 2],
        oval: v.round,
        feather: px(v.feather, c),
        pixelate: v.pixelate,
        amount: Math.max(1, px(v.amount, c)),
      }),
    },
  ],
};
