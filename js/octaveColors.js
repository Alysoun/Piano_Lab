/**
 * octaveColors.js
 * ───────────────
 * Shared octave color palette for 3D blocks, queue chips, and key hints.
 * Beginners orient by color: same octave = same hue everywhere.
 *
 *   C2–B2  blue
 *   C3–B3  green
 *   C4–B4  yellow
 *   C5–B5  orange
 *   C6–B6  pink
 *   C7+    purple
 */

/** @typedef {{ hex: number, css: string, label: string }} OctaveStyle */

/** @type {Record<number, OctaveStyle>} */
export const OCTAVE_PALETTE = {
  2: { hex: 0x4f8cff, css: 'octave--2', label: 'C2–B2' },
  3: { hex: 0x3dd68c, css: 'octave--3', label: 'C3–B3' },
  4: { hex: 0xf0c14b, css: 'octave--4', label: 'C4–B4' },
  5: { hex: 0xff9a4d, css: 'octave--5', label: 'C5–B5' },
  6: { hex: 0xe86cff, css: 'octave--6', label: 'C6–B6' },
  7: { hex: 0x9b7cff, css: 'octave--7', label: 'C7+' },
};

const FALLBACK = OCTAVE_PALETTE[4];

/**
 * @param {number} midi 0–127
 * @returns {number}
 */
export function getOctave(midi) {
  return Math.floor(midi / 12) - 1;
}

/**
 * @param {number} midi
 * @returns {OctaveStyle}
 */
export function getOctaveStyle(midi) {
  const octave = getOctave(midi);
  return OCTAVE_PALETTE[octave] ?? FALLBACK;
}

/**
 * @param {number} midi
 * @returns {number} THREE.js hex color
 */
export function getOctaveHex(midi) {
  return getOctaveStyle(midi).hex;
}

/**
 * @param {number} midi
 * @returns {string} CSS class suffix e.g. "octave--4"
 */
export function getOctaveClass(midi) {
  return getOctaveStyle(midi).css;
}
