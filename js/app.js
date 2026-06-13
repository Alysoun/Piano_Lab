/**
 * app.js
 * ──────
 * Application bootstrapper. Wires midiEngine, lessonEngine, and midiParser
 * to the DOM. Renders the virtual keyboard and keeps UI state in sync.
 *
 * Hands-free flow:
 *   1. Auto-connect MIDI on load
 *   2. Play any key while lesson is loaded → starts automatically
 *   3. Steps advance via keyboard only
 *   4. Song auto-loops on complete (no mouse needed)
 */

import * as midiEngine from './midiEngine.js';
import * as lessonEngine from './lessonEngine.js';
import {
  initUploader,
  buildStepsForHand,
  buildTimelineForHand,
  getHandSummary,
  getHandAvailability,
} from './midiParser.js';
import { createPiano3D } from './piano3d.js';
import { getOctaveClass } from './octaveColors.js';

// ── Keyboard layout (61 keys: C2–C7, matches Roland E-X10) ───────────────

const FIRST_NOTE = 36;
const KEY_COUNT = 61;
const LAST_NOTE = FIRST_NOTE + KEY_COUNT - 1;

/** @typedef {'both' | 'left' | 'right'} HandFilter */

// ── DOM references ─────────────────────────────────────────────────────────

const dom = {
  btnMidiConnect: document.getElementById('btn-midi-connect'),
  midiStatus: document.getElementById('midi-status'),
  midiDevice: document.getElementById('midi-device'),
  lastNote: document.getElementById('last-note'),
  lastVelocity: document.getElementById('last-velocity'),
  lessonSelect: document.getElementById('lesson-select'),
  lessonDescription: document.getElementById('lesson-description'),
  lessonStepLabel: document.getElementById('lesson-step-label'),
  lessonProgressBar: document.getElementById('lesson-progress-bar'),
  lessonPrompt: document.getElementById('lesson-prompt'),
  btnLessonStart: document.getElementById('btn-lesson-start'),
  btnLessonReset: document.getElementById('btn-lesson-reset'),
  modePractice: document.getElementById('mode-practice'),
  modeLearn: document.getElementById('mode-learn'),
  handBoth: document.getElementById('hand-both'),
  handLeft: document.getElementById('hand-left'),
  handRight: document.getElementById('hand-right'),
  handStatus: document.getElementById('hand-status'),
  handPathStatus: document.getElementById('hand-path-status'),
  statSteps: document.getElementById('stat-steps'),
  statCompletion: document.getElementById('stat-completion'),
  statFirstTry: document.getElementById('stat-first-try'),
  statStreak: document.getElementById('stat-streak'),
  statMastery: document.getElementById('stat-mastery'),
  statState: document.getElementById('stat-state'),
  queueCurrent: document.getElementById('queue-current'),
  queueNext: document.getElementById('queue-next'),
  queueAfter: document.getElementById('queue-after'),
  learnFeedback: document.getElementById('learn-feedback'),
  piano3dStage: document.getElementById('piano-3d-stage'),
  keyboardRangeLabel: document.getElementById('keyboard-range-label'),
  midiUpload: document.getElementById('midi-upload'),
  uploadStatus: document.getElementById('upload-status'),
};

/** @type {import('./piano3d.js').Piano3D | null} */
let piano3d = null;

/** @type {Set<number>} */
const activeInputNotes = new Set();

/** @type {Set<number>} */
const targetNotes = new Set();

/** @type {Set<number>} */
const matchedNotes = new Set();

/** @type {ReturnType<typeof setTimeout> | null} */
let feedbackTimer = null;

/** Cached parsed MIDI for hand re-filtering without re-upload. */
/** @type {import('./midiParser.js').ParsedMidi | null} */
let activeParsedMidi = null;

/** @type {HandFilter} */
let activeHand = 'both';

let midiReady = false;

/** Guided left → right → both progression for imported MIDI. */
let guidedHandPath = false;

/** @type {'left' | 'right' | 'both' | null} */
let guidedPhase = null;

// ── 3D piano visualizer ────────────────────────────────────────────────────

function initPiano3D() {
  dom.keyboardRangeLabel.textContent =
    `${midiEngine.midiToNoteName(FIRST_NOTE)} – ${midiEngine.midiToNoteName(LAST_NOTE)} · notes travel toward you`;

  piano3d = createPiano3D(dom.piano3dStage, {
    firstNote: FIRST_NOTE,
    keyCount: KEY_COUNT,
    onFrame: (dt) => lessonEngine.tickClock(dt),
    getPlayheadState: () => {
      const state = lessonEngine.getState();
      return {
        virtualPlayheadTime: state.virtualPlayheadTime,
        targetStart: state.step?.startTime ?? state.virtualPlayheadTime,
        phase: state.phase,
      };
    },
  });
}

