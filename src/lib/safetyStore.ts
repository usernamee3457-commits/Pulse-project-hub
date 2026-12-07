import { supabase } from './supabase';
import type { AgeBand, SafetyState } from './safety';

/**
 * Persistence for the guardian safety settings.
 *
 * When Supabase keys are present the age profile, strike count and the review
 * log live in the shared database, so a guardian's decision follows the hub to
 * every device instead of being trapped in one browser. Without keys — or while
 * the database is unreachable — the same shape is mirrored in local storage so
 * the protection never silently disappears.
 */

export const SAFETY_KEY = 'pulse_safety_v1';
export const EVENTS_KEY = 'pulse_safety_events_v1';
const SHARED_ID = 'shared';
const EVENT_LIMIT = 25;

export const cloudSafety = Boolean(supabase);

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

export function readSafetyCache(): SafetyState {
  try {
    const raw = localStorage.getItem(SAFETY_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw) as Partial<SafetyState>;
    const strikes = Number(parsed.strikes);
    return {
      ageBand: asBand(parsed.ageBand),
      strikes: Number.isFinite(strikes) && strikes > 0 ? Math.floor(strikes) : 0,
      blockedUntil: typeof parsed.blockedUntil === 'number' ? parsed.blockedUntil : null,
      removed: Boolean(parsed.removed),
    };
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

/** Reads the shared settings, creating the row the first time the hub runs. */
export async function loadSafety(): Promise<SafetyState> {
  const sb = supabase;
  if (!sb) return readSafetyCache();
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
  const sb = supabase;
  if (!sb) return;
  const { error } = await sb.from('pulse_safety').upsert(rowFor(next), { onConflict: 'id' });
  if (error) throw new Error(error.message);
}

export async function loadEvents(): Promise<SafetyEvent[]> {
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
  const sb = supabase;
  if (!sb) return cached;
  const { error } = await sb.from('pulse_safety_events').insert({ reason, surface });
  if (error) throw new Error(error.message);
  return loadEvents();
}

/** Live updates from the shared rows, plus other tabs in local mode. */
export function subscribeToSafety(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === SAFETY_KEY || event.key === EVENTS_KEY) onChange();
  };
  window.addEventListener('storage', onStorage);

  let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
  const sb = supabase;
  if (sb) {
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

  return () => {
    window.removeEventListener('storage', onStorage);
    if (channel && sb) void sb.removeChannel(channel);
  };
}
