/**
 * piano3d.js
 * ──────────
 * Keyboard-first runway driven by the lesson engine's virtual playhead.
 *
 * Each note mesh keeps absolute startTime + duration from the MIDI file.
 * Mesh creation (loadTimeline) runs once per lesson/MIDI load.
 * The animate() loop eases a visual playhead toward the engine playhead each frame.
 */

import * as THREE from 'three';
import { getOctaveHex } from './octaveColors.js';

const BLACK_OFFSETS = new Set([1, 3, 6, 8, 10]);

export const SPEED_MULTIPLIER = 5.0;
/** How quickly the visual playhead eases toward the engine playhead (higher = faster scroll). */
const PLAYHEAD_LERP_SPEED = 5.0;

const TARGET_LINE_Z = -2.8;
const KEYBOARD_Z = 1.1;
const MIN_NOTE_LENGTH = 0.15;
const MAX_LOOKAHEAD_SECONDS = 45;

const COLORS = {
  whiteKey: 0xf0f2f8,
  whiteKeyActive: 0x4f8cff,
  whiteKeyCorrect: 0x3dd68c,
  blackKey: 0x151b28,
  blackKeyActive: 0x2f6fcc,
  noteActive: 0x4f8cff,
  noteCorrect: 0x3dd68c,
  strike: 0x5eb0ff,
  lane: 0x1a2233,
};

/**
 * @typedef {{ midi: number, startTime: number, duration: number, name?: string }} TimelineNote
 */

function isBlackKey(note) {
  return BLACK_OFFSETS.has(note % 12);
}

function laneWidth(midi) {
  return isBlackKey(midi) ? 0.2 : 0.3;
}

function zFromPlayhead(startTime, playhead) {
  const timeOffset = startTime - playhead;
  return TARGET_LINE_Z - timeOffset * SPEED_MULTIPLIER;
}

/** World-space Z extent for a note block (base geometry depth = 1). */
function noteLengthFromDuration(duration) {
  return Math.max(MIN_NOTE_LENGTH, duration * SPEED_MULTIPLIER);
}

