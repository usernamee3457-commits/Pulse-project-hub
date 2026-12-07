import { useEffect, useRef, useState } from 'react';
import type { VideoLink } from '../lib/types';

interface Props {
  videos: VideoLink[];
  readOnly?: boolean;
  onAdd: (url: string) => Promise<void>;
  onRemove: (id: string) => void;
}

interface LocalClip {
  id: string;
  url: string;
  name: string;
}

function Embed({ url }: { url: string }) {
  const youtube = url.match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([\w-]{11})/);
  if (youtube) {
    return (
      <iframe
        src={`https://www.youtube.com/embed/${youtube[1]}`}
        title="YouTube video"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture"
        allowFullScreen
      />
    );
  }
  const vimeo = url.match(/vimeo\.com\/(\d+)/);
  if (vimeo) {
    return (
      <iframe
        src={`https://player.vimeo.com/video/${vimeo[1]}`}
        title="Vimeo video"
        allow="autoplay; fullscreen; picture-in-picture"
        allowFullScreen
      />
    );
  }
  return <video controls src={url} />;
}

export function Videos({ videos, readOnly, onAdd, onRemove }: Props) {
  const [url, setUrl] = useState('');
  const [clips, setClips] = useState<LocalClip[]>([]);
  const [saving, setSaving] = useState(false);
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

  return (
    <section className="card">
      <h2>Videos</h2>
      {!readOnly && (
        <form className="row" onSubmit={submit}>
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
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
      <div className="muted small spaced-bottom">
        Uploaded files play in this session only. Links are saved.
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
          <video controls src={clip.url} />
          <div className="muted small truncate video-meta">{clip.name} · this session only</div>
        </div>
      ))}
      {videos.length === 0 && clips.length === 0 && (
        <div className="muted small">No videos yet — paste a link above.</div>
      )}
    </section>
  );
}
