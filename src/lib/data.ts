import { supabase, cloudConfigured } from './supabase';
import type { HubData, Message, NewTask, Priority, StorageMode, Task, VideoLink } from './types';
import { dayOffset } from './date';
import { pollIntervalMs } from './lite';

/**
 * Where the hub's tasks, chat and video links live.
 *
 * 1. `cloud`  — Supabase keys are configured: the shared tables hold the data
 *               and push changes to every open device in realtime.
 * 2. `server` — no keys, but this app's own Node server answers /api/hub, so
 *               every device that opens the hub sees the same tasks, chat and
 *               video links.
 * 3. `local`  — neither is available (static host): the same shape is kept in
 *               this browser's local storage.
 */

const CLOUD_FAIL_KEY = 'pulse_hub_cloud_fail_v1';
/** How long a failed cloud attempt is remembered before Supabase is retried. */
const CLOUD_RETRY_MS = 10 * 60 * 1000;

function cloudRecentlyFailed(): boolean {
  try {
    const at = Number(localStorage.getItem(CLOUD_FAIL_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < CLOUD_RETRY_MS;
  } catch {
    return false;
  }
}

function markCloudFailed() {
  try {
    localStorage.setItem(CLOUD_FAIL_KEY, String(Date.now()));
  } catch {
    /* private mode — this page still degrades through the in-memory mode */
  }
}

function clearCloudFailed() {
  try {
    localStorage.removeItem(CLOUD_FAIL_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Supabase is preferred only while it is actually answering. A recent failure
 * (tables never created, request blocked, slow network) is remembered, so the
 * hub opens straight from its own server database instead of waiting on the
 * cloud attempt again on every load.
 */
let mode: StorageMode = cloudConfigured && !cloudRecentlyFailed() ? 'cloud' : 'server';

/** Current mode. Can downgrade to `local` if the API turns out to be missing. */
export function currentMode(): StorageMode {
  return mode;
}

const LS_KEY = 'pulse_hub_v1';
/** Last snapshot this browser saw from the shared store (safety net, not the source of truth). */
const MIRROR_KEY = 'pulse_hub_mirror_v1';
const POLL_FALLBACK_MS = 5000;

const listeners = new Set<() => void>();
function emit() {
  listeners.forEach((fn) => fn());
}

interface TaskRow {
  id: string;
  name: string;
  owner: string | null;
  due_date: string | null;
  priority: string | null;
  done: boolean | null;
  created_at: string;
}

interface MessageRow {
  id: string;
  author: string | null;
  body: string | null;
  created_at: string;
}

interface VideoRow {
  id: string;
  url: string | null;
  created_at: string;
}

interface HubPayload extends HubData {
  revision: number;
}

function asPriority(value: string | null | undefined): Priority {
  return value === 'High' || value === 'Low' ? value : 'Medium';
}

function mapTask(row: TaskRow): Task {
  return {
    id: row.id,
    name: row.name,
    owner: row.owner ?? 'Unassigned',
    due: row.due_date ?? '',
    priority: asPriority(row.priority),
    done: Boolean(row.done),
    createdAt: row.created_at,
  };
}

function mapMessage(row: MessageRow): Message {
  return {
    id: row.id,
    author: row.author ?? 'Guest',
    body: row.body ?? '',
    createdAt: row.created_at,
  };
}

function mapVideo(row: VideoRow): VideoLink {
  return { id: row.id, url: row.url ?? '', createdAt: row.created_at };
}

function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function seed(): HubData {
  const now = new Date().toISOString();
  return {
    tasks: [
      { id: uid(), name: 'Kickoff call', owner: 'Me', due: dayOffset(-2), priority: 'High', done: false, createdAt: now },
      { id: uid(), name: 'Draft proposal', owner: 'Me', due: dayOffset(3), priority: 'Medium', done: false, createdAt: now },
      { id: uid(), name: 'Send invoice', owner: 'Client', due: dayOffset(10), priority: 'Low', done: false, createdAt: now },
      { id: uid(), name: 'Brand assets', owner: 'Me', due: dayOffset(-5), priority: 'Medium', done: true, createdAt: now },
    ],
    messages: [],
    videos: [],
  };
}

function readLocal(): HubData {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) {
      const initial = seed();
      writeLocal(initial);
      return initial;
    }
    const parsed = JSON.parse(raw) as Partial<HubData>;
    return normalizeHub(parsed);
  } catch {
    return { tasks: [], messages: [], videos: [] };
  }
}

function writeLocal(data: HubData) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(data));
  } catch {
    /* storage may be full or blocked; the UI still updates in memory */
  }
  emit();
}

export function normalizeHub(input: Partial<HubData> | null | undefined): HubData {
  return {
    tasks: Array.isArray(input?.tasks) ? (input.tasks as Task[]) : [],
    messages: Array.isArray(input?.messages) ? (input.messages as Message[]) : [],
    videos: Array.isArray(input?.videos) ? (input.videos as VideoLink[]) : [],
  };
}

