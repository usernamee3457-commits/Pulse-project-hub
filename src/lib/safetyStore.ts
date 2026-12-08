import { supabase } from './supabase';
import type { AgeBand, SafetyState } from './safety';

/**
 * Persistence for the guardian safety settings.
 *
 * Three modes, picked automatically:
 *  1. `supabase` — SUPABASE_URL/SUPABASE_ANON_KEY are configured: the shared
 *     tables hold the settings and push changes in realtime.
 *  2. `server`   — no keys, but this app's own Node server answers /api/safety,
 *     so every device that opens the hub reads and writes the same profile.
 *  3. `local`    — neither is available (static host): the same shape is
 *     mirrored in local storage so protection never silently disappears.
 *
 * The age profile, strike count and review log are one shared row, so the
 * setting follows the hub to every device rather than living in one browser.
 */

export const SAFETY_KEY = 'pulse_safety_v1';
export const EVENTS_KEY = 'pulse_safety_events_v1';
const SHARED_ID = 'shared';
const EVENT_LIMIT = 25;
const POLL_MS = 5000;

export type SafetyMode = 'supabase' | 'server' | 'local';

const SAFETY_FAIL_KEY = 'pulse_safety_cloud_fail_v1';
const SAFETY_RETRY_MS = 10 * 60 * 1000;

