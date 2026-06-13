/**
 * midiEngine.js
 * ─────────────
 * Web MIDI connection layer. Requests access, tracks keyboard devices,
 * and emits normalized note events for the rest of the application.
 *
 * This module handles LIVE input from your Roland keyboard only.
 * It does not assign left/right hand — USB MIDI note events carry
 * pitch + velocity, not hand identity. Hand isolation for lessons
 * comes from midiParser.js when importing .mid files.
 *
 * Public API
 *   connect()              → Promise<boolean>
 *   disconnect()
 *   getConnectedDevices()  → MIDIInput[]
 *   getActiveNotes()       → Set<number>
 *   midiToNoteName(note)   → string  (e.g. 60 → "C4")
 *   on(event, handler)     → unsubscribe fn
 *
 * Events (via on())
 *   "ready"        { inputs: MIDIInput[] }
 *   "connect"      { port: MIDIInput }
 *   "disconnect"   { port: MIDIInput }
 *   "noteon"       { note, velocity, name, device, timestamp }
 *   "noteoff"      { note, velocity, name, device, timestamp }
 *   "error"        { message: string }
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** @type {MIDIAccess | null} */
let midiAccess = null;

/** @type {Map<string, Function>} */
const listeners = new Map();

/** Currently held notes (MIDI 0–127). */
const activeNotes = new Set();

/** Keywords that suggest a physical keyboard (Roland E-X10, etc.). */
const KEYBOARD_HINTS = [
  'roland', 'keyboard', 'piano', 'keys', 'midi controller',
  'synthesizer', 'synth', 'digital piano', 'stage', 'arranger',
];

/**
 * Subscribe to a midiEngine event.
 * @param {string} event
 * @param {(detail: object) => void} handler
 * @returns {() => void} unsubscribe
 */
export function on(event, handler) {
  const key = `${event}:${listeners.size}`;
  listeners.set(key, handler);
  return () => listeners.delete(key);
}

/**
 * @param {string} event
 * @param {object} detail
 */
function emit(event, detail = {}) {
  for (const [key, handler] of listeners) {
    if (key.startsWith(`${event}:`)) {
      try {
        handler(detail);
      } catch (err) {
        console.error(`[midiEngine] handler error for "${event}":`, err);
      }
    }
  }
}

/**
 * Convert a MIDI note number (0–127) to a pitch name like "C4".
 * @param {number} note
 * @returns {string}
 */
export function midiToNoteName(note) {
  const octave = Math.floor(note / 12) - 1;
  const name = NOTE_NAMES[((note % 12) + 12) % 12];
  return `${name}${octave}`;
}

/**
 * Heuristic: is this input port likely a keyboard?
 * @param {MIDIInput} input
 */
function isLikelyKeyboard(input) {
  const label = (input.name || '').toLowerCase();
  return KEYBOARD_HINTS.some((hint) => label.includes(hint));
}

/**
 * @returns {Set<number>}
 */
export function getActiveNotes() {
  return new Set(activeNotes);
}

/**
 * @returns {MIDIInput[]}
 */
export function getConnectedDevices() {
  if (!midiAccess) return [];
  return [...midiAccess.inputs.values()].filter((port) => port.state === 'connected');
}

/**
 * Attach listeners to a single MIDI input port.
 * @param {MIDIInput} input
 */
function bindInput(input) {
  input.onmidimessage = (event) => handleMidiMessage(event, input);
}

/**
 * Parse raw MIDI bytes and emit note events.
 * @param {MIDIMessageEvent} event
 * @param {MIDIInput} device
 */
function handleMidiMessage(event, device) {
  const [status, data1, data2 = 0] = event.data;
  const command = status & 0xf0;

  // Note On (velocity > 0) or Note Off (velocity 0 on channel voice msg)
  if (command === 0x90 || command === 0x80) {
    const note = data1;
    const velocity = data2;
    const isNoteOn = command === 0x90 && velocity > 0;
    const payload = {
      note,
      velocity,
      name: midiToNoteName(note),
      device: device.name || 'Unknown device',
      timestamp: event.timeStamp,
    };

    if (isNoteOn) {
      activeNotes.add(note);
      emit('noteon', payload);
    } else {
      activeNotes.delete(note);
      emit('noteoff', payload);
    }
  }
}

/**
 * Wire up state-change callbacks on the MIDIAccess object.
 * @param {MIDIAccess} access
 */
function wireAccess(access) {
  access.onstatechange = (event) => {
    const port = /** @type {MIDIInput} */ (event.port);
    if (port.type !== 'input') return;

    if (port.state === 'connected') {
      bindInput(port);
      emit('connect', { port });
    } else {
      emit('disconnect', { port });
    }
  };
}

/**
 * Request Web MIDI access and bind all currently connected inputs.
 * @returns {Promise<boolean>}
 */
export async function connect() {
  if (!navigator.requestMIDIAccess) {
    const message = 'Web MIDI API is not supported in this browser.';
    emit('error', { message });
    return false;
  }

  try {
    midiAccess = await navigator.requestMIDIAccess({ sysex: false });
    wireAccess(midiAccess);

    const inputs = getConnectedDevices();
    inputs.forEach(bindInput);

    // Prefer keyboard-like devices in the ready payload ordering
    inputs.sort((a, b) => {
      const aKey = isLikelyKeyboard(a) ? 0 : 1;
      const bKey = isLikelyKeyboard(b) ? 0 : 1;
      return aKey - bKey;
    });

    emit('ready', { inputs });
    return true;
  } catch (err) {
    emit('error', { message: err.message || 'Failed to access MIDI devices.' });
    return false;
  }
}

/**
 * Release references (does not revoke browser permission).
 */
export function disconnect() {
  if (!midiAccess) return;

  for (const input of midiAccess.inputs.values()) {
    input.onmidimessage = null;
  }
  midiAccess.onstatechange = null;
  midiAccess = null;
  activeNotes.clear();
}

/**
 * Return the first connected keyboard-like device name, or any input name.
 * @returns {string | null}
 */
export function getPrimaryDeviceName() {
  const devices = getConnectedDevices();
  const keyboard = devices.find(isLikelyKeyboard);
  return (keyboard || devices[0])?.name ?? null;
}