/** Spawn runway meshes once per lesson / MIDI load. */
function load3DPianoTimeline() {
  if (!piano3d) return;
  const { timelineNotes } = lessonEngine.getState();
  piano3d.loadTimeline(timelineNotes ?? []);
}

/** Lightweight per-frame sync — highlights only; playhead polled inside piano3d.animate(). */
function sync3DPiano() {
  if (!piano3d) return;

  piano3d.setKeyHighlights({
    active: activeInputNotes,
    target: targetNotes,
    correct: matchedNotes,
  });
}

// ── Note queue ─────────────────────────────────────────────────────────────

function renderQueueRow(entry, row) {
  if (!entry) return '<span class="note-queue__empty">—</span>';

  return entry.notes
    .map((note) => {
      const name = midiEngine.midiToNoteName(note);
      const rowClass = row === 'current' ? ' note-chip--current' : '';
      const octClass = getOctaveClass(note);
      return `<span class="note-chip ${octClass}${rowClass}">${name}</span>`;
    })
    .join('');
}

function updateNoteQueue() {
  const { queue, phase } = lessonEngine.getState();

  if (phase === 'waiting' || phase === 'complete' || phase === 'playing') {
    dom.queueCurrent.innerHTML = renderQueueRow(queue.current, 'current');
    dom.queueNext.innerHTML = renderQueueRow(queue.next, 'next');
    dom.queueAfter.innerHTML = renderQueueRow(queue.after, 'after');
  } else {
    dom.queueCurrent.innerHTML = '<span class="note-queue__empty">—</span>';
    dom.queueNext.innerHTML = '<span class="note-queue__empty">—</span>';
    dom.queueAfter.innerHTML = '<span class="note-queue__empty">—</span>';
  }
}

// ── UI helpers ─────────────────────────────────────────────────────────────

function setMidiStatus(state, label) {
  dom.midiStatus.textContent = label;
  dom.midiStatus.className = `status-pill status-pill--${state}`;
}

function updateModeToggle(mode) {
  dom.modePractice.classList.toggle('mode-toggle__btn--active', mode === 'practice');
  dom.modeLearn.classList.toggle('mode-toggle__btn--active', mode === 'learn');
}

function updateHandToggle(hand) {
  dom.handBoth.classList.toggle('hand-toggle__btn--active', hand === 'both');
  dom.handLeft.classList.toggle('hand-toggle__btn--active', hand === 'left');
  dom.handRight.classList.toggle('hand-toggle__btn--active', hand === 'right');

  if (activeParsedMidi) {
    const avail = getHandAvailability(activeParsedMidi);
    dom.handStatus.textContent = avail.summary;
  } else {
    const labels = {
      both: 'Full keyboard — both hands',
      left: 'Left hand only (below middle C)',
      right: 'Right hand only (middle C and above)',
    };
    dom.handStatus.textContent = labels[hand];
  }
}

function updateHandPathStatus() {
  if (!guidedHandPath || !guidedPhase) {
    dom.handPathStatus.textContent = '';
    return;
  }
  const phases = { left: '1/3 Left hand', right: '2/3 Right hand', both: '3/3 Both hands' };
  dom.handPathStatus.textContent = `Guided path — ${phases[guidedPhase]}`;
}

/**
 * Start guided left → right → both path for imported MIDI.
 * @param {import('./midiParser.js').ParsedMidi} parsed
 */
function beginGuidedHandPath(parsed) {
  const avail = getHandAvailability(parsed);

  if (!avail.hasBoth) {
    guidedHandPath = false;
    guidedPhase = null;
    updateHandPathStatus();
    return;
  }

  guidedHandPath = true;
  guidedPhase = 'left';
  lessonEngine.setAutoLoop(false);
  applyHandFilter('left', false);
  dom.handPathStatus.textContent =
    `Guided path — 1/3 Left hand (${avail.leftSteps} steps)`;
  showLearnFeedback('Left hand first — play any key to begin');
}

/**
 * Advance guided path after a hand is completed.
 * @returns {boolean} true if path advanced (auto-loop suppressed)
 */
