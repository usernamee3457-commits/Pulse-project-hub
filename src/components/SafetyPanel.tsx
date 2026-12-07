import { AGE_BANDS, STRIKES_BEFORE_REMOVAL, type AgeBand } from '../lib/safety';
import type { SafetyEvent, SafetyMode } from '../lib/safetyStore';
import { formatTime } from '../lib/date';

interface Props {
  ageBand: AgeBand;
  strikes: number;
  removed: boolean;
  lockedOut: boolean;
  /** The shared store (server or database) holds these settings. */
  shared: boolean;
  /** Which store is in use. */
  mode: SafetyMode;
  /** The last change is confirmed by the shared database. */
  synced: boolean;
  syncError: string | null;
  events: SafetyEvent[];
  onAgeChange: (band: AgeBand) => void;
  onClearStrikes: () => void;
  onRestore: () => void;
}

export function SafetyPanel({
  ageBand,
  strikes,
  removed,
  lockedOut,
  shared,
  mode,
  synced,
  syncError,
  events,
  onAgeChange,
  onClearStrikes,
  onRestore,
}: Props) {
  const band = AGE_BANDS.find((item) => item.id === ageBand) ?? AGE_BANDS[1];
  const features: { label: string; on: boolean }[] = [
    { label: 'Background music', on: !removed && ageBand !== 'kid' },
    { label: 'Videos', on: !removed && ageBand !== 'kid' },
    { label: 'Team chat', on: !removed && !lockedOut },
  ];

  return (
    <section className="card">
      <h2>Safety &amp; age</h2>
      <select
        value={ageBand}
        onChange={(event) => onAgeChange(event.target.value as AgeBand)}
        aria-label="Age profile"
        className="full"
      >
        {AGE_BANDS.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
      <div className="safety-note">{band.note}</div>

      <div className="feature-list">
        {features.map((feature) => (
          <div key={feature.label} className="feature-row">
            <span>{feature.label}</span>
            <span className={`pill ${feature.on ? 'ok' : 'bad'}`}>
              {feature.on ? 'on' : 'off'}
            </span>
          </div>
        ))}
      </div>

      <div className="strike-row">
        <span className="muted small">
          Strikes {Math.min(strikes, STRIKES_BEFORE_REMOVAL)} of {STRIKES_BEFORE_REMOVAL}
        </span>
        {removed ? (
          <span className="pill bad">access removed</span>
        ) : lockedOut ? (
          <span className="pill warn">chat paused</span>
        ) : (
          <span className="pill ok">no restriction</span>
        )}
      </div>

      <div className={`sync-row ${shared && !synced ? 'warn' : ''}`}>
        <span className={`dot ${shared && synced ? 'ok' : 'bad'}`} aria-hidden="true" />
        <span className="muted small">
          {shared
            ? synced
              ? 'Shared with everyone: this profile and strike count apply on every device.'
              : 'Saved in this browser — the shared store is unreachable right now.'
            : 'Saved in this browser only — this host has no shared store.'}
        </span>
      </div>
      {mode === 'server' && shared && (
        <div className="muted small spaced-top">
          Kept by this app's own server, so every device sees the same profile. A redeploy clears
          it; connect Supabase for permanent storage.
        </div>
      )}
      {mode === 'supabase' && shared && (
        <div className="muted small spaced-top">Stored in the shared database.</div>
      )}
      {syncError && <div className="chat-error">{syncError}</div>}

      {removed && (
        <div className="locked spaced-top">
          Music, videos and chat were removed after repeated inappropriate content. Tasks and the
          schoolwork timer keep working.
        </div>
      )}

      <div className="row spaced-top">
        {removed ? (
          <button type="button" className="small" onClick={onRestore}>
            Restore access
          </button>
        ) : (
          <button
            type="button"
            className="ghost small"
            onClick={onClearStrikes}
            disabled={strikes === 0 && !lockedOut}
          >
            Clear strikes
          </button>
        )}
      </div>

      {events.length > 0 && (
        <div className="review-log">
          <div className="muted small">Recently blocked</div>
          {events.slice(0, 3).map((event) => (
            <div key={event.id} className="review-row">
              <span className="truncate">{event.reason}</span>
              <span className="muted small nowrap">
                {event.surface} · {formatTime(event.createdAt)}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="muted small spaced-top">
        A guardian sets the age profile. Inappropriate messages and links are blocked, hidden and
        counted as a strike.
      </div>
    </section>
  );
}
