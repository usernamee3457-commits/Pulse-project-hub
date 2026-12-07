import type { Priority, Task } from './types';

interface SharedTask {
  n: string;
  o?: string;
  d?: string;
  p?: Priority;
  done: boolean;
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary);
}

function fromBase64(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Builds a read-only snapshot link. Only the fields the user ticked are included. */
export function buildShareUrl(
  tasks: Task[],
  options: { includeDue: boolean; includeOwner: boolean },
): string {
  const payload: SharedTask[] = tasks.map((task) => {
    const item: SharedTask = { n: task.name, p: task.priority, done: task.done };
    if (options.includeDue && task.due) item.d = task.due;
    if (options.includeOwner && task.owner) item.o = task.owner;
    return item;
  });
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}#s=${toBase64(JSON.stringify(payload))}`;
}

export function readShareHash(hash: string): Task[] | null {
  if (!hash.startsWith('#s=')) return null;
  try {
    const parsed = JSON.parse(fromBase64(hash.slice(3))) as SharedTask[];
    if (!Array.isArray(parsed)) return null;
    return parsed.map((item, index) => ({
      id: `shared-${index}`,
      name: String(item.n ?? 'Task'),
      owner: item.o ?? '—',
      due: item.d ?? '',
      priority: item.p === 'High' || item.p === 'Low' ? item.p : 'Medium',
      done: Boolean(item.done),
      createdAt: '',
    }));
  } catch {
    return null;
  }
}