function tryAdvanceGuidedPath() {
  if (!guidedHandPath || !activeParsedMidi) return false;

  const avail = getHandAvailability(activeParsedMidi);
  lessonEngine.setAutoLoop(false);

  if (activeHand === 'left' && avail.hasRight) {
    guidedPhase = 'right';
    applyHandFilter('right', false);
    dom.handPathStatus.textContent =
      `Guided path — 2/3 Right hand (${avail.rightSteps} steps)`;
    showLearnFeedback('✓ Left hand done — play any key for right hand', 2200);
    return true;
  }

  if (activeHand === 'right') {
    guidedPhase = 'both';
    applyHandFilter('both', false);
    dom.handPathStatus.textContent = 'Guided path — 3/3 Both hands combined';
    showLearnFeedback('✓ Right hand done — play any key to combine both hands', 2200);
    lessonEngine.setAutoLoop(true);
    return true;
  }

  if (activeHand === 'both') {
    guidedHandPath = false;
    guidedPhase = null;
    updateHandPathStatus();
    lessonEngine.setAutoLoop(true);
    return false;
  }

  return false;
}

function updateStats(metrics, phase) {
  dom.statSteps.textContent = `${metrics.stepsCompleted} / ${metrics.totalSteps}`;
  dom.statCompletion.textContent = `${metrics.completion}%`;
  dom.statFirstTry.textContent =
    metrics.stepsCompleted === 0 ? '—' : `${metrics.firstAttemptRate}%`;
  dom.statStreak.textContent = String(metrics.streak);
  dom.statMastery.textContent = `${metrics.mastery}%`;
  dom.statState.textContent = phase;
}

function showLearnFeedback(message, durationMs = 1400) {
  dom.learnFeedback.textContent = message;
  dom.learnFeedback.classList.add('learn-feedback--visible');

  if (feedbackTimer) clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    dom.learnFeedback.classList.remove('learn-feedback--visible');
    dom.learnFeedback.textContent = '';
  }, durationMs);
}

function readyPrompt() {
  if (!midiReady) {
    return 'Connect your keyboard — play any key once MIDI is ready.';
  }
  const hand = activeHand === 'both' ? '' : ` (${activeHand} hand)`;
  return `Play any key on your keyboard to begin${hand}.`;
}

function updateLessonUI() {
  const state = lessonEngine.getState();
  const { step, progress, phase, mode, metrics, inputWindowOpen } = state;

  updateStats(metrics, phase);
  updateNoteQueue();
  updateModeToggle(mode);
  updateHandToggle(activeHand);
  updateHandPathStatus();

  if (progress.total) {
    dom.lessonStepLabel.textContent = `${progress.current} / ${progress.total}`;
    dom.lessonProgressBar.style.width = `${progress.percent}%`;
    dom.lessonProgressBar.parentElement?.setAttribute('aria-valuenow', String(progress.percent));
  } else {
    dom.lessonStepLabel.textContent = '—';
    dom.lessonProgressBar.style.width = '0%';
  }

  targetNotes.clear();
  matchedNotes.clear();

  if (phase === 'waiting' && step) {
    step.notes.forEach((n) => targetNotes.add(n));
    dom.lessonPrompt.innerHTML =
      mode === 'learn'
        ? 'Keep going — play the <strong>Current</strong> notes.'
        : `Play: <strong>${step.label ?? step.notes.map(midiEngine.midiToNoteName).join(' + ')}</strong>`;
  } else if (phase === 'playing' && inputWindowOpen && step) {
    step.notes.forEach((n) => targetNotes.add(n));
    dom.lessonPrompt.innerHTML =
      mode === 'learn'
        ? 'Next notes arriving — play the <strong>Current</strong> notes when ready.'
        : `Play: <strong>${step.label ?? step.notes.map(midiEngine.midiToNoteName).join(' + ')}</strong>`;
  } else if (phase === 'playing') {
    dom.lessonPrompt.textContent = 'Notes rolling — get ready for the next chord…';
  } else if (phase === 'complete') {
    dom.lessonPrompt.textContent =
      `Complete! Mastery ${metrics.mastery}% — restarting automatically…`;
  } else if (phase === 'loaded') {
    dom.lessonPrompt.textContent = readyPrompt();
  } else {
    dom.lessonPrompt.textContent = readyPrompt();
  }

  sync3DPiano();
}

// ── Lesson & hand loading ──────────────────────────────────────────────────

