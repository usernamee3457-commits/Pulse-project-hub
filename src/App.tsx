import { useEffect, useMemo, useState } from 'react';
import { Overview } from './components/Overview';
import { TaskBoard } from './components/TaskBoard';
import { Reminders } from './components/Reminders';
import { Videos } from './components/Videos';
import { Chat } from './components/Chat';
import { DataPanel, MusicPanel, SharePanel, ThemePanel } from './components/Panels';
import { useHub } from './lib/useHub';
import { readShareHash } from './lib/share';
import { notificationsSupported, notifyDueTasks } from './lib/notifications';
import { formatDate, todayISO } from './lib/date';
import type { Task } from './lib/types';

const THEME_KEY = 'pulse_theme_v2';

function readTheme(): string {
  try {
    return localStorage.getItem(THEME_KEY) ?? 'minimalist';
  } catch {
    return 'minimalist';
  }
}

export default function App() {
  const hub = useHub();
  const [theme, setTheme] = useState<string>(readTheme);
  const sharedTasks = useMemo(() => readShareHash(window.location.hash), []);
  const [sharedOpen, setSharedOpen] = useState(Boolean(sharedTasks));
  const shared = sharedTasks && sharedOpen ? sharedTasks : null;
  const tasks = shared ?? hub.tasks;
  const readOnly = Boolean(shared);

  useEffect(() => {
    document.body.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  useEffect(() => {
    if (readOnly || hub.status !== 'ready') return;
    const timer = window.setTimeout(() => notifyDueTasks(hub.tasks, todayISO()), 1200);
    return () => window.clearTimeout(timer);
  }, [hub.tasks, hub.status, readOnly]);

  function leaveSharedView() {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    setSharedOpen(false);
  }

  async function remind(task: Task) {
    await hub.actions.sendMessage(
      'Pulse',
      `Reminder for ${task.owner}: "${task.name}" is due ${formatDate(task.due)}.`,
    );
    if (notificationsSupported() && Notification.permission === 'granted') {
      try {
        new Notification('Pulse reminder', { body: `${task.name} — ${task.owner}` });
      } catch {
        /* ignore */
      }
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>Pulse Project Hub</h1>
          <p>Track projects, chat, and stream. Works anywhere, no account needed.</p>
        </div>
        <span className="mode-badge">
          {hub.mode === 'cloud' ? 'Shared database' : 'This browser only'}
        </span>
      </header>

      {shared && (
        <div className="banner">
          Shared read-only view — changes here are not saved.{' '}
          <button type="button" className="link" onClick={leaveSharedView}>
            Open my own board
          </button>
        </div>
      )}

      {hub.error && (
        <div className="banner error">
          {hub.error}{' '}
          <button type="button" className="link" onClick={hub.actions.refresh}>
            Retry
          </button>
        </div>
      )}

      {hub.status === 'loading' && <div className="banner">Loading your hub…</div>}

      <main>
        <div className="column">
          <Overview tasks={tasks} />
          <TaskBoard
            tasks={tasks}
            readOnly={readOnly}
            onToggle={(id, done) => void hub.actions.setTaskDone(id, done)}
            onRemove={(id) => void hub.actions.removeTask(id)}
            onAdd={hub.actions.addTask}
          />
          <Reminders tasks={tasks} readOnly={readOnly} onRemind={(task) => void remind(task)} />
          <Videos
            videos={hub.videos}
            readOnly={readOnly}
            onAdd={hub.actions.addVideo}
            onRemove={(id) => void hub.actions.removeVideo(id)}
          />
        </div>

        <aside>
          <ThemePanel theme={theme} onChange={setTheme} />
          <MusicPanel />
          <Chat
            messages={hub.messages}
            readOnly={readOnly}
            onSend={hub.actions.sendMessage}
          />
          <SharePanel tasks={tasks} readOnly={readOnly} />
          <DataPanel mode={hub.mode} onReset={hub.actions.reset} />
        </aside>
      </main>

      <footer className="footer muted small">
        {hub.mode === 'cloud'
          ? 'Tasks, chat and video links are shared through your Supabase project.'
          : 'Tasks, chat and video links are stored in this browser. Add Supabase keys to share them with your team.'}
      </footer>
    </div>
  );
}
