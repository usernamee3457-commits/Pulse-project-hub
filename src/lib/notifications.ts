import type { Task } from './types';

const ENABLED_KEY = 'pulse_notify_enabled';
const SEEN_KEY = 'pulse_notified';

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function notificationsEnabled(): boolean {
  if (!notificationsSupported()) return false;
  try {
    return localStorage.getItem(ENABLED_KEY) === '1' && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

export function setNotificationsEnabled(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(ENABLED_KEY, '1');
    else localStorage.removeItem(ENABLED_KEY);
  } catch {
    /* ignore */
  }
}

export async function requestNotifications(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (!notificationsSupported()) return 'unsupported';
  try {
    const result = await Notification.requestPermission();
    return result === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

/** Fires one browser notification per task per day for due-today or overdue work. */
export function notifyDueTasks(tasks: Task[], today: string) {
  if (!notificationsEnabled()) return;
  const stamp = new Date().toISOString().slice(0, 10);
  let seen: string[] = [];
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const parsed = raw ? (JSON.parse(raw) as { day?: string; ids?: string[] }) : null;
    seen = parsed?.day === stamp ? parsed.ids ?? [] : [];
  } catch {
    seen = [];
  }

  const due = tasks.filter((t) => !t.done && t.due && t.due <= today && !seen.includes(t.id));
  if (!due.length) return;

  due.slice(0, 4).forEach((task) => {
    try {
      new Notification('Pulse reminder', {
        body: `${task.name} (${task.owner}) — due ${task.due}`,
      });
    } catch {
      /* notification may be blocked */
    }
  });

  try {
    localStorage.setItem(
      SEEN_KEY,
      JSON.stringify({ day: stamp, ids: [...seen, ...due.map((t) => t.id)] }),
    );
  } catch {
    /* ignore */
  }
}