export function createPiano3D(container, options = {}) {
  const firstNote = options.firstNote ?? 36;
  const keyCount = options.keyCount ?? 61;
  const lastNote = firstNote + keyCount - 1;

  const whiteWidth = 0.38;
  const whiteHeight = 0.12;
  const whiteDepth = 2.2;
  const blackWidth = whiteWidth * 0.58;
  const blackHeight = 0.14;
  const blackDepth = 1.3;

  /** @type {Map<number, THREE.Mesh>} */
  const keyMeshes = new Map();
  /** @type {Map<number, THREE.Color>} */
  const keyBaseColors = new Map();

  /**
   * @type {Array<{
   *   mesh: THREE.Mesh,
   *   midi: number,
   *   startTime: number,
   *   duration: number,
   *   burst: number,
   * }>}
   */
  let noteMeshes = [];

  let phase = 'idle';
  /** Engine playhead target (snaps on correct input). */
  let virtualPlayheadTime = 0;
  /** Smoothed playhead used for 3D positioning. */
  let visualPlayheadTime = 0;
  let currentTargetStart = 0;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x06080d);
  scene.fog = new THREE.Fog(0x06080d, 40, 200);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 220);
  camera.position.set(0, 6.8, 10.5);
  camera.lookAt(0, 0.4, -4);

  const world = new THREE.Group();
  world.scale.setScalar(1.35);
  scene.add(world);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.sortObjects = true;
  container.appendChild(renderer.domElement);

  scene.add(new THREE.AmbientLight(0x505878, 0.7));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
  keyLight.position.set(2, 14, 12);
  scene.add(keyLight);
  const rim = new THREE.DirectionalLight(0x4f8cff, 0.3);
  rim.position.set(-5, 4, -8);
  scene.add(rim);

  const runwayDepth = MAX_LOOKAHEAD_SECONDS * SPEED_MULTIPLIER + 24;
  const runway = new THREE.Mesh(
    new THREE.PlaneGeometry(24, runwayDepth),
    new THREE.MeshStandardMaterial({ color: COLORS.lane, transparent: true, opacity: 0.42 }),
  );
  runway.rotation.x = -Math.PI / 2;
  runway.position.set(0, 0.02, TARGET_LINE_Z - runwayDepth / 2 - 6);
  world.add(runway);

  for (let z = TARGET_LINE_Z - 4; z >= TARGET_LINE_Z - runwayDepth; z -= 5) {
    const tick = new THREE.Mesh(
      new THREE.PlaneGeometry(22, 0.04),
      new THREE.MeshBasicMaterial({ color: 0x2e3d5c, transparent: true, opacity: 0.22 }),
    );
    tick.rotation.x = -Math.PI / 2;
    tick.position.set(0, 0.03, z);
    world.add(tick);
  }

  const strikeGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(23, 0.22),
    new THREE.MeshBasicMaterial({ color: COLORS.strike, transparent: true, opacity: 0.75, depthWrite: false }),
  );
  strikeGlow.rotation.x = -Math.PI / 2;
  strikeGlow.position.set(0, 0.05, TARGET_LINE_Z);
  world.add(strikeGlow);

  const strikeCore = new THREE.Mesh(
    new THREE.PlaneGeometry(23, 0.06),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }),
  );
  strikeCore.rotation.x = -Math.PI / 2;
  strikeCore.position.set(0, 0.06, TARGET_LINE_Z);
  world.add(strikeCore);

  const incomingGroup = new THREE.Group();
  world.add(incomingGroup);

  /** @type {Map<number, number>} */
  const noteToX = new Map();

  const whiteNotes = [];
  for (let n = firstNote; n <= lastNote; n += 1) {
    if (!isBlackKey(n)) whiteNotes.push(n);
  }

  const keyboardHalf = (whiteNotes.length * whiteWidth) / 2;
  let whiteIdx = 0;

  const platform = new THREE.Mesh(
    new THREE.BoxGeometry(22, 0.3, 8),
    new THREE.MeshStandardMaterial({ color: 0x0c1018, roughness: 0.9 }),
  );
  platform.position.set(0, -0.15, KEYBOARD_Z - 0.8);
  world.add(platform);

  for (let note = firstNote; note <= lastNote; note += 1) {
    if (!isBlackKey(note)) {
      const x = -keyboardHalf + whiteIdx * whiteWidth + whiteWidth / 2;
      noteToX.set(note, x);
      whiteIdx += 1;
      const octColor = getOctaveHex(note);
      const tint = new THREE.Color(octColor).lerp(new THREE.Color(COLORS.whiteKey), 0.68);
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(whiteWidth * 0.92, whiteHeight, whiteDepth),
        new THREE.MeshStandardMaterial({ color: tint, roughness: 0.4 }),
      );
      mesh.position.set(x, whiteHeight / 2, KEYBOARD_Z);
      world.add(mesh);
      keyMeshes.set(note, mesh);
      keyBaseColors.set(note, tint.clone());
    }
  }

  whiteIdx = 0;
  for (let note = firstNote; note <= lastNote; note += 1) {
    if (isBlackKey(note)) {
      const x = -keyboardHalf + whiteIdx * whiteWidth - whiteWidth * 0.18;
      noteToX.set(note, x);
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(blackWidth, blackHeight, blackDepth),
        new THREE.MeshStandardMaterial({ color: COLORS.blackKey, roughness: 0.35 }),
      );
      mesh.position.set(x, blackHeight / 2 + whiteHeight * 0.3, KEYBOARD_Z + 0.25);
      world.add(mesh);
      keyMeshes.set(note, mesh);
      keyBaseColors.set(note, new THREE.Color(COLORS.blackKey));
    } else {
      whiteIdx += 1;
    }
  }

  function noteX(midi) {
    return noteToX.get(midi) ?? 0;
  }

  function clearNotes() {
    for (const entry of noteMeshes) {
      incomingGroup.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      entry.mesh.material.dispose();
    }
    noteMeshes = [];
  }

  /**
   * @param {TimelineNote} note
   * @param {boolean} isCurrent
   */
  function spawnNoteMesh(note, isCurrent) {
    const w = laneWidth(note.midi);
    const noteLength = noteLengthFromDuration(note.duration);
    const oct = getOctaveHex(note.midi);

    const mat = new THREE.MeshBasicMaterial({
      color: oct,
      transparent: true,
      opacity: isCurrent ? 0.58 : 0.28,
      depthWrite: false,
    });

    // Bake width + depth into geometry so scale never gets overwritten in the animate loop.
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, 0.08, noteLength), mat);
    mesh.position.x = noteX(note.midi);
    mesh.position.y = 0.14;
    mesh.position.z = zFromPlayhead(note.startTime, visualPlayheadTime) - noteLength / 2;

    mesh.userData.startTime = note.startTime;
    mesh.userData.duration = note.duration;
    mesh.userData.noteLength = noteLength;
    mesh.userData.midi = note.midi;

    mesh.updateMatrix();

    incomingGroup.add(mesh);
    noteMeshes.push({
      mesh,
      midi: note.midi,
      startTime: note.startTime,
      duration: note.duration,
      noteLength,
      burst: 0,
    });
  }

  const getPlayheadState = options.getPlayheadState ?? null;
  const onFrame = options.onFrame ?? null;

  function refreshPlayheadFromSource(dt) {
    onFrame?.(dt);

    if (getPlayheadState) {
      const live = getPlayheadState();
      if (live) {
        virtualPlayheadTime = live.virtualPlayheadTime ?? 0;
        currentTargetStart = live.targetStart ?? live.virtualPlayheadTime ?? 0;
        phase = live.phase ?? phase;
      }
    }

    const targetPlayhead = virtualPlayheadTime;

    if (phase === 'playing') {
      visualPlayheadTime = targetPlayhead;
    } else if (phase === 'loaded' || phase === 'idle') {
      visualPlayheadTime = targetPlayhead;
    } else {
      visualPlayheadTime += (targetPlayhead - visualPlayheadTime) * dt * PLAYHEAD_LERP_SPEED;

      if (Math.abs(targetPlayhead - visualPlayheadTime) < 0.0005) {
        visualPlayheadTime = targetPlayhead;
      }
    }
  }

  /**
   * Re-position every note relative to the smoothed visual playhead (no mesh rebuild).
   */
  function updatePlayheadLayout() {
    const showTrack = phase === 'waiting' || phase === 'playing' || phase === 'complete';

    for (const entry of noteMeshes) {
      const { mesh, startTime, duration } = entry;
      const noteLength = mesh.userData.noteLength ?? noteLengthFromDuration(duration);
      const timeOffset = startTime - visualPlayheadTime;
      const endOffset = startTime + duration - visualPlayheadTime;
      const isCurrent = Math.abs(startTime - currentTargetStart) < 0.001;

      mesh.position.z = zFromPlayhead(startTime, visualPlayheadTime) - noteLength / 2;

      if (entry.burst > 0) {
        mesh.visible = true;
        continue;
      }

      const inWindow = endOffset > -0.5 && timeOffset < MAX_LOOKAHEAD_SECONDS;
      mesh.visible = showTrack && inWindow;

      const mat = /** @type {THREE.MeshBasicMaterial} */ (mesh.material);
      const farFade = THREE.MathUtils.clamp(1 - timeOffset / MAX_LOOKAHEAD_SECONDS, 0.12, 1);
      mat.opacity = isCurrent ? 0.58 : 0.22 * farFade;
    }
  }

  /**
   * Build note meshes once when a lesson or MIDI file is loaded.
   * @param {TimelineNote[]} timeline
   */
  function loadTimeline(timeline) {
    clearNotes();
    if (!timeline?.length) {
      visualPlayheadTime = 0;
      virtualPlayheadTime = 0;
      return;
    }

    if (getPlayheadState) {
      const live = getPlayheadState();
      if (live) {
        virtualPlayheadTime = live.virtualPlayheadTime ?? 0;
        currentTargetStart = live.targetStart ?? virtualPlayheadTime;
        phase = live.phase ?? phase;
      }
    }

    visualPlayheadTime = virtualPlayheadTime;

    for (const note of timeline) {
      spawnNoteMesh(note, false);
    }

    updatePlayheadLayout();
  }

  /**
   * Update playhead state without destroying meshes.
   * @param {number} playhead
   * @param {number} [targetStartTime]
   * @param {string} [currentPhase]
   */
  function updatePlayhead(playhead, targetStartTime, currentPhase) {
    virtualPlayheadTime = playhead;
    if (targetStartTime !== undefined) currentTargetStart = targetStartTime;
    if (currentPhase !== undefined) phase = currentPhase;
    updatePlayheadLayout();
  }

  function clearTimeline() {
    clearNotes();
    phase = 'idle';
    virtualPlayheadTime = 0;
    visualPlayheadTime = 0;
    currentTargetStart = 0;
  }

  /** @deprecated — use loadTimeline + updatePlayhead */
  function setTimeline(timeline, playhead, targetStartTime, currentPhase) {
    loadTimeline(timeline);
    updatePlayhead(playhead, targetStartTime ?? playhead, currentPhase);
  }

  /** @deprecated — use loadTimeline + updatePlayhead */
  function setIncomingStream(steps, fromIndex, currentPhase) {
    const playhead = steps[fromIndex]?.startTime ?? 0;
    const notes = [];
    for (const step of steps.slice(fromIndex)) {
      for (const midi of step.notes) {
        notes.push({
          midi,
          startTime: step.startTime ?? 0,
          duration: step.duration ?? 0.45,
        });
      }
    }
    loadTimeline(notes);
    updatePlayhead(playhead, playhead, currentPhase);
  }

  function burstCorrect(notes) {
    for (const entry of noteMeshes) {
      if (
        notes.includes(entry.midi) &&
        Math.abs(entry.startTime - currentTargetStart) < 0.001
      ) {
        entry.burst = 1;
        const mat = /** @type {THREE.MeshBasicMaterial} */ (entry.mesh.material);
        mat.color.setHex(COLORS.noteCorrect);
        mat.opacity = 0.85;
      }
    }
  }

  function setKeyHighlights(highlights) {
    const active = highlights.active ?? new Set();
    const target = highlights.target ?? new Set();
    const correct = highlights.correct ?? new Set();

    for (const [midi, mesh] of keyMeshes) {
      const mat = /** @type {THREE.MeshStandardMaterial} */ (mesh.material);
      const base = keyBaseColors.get(midi) ?? new THREE.Color(COLORS.whiteKey);
      const black = isBlackKey(midi);
      const octColor = getOctaveHex(midi);

      if (correct.has(midi)) {
        mat.color.setHex(COLORS.noteCorrect);
        mat.emissive.setHex(COLORS.noteCorrect);
        mat.emissiveIntensity = 0.65;
      } else if (active.has(midi)) {
        mat.color.setHex(black ? COLORS.blackKeyActive : COLORS.whiteKeyActive);
        mat.emissive.setHex(COLORS.noteActive);
        mat.emissiveIntensity = 0.5;
      } else if (target.has(midi)) {
        mat.color.setHex(octColor);
        mat.emissive.setHex(octColor);
        mat.emissiveIntensity = 0.85;
      } else {
        mat.color.copy(base);
        mat.emissive.setHex(black ? 0x000000 : octColor);
        mat.emissiveIntensity = black ? 0 : 0.12;
      }
    }
  }

  let animId = 0;
  const clock = new THREE.Clock();

  function animate() {
    animId = requestAnimationFrame(animate);
    const dt = clock.getDelta();
    const t = clock.elapsedTime;

    refreshPlayheadFromSource(dt);

    /** @type {THREE.MeshBasicMaterial} */ (strikeGlow.material).opacity =
      0.55 + Math.sin(t * 4) * 0.15 + (phase === 'waiting' ? 0.2 : phase === 'playing' ? 0.1 : 0);

    updatePlayheadLayout();

    for (const entry of noteMeshes) {
      if (entry.burst <= 0) continue;
      entry.burst -= dt * 2.5;
      /** @type {THREE.MeshBasicMaterial} */ (entry.mesh.material).opacity =
        Math.max(0, entry.burst * 0.75);
    }

    renderer.render(scene, camera);
  }

  function resize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function dispose() {
    cancelAnimationFrame(animId);
    clearNotes();
    renderer.dispose();
    container.removeChild(renderer.domElement);
  }

  new ResizeObserver(resize).observe(container);
  resize();
  animate();

  return {
    setKeyHighlights,
    loadTimeline,
    updatePlayhead,
    clearTimeline,
    setTimeline,
    setIncomingStream,
    burstCorrect,
    resize,
    dispose,
  };
}
