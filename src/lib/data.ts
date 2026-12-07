import { supabase, cloudConfigured } from './supabase';
import type { HubData, Message, NewTask, Priority, StorageMode, Task, VideoLink } from './types';
import { dayOffset } from './date';

/**
 * The hub talks to the shared Supabase tables when the project keys are present,
 * otherwise it keeps the same shape in this browser's local storage.
 */
export const storageMode: StorageMode = cloudConfigured ? 'cloud' : 'local';

const LS_KEY = 'pulse_hub_v1';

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
    return {
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      videos: Array.isArray(parsed.videos) ? parsed.videos : [],
    };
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

export async function loadData(): Promise<HubData> {
  if (storageMode === 'cloud') return loadCloud();
  return readLocal();
}

export async function addTask(input: NewTask): Promise<void> {
  const sb = supabase;
  if (sb) {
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
  const data = readLocal();
  data.tasks.push({
    id: uid(),
    name: input.name,
    owner: input.owner,
    due: input.due,
    priority: input.priority,
    done: false,
    createdAt: new Date().toISOString(),
  });
  writeLocal(data);
}

export async function setTaskDone(id: string, done: boolean): Promise<void> {
  const sb = supabase;
  if (sb) {
    const { error } = await sb.from('pulse_tasks').update({ done }).eq('id', id);
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  const data = readLocal();
  data.tasks = data.tasks.map((t) => (t.id === id ? { ...t, done } : t));
  writeLocal(data);
}

export async function deleteTask(id: string): Promise<void> {
  const sb = supabase;
  if (sb) {
    const { error } = await sb.from('pulse_tasks').delete().eq('id', id);
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  const data = readLocal();
  data.tasks = data.tasks.filter((t) => t.id !== id);
  writeLocal(data);
}

export async function addMessage(author: string, body: string): Promise<void> {
  const sb = supabase;
  if (sb) {
    const { error } = await sb.from('pulse_messages').insert({ author, body });
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  const data = readLocal();
  data.messages.push({ id: uid(), author, body, createdAt: new Date().toISOString() });
  writeLocal(data);
}

export async function addVideo(url: string): Promise<void> {
  const sb = supabase;
  if (sb) {
    const { error } = await sb.from('pulse_videos').insert({ url });
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  const data = readLocal();
  data.videos.push({ id: uid(), url, createdAt: new Date().toISOString() });
  writeLocal(data);
}

export async function deleteVideo(id: string): Promise<void> {
  const sb = supabase;
  if (sb) {
    const { error } = await sb.from('pulse_videos').delete().eq('id', id);
    if (error) throw new Error(error.message);
    emit();
    return;
  }
  const data = readLocal();
  data.videos = data.videos.filter((v) => v.id !== id);
  writeLocal(data);
}

export async function clearAll(): Promise<void> {
  const sb = supabase;
  if (sb) {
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
  try {
    localStorage.removeItem(LS_KEY);
  } catch {
    /* ignore */
  }
  emit();
}

/** Local writes, cross-tab changes and (in cloud mode) database changes. */
export function subscribeToChanges(onChange: () => void): () => void {
  listeners.add(onChange);
  const onStorage = (event: StorageEvent) => {
    if (event.key === LS_KEY) onChange();
  };
  window.addEventListener('storage', onStorage);

  let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;
  const sb = supabase;
  if (sb) {
    channel = sb
      .channel('pulse-hub')
      .on('postgres_changes', { event: '*', schema: 'public' }, () => onChange())
      .subscribe();
  }

  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onStorage);
    if (channel && sb) void sb.removeChannel(channel);
  };
}