function hasRows(data: HubData | null | undefined): boolean {
  return Boolean(data && (data.tasks.length || data.messages.length || data.videos.length));
}

/**
 * Keeps a copy of the shared snapshot in this browser so a redeploy — which
 * recreates the container and empties the server store — cannot wipe the hub
 * for good. It is cleared whenever the shared snapshot is emptied on purpose,
 * so a reset is never resurrected.
 */
function writeMirror(data: HubData) {
  try {
    if (hasRows(data)) localStorage.setItem(MIRROR_KEY, JSON.stringify(data));
    else localStorage.removeItem(MIRROR_KEY);
  } catch {
    /* storage may be full or blocked; the mirror is only a safety net */
  }
}

function readMirror(): HubData | null {
  try {
    const raw = localStorage.getItem(MIRROR_KEY);
    if (!raw) return null;
    const parsed = normalizeHub(JSON.parse(raw) as Partial<HubData>);
    return hasRows(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function localMutate(mutate: (data: HubData) => void) {
  const data = readLocal();
  mutate(data);
  writeLocal(data);
}

async function loadCloud(): Promise<HubData> {
  const sb = supabase;
  if (!sb) return readLocal();
  const [tasks, messages, videos] = await Promise.all([
    sb.from('pulse_tasks').select('*').order('created_at', { ascending: true }),
    sb.from('pulse_messages').select('*').order('created_at', { ascending: true }),
    sb.from('pulse_videos').select('*').order('created_at', { ascending: true }),
  ]);
  const error = tasks.error ?? messages.error ?? videos.error;
  if (error) throw new Error(error.message);
  return {
    tasks: ((tasks.data ?? []) as TaskRow[]).map(mapTask),
    messages: ((messages.data ?? []) as MessageRow[]).map(mapMessage),
    videos: ((videos.data ?? []) as VideoRow[]).map(mapVideo),
  };
}

const CLOUD_MIGRATED_KEY = 'pulse_hub_cloud_migrated_v1';

async function insertRows(query: PromiseLike<{ error: { message: string } | null }>): Promise<void> {
  const { error } = await query;
  if (error) throw new Error(error.message);
}

/**
 * Moves data that was saved before the database was usable into Supabase.
 *
 * Runs once per browser and only while the tables are still empty, so it can
 * never overwrite rows another device already stored. The temporary app-server
 * snapshot is the preferred source (it holds what every device has seen); this
 * browser's local snapshot is the fallback. Returns true when rows were copied.
 */
async function migrateExistingData(
  sb: NonNullable<typeof supabase>,
  cloud: HubData,
): Promise<boolean> {
  if (cloud.tasks.length || cloud.messages.length || cloud.videos.length) return false;

  let alreadyDone = false;
  try {
    alreadyDone = Boolean(localStorage.getItem(CLOUD_MIGRATED_KEY));
  } catch {
    alreadyDone = false;
  }
  if (alreadyDone) return false;

  let source: HubData | null = null;
  try {
    source = normalizeHub(await requestJson<HubPayload>('/api/hub'));
  } catch {
    source = null;
  }

  if (!hasRows(source)) {
    try {
      const raw = localStorage.getItem(LS_KEY);
      source = raw ? normalizeHub(JSON.parse(raw) as Partial<HubData>) : null;
    } catch {
      source = null;
    }
  }

  if (!source || !hasRows(source)) return false;

  if (source.tasks.length) {
    await insertRows(
      sb.from('pulse_tasks').insert(
        source.tasks.map((task) => ({
          name: task.name,
          owner: task.owner,
          due_date: task.due || null,
          priority: task.priority,
          done: task.done,
          created_at: task.createdAt,
        })),
      ),
    );
  }
  if (source.messages.length) {
    await insertRows(
      sb.from('pulse_messages').insert(
        source.messages.map((message) => ({
          author: message.author,
          body: message.body,
          created_at: message.createdAt,
        })),
      ),
    );
  }
  if (source.videos.length) {
    await insertRows(
      sb.from('pulse_videos').insert(
        source.videos.map((video) => ({ url: video.url, created_at: video.createdAt })),
      ),
    );
  }

  try {
    localStorage.setItem(CLOUD_MIGRATED_KEY, new Date().toISOString());
  } catch {
    /* the copy already happened; the marker is only an optimisation */
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* App server store                                                    */
/* ------------------------------------------------------------------ */

/** Revision the next write is based on, so a stale save is rejected. */
let serverRevision = 0;

const NO_STORE =
  'This host has no shared store, so tasks, chat and video links stay in this browser.';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      cache: 'no-store',
    });
  } catch {
    throw new Error('The shared hub is unreachable.');
  }

  if (response.status === 404 || response.status === 405 || response.status === 501) {
    mode = 'local';
    throw new Error(NO_STORE);
  }
  if (!response.ok) {
    throw new Error(`The shared hub responded ${response.status}.`);
  }

  try {
    return (await response.json()) as T;
  } catch {
    mode = 'local';
    throw new Error(NO_STORE);
  }
}

async function serverLoad(): Promise<HubData> {
  const payload = await requestJson<HubPayload>('/api/hub');
  serverRevision = Number(payload.revision) || 0;
  const data = normalizeHub(payload);
  writeMirror(data);
  return data;
}

/**
 * Reads the shared snapshot, applies one change and writes it back. A rejected
 * write means another device saved first, so the change is re-applied once to
 * the fresh copy instead of overwriting that device's work.
 */
async function serverMutate(mutate: (data: HubData) => void): Promise<void> {
  let conflict = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const data = await serverLoad();
    mutate(data);

    const response = await fetch('/api/hub', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ ...data, baseRevision: serverRevision }),
    });

    if (response.status === 409) {
      conflict = true;
      continue;
    }
    if (response.status === 404 || response.status === 405 || response.status === 501) {
      mode = 'local';
      throw new Error(NO_STORE);
    }
    if (!response.ok) {
      throw new Error(`The shared hub responded ${response.status}.`);
    }

    const payload = (await response.json()) as HubPayload;
    serverRevision = Number(payload.revision) || serverRevision + 1;
    emit();
    return;
  }

  throw new Error(
    conflict ? 'Another device saved at the same moment — please try again.' : 'That change could not be saved.',
  );
}

