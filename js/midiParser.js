/**
 * midiParser.js
 * ─────────────
 * Parses .mid files, preserves absolute note timing, and builds timeline groups.
 *
 * Every ParsedNote keeps true startTime + duration (seconds from track start).
 * Timeline groups (steps) are chord clusters for wait-for-input; 3D uses raw notes.
 */

import { Midi } from '@tonejs/midi';

/** @typedef {'both' | 'left' | 'right'} HandFilter */

/**
 * @typedef {Object} ParsedNote
 * @property {number} midi
 * @property {number} startTime  Absolute seconds from song start
 * @property {number} duration   Seconds
 * @property {string} name
 * @property {number} velocity
 * @property {HandFilter} hand
 * @property {number} trackIndex
 */

/**
 * @typedef {Object} NoteDetail
 * @property {number} midi
 * @property {number} startTime
 * @property {number} duration
 * @property {string} [name]
 */

/**
 * @typedef {Object} TimelineGroup
 * @property {number[]} notes
 * @property {NoteDetail[]} noteDetails
 * @property {number} startTime
 * @property {number} duration
 * @property {string} label
 */

/**
 * @typedef {Object} ParsedMidi
 * @property {string} name
 * @property {number} duration
 * @property {ParsedTrack[]} tracks
 * @property {ParsedNote[]} notes
 * @property {TimelineGroup[]} steps
 * @property {'tracks' | 'pitch' | 'mixed'} splitMethod
 * @property {string[]} skippedTracks
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SPLIT_PITCH = 60;
const PIANO_LOW = 21;
const PIANO_HIGH = 108;
const CHORD_TOLERANCE = 0.03;

const LEFT_HINTS = /\b(left|lh|l\.?hand|left.?hand|bass\s*stave|lower)\b/i;
const RIGHT_HINTS = /\b(right|rh|r\.?hand|right.?hand|treble|upper|melody|lead|solo)\b/i;
const SKIP_TRACK = /\b(drum|drums|kit|percussion|perc|bass\s*guitar|^bass$|electric\s*bass|guitar|violin|viola|cello|contrabass|strings|string\s*ensemble|brass|trumpet|trombone|horn|sax|woodwind|flute|clarinet|oboe|vocal|voice|choir|fx|sfx|effect|metronome|click)\b/i;
const PIANO_TRACK = /\b(piano|grand|acoustic\s*grand|electric\s*piano|rhodes|wurlitzer|epiano|e\.?\s*piano|keyboard|keys|classic|pno)\b/i;

function midiToName(midi) {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[midi % 12]}${octave}`;
}

function handFromTrackName(name) {
  const n = name || '';
  if (LEFT_HINTS.test(n)) return 'left';
  if (RIGHT_HINTS.test(n)) return 'right';
  return null;
}

function trackLabel(track) {
  return (track.name || track.instrument?.name || '').trim();
}

function isPianoProgram(track) {
  const num = track.instrument?.number;
  return num !== undefined && num >= 0 && num <= 7;
}

function isPercussionChannel(track) {
  return track.channel === 9 || track.instrument?.percussion === true;
}

function classifyTrackRole(track, notes) {
  const label = trackLabel(track);
  const combined = `${label} ${track.instrument?.family || ''}`;

  if (!notes.length) return 'skip';
  if (isPercussionChannel(track)) return 'skip';
  if (SKIP_TRACK.test(combined)) return 'skip';

  const inRange = notes.filter((n) => n.midi >= PIANO_LOW && n.midi <= PIANO_HIGH);
  if (inRange.length < Math.max(3, notes.length * 0.4)) return 'skip';

  if (PIANO_TRACK.test(combined) || isPianoProgram(track)) return 'piano';
  if (track.instrument?.family === 'piano') return 'piano';

  const avg = inRange.reduce((s, n) => s + n.midi, 0) / inRange.length;
  if (inRange.length >= 8 && avg >= 36 && avg <= 96 && !SKIP_TRACK.test(label)) return 'piano';

  return 'skip';
}

function assignPianoHands(pianoTracks) {
  for (const track of pianoTracks) {
    const named = handFromTrackName(track.name);
    if (named) track.hand = named;
  }

  const unassigned = pianoTracks.filter((t) => t.hand === 'both' && t.noteCount > 0);
  if (unassigned.length < 2) return;

  const sorted = [...unassigned].sort((a, b) => a.avgPitch - b.avgPitch);
  const mid = Math.floor(sorted.length / 2);
  sorted.forEach((t, i) => {
    if (t.hand === 'both') t.hand = i < mid ? 'left' : 'right';
  });
}

function extractTracks(midi) {
  /** @type {ParsedTrack[]} */
  const allTracks = [];
  /** @type {string[]} */
  const skippedTracks = [];

  midi.tracks.forEach((track, index) => {
    const notes = track.notes.map((note) => ({
      midi: note.midi,
      startTime: note.time,
      duration: Math.max(0.01, note.duration),
      name: note.name || midiToName(note.midi),
      velocity: Math.round(note.velocity * 127),
      hand: /** @type {HandFilter} */ ('both'),
      trackIndex: index,
    }));

    const name = trackLabel(track) || `Track ${index + 1}`;
    if (classifyTrackRole(track, notes) === 'skip') {
      if (notes.length) skippedTracks.push(name);
      return;
    }

    allTracks.push({
      index,
      name,
      hand: handFromTrackName(name) ?? 'both',
      role: 'piano',
      notes,
      noteCount: notes.length,
      avgPitch: notes.reduce((s, n) => s + n.midi, 0) / notes.length,
    });
  });

  if (!allTracks.length) {
    let best = null;
    let bestScore = 0;
    midi.tracks.forEach((track, index) => {
      if (!track.notes.length) return;
      const score = track.notes.filter((n) => n.midi >= 36 && n.midi <= 96).length;
      if (score > bestScore) {
        bestScore = score;
        best = { track, index };
      }
    });
    if (best) {
      const parsed = best.track.notes.map((note) => ({
        midi: note.midi,
        startTime: note.time,
        duration: Math.max(0.01, note.duration),
        name: note.name || midiToName(note.midi),
        velocity: Math.round(note.velocity * 127),
        hand: /** @type {HandFilter} */ ('both'),
        trackIndex: best.index,
      }));
      allTracks.push({
        index: best.index,
        name: trackLabel(best.track) || 'Melody',
        hand: 'both',
        role: 'piano',
        notes: parsed,
        noteCount: parsed.length,
        avgPitch: parsed.reduce((s, n) => s + n.midi, 0) / parsed.length,
      });
    }
  }

  assignPianoHands(allTracks);
  for (const track of allTracks) {
    if (track.hand === 'both') continue;
    for (const note of track.notes) note.hand = track.hand;
  }

  return { tracks: allTracks, skippedTracks };
}

