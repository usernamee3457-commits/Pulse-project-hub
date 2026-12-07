/**
 * Schoolwork timer: a focus/break cycle with a countdown, session tally and
 * total focus time. The engine lives at module level so the countdown keeps
 * running while the panel re-renders, and the tally survives a reload.
 */

export type TimerPhase = 'idle' | 'focus' | 'break';

export interface SchoolworkState {
  phase: TimerPhase;
  paused: boolean;
  remainingMs: number;
  focusMinutes: number;
  breakMinutes: number;
  sessions: number;
  totalFocusMs: number;
}

const STORE_KEY = 'pulse_schoolwork_v1';
const MIN_MINUTES = 1;
const MAX_MINUTES = 180;

interface Persisted {
  focusMinutes: number;
  breakMinutes: number;
  sessions: number;
  totalFocusMs: number;
}

const DEFAULT_PERSISTED: Persisted = {
  focusMinutes: 25,
  breakMinutes: 5,
  sessions: 0,
  totalFocusMs: 0,
};

function clampMinutes(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(n)));
}

function readPersisted(): Persisted {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { ...DEFAULT_PERSISTED };
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    const sessions = Number(parsed.sessions);
    const totalFocusMs = Number(parsed.totalFocusMs);
    return {
      focusMinutes: clampMinutes(parsed.focusMinutes, DEFAULT_PERSISTED.focusMinutes),
      breakMinutes: clampMinutes(parsed.breakMinutes, DEFAULT_PERSISTED.breakMinutes),
      sessions: Number.isFinite(sessions) && sessions > 0 ? Math.floor(sessions) : 0,
      totalFocusMs: Number.isFinite(totalFocusMs) && totalFocusMs > 0 ? totalFocusMs : 0,
    };
  } catch {
    return { ...DEFAULT_PERSISTED };
  }
}

function savePersisted(value: Persisted) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

const listeners = new Set<() => void>();

let persisted: Persisted = readPersisted();
let phase: TimerPhase = 'idle';
let paused = false;
let endsAt: number | null = null;
let remainingMs = 0;
let ticker: number | null = null;

function emit() {
  listeners.forEach((fn) => fn());
}

function stopTicker() {
  if (ticker !== null) {
    window.clearInterval(ticker);
    ticker = null;
  }
}

function startTicker() {
  stopTicker();
  ticker = window.setInterval(tick, 250);
}

function notify(title: string, body: string) {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch {
    /* notifications are optional */
  }
}

function tick() {
  if (endsAt === null) return;
  const left = endsAt - Date.now();
  if (left > 0) {
    remainingMs = left;
    emit();
    return;
  }
  if (phase === 'focus') {
    persisted = {
      ...persisted,
      sessions: persisted.sessions + 1,
      totalFocusMs: persisted.totalFocusMs + persisted.focusMinutes * 60000,
    };
    savePersisted(persisted);
    phase = 'break';
    remainingMs = persisted.breakMinutes * 60000;
    endsAt = Date.now() + remainingMs;
    notify('Focus session finished', `Take a ${persisted.breakMinutes} minute break.`);
  } else {
    phase = 'idle';
    paused = false;
    endsAt = null;
    remainingMs = 0;
    stopTicker();
    notify('Break is over', 'Start the next focus session when you are ready.');
  }
  emit();
}

function getState(): SchoolworkState {
  const remaining = endsAt !== null ? Math.max(0, endsAt - Date.now()) : remainingMs;
  return {
    phase,
    paused,
    remainingMs: remaining,
    focusMinutes: persisted.focusMinutes,
    breakMinutes: persisted.breakMinutes,
    sessions: persisted.sessions,
    totalFocusMs: persisted.totalFocusMs,
  };
}

function start() {
  if (phase === 'idle') {
    phase = 'focus';
    remainingMs = persisted.focusMinutes * 60000;
  } else if (!paused) {
    return;
  }
  paused = false;
  endsAt = Date.now() + remainingMs;
  startTicker();
  emit();
}

function pause() {
  if (endsAt === null) return;
  remainingMs = Math.max(0, endsAt - Date.now());
  endsAt = null;
  paused = true;
  stopTicker();
  emit();
}

function reset() {
  phase = 'idle';
  paused = false;
  endsAt = null;
  remainingMs = 0;
  stopTicker();
  emit();
}

function setFocusMinutes(minutes: number) {
  persisted = { ...persisted, focusMinutes: clampMinutes(minutes, persisted.focusMinutes) };
  savePersisted(persisted);
  if (phase === 'idle') remainingMs = persisted.focusMinutes * 60000;
  emit();
}

function setBreakMinutes(minutes: number) {
  persisted = { ...persisted, breakMinutes: clampMinutes(minutes, persisted.breakMinutes) };
  savePersisted(persisted);
  emit();
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatFocusTotal(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

export const schoolwork = {
  getState,
  subscribe(onChange: () => void): () => void {
    listeners.add(onChange);
    return () => listeners.delete(onChange);
  },
  start,
  pause,
  reset,
  setFocusMinutes,
  setBreakMinutes,
};