/* ------------------------------------------------------------------ */
/* Reads and writes                                                    */
/* ------------------------------------------------------------------ */

/** Set when the Supabase project is configured but unusable (missing tables, RLS). */
let cloudFailure: string | null = null;

export function cloudFailureReason(): string | null {
  return cloudFailure;
}

export async function loadData(): Promise<HubData> {
  if (mode === 'cloud') {
    const sb = supabase;
    try {
      const cloud = await loadCloud();
      clearCloudFailed();
      if (sb) {
        const migrated = await migrateExistingData(sb, cloud).catch(() => false);
        if (migrated) return await loadCloud();
      }
      return cloud;
    } catch (err) {
      // The keys are present but the project cannot serve the hub (for example
      // the tables were never created). Degrade to the app server store so the
      // hub keeps working instead of showing an empty, broken board.
      cloudFailure = err instanceof Error ? err.message : 'The shared database is unreachable.';
      markCloudFailed();
      mode = 'server';
    }
  }
  if (mode === 'local') return readLocal();
  try {
    const data = await serverLoad();
    // Revision 1 means this server instance has never stored anything — a fresh
    // container after a redeploy. Put this browser's backup back so a deploy
    // does not silently empty the hub.
    if (!hasRows(data) && serverRevision <= 1) {
      const mirror = readMirror();
      if (mirror) {
        await serverMutate((target) => {
          if (hasRows(target)) return;
          target.tasks = mirror.tasks;
          target.messages = mirror.messages;
          target.videos = mirror.videos;
        });
        return await serverLoad();
      }
    }
    return data;
  } catch (error) {
    // The request may have downgraded the mode to `local` (static host).
    if (currentMode() === 'local') return readLocal();
    throw error;
  }
}

export async function addTask(input: NewTask): Promise<void> {
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    const { error } = await sb.from('pulse_tasks').insert({
      name: input.name,
      owner: input.owner,
      due_date: input.due,
      priority: input.priority,
      done: false,
    });
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  if (mode === 'local') {
    localMutate((data) => {
      data.tasks.push({
        id: uid(),
        name: input.name,
        owner: input.owner,
        due: input.due,
        priority: input.priority,
        done: false,
        createdAt: new Date().toISOString(),
      });
    });
    return;
  }
  await serverMutate((data) => {
    data.tasks.push({
      id: uid(),
      name: input.name,
      owner: input.owner,
      due: input.due,
      priority: input.priority,
      done: false,
      createdAt: new Date().toISOString(),
    });
  });
}

export async function setTaskDone(id: string, done: boolean): Promise<void> {
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    const { error } = await sb.from('pulse_tasks').update({ done }).eq('id', id);
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  if (mode === 'local') {
    localMutate((data) => {
      data.tasks = data.tasks.map((t) => (t.id === id ? { ...t, done } : t));
    });
    return;
  }
  await serverMutate((data) => {
    data.tasks = data.tasks.map((t) => (t.id === id ? { ...t, done } : t));
  });
}

