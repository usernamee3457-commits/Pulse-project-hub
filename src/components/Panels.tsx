import { useEffect, useRef, useState } from 'react';
import type { HubData, Task } from '../lib/types';
import { downloadBackup, parseBackup } from '../lib/backup';
import { music, STYLE_NAMES, type StyleName } from '../lib/music';
import { downloadICS } from '../lib/ics';
import { buildShareUrl } from '../lib/share';
import {
  notificationsEnabled,
  notificationsSupported,
  requestNotifications,
  setNotificationsEnabled,
} from '../lib/notifications';
import {
  describeConnection,
  readLiteSetting,
  useLite,
  writeLiteSetting,
  type LiteSetting,
} from '../lib/lite';

export const THEMES: { id: string; label: string }[] = [
  { id: 'minimalist', label: 'Minimalist' },
  { id: 'vintage', label: 'Old vintage' },
  { id: 'modern', label: 'Modern light' },
  { id: 'dark', label: 'Dark night' },
  { id: 'ocean', label: 'Ocean' },
  { id: 'forest', label: 'Forest' },
  { id: 'sunset', label: 'Sunset' },
  { id: 'blueprint', label: 'Blueprint' },
  { id: 'retro', label: 'Retro synthwave' },
  { id: 'rose', label: 'Rose' },
  { id: 'lavender', label: 'Lavender' },
  { id: 'midnight', label: 'Midnight' },
  { id: 'mint', label: 'Mint' },
  { id: 'desert', label: 'Desert sand' },
  { id: 'slate', label: 'Slate gray' },
  { id: 'newspaper', label: 'Newspaper' },
  { id: 'terminal', label: 'Green terminal' },
  { id: 'cherry', label: 'Cherry' },
];