function assignHandsBySplitPitch(notes) {
  for (const note of notes) {
    if (note.hand === 'both') {
      note.hand = note.midi < SPLIT_PITCH ? 'left' : 'right';
    }
  }
}

function flattenNotes(tracks) {
  const all = tracks.flatMap((t) => t.notes);
  if (all.some((n) => n.hand === 'both')) assignHandsBySplitPitch(all);
  all.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
  return all;
}

/**
 * @param {ParsedNote[]} notes
 * @param {HandFilter} hand
 */
export function filterNotesByHand(notes, hand) {
  if (hand === 'both') return notes;
  return notes.filter((n) => n.hand === hand);
}

/**
 * Group simultaneous notes into wait-for-input targets (preserves per-note timing).
 * @param {ParsedNote[]} notes
 */
export function notesToTimelineGroups(notes, tolerance = CHORD_TOLERANCE) {
  if (!notes.length) return [];

  /** @type {TimelineGroup[]} */
  const groups = [];
  let cluster = [notes[0]];

  for (let i = 1; i < notes.length; i += 1) {
    const note = notes[i];
    if (Math.abs(note.startTime - cluster[0].startTime) <= tolerance) {
      cluster.push(note);
    } else {
      groups.push(groupFromCluster(cluster));
      cluster = [note];
    }
  }
  groups.push(groupFromCluster(cluster));
  return groups;
}

/**
 * @param {ParsedNote[]} cluster
 * @returns {TimelineGroup}
 */
