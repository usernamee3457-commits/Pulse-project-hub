import { useEffect, useRef, useState } from 'react';
import type { Message } from '../lib/types';
import { formatTime } from '../lib/date';

interface Props {
  messages: Message[];
  readOnly?: boolean;
  onSend: (author: string, body: string) => Promise<void>;
}

const NAME_KEY = 'pulse_name';

export function Chat({ messages, readOnly, onSend }: Props) {
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem(NAME_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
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

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = body.trim();
    if (!text) return;
    setSending(true);
    try {
      await onSend(name.trim() || 'Guest', text);
      setBody('');
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card">
      <h2>Team chat</h2>
      <div className="chatlog" ref={log} aria-live="polite">
        {messages.length === 0 && <p className="muted small">No messages yet.</p>}
        {messages.map((message) => (
          <p key={message.id} className="chat-message">
            <b>{message.author}</b> <small>{formatTime(message.createdAt)}</small>
            <br />
            {message.body}
          </p>
        ))}
      </div>
      {!readOnly && (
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
            onChange={(event) => setBody(event.target.value)}
            placeholder="Message"
            aria-label="Message"
          />
          <button type="submit" id="chat-send" disabled={sending}>
            Send
          </button>
        </form>
      )}
      <div className="muted small spaced-top">Messages are saved with the rest of the hub.</div>
    </section>
  );
}
