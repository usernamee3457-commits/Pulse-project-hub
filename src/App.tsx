import { useEffect, useMemo, useState } from 'react';
import { Overview } from './components/Overview';
import { TaskBoard } from './components/TaskBoard';
import { Reminders } from './components/Reminders';
import { Videos } from './components/Videos';
import { Chat } from './components/Chat';
import { ConnectionPanel, DataPanel, MusicPanel, SharePanel, ThemePanel } from './components/Panels';
import { SafetyPanel } from './components/SafetyPanel';
import { SchoolworkTimer } from './components/SchoolworkTimer';
import { useHub } from './lib/useHub';
import { cloudFailureReason } from './lib/data';
import { useSafety } from './lib/safety';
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

interface Notice {
  tone: 'warn' | 'bad';
  text: string;
}

export default function App() {
  const hub = useHub();
  const safety = useSafety();
  const [theme, setTheme] = useState<string>(readTheme);
  const [notice, setNotice] = useState<Notice | null>(null);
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

  const scope = safety.shared ? 'for everyone on this hub' : 'for this browser';

  function handleViolation(reason: string, surface: 'chat' | 'video link' = 'chat') {
    const outcome = safety.recordViolation(reason, surface);
    if (outcome.removed) {
      setNotice({
        tone: 'bad',
        text: `Blocked again (${reason}). Music, videos and chat are now removed ${scope} after ${outcome.strikes} strikes. A guardian can restore access in Safety & age.`,
      });
      return;
    }
    setNotice({
      tone: 'warn',
      text: `Blocked: ${reason}. Chat is paused for 15 minutes — strike ${outcome.strikes} of 2. One more and music, videos and chat are removed.`,
    });
  }

  const musicLocked = !safety.allowed('music');
  const videosLocked = !safety.allowed('videos');
  const chatBlocked = !safety.allowed('chat');

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>Pulse Project Hub</h1>
          <p>Track projects, chat, and stream. Works anywhere, no account needed.</p>
        </div>
        <span className={`mode-badge ${hub.mode === 'server' ? 'temp' : ''}`}>
          {hub.mode === 'cloud'
            ? 'Saved permanently'
            : hub.mode === 'server'
              ? 'Hub database'
              : 'This browser only'}
        </span>
      </header>

      {hub.mode === 'server' && !readOnly && (
        <div className="banner warn">
          Saved in the hub's own database on the app server. A redeploy clears that file, but
          this browser keeps a backup and puts it back automatically when you reopen the hub.{' '}
          {cloudFailureReason() ? (
            <>
              The shared database rejected the request: <code>{cloudFailureReason()}</code>. Creating
              the missing tables makes this permanent.
            </>
          ) : (
            'Save a backup from Data below to keep a copy you control.'
          )}
        </div>
      )}

      {shared && (
        <div className="banner">
          Shared read-only view — changes here are not saved.{' '}
          <button type="button" className="link" onClick={leaveSharedView}>
            Open my own board
          </button>
        </div>
      )}

      {notice && (
        <div className={`banner ${notice.tone}`}>
          {notice.text}{' '}
          <button type="button" className="link" onClick={() => setNotice(null)}>
            Dismiss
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
          <SchoolworkTimer tasks={tasks} locked={false} />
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
            locked={videosLocked}
            onAdd={hub.actions.addVideo}
            onRemove={(id) => void hub.actions.removeVideo(id)}
            onViolation={handleViolation}
          />
        </div>

        <aside>
          <ThemePanel theme={theme} onChange={setTheme} />
          <SafetyPanel
            ageBand={safety.safety.ageBand}
            strikes={safety.safety.strikes}
            removed={safety.safety.removed}
            lockedOut={safety.lockedOut}
            shared={safety.shared}
            mode={safety.mode}
            synced={safety.synced}
            syncError={safety.error}
            events={safety.events}
            onAgeChange={(band) => {
              safety.setAgeBand(band);
              setNotice(null);
            }}
            onClearStrikes={() => {
              safety.clearStrikes();
              setNotice(null);
            }}
            onRestore={() => {
              safety.restore();
              setNotice(null);
            }}
          />
          <MusicPanel locked={musicLocked} />
          <Chat
            messages={hub.messages}
            readOnly={readOnly}
            blocked={chatBlocked}
            removed={safety.safety.removed}
            lockedUntil={safety.safety.blockedUntil}
            ageBand={safety.safety.ageBand}
            scope={scope}
            onSend={hub.actions.sendMessage}
            onViolation={handleViolation}
          />
          <SharePanel tasks={tasks} readOnly={readOnly} />
          <DataPanel
            mode={hub.mode}
            data={{ tasks, messages: hub.messages, videos: hub.videos }}
            onReset={hub.actions.reset}
            onImport={hub.actions.importData}
          />
          <ConnectionPanel />
        </aside>
      </main>

      <footer className="footer muted small">
        {hub.mode === 'cloud'
          ? 'Tasks, chat and video links are shared through your Supabase project.'
          : hub.mode === 'server'
            ? "Tasks, chat and video links are shared through this app's own server, so every device sees the same hub. A redeploy clears them, then this browser restores its backup; connect Supabase to keep them permanently."
            : 'Tasks, chat and video links are stored in this browser. Add Supabase keys to share them with your team.'}
      </footer>
    </div>
  );
}