export function ThemePanel({ theme, onChange }: { theme: string; onChange: (theme: string) => void }) {
  return (
    <section className="card">
      <h2>Background</h2>
      <select
        value={theme}
        onChange={(event) => onChange(event.target.value)}
        aria-label="Background theme"
        className="full"
      >
        {THEMES.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
    </section>
  );
}

export function MusicPanel({ locked }: { locked?: boolean }) {
  const [, setTick] = useState(0);

  useEffect(() => {
    const unsubscribe = music.subscribe(() => setTick((value) => value + 1));
    return () => {
      unsubscribe();
      music.stop();
    };
  }, []);

  useEffect(() => {
    if (locked) music.stop();
  }, [locked]);

  if (locked) {
    return (
      <section className="card">
        <h2>Background music</h2>
        <div className="locked">
          Music is turned off for this age profile or after a safety removal. A guardian can change
          it in Safety &amp; age.
        </div>
      </section>
    );
  }

  return (
    <section className="card">
      <h2>Background music</h2>
      <div className="row">
        <button type="button" onClick={() => music.toggle()}>
          {music.isPlaying() ? 'Pause' : 'Play'}
        </button>
        <button type="button" className="ghost" onClick={() => music.toggleMute()}>
          {music.isMuted() ? 'Unmute' : 'Mute'}
        </button>
      </div>
      <div className="row spaced-top">
        <span className="muted small">Vol</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(music.getVolume() * 100)}
          onChange={(event) => music.setVolume(Number(event.target.value) / 100)}
          aria-label="Music volume"
        />
      </div>
      <div className="row spaced-top">
        <span className="muted small">Style</span>
        <select
          value={music.getStyle()}
          onChange={(event) => music.setStyle(event.target.value as StyleName)}
          aria-label="Music style"
        >
          {STYLE_NAMES.map((style) => (
            <option key={style} value={style}>
              {style}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

export function SharePanel({ tasks, readOnly }: { tasks: Task[]; readOnly?: boolean }) {
  const [includeDue, setIncludeDue] = useState(true);
  const [includeOwner, setIncludeOwner] = useState(true);
  const [notify, setNotify] = useState(notificationsEnabled);
  const [message, setMessage] = useState('');

  async function copyLink() {
    const url = buildShareUrl(tasks, { includeDue, includeOwner });
    try {
      await navigator.clipboard.writeText(url);
      setMessage('Link copied.');
    } catch {
      setMessage('Copy the link from the dialog.');
      window.prompt('Copy this link', url);
    }
  }

  async function toggleNotifications(next: boolean) {
    if (!next) {
      setNotify(false);
      setNotificationsEnabled(false);
      setMessage('');
      return;
    }
    if (!notificationsSupported()) {
      setNotify(false);
      setMessage('This browser does not support notifications.');
      return;
    }
    const result = await requestNotifications();
    if (result === 'granted') {
      setNotify(true);
      setNotificationsEnabled(true);
      setMessage('Reminders on for overdue and due-today tasks.');
    } else {
      setNotify(false);
      setNotificationsEnabled(false);
      setMessage('Notifications were blocked in the browser.');
    }
  }

  return (
    <section className="card">
      <h2>Share &amp; remind</h2>
      <div className="muted small spaced-bottom">You choose what leaves this page.</div>
      <label className="check-row">
        <input
          type="checkbox"
          checked={includeDue}
          onChange={(event) => setIncludeDue(event.target.checked)}
        />
        Include due dates
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          checked={includeOwner}
          onChange={(event) => setIncludeOwner(event.target.checked)}
        />
        Include owners
      </label>
      <div className="row spaced-top">
        <button type="button" className="small" onClick={copyLink}>
          Copy share link
        </button>
      </div>
      <hr />
      <label className="check-row">
        <input
          type="checkbox"
          checked={notify}
          onChange={(event) => void toggleNotifications(event.target.checked)}
        />
        Browser reminders (when this tab is open)
      </label>
      <button
        type="button"
        className="ghost small spaced-top"
        onClick={() => downloadICS(tasks)}
        disabled={readOnly}
      >
        Download calendar file (.ics)
      </button>
      {message && <div className="muted small spaced-top">{message}</div>}
    </section>
  );
}

export function DataPanel({
  mode,
  data,
  onReset,
  onImport,
}: {
  mode: 'cloud' | 'server' | 'local';
  data: HubData;
  onReset: () => Promise<void>;
  onImport: (data: HubData) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  async function reset() {
    const scope =
      mode === 'cloud' ? 'the shared database' : mode === 'server' ? 'the shared hub' : 'this browser';
    if (!window.confirm(`Clear all tasks, chat and video links from ${scope}?`)) return;
    setBusy(true);
    setMessage('');
    try {
      await onReset();
    } finally {
      setBusy(false);
    }
  }

  function exportData() {
    downloadBackup(data);
    setMessage('Backup saved. Keep the file anywhere — it restores tasks, chat and video links.');
  }

  async function restore(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setMessage('');
    try {
      const parsed = parseBackup(await file.text());
      await onImport(parsed);
      setMessage(
        `Restored ${parsed.tasks.length} tasks, ${parsed.messages.length} chat messages and ${parsed.videos.length} video links.`,
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'That backup could not be restored.');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function downloadStandalone() {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/standalone');
      if (!response.ok) throw new Error('unavailable');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'pulse-project-hub.html';
      link.click();
      URL.revokeObjectURL(url);
      setMessage(
        'Single-file copy saved. Upload it to any free static host, or open it directly — it needs no server.',
      );
    } catch {
      setMessage(
        'This page is not being served by the app’s own server, so the single-file copy can only be downloaded from your app URL.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function copySetupSql() {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/schema-sql');
      if (!response.ok) throw new Error('unavailable');
      const sql = await response.text();
      try {
        await navigator.clipboard.writeText(sql);
        setMessage(
          'Database setup SQL copied. Paste it into your Supabase SQL Editor and press Run: it creates the tables, rules and shared settings, and never deletes existing data.',
        );
      } catch {
        setMessage(
          'The clipboard is blocked in this browser, so the SQL could not be copied. Open the app URL and save /api/schema-sql as a file instead.',
        );
      }
    } catch {
      setMessage(
        'This page is not being served by the app’s own server, so the setup SQL cannot be fetched here.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Data</h2>
      <div className="row">
        <button type="button" className="ghost small" onClick={exportData} disabled={busy}>
          Save a backup
        </button>
        <button
          type="button"
          className="ghost small"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
        >
          Restore a backup
        </button>
        <button type="button" className="ghost small" onClick={reset} disabled={busy}>
          {busy ? 'Working…' : 'Reset'}
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(event) => void restore(event.target.files?.[0])}
      />
      <div className="muted small spaced-top">
        {mode === 'cloud'
          ? 'Stored in your shared Supabase project.'
          : mode === 'server'
            ? "Stored on this app's own server, so every device sees the same hub. This browser keeps a backup and restores it after a redeploy."
            : 'Stored in this browser only.'}
      </div>
      <hr />
      <div className="muted small spaced-bottom">
        Keep working even without this hosting: the single-file copy runs on any free static host, or
        straight from the downloaded file, and keeps its data in that browser.
      </div>
      <button type="button" className="ghost small" onClick={downloadStandalone} disabled={busy}>
        Download single-file copy
      </button>
      <hr />
      <div className="muted small spaced-bottom">
        Moving the hub onto your own Supabase project: copy the setup SQL and run it once in the
        Supabase SQL Editor. It is safe to run more than once and never deletes data.
      </div>
      <button type="button" className="ghost small" onClick={copySetupSql} disabled={busy}>
        Copy database setup SQL
      </button>
      {message && <div className="muted small spaced-top">{message}</div>}
    </section>
  );
}

/**
 * Lets the person tell the app how much data it may use. Lite mode never removes
 * a feature: video players still wait for a tap, and the hub simply asks the
 * server for changes less often.
 */
export function ConnectionPanel() {
  const lite = useLite();
  const [setting, setSetting] = useState<LiteSetting>(readLiteSetting);

  function change(next: LiteSetting) {
    writeLiteSetting(next);
    setSetting(next);
  }

  return (
    <section className="card">
      <h2>Connection</h2>
      <label className="muted small" htmlFor="lite-mode">
        Data usage
      </label>
      <select
        id="lite-mode"
        value={setting}
        onChange={(event) => change(event.target.value as LiteSetting)}
      >
        <option value="auto">Automatic</option>
        <option value="on">Lite — save data</option>
        <option value="off">Full</option>
      </select>
      <div className="muted small spaced-top">
        {lite
          ? 'Lite mode is on: the hub checks for changes every 15 seconds instead of every 5, and video players wait for a tap.'
          : 'Full mode: the hub checks for changes every 5 seconds. Video players still wait for a tap.'}
      </div>
      <div className="muted small spaced-top">{describeConnection()}</div>
    </section>
  );
}
