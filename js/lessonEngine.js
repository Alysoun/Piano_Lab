/**
 * lessonEngine.js
 * ───────────────
 * Wait-for-input practice with a Virtual Playhead Timeline.
 *
 * Play-then-pause flow: time freezes at each note group until the player
 * matches it. On success the clock runs in real time until the next group's
 * startTime arrives at the strike line, then freezes again for input.
 *
 * States: idle → loaded → waiting ⇄ playing → complete
 */

/** @typedef {Object} NoteDetail
 * @property {number} midi
 * @property {number} startTime
 * @property {number} duration
 * @property {string} [name]
 */

/** @typedef {{ notes: number[], noteDetails?: NoteDetail[], label?: string, duration?: number, startTime?: number }} TimelineGroup */
/** @typedef {{ id: string, name: string, description: string, steps: TimelineGroup[] }} Lesson */
/** @typedef {'practice' | 'learn'} LessonMode */
/** @typedef {'both' | 'left' | 'right'} HandFilter */

/** @typedef {{ midi: number, startTime: number, duration: number, name?: string }} TimelineNote */

const SPLIT_PITCH = 60;
const DEFAULT_STEP_DURATION = 0.45;
const DEFAULT_STEP_GAP = 0.65;
const AUTO_RESTART_DELAY = 2200;
/** Seconds before a note's startTime that key input is accepted. */
const INPUT_EARLY_WINDOW = 1.0;

const BUILTIN_LESSONS = /** @type {Lesson[]} */ ([
  {
    id: 'c-major-triad',
    name: 'C Major Triad',
    description:
      'Learn the C major chord shape. Play each note individually, then hold all three together.',
    steps: [
      { notes: [60], label: 'C4' },
      { notes: [64], label: 'E4' },
      { notes: [67], label: 'G4' },
      { notes: [60, 64, 67], label: 'C Major chord (hold all three)' },
    ],
  },
  {
    id: 'five-finger-warmup',
    name: 'Five-Finger Scale Warmup',
    description:
      'A classic C-major five-finger pattern: up and back down. One note at a time.',
    steps: [
      { notes: [60], label: 'C4' },
      { notes: [62], label: 'D4' },
      { notes: [64], label: 'E4' },
      { notes: [65], label: 'F4' },
      { notes: [67], label: 'G4' },
      { notes: [65], label: 'F4' },
      { notes: [64], label: 'E4' },
      { notes: [62], label: 'D4' },
      { notes: [60], label: 'C4' },
    ],
  },
  {
    id: 'ode-to-joy',
    name: 'Ode to Joy (simplified)',
    description:
      'Beethoven\'s famous motif in C major — simplified for absolute beginners.',
    steps: [
      { notes: [64], label: 'E4' },
      { notes: [64], label: 'E4' },
      { notes: [65], label: 'F4' },
      { notes: [67], label: 'G4' },
      { notes: [67], label: 'G4' },
      { notes: [65], label: 'F4' },
      { notes: [64], label: 'E4' },
      { notes: [62], label: 'D4' },
      { notes: [60], label: 'C4' },
      { notes: [60], label: 'C4' },
      { notes: [62], label: 'D4' },
      { notes: [64], label: 'E4' },
      { notes: [64], label: 'E4' },
      { notes: [62], label: 'D4' },
      { notes: [62], label: 'D4' },
    ],
  },
]);

/** @type {Map<string, Function>} */
const listeners = new Map();

/** @type {Lesson | null} */
let currentLesson = null;

/** Wait-for-input groups sorted by startTime. */
/** @type {TimelineGroup[]} */
let groups = [];

/** @type {TimelineGroup[]} */
let sourceGroups = [];

/** Individual notes for 3D runway (absolute timing). */
/** @type {TimelineNote[]} */
let timelineNotes = [];

/** @type {TimelineNote[]} */
let sourceTimelineNotes = [];

/** @type {HandFilter} */
let handFilter = 'both';

let autoLoop = true;
let phase = /** @type {'idle' | 'loaded' | 'waiting' | 'playing' | 'complete'} */ ('idle');
let mode = /** @type {LessonMode} */ ('learn');

/** Timeline position in seconds — frozen while waiting, ticks while playing. */
let virtualPlayheadTime = 0;

/** True while the playhead advances in real time between note groups. */
let isClockRunning = false;

/** Index into groups[] for metrics / queue UI. */
let groupIndex = 0;

let wrongAttemptThisStep = false;
let inputWindowAnnounced = false;
const heldNotes = new Set();

const metrics = {
  stepsCompleted: 0,
  totalSteps: 0,
  completion: 0,
  firstAttemptHits: 0,
  firstAttemptRate: 0,
  streak: 0,
  bestStreak: 0,
  mastery: 0,
};