function groupFromCluster(cluster) {
  const noteDetails = cluster.map((n) => ({
    midi: n.midi,
    startTime: n.startTime,
    duration: n.duration,
    name: n.name,
  }));

  const pitches = [...new Set(cluster.map((n) => n.midi))].sort((a, b) => a - b);
  const label = pitches
    .map((p) => cluster.find((n) => n.midi === p)?.name ?? midiToName(p))
    .join(' + ');

  return {
    notes: pitches,
    noteDetails,
    startTime: cluster[0].startTime,
    duration: Math.max(...cluster.map((n) => n.duration)),
    label,
  };
}

/** @deprecated alias */
export function buildStepsForHand(parsed, hand = 'both') {
  return notesToTimelineGroups(filterNotesByHand(parsed.notes, hand));
}

/**
 * Individual notes for 3D runway (true rhythm + duration per note).
 * @param {ParsedMidi} parsed
 * @param {HandFilter} [hand='both']
 */
export function buildTimelineForHand(parsed, hand = 'both') {
  return filterNotesByHand(parsed.notes, hand).map((n) => ({
    midi: n.midi,
    startTime: n.startTime,
    duration: n.duration,
    name: n.name,
  }));
}

export function getHandAvailability(parsed) {
  const leftNotes = filterNotesByHand(parsed.notes, 'left');
  const rightNotes = filterNotesByHand(parsed.notes, 'right');
  const leftGroups = notesToTimelineGroups(leftNotes);
  const rightGroups = notesToTimelineGroups(rightNotes);

  return {
    hasLeft: leftNotes.length > 0,
    hasRight: rightNotes.length > 0,
    hasBoth: leftNotes.length > 0 && rightNotes.length > 0,
    leftNoteCount: leftNotes.length,
    rightNoteCount: rightNotes.length,
    leftSteps: leftGroups.length,
    rightSteps: rightGroups.length,
    splitMethod: parsed.splitMethod,
    summary: getHandSummary(parsed),
    skippedTracks: parsed.skippedTracks ?? [],
  };
}

export function getHandSummary(parsed) {
  const piano = parsed.tracks.filter((t) => t.role === 'piano' && t.noteCount > 0);
  const left = piano.filter((t) => t.hand === 'left');
  const right = piano.filter((t) => t.hand === 'right');

  if (left.length && right.length) {
    return `${left.map((t) => t.name).join(', ')} (L) · ${right.map((t) => t.name).join(', ')} (R)`;
  }
  if (left.length === 1 && right.length === 0 && piano.length === 1) {
    return `${piano[0].name} — split at middle C (${midiToName(SPLIT_PITCH)})`;
  }
  if (parsed.splitMethod === 'pitch') {
    return `Piano — pitch split at ${midiToName(SPLIT_PITCH)}`;
  }
  if (piano.length) return piano.map((t) => t.name).join(', ');
  return 'Piano notes';
}

export function parseMidiBuffer(buffer, fileName = 'Custom MIDI') {
  const midi = new Midi(buffer);
  const { tracks, skippedTracks } = extractTracks(midi);
  const notes = flattenNotes(tracks);

  const namedHands = tracks.filter((t) => t.hand === 'left' || t.hand === 'right');
  const splitMethod =
    namedHands.length >= 2 ? 'tracks' :
    namedHands.length === 1 ? 'mixed' : 'pitch';

  const steps = notesToTimelineGroups(notes);

  return {
    name: midi.name || fileName.replace(/\.(mid|midi)$/i, ''),
    duration: midi.duration,
    tracks,
    notes,
    steps,
    splitMethod,
    skippedTracks,
  };
}

export async function parseMidiFile(file) {
  const buffer = await file.arrayBuffer();
  return parseMidiBuffer(buffer, file.name);
}

export function initUploader(inputEl, callbacks) {
  inputEl.addEventListener('change', async () => {
    const file = inputEl.files?.[0];
    if (!file) return;

    callbacks.onLoading?.();

    try {
      const result = await parseMidiFile(file);
      if (!result.notes.length) {
        callbacks.onError('No piano notes found — file may be drums-only or unsupported.');
        return;
      }
      callbacks.onParsed(result);
    } catch (err) {
      callbacks.onError(err.message || 'Failed to parse MIDI file.');
    } finally {
      inputEl.value = '';
    }
  });
}
