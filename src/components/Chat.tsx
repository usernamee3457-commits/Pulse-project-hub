import { useEffect, useRef, useState } from 'react';
import type { Message } from '../lib/types';
import { formatTime } from '../lib/date';
import { MAX_MESSAGE_LENGTH, screen, type AgeBand } from '../lib/safety';

interface Props {
  messages: Message[];
  readOnly?: boolean;
  /** Chat is unavailable (removed or paused). */
  blocked?: boolean;
  removed?: boolean;
  lockedUntil?: number | null;
  ageBand: AgeBand;
  /** Where the removal applies — this browser or the whole hub. */
  scope?: string;
  onSend: (author: string, body: string) => Promise<void>;
  onViolation: (reason: string, surface?: 'chat' | 'video link') => void;
}

const NAME_KEY = 'pulse_name';

export function Chat({
  messages,
  readOnly,
  blocked,
  removed,
  lockedUntil,
  ageBand,
  scope = 'for this browser',
  onSend,
  onViolation,
}: Props) {
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem(NAME_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages]);

  useEffect(() => {
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      /* ignore */
    }
  }, [name]);

  useEffect(() => {
    if (!lockedUntil) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [lockedUntil]);

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = body.trim();
    if (!text) return;
    if (text.length > MAX_MESSAGE_LENGTH) {
      setError(`Messages are limited to ${MAX_MESSAGE_LENGTH} characters.`);
      return;
    }
    const verdict = screen(text);
    if (!verdict.allowed) {
      setError(`Blocked by the safety filter (${verdict.reason}). This attempt was recorded.`);
      setBody('');
      onViolation(verdict.reason, 'chat');
      return;
    }
    setError('');
    setSending(true);
    try {
      await onSend(name.trim() || 'Guest', text);
      setBody('');
    } finally {
      setSending(false);
    }
  }

  const pauseLeft = lockedUntil ? Math.max(0, lockedUntil - now) : 0;
  const pauseLabel = `${String(Math.floor(pauseLeft / 60000)).padStart(2, '0')}:${String(
    Math.floor((pauseLeft % 60000) / 1000),
  ).padStart(2, '0')}`;

  return (
    <section className="card">
      <h2>Team chat</h2>
      {ageBand === 'kid' && !removed && (
        <div className="safety-note">
          Supervised chat · every message is filtered and kept for a guardian to review.
        </div>
      )}
      <div className="chatlog" ref={log} aria-live="polite">
        {messages.length === 0 && <p className="muted small">No messages yet.</p>}
        {messages.map((message) => {
          const verdict = screen(message.body);
          return (
            <p key={message.id} className="chat-message">
              <b>{message.author}</b> <small>{formatTime(message.createdAt)}</small>
              <br />
              {verdict.allowed ? (
                message.body
              ) : (
                <span className="chat-hidden">Message hidden by the safety filter.</span>
              )}
            </p>
          );
        })}
      </div>

      {removed ? (
        <div className="locked">
          Chat has been removed {scope} after repeated inappropriate content. A guardian can
          restore access in Safety &amp; age.
        </div>
      ) : blocked ? (
        <div className="locked">
          Chat is paused after a safety strike. Try again in {pauseLabel} — or a guardian can clear
          it in Safety &amp; age.
        </div>
      ) : (
        !readOnly && (
          <form className="row" onSubmit={send}>
            <input
              id="chat-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Name"
              aria-label="Your name"
              className="name-input"
            />
            <input
              id="chat-message"
              value={body}
              onChange={(event) => {
                setBody(event.target.value);
                if (error) setError('');
              }}
              placeholder="Message"
              aria-label="Message"
              maxLength={MAX_MESSAGE_LENGTH}
            />
            <button type="submit" id="chat-send" disabled={sending}>
              Send
            </button>
          </form>
        )
      )}
      {error && <div className="chat-error">{error}</div>}
      <div className="muted small spaced-top">
        Messages are filtered for inappropriate content and saved with the rest of the hub.
      </div>
    </section>
  );
}