export function on(event, handler) {
  const key = `${event}:${listeners.size}`;
  listeners.set(key, handler);
  return () => listeners.delete(key);
}

function emit(event, detail = {}) {
  for (const [key, handler] of listeners) {
    if (key.startsWith(`${event}:`)) handler(detail);
  }
}

function setsMatch(active, required) {
  if (active.size !== required.length) return false;
  return required.every((n) => active.has(n));
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function pitchLabel(midi) {
  return `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

/**
 * Build absolute timing for built-in lessons lacking MIDI timestamps.
 * @param {TimelineGroup[]} raw
 */
export function ensureGroupTiming(raw) {
  let cursor = 0;
  return raw.map((group) => {
    const startTime = group.startTime ?? cursor;
    const duration = Math.max(0.08, group.duration ?? DEFAULT_STEP_DURATION);
    const noteDetails = (group.noteDetails ?? group.notes.map((midi) => ({
      midi,
      startTime,
      duration,
      name: pitchLabel(midi),
    }))).map((d) => ({
      ...d,
      startTime: d.startTime ?? startTime,
      duration: d.duration ?? duration,
    }));

    if (group.startTime === undefined) {
      cursor += duration + DEFAULT_STEP_GAP;
    } else {
      cursor = Math.max(cursor, startTime + duration);
    }

    return {
      ...group,
      startTime,
      duration,
      noteDetails,
      label: group.label ?? group.notes.map(pitchLabel).join(' + '),
    };
  });
}

/**
 * Expand groups into per-note timeline for 3D rendering.
 * @param {TimelineGroup[]} timedGroups
 */
function groupsToTimelineNotes(timedGroups) {
  /** @type {TimelineNote[]} */
  const out = [];
  for (const group of timedGroups) {
    for (const d of group.noteDetails ?? []) {
      out.push({
        midi: d.midi,
        startTime: d.startTime,
        duration: d.duration,
        name: d.name,
      });
    }
  }
  out.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
  return out;
}

function updateMetrics() {
  metrics.completion =
    metrics.totalSteps === 0 ? 0 : Math.round((metrics.stepsCompleted / metrics.totalSteps) * 100);
  metrics.firstAttemptRate =
    metrics.stepsCompleted === 0 ? 0 : Math.round((metrics.firstAttemptHits / metrics.stepsCompleted) * 100);
  metrics.mastery = Math.round((metrics.completion + metrics.firstAttemptRate) / 2);
  emit('metrics', { ...metrics });
}

function resetMetrics() {
  metrics.stepsCompleted = 0;
  metrics.totalSteps = groups.length;
  metrics.completion = 0;
  metrics.firstAttemptHits = 0;
  metrics.firstAttemptRate = 0;
  metrics.streak = 0;
  metrics.bestStreak = 0;
  metrics.mastery = 0;
}

export function getMode() {
  return mode;
}

export function setMode(nextMode) {
  mode = nextMode;
  emit('modechange', { mode });
}

export function getAutoLoop() {
  return autoLoop;
}

export function setAutoLoop(enabled) {
  autoLoop = enabled;
}

export function getHandFilter() {
  return handFilter;
}

export function getVirtualPlayheadTime() {
  return virtualPlayheadTime;
}

export function getIsClockRunning() {
  return isClockRunning;
}

function stopClock() {
  isClockRunning = false;
}

/**
 * @param {TimelineGroup[]} raw
 * @param {HandFilter} hand
 */
function applyHandFilterToGroups(raw, hand) {
  if (hand === 'both') return raw.map((g) => ({ ...g }));

  return raw
    .map((group) => {
      const noteDetails = (group.noteDetails ?? group.notes.map((midi) => ({
        midi,
        startTime: group.startTime ?? 0,
        duration: group.duration ?? DEFAULT_STEP_DURATION,
      }))).filter((d) => (hand === 'left' ? d.midi < SPLIT_PITCH : d.midi >= SPLIT_PITCH));

      if (!noteDetails.length) return null;

      const notes = [...new Set(noteDetails.map((d) => d.midi))].sort((a, b) => a - b);
      return {
        ...group,
        notes,
        noteDetails,
        startTime: Math.min(...noteDetails.map((d) => d.startTime)),
        duration: Math.max(...noteDetails.map((d) => d.duration)),
        label: notes.map(pitchLabel).join(' + '),
      };
    })
    .filter(Boolean);
}

function applyTimelineHandFilter(notes, hand) {
  if (hand === 'both') return [...notes];
  return notes.filter((n) => (hand === 'left' ? n.midi < SPLIT_PITCH : n.midi >= SPLIT_PITCH));
}

function reloadFilteredContent() {
  groups = ensureGroupTiming(applyHandFilterToGroups(sourceGroups, handFilter));
  timelineNotes = applyTimelineHandFilter(sourceTimelineNotes, handFilter);
  if (!timelineNotes.length && groups.length) {
    timelineNotes = groupsToTimelineNotes(groups);
  }
}

export function setHandFilter(hand) {
  handFilter = hand;
  reloadFilteredContent();

  if (!groups.length) {
    emit('error', { message: `No notes found for ${hand} hand.` });
    return false;
  }

  groupIndex = 0;
  virtualPlayheadTime = 0;
  stopClock();
  phase = 'loaded';
  heldNotes.clear();
  wrongAttemptThisStep = false;
  resetMetrics();

  if (currentLesson) {
    currentLesson = { ...currentLesson, steps: groups };
  }

  emit('handchange', { hand, stepCount: groups.length });
  emit('loaded', { lesson: currentLesson });
  return true;
}

export function filterBuiltinByHand(hand) {
  handFilter = hand;
  if (!currentLesson || currentLesson.id === 'custom') return setHandFilter(hand);
  const lesson = BUILTIN_LESSONS.find((l) => l.id === currentLesson?.id);
  if (!lesson) return false;
  sourceGroups = ensureGroupTiming([...lesson.steps]);
  sourceTimelineNotes = groupsToTimelineNotes(sourceGroups);
  return setHandFilter(hand);
}

export function getBuiltinLessons() {
  return BUILTIN_LESSONS.map(({ id, name, description, steps: s }) => ({
    id,
    name,
    description,
    stepCount: s.length,
  }));
}

export function loadLesson(lessonId) {
  const lesson = BUILTIN_LESSONS.find((l) => l.id === lessonId);
  if (!lesson) return false;

  currentLesson = lesson;
  sourceGroups = ensureGroupTiming([...lesson.steps]);
  sourceTimelineNotes = groupsToTimelineNotes(sourceGroups);
  handFilter = 'both';
  reloadFilteredContent();
  phase = 'loaded';
  groupIndex = 0;
  virtualPlayheadTime = 0;
  stopClock();
  heldNotes.clear();
  wrongAttemptThisStep = false;
  resetMetrics();

  emit('loaded', { lesson: { ...currentLesson, steps: groups } });
  return true;
}

/**
 * @param {TimelineGroup[]} customGroups
 * @param {string} [name]
 * @param {TimelineNote[]} [customTimelineNotes] Per-note absolute timing from MIDI parser
 */
export function loadCustomSteps(customGroups, name = 'Custom MIDI', customTimelineNotes = null) {
  if (!customGroups.length) return;

  sourceGroups = ensureGroupTiming(customGroups);
  sourceTimelineNotes = customTimelineNotes?.length
    ? customTimelineNotes.map((n) => ({
        midi: n.midi,
        startTime: n.startTime,
        duration: n.duration,
        name: n.name,
      }))
    : groupsToTimelineNotes(sourceGroups);

  reloadFilteredContent();

  currentLesson = {
    id: 'custom',
    name,
    description: `Imported track — ${groups.length} groups, ${timelineNotes.length} notes.`,
    steps: groups,
  };

  phase = 'loaded';
  groupIndex = 0;
  virtualPlayheadTime = 0;
  stopClock();
  heldNotes.clear();
  wrongAttemptThisStep = false;
  resetMetrics();

  emit('loaded', { lesson: currentLesson });
}

function currentGroup() {
  return groups[groupIndex] ?? null;
}

function isInputWindowOpen() {
  if (phase === 'waiting') return true;
  if (phase !== 'playing') return false;

  const group = currentGroup();
  if (!group) return false;

  const noteStart = group.startTime ?? 0;
  return virtualPlayheadTime >= noteStart - INPUT_EARLY_WINDOW;
}

function emitInputReady() {
  const group = currentGroup();
  if (!group || inputWindowAnnounced) return;

  inputWindowAnnounced = true;
  emit('inputready', {
    groupIndex,
    stepIndex: groupIndex,
    virtualPlayheadTime,
    step: group,
    queue: getUpcomingQueue(),
  });
}

function groupAt(index) {
  return groups[index] ?? null;
}

export function getUpcomingQueue() {
  const format = (group, index) => {
    if (!group) return null;
    return { index, notes: group.notes, label: group.label ?? null, startTime: group.startTime };
  };

  return {
    current: format(groupAt(groupIndex), groupIndex),
    next: format(groupAt(groupIndex + 1), groupIndex + 1),
    after: format(groupAt(groupIndex + 2), groupIndex + 2),
  };
}

function emitWaiting() {
  const group = currentGroup();
  if (!group) return;

  wrongAttemptThisStep = false;
  inputWindowAnnounced = true;

  emit('waiting', {
    groupIndex,
    stepIndex: groupIndex,
    virtualPlayheadTime,
    step: group,
    mode,
    queue: getUpcomingQueue(),
    progress: {
      current: groupIndex + 1,
      total: groups.length,
      percent: Math.round((groupIndex / groups.length) * 100),
    },
  });
}

export function start() {
  if (!groups.length) return;

  stopClock();
  phase = 'waiting';
  groupIndex = 0;
  virtualPlayheadTime = groups[0]?.startTime ?? 0;
  heldNotes.clear();
  wrongAttemptThisStep = false;
  resetMetrics();
  emitWaiting();
}

export function reset() {
  groupIndex = 0;
  virtualPlayheadTime = 0;
  stopClock();
  phase = groups.length ? 'loaded' : 'idle';
  heldNotes.clear();
  wrongAttemptThisStep = false;
  resetMetrics();
  emit('reset', {});
  emit('metrics', { ...metrics });
}

function finishLesson() {
  stopClock();
  phase = 'complete';
  metrics.stepsCompleted = groups.length;
  updateMetrics();
  emit('complete', { metrics: { ...metrics }, autoLoop });

  if (autoLoop) {
    setTimeout(() => {
      if (phase === 'complete' && autoLoop) {
        emit('autorestart', { delay: AUTO_RESTART_DELAY });
        start();
      }
    }, AUTO_RESTART_DELAY);
  }
}

/** After a correct match, run the clock toward the next group's startTime. */
function beginClockRun() {
  groupIndex += 1;

  if (groupIndex >= groups.length) {
    finishLesson();
    return;
  }

  const nextStart = groups[groupIndex].startTime ?? 0;

  if (virtualPlayheadTime >= nextStart) {
    virtualPlayheadTime = nextStart;
    phase = 'waiting';
    emitWaiting();
    return;
  }

  isClockRunning = true;
  phase = 'playing';
  inputWindowAnnounced = false;

  if (isInputWindowOpen()) {
    emitInputReady();
  }

  emit('playing', {
    groupIndex,
    stepIndex: groupIndex,
    virtualPlayheadTime,
    nextStart,
    step: groups[groupIndex],
    queue: getUpcomingQueue(),
  });
}

/**
 * Advance the timeline clock in real time between note groups.
 * Call once per animation frame while playing.
 * @param {number} dt Seconds since last frame
 */
export function tickClock(dt) {
  if (!isClockRunning || phase !== 'playing') return;

  const nextGroup = groups[groupIndex];
  if (!nextGroup) {
    stopClock();
    return;
  }

  const nextStart = nextGroup.startTime ?? 0;
  const earlyThreshold = nextStart - INPUT_EARLY_WINDOW;
  virtualPlayheadTime += dt;

  if (virtualPlayheadTime >= earlyThreshold) {
    emitInputReady();
  }

  if (virtualPlayheadTime >= nextStart) {
    virtualPlayheadTime = nextStart;
    stopClock();
    phase = 'waiting';
    emitWaiting();
  }
}

export function handleNoteOn(note) {
  if (phase === 'loaded') start();
  if (!isInputWindowOpen()) return;

  heldNotes.add(note);
  const group = currentGroup();
  if (!group) return;

  if (setsMatch(heldNotes, group.notes)) {
    if (phase === 'playing') {
      stopClock();
      virtualPlayheadTime = Math.max(virtualPlayheadTime, group.startTime ?? 0);
    }

    const firstAttempt = !wrongAttemptThisStep;

    metrics.stepsCompleted += 1;
    if (firstAttempt) {
      metrics.firstAttemptHits += 1;
      metrics.streak += 1;
    } else {
      metrics.streak = 0;
    }
    metrics.bestStreak = Math.max(metrics.bestStreak, metrics.streak);

    updateMetrics();
    emit('correct', {
      groupIndex,
      stepIndex: groupIndex,
      virtualPlayheadTime,
      firstAttempt,
      streak: metrics.streak,
      mode,
      metrics: { ...metrics },
    });
    heldNotes.clear();
    wrongAttemptThisStep = false;
    beginClockRun();
  } else {
    wrongAttemptThisStep = true;
  }
}

export function handleNoteOff(note) {
  heldNotes.delete(note);
}

export function getState() {
  const group = currentGroup();
  return {
    phase,
    mode,
    handFilter,
    autoLoop,
    isClockRunning,
    inputWindowOpen: isInputWindowOpen(),
    inputEarlyWindow: INPUT_EARLY_WINDOW,
    lesson: currentLesson,
    groupIndex,
    stepIndex: groupIndex,
    virtualPlayheadTime,
    step: group,
    groups,
    timelineNotes,
    queue: getUpcomingQueue(),
    targetNotes: group?.notes ?? [],
    heldNotes: [...heldNotes],
    metrics: { ...metrics },
    progress: {
      current: groups.length ? Math.min(groupIndex + 1, groups.length) : 0,
      total: groups.length,
      percent: groups.length ? Math.round((groupIndex / groups.length) * 100) : 0,
    },
  };
}
