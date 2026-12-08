import { useEffect, useRef, useState } from 'react';
import type { VideoLink } from '../lib/types';
import { screen } from '../lib/safety';

interface Props {
  videos: VideoLink[];
  readOnly?: boolean;
  /** Age policy turns video links off entirely. */
  locked?: boolean;
  onAdd: (url: string) => Promise<void>;
  onRemove: (id: string) => void;
  onViolation: (reason: string, surface?: 'chat' | 'video link') => void;
}

interface LocalClip {
  id: string;
  url: string;
  name: string;
}

const DIRECT_FILE = /\.(mp4|webm|ogg|ogv|m4v|mov)$/i;

function Embed({ url }: { url: string }) {
  const [loaded, setLoaded] = useState(false);
  const youtube = url.match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([\w-]{11})/);
  const vimeo = youtube ? null : url.match(/vimeo\.com\/(\d+)/);

  if (youtube || vimeo) {
    const src = youtube
      ? `https://www.youtube.com/embed/${youtube[1]}`
      : `https://player.vimeo.com/video/${vimeo![1]}`;
    // The player is a separate page that can weigh a megabyte or more. On a slow
    // connection it must never load until the person actually asks for it.
    if (!loaded) {
      return (
        <button type="button" className="video-facade" onClick={() => setLoaded(true)}>
          <span className="video-facade-play" aria-hidden="true">
            ▶
          </span>
          <span className="video-facade-text">
            <strong>Tap to play</strong>
            <span className="muted small">
              The player loads only when you press it — nothing is downloaded before that.
            </span>
          </span>
        </button>
      );
    }
    return (
      <iframe
        src={src}
        title={youtube ? 'YouTube video' : 'Vimeo video'}
        allow={
          youtube
            ? 'accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture'
            : 'autoplay; fullscreen; picture-in-picture'
        }
        allowFullScreen
      />
    );
  }
  return <video controls preload="none" src={url} />;
}

/**
 * Only known video hosts and direct video files are accepted, so a link cannot
 * pull in an arbitrary page. The link text is also screened for unsafe words.
 */
function checkUrl(raw: string): { ok: boolean; reason?: string; violation?: boolean } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'That is not a valid link.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only http or https links can be added.' };
  }
  const verdict = screen(decodeURIComponent(raw).replace(/[-_/.?=&]+/g, ' '));
  if (!verdict.allowed) {
    return { ok: false, reason: `The safety filter blocked that link (${verdict.reason}).`, violation: true };
  }
  if (/^(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|vimeo\.com)$/i.test(parsed.hostname)) {
    return { ok: true };
  }
  if (DIRECT_FILE.test(parsed.pathname)) return { ok: true };
  return { ok: false, reason: 'Use a YouTube, Vimeo or direct video file link.' };
}

export function Videos({ videos, readOnly, locked, onAdd, onRemove, onViolation }: Props) {
  const [url, setUrl] = useState('');
  const [clips, setClips] = useState<LocalClip[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      clips.forEach((clip) => URL.revokeObjectURL(clip.url));
    };
  }, [clips]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = url.trim();
    if (!value) return;
    const check = checkUrl(value);
    if (!check.ok) {
      setError(check.reason ?? 'That link cannot be added.');
      setUrl('');
      if (check.violation) onViolation(check.reason ?? 'inappropriate link', 'video link');
      return;
    }
    setError('');
    setSaving(true);
    try {
      await onAdd(value);
      setUrl('');
    } finally {
      setSaving(false);
    }
  }

  function addFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setClips((current) => [
      ...current,
      { id: `${Date.now()}`, url: URL.createObjectURL(file), name: file.name },
    ]);
    if (fileInput.current) fileInput.current.value = '';
  }

  if (locked) {
    return (
      <section className="card">
        <h2>Videos</h2>
        <div className="locked">
          Video links are turned off for this age profile, and any saved links stay hidden. A
          guardian can change the age profile in Safety &amp; age.
        </div>
      </section>
    );
  }

  return (
    <section className="card">
      <h2>Videos</h2>
      {!readOnly && (
        <form className="row" onSubmit={submit}>
          <input
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              if (error) setError('');
            }}
            placeholder="YouTube, Vimeo or video URL"
            aria-label="Video URL"
          />
          <button type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Add link'}
          </button>
          <label className="muted small file-label">
            or
            <input ref={fileInput} type="file" accept="video/*" onChange={addFile} />
          </label>
        </form>
      )}
      {error && <div className="chat-error">{error}</div>}
      <div className="muted small spaced-bottom">
        Uploaded files play in this session only. Links are saved and filtered. Video players load
        only when you press them.
      </div>
      {videos.map((video) => (
        <div key={video.id} className="video-block">
          <Embed url={video.url} />
          <div className="row between video-meta">
            <span className="muted small truncate">{video.url}</span>
            {!readOnly && (
              <button
                type="button"
                className="ghost small"
                onClick={() => onRemove(video.id)}
                aria-label="Remove video link"
              >
                Remove
              </button>
            )}
          </div>
        </div>
      ))}
      {clips.map((clip) => (
        <div key={clip.id} className="video-block">
          <video controls preload="none" src={clip.url} />
          <div className="muted small truncate video-meta">{clip.name} · this session only</div>
        </div>
      ))}
      {videos.length === 0 && clips.length === 0 && (
        <div className="muted small">No videos yet — paste a link above.</div>
      )}
    </section>
  );
}