function populateLessonSelect() {
  dom.lessonSelect.innerHTML = '';
  for (const lesson of lessonEngine.getBuiltinLessons()) {
    const opt = document.createElement('option');
    opt.value = lesson.id;
    opt.textContent = `${lesson.name} (${lesson.stepCount} steps)`;
    dom.lessonSelect.appendChild(opt);
  }
  selectLesson(dom.lessonSelect.value);
}

function selectLesson(lessonId) {
  activeParsedMidi = null;
  guidedHandPath = false;
  guidedPhase = null;
  lessonEngine.setAutoLoop(true);
  lessonEngine.loadLesson(lessonId);
  applyHandFilter(activeHand, false);
  const state = lessonEngine.getState();
  dom.lessonDescription.textContent = state.lesson?.description ?? '';
  updateLessonUI();
}

/**
 * Apply left/right/both filter to the active lesson.
 * @param {HandFilter} hand
 * @param {boolean} [showFeedback=true]
 */
function applyHandFilter(hand, showFeedback = true) {
  activeHand = hand;

  // Manual hand change exits guided path
  if (showFeedback) {
    guidedHandPath = false;
    guidedPhase = null;
    lessonEngine.setAutoLoop(hand === 'both');
    updateHandPathStatus();
  }

  if (activeParsedMidi) {
    const steps = buildStepsForHand(activeParsedMidi, hand);
    const timeline = buildTimelineForHand(activeParsedMidi, hand);
    if (!steps.length) {
      dom.handStatus.textContent = `No ${hand} hand notes in this file.`;
      return;
    }
    lessonEngine.loadCustomSteps(steps, activeParsedMidi.name, timeline);
    dom.lessonDescription.textContent =
      `"${activeParsedMidi.name}" — ${steps.length} steps (${hand} hand). ${getHandSummary(activeParsedMidi)}`;
    if (showFeedback) showLearnFeedback(`${hand === 'both' ? 'Both hands' : `${hand} hand`} loaded — play any key`);
  } else {
    lessonEngine.filterBuiltinByHand(hand);
    if (showFeedback && hand !== 'both') {
      showLearnFeedback(`${hand} hand — play any key to begin`);
    }
  }

  updateLessonUI();
}

// ── MIDI engine wiring ─────────────────────────────────────────────────────

async function autoConnectMidi() {
  dom.btnMidiConnect.textContent = 'Connecting…';
  const ok = await midiEngine.connect();
  midiReady = ok;
  dom.btnMidiConnect.textContent = ok ? 'Connected' : 'Retry MIDI';
  dom.btnMidiConnect.disabled = ok;
  updateLessonUI();
}

midiEngine.on('ready', ({ inputs }) => {
  midiReady = true;
  const name = midiEngine.getPrimaryDeviceName();
  setMidiStatus('connected', inputs.length ? 'Connected' : 'No device');
  dom.midiDevice.textContent = name ?? (inputs.length ? 'MIDI input detected' : '—');
  updateLessonUI();
});

midiEngine.on('connect', ({ port }) => {
  midiReady = true;
  setMidiStatus('connected', 'Connected');
  dom.midiDevice.textContent = port.name || 'MIDI input';
  updateLessonUI();
});

midiEngine.on('disconnect', () => {
  const name = midiEngine.getPrimaryDeviceName();
  if (name) {
    dom.midiDevice.textContent = name;
  } else {
    midiReady = false;
    setMidiStatus('idle', 'Disconnected');
    dom.midiDevice.textContent = '—';
    updateLessonUI();
  }
});

midiEngine.on('error', ({ message }) => {
  midiReady = false;
  setMidiStatus('error', 'Error');
  dom.midiDevice.textContent = message;
  updateLessonUI();
});

midiEngine.on('noteon', ({ note, velocity, name }) => {
  activeInputNotes.add(note);
  dom.lastNote.textContent = name;
  dom.lastVelocity.textContent = String(velocity);

  lessonEngine.handleNoteOn(note);
  sync3DPiano();
  updateLessonUI();
});

midiEngine.on('noteoff', ({ note }) => {
  activeInputNotes.delete(note);
  lessonEngine.handleNoteOff(note);
  sync3DPiano();
});

// ── Lesson engine wiring ───────────────────────────────────────────────────

lessonEngine.on('waiting', ({ step }) => {
  targetNotes.clear();
  step.notes.forEach((n) => targetNotes.add(n));
  sync3DPiano();
  updateLessonUI();
});

