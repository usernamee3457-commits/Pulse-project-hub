import { AGE_BANDS, STRIKES_BEFORE_REMOVAL, type AgeBand } from '../lib/safety';

interface Props {
  ageBand: AgeBand;
  strikes: number;
  removed: boolean;
  lockedOut: boolean;
  onAgeChange: (band: AgeBand) => void;
  onClearStrikes: () => void;
  onRestore: () => void;
}

export function SafetyPanel({
  ageBand,
  strikes,
  removed,
  lockedOut,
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

      <div className="muted small spaced-top">
        A guardian sets the age profile. Inappropriate messages and links are blocked, hidden and
        counted as a strike.
      </div>
    </section>
  );
}
