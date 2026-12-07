import { useEffect, useState } from 'react';
import type { Task } from '../lib/types';
import { formatClock, formatFocusTotal, schoolwork } from '../lib/schoolwork';

interface Props {
  tasks: Task[];
  locked?: boolean;
}

const PHASE_LABEL: Record<string, string> = {
  idle: 'Ready to focus',
  focus: 'Focus session',
  break: 'Break time',
};

export function SchoolworkTimer({ tasks, locked }: Props) {
  const [state, setState] = useState(() => schoolwork.getState());
  const [taskId, setTaskId] = useState('');

  useEffect(() => schoolwork.subscribe(() => setState(schoolwork.getState())), []);

  const activeTasks = tasks.filter((task) => !task.done);
  const current = activeTasks.find((task) => task.id === taskId) ?? null;
  const running = state.phase !== 'idle' && !state.paused;

  if (locked) {
    return (
      <section className="card">
        <h2>Schoolwork timer</h2>
        <div className="locked">
          The schoolwork timer is unavailable while this browser's access is removed.
        </div>
      </section>
    );
  }

  return (
    <section className="card">
      <h2>Schoolwork timer</h2>
      <div className="timer-phase">
        {PHASE_LABEL[state.phase]}
        {state.paused ? ' · paused' : ''}
      </div>
      <div className="timer-clock" aria-live="polite">
        {formatClock(state.remainingMs)}
      </div>

      <div className="row">
        {state.phase === 'idle' ? (
          <button type="button" onClick={() => schoolwork.start()}>
            Start focus
          </button>
        ) : state.paused ? (
          <button type="button" onClick={() => schoolwork.start()}>
            Resume
          </button>
        ) : (
          <button type="button" onClick={() => schoolwork.pause()}>
            Pause
          </button>
        )}
        <button type="button" className="ghost" onClick={() => schoolwork.reset()}>
          Reset
        </button>
      </div>

      <div className="row spaced-top">
        <label className="muted small">
          Focus
          <input
            type="number"
            min={1}
            max={180}
            value={state.focusMinutes}
            disabled={state.phase !== 'idle'}
            onChange={(event) => schoolwork.setFocusMinutes(Number(event.target.value))}
            aria-label="Focus minutes"
            className="minute-input"
          />
        </label>
        <label className="muted small">
          Break
          <input
            type="number"
            min={1}
            max={180}
            value={state.breakMinutes}
            onChange={(event) => schoolwork.setBreakMinutes(Number(event.target.value))}
            aria-label="Break minutes"
            className="minute-input"
          />
        </label>
      </div>

      <div className="row spaced-top">
        <select
          value={taskId}
          onChange={(event) => setTaskId(event.target.value)}
          aria-label="Working on"
          className="full"
        >
          <option value="">Working on… (choose a task)</option>
          {activeTasks.map((task) => (
            <option key={task.id} value={task.id}>
              {task.name}
            </option>
          ))}
        </select>
      </div>
      {current && (
        <div className="safety-note">
          Focusing on <b>{current.name}</b>
          {running ? ' — stay off chat until the timer ends.' : '.'}
        </div>
      )}

      <div className="timer-stats">
        <span>Sessions: {state.sessions}</span>
        <span>Total focus: {formatFocusTotal(state.totalFocusMs)}</span>
      </div>
    </section>
  );
}