function cloudRecentlyFailed(): boolean {
  try {
    const at = Number(localStorage.getItem(SAFETY_FAIL_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < SAFETY_RETRY_MS;
  } catch {
    return false;
  }
}

function markCloudFailed() {
  try {
    localStorage.setItem(SAFETY_FAIL_KEY, String(Date.now()));
  } catch {
    /* private mode — the in-memory mode still degrades for this page */
  }
}

function clearCloudFailed() {
  try {
    localStorage.removeItem(SAFETY_FAIL_KEY);
  } catch {
    /* ignore */
  }
}

let mode: SafetyMode = supabase && !cloudRecentlyFailed() ? 'supabase' : 'server';

/** Current storage mode. Can downgrade to `local` if the store is unreachable. */
export function currentMode(): SafetyMode {
  return mode;
}

export const DEFAULT_STATE: SafetyState = {
  ageBand: 'teen',
  strikes: 0,
  blockedUntil: null,
  removed: false,
};

export interface SafetyEvent {
  id: string;
  reason: string;
  surface: string;
  createdAt: string;
}

interface Snapshot {
  state: SafetyState;
  events: SafetyEvent[];
  revision: number;
}

interface SafetyRow {
  id: string;
  age_band: string | null;
  strikes: number | null;
  blocked_until: string | null;
  removed: boolean | null;
}

interface EventRow {
  id: string;
  reason: string | null;
  surface: string | null;
  created_at: string;
}

function asBand(value: string | null | undefined): AgeBand {
  return value === 'kid' || value === 'adult' ? value : 'teen';
}

function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeState(input: Partial<SafetyState> | null | undefined): SafetyState {
  const strikes = Number(input?.strikes);
  const blocked = Number(input?.blockedUntil);
  return {
    ageBand: asBand(input?.ageBand as string | null | undefined),
    strikes: Number.isFinite(strikes) && strikes > 0 ? Math.floor(strikes) : 0,
    blockedUntil: Number.isFinite(blocked) && blocked > 0 ? Math.floor(blocked) : null,
    removed: Boolean(input?.removed),
  };
}

export function readSafetyCache(): SafetyState {
  try {
    const raw = localStorage.getItem(SAFETY_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    return normalizeState(JSON.parse(raw) as Partial<SafetyState>);
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function writeSafetyCache(next: SafetyState) {
  try {
    localStorage.setItem(SAFETY_KEY, JSON.stringify(next));
  } catch {
    /* private mode or full storage — the in-memory state still applies */
  }
}

export function readEventCache(): SafetyEvent[] {
  try {
    const raw = localStorage.getItem(EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SafetyEvent[];
    return Array.isArray(parsed) ? parsed.slice(0, EVENT_LIMIT) : [];
  } catch {
    return [];
  }
}

function writeEventCache(events: SafetyEvent[]) {
  try {
    localStorage.setItem(EVENTS_KEY, JSON.stringify(events.slice(0, EVENT_LIMIT)));
  } catch {
    /* ignore */
  }
}

function mapEvent(row: EventRow): SafetyEvent {
  return {
    id: row.id,
    reason: row.reason ?? 'inappropriate content',
    surface: row.surface ?? 'chat',
    createdAt: row.created_at,
  };
}

function mapRow(row: SafetyRow): SafetyState {
  const blocked = row.blocked_until ? Date.parse(row.blocked_until) : NaN;
  const strikes = Number(row.strikes);
  return {
    ageBand: asBand(row.age_band),
    strikes: Number.isFinite(strikes) && strikes > 0 ? Math.floor(strikes) : 0,
    blockedUntil: Number.isFinite(blocked) ? blocked : null,
    removed: Boolean(row.removed),
  };
}

function rowFor(next: SafetyState) {
  return {
    id: SHARED_ID,
    age_band: next.ageBand,
    strikes: next.strikes,
    blocked_until: next.blockedUntil ? new Date(next.blockedUntil).toISOString() : null,
    removed: next.removed,
    updated_at: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* App server store                                                    */
/* ------------------------------------------------------------------ */

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      cache: 'no-store',
    });
  } catch {
    throw new Error('The shared store is unreachable.');
  }

  if (response.status === 404 || response.status === 405 || response.status === 501) {
    // Static host without the API — fall back to this browser only.
    mode = 'local';
    throw new Error('This host has no shared store, so settings stay in this browser.');
  }
  if (!response.ok) {
    throw new Error(`The shared store responded ${response.status}.`);
  }

  try {
    return (await response.json()) as T;
  } catch {
    mode = 'local';
    throw new Error('This host has no shared store, so settings stay in this browser.');
  }
}

async function serverSnapshot(): Promise<Snapshot> {
  const data = await requestJson<{
    state?: Partial<SafetyState>;
    events?: SafetyEvent[];
    revision?: number;
  }>('/api/safety');
  const events = Array.isArray(data.events) ? data.events.slice(0, EVENT_LIMIT) : [];
  return {
    state: normalizeState(data.state),
    events,
    revision: Number(data.revision) || 0,
  };
}

/* ------------------------------------------------------------------ */
/* Reads and writes                                                    */
/* ------------------------------------------------------------------ */

/** Reads the shared settings, seeding the shared row the first time. */
export async function loadSafety(): Promise<SafetyState> {
  if (mode === 'server') {
    const snapshot = await serverSnapshot();
    writeSafetyCache(snapshot.state);
    return snapshot.state;
  }

  const sb = supabase;
  if (!sb) return readSafetyCache();

  try {
    const state = await cloudLoadSafety(sb);
    clearCloudFailed();
    return state;
  } catch {
    // Keys are present but the project cannot serve the hub (for example the
    // tables were never created). Degrade to the app server store so guardian
    // settings keep working instead of silently failing — and remember it, so
    // the next load does not wait on the cloud again.
    markCloudFailed();
    mode = 'server';
    const snapshot = await serverSnapshot();
    writeSafetyCache(snapshot.state);
    return snapshot.state;
  }
}

async function cloudLoadSafety(sb: NonNullable<typeof supabase>): Promise<SafetyState> {
  const { data, error } = await sb
    .from('pulse_safety')
    .select('*')
    .eq('id', SHARED_ID)
    .maybeSingle();
  if (error) throw new Error(error.message);

  if (!data) {
    const seeded = { ...DEFAULT_STATE };
    const { error: seedError } = await sb
      .from('pulse_safety')
      .upsert(rowFor(seeded), { onConflict: 'id' });
    if (seedError) throw new Error(seedError.message);
    return seeded;
  }
  return mapRow(data as SafetyRow);
}

export async function saveSafety(next: SafetyState): Promise<void> {
  writeSafetyCache(next);

  if (mode === 'server') {
    await requestJson<Snapshot>('/api/safety', {
      method: 'PUT',
      body: JSON.stringify(next),
    });
    return;
  }

  const sb = supabase;
  if (!sb) return;
  const { error } = await sb.from('pulse_safety').upsert(rowFor(next), { onConflict: 'id' });
  if (error) throw new Error(error.message);
}

export async function loadEvents(): Promise<SafetyEvent[]> {
  if (mode === 'server') {
    const snapshot = await serverSnapshot();
    writeEventCache(snapshot.events);
    return snapshot.events;
  }

  const sb = supabase;
  if (!sb) return readEventCache();

  const { data, error } = await sb
    .from('pulse_safety_events')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(EVENT_LIMIT);
  if (error) throw new Error(error.message);
  const events = ((data ?? []) as EventRow[]).map(mapEvent);
  writeEventCache(events);
  return events;
}

/** Records a blocked attempt so a guardian can review it from any device. */
export async function logViolation(reason: string, surface: string): Promise<SafetyEvent[]> {
  const event: SafetyEvent = {
    id: uid(),
    reason,
    surface,
    createdAt: new Date().toISOString(),
  };
  const cached = [event, ...readEventCache()].slice(0, EVENT_LIMIT);
  writeEventCache(cached);

  if (mode === 'server') {
    const snapshot = await requestJson<{ events?: SafetyEvent[] }>('/api/safety/events', {
      method: 'POST',
      body: JSON.stringify({ reason, surface }),
    });
    const events = Array.isArray(snapshot.events) ? snapshot.events.slice(0, EVENT_LIMIT) : cached;
    writeEventCache(events);
    return events;
  }

  const sb = supabase;
  if (!sb) return cached;

  const { error } = await sb.from('pulse_safety_events').insert({ reason, surface });
  if (error) throw new Error(error.message);
  return loadEvents();
}

/** Live updates: realtime rows, server polling, or other tabs in local mode. */
export function subscribeToSafety(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === SAFETY_KEY || event.key === EVENTS_KEY) onChange();
  };
  window.addEventListener('storage', onStorage);

  let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
  const sb = supabase;
  if (mode === 'supabase' && sb) {
    channel = sb
      .channel('pulse-safety')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pulse_safety' }, () =>
        onChange(),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pulse_safety_events' },
        () => onChange(),
      )
      .subscribe();
  }

  let timer = 0;
  let lastRevision = -1;
  if (mode === 'server') {
    timer = window.setInterval(() => {
      void serverSnapshot()
        .then((snapshot) => {
          if (snapshot.revision !== lastRevision) {
            lastRevision = snapshot.revision;
            onChange();
          }
        })
        .catch(() => {
          /* keep the cached values; a failed save surfaces the error in the panel */
        });
    }, POLL_MS);
  }

  return () => {
    window.removeEventListener('storage', onStorage);
    if (timer) window.clearInterval(timer);
    if (channel && sb) void sb.removeChannel(channel);
  };
}