export async function deleteTask(id: string): Promise<void> {
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    const { error } = await sb.from('pulse_tasks').delete().eq('id', id);
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  if (mode === 'local') {
    localMutate((data) => {
      data.tasks = data.tasks.filter((t) => t.id !== id);
    });
    return;
  }
  await serverMutate((data) => {
    data.tasks = data.tasks.filter((t) => t.id !== id);
  });
}

export async function addMessage(author: string, body: string): Promise<void> {
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    const { error } = await sb.from('pulse_messages').insert({ author, body });
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  if (mode === 'local') {
    localMutate((data) => {
      data.messages.push({ id: uid(), author, body, createdAt: new Date().toISOString() });
    });
    return;
  }
  await serverMutate((data) => {
    data.messages.push({ id: uid(), author, body, createdAt: new Date().toISOString() });
  });
}

export async function addVideo(url: string): Promise<void> {
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    const { error } = await sb.from('pulse_videos').insert({ url });
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  if (mode === 'local') {
    localMutate((data) => {
      data.videos.push({ id: uid(), url, createdAt: new Date().toISOString() });
    });
    return;
  }
  await serverMutate((data) => {
    data.videos.push({ id: uid(), url, createdAt: new Date().toISOString() });
  });
}

export async function deleteVideo(id: string): Promise<void> {
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    const { error } = await sb.from('pulse_videos').delete().eq('id', id);
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  if (mode === 'local') {
    localMutate((data) => {
      data.videos = data.videos.filter((v) => v.id !== id);
    });
    return;
  }
  await serverMutate((data) => {
    data.videos = data.videos.filter((v) => v.id !== id);
  });
}

export async function clearAll(): Promise<void> {
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    const results = await Promise.all([
      sb.from('pulse_tasks').delete().not('id', 'is', null),
      sb.from('pulse_messages').delete().not('id', 'is', null),
      sb.from('pulse_videos').delete().not('id', 'is', null),
    ]);
    const error = results.find((r) => r.error)?.error;
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  if (mode === 'local') {
    try {
      localStorage.removeItem(LS_KEY);
    } catch {
      /* ignore */
    }
    emit();
    return;
  }
  await serverMutate((data) => {
    data.tasks = [];
    data.messages = [];
    data.videos = [];
  });
}

/**
 * Replaces the entire hub with a restored backup (Data → Import backup).
 * Reuses the same storage modes as every other write, so a restore lands
 * wherever the hub currently lives.
 */
export async function replaceAll(next: HubData): Promise<void> {
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    const cleared = await Promise.all([
      sb.from('pulse_tasks').delete().not('id', 'is', null),
      sb.from('pulse_messages').delete().not('id', 'is', null),
      sb.from('pulse_videos').delete().not('id', 'is', null),
    ]);
    const clearError = cleared.find((r) => r.error)?.error;
    if (clearError) throw new Error(clearError.message);

    if (next.tasks.length) {
      const { error } = await sb.from('pulse_tasks').insert(
        next.tasks.map((task) => ({
          name: task.name,
          owner: task.owner,
          due_date: task.due,
          priority: task.priority,
          done: task.done,
        })),
      );
      if (error) throw new Error(error.message);
    }
    if (next.messages.length) {
      const { error } = await sb
        .from('pulse_messages')
        .insert(next.messages.map((message) => ({ author: message.author, body: message.body })));
      if (error) throw new Error(error.message);
    }
    if (next.videos.length) {
      const { error } = await sb
        .from('pulse_videos')
        .insert(next.videos.map((video) => ({ url: video.url })));
      if (error) throw new Error(error.message);
    }
    emit();
    return;
  }
  if (mode === 'local') {
    writeLocal(next);
    emit();
    return;
  }
  await serverMutate((data) => {
    data.tasks = next.tasks;
    data.messages = next.messages;
    data.videos = next.videos;
  });
}

/** Local writes, other tabs, server polling or (in cloud mode) database changes. */
export function subscribeToChanges(onChange: () => void): () => void {
  listeners.add(onChange);
  const onStorage = (event: StorageEvent) => {
    if (event.key === LS_KEY) onChange();
  };
  window.addEventListener('storage', onStorage);

  let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
  const sb = supabase;
  if (mode === 'cloud' && sb) {
    channel = sb
      .channel('pulse-hub')
      .on('postgres_changes', { event: '*', schema: 'public' }, () => onChange())
      .subscribe();
  }

  let timer = 0;
  if (mode === 'server') {
    let lastRevision = -1;
    timer = window.setInterval(() => {
      void serverLoad()
        .then(() => {
          if (serverRevision !== lastRevision) {
            lastRevision = serverRevision;
            onChange();
          }
        })
        .catch(() => {
          /* keep what is on screen; a failed save shows its own error */
        });
    }, pollIntervalMs() || POLL_FALLBACK_MS);
  }

  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onStorage);
    if (timer) window.clearInterval(timer);
    if (channel && sb) void sb.removeChannel(channel);
  };
}