lessonEngine.on('playing', () => {
  targetNotes.clear();
  sync3DPiano();
  updateLessonUI();
});

lessonEngine.on('inputready', ({ step }) => {
  targetNotes.clear();
  step?.notes.forEach((n) => targetNotes.add(n));
  sync3DPiano();
  updateLessonUI();
});

lessonEngine.on('correct', ({ stepIndex, firstAttempt, streak, mode }) => {
  const state = lessonEngine.getState();
  const completedStep = state.lesson?.steps[stepIndex];
  matchedNotes.clear();
  completedStep?.notes.forEach((n) => matchedNotes.add(n));
  piano3d?.burstCorrect(completedStep?.notes ?? []);
  sync3DPiano();

  if (mode === 'learn') {
    const streakText = streak > 1 ? ` · ${streak} streak` : '';
    const attemptText = firstAttempt ? 'Good!' : 'Nice — keep going!';
    showLearnFeedback(`${attemptText}${streakText}`);
  }

  setTimeout(() => {
    matchedNotes.clear();
    sync3DPiano();
  }, 220);
});

lessonEngine.on('complete', ({ metrics }) => {
  if (tryAdvanceGuidedPath()) {
    updateLessonUI();
    return;
  }
  showLearnFeedback(`Song complete! Mastery ${metrics.mastery}%`);
  updateLessonUI();
});

lessonEngine.on('autorestart', () => {
  showLearnFeedback('Restarting — play the first note');
  updateLessonUI();
});

lessonEngine.on('metrics', () => updateLessonUI());
lessonEngine.on('loaded', () => {
  load3DPianoTimeline();
  updateLessonUI();
});
lessonEngine.on('reset', () => updateLessonUI());
lessonEngine.on('modechange', () => updateLessonUI());

// ── MIDI file uploader ─────────────────────────────────────────────────────

initUploader(dom.midiUpload, {
  onLoading: () => {
    dom.uploadStatus.textContent = 'Parsing MIDI file…';
  },
  onParsed: (result) => {
    activeParsedMidi = result;
    const avail = getHandAvailability(result);

    dom.lessonDescription.textContent =
      `"${result.name}" — ${result.duration.toFixed(1)}s · L: ${avail.leftSteps} steps · R: ${avail.rightSteps} steps`;
    const skipped = avail.skippedTracks?.length
      ? ` · skipped ${avail.skippedTracks.length} non-piano tracks`
      : '';
    dom.uploadStatus.textContent =
      `${result.notes.length} piano notes · ${avail.summary}${skipped}`;

    if (avail.hasBoth) {
      beginGuidedHandPath(result);
    } else {
      activeHand = 'both';
      guidedHandPath = false;
      lessonEngine.setAutoLoop(true);
      const steps = buildStepsForHand(result, 'both');
      const timeline = buildTimelineForHand(result, 'both');
      lessonEngine.loadCustomSteps(steps, result.name, timeline);
      showLearnFeedback('Song loaded — play any key to begin');
    }

    updateLessonUI();
  },
  onError: (message) => {
    dom.uploadStatus.textContent = message;
  },
});

// ── DOM event handlers ─────────────────────────────────────────────────────

dom.btnMidiConnect.addEventListener('click', autoConnectMidi);

dom.lessonSelect.addEventListener('change', () => {
  selectLesson(dom.lessonSelect.value);
});

dom.btnLessonStart.addEventListener('click', () => {
  lessonEngine.start();
  updateLessonUI();
});

dom.btnLessonReset.addEventListener('click', () => {
  lessonEngine.reset();
  dom.learnFeedback.classList.remove('learn-feedback--visible');
  dom.learnFeedback.textContent = '';
  updateLessonUI();
});

dom.modePractice.addEventListener('click', () => {
  lessonEngine.setMode('practice');
  updateLessonUI();
});

dom.modeLearn.addEventListener('click', () => {
  lessonEngine.setMode('learn');
  updateLessonUI();
});

dom.handBoth.addEventListener('click', () => applyHandFilter('both'));
dom.handLeft.addEventListener('click', () => applyHandFilter('left'));
dom.handRight.addEventListener('click', () => applyHandFilter('right'));

// ── Boot ─────────────────────────────────────────────────────────────────────

function boot() {
  initPiano3D();
  populateLessonSelect();
  lessonEngine.setMode('learn');
  lessonEngine.setAutoLoop(true);
  updateLessonUI();
  autoConnectMidi();
}

boot();
