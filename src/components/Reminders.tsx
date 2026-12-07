import type { Task } from '../lib/types';
import { dayOffset, formatDate, relativeDays, todayISO } from '../lib/date';

interface Props {
  tasks: Task[];
  readOnly?: boolean;
  onRemind: (task: Task) => void;
}

export function Reminders({ tasks, readOnly, onRemind }: Props) {
  const today = todayISO();
  const horizon = dayOffset(7);
  const due = tasks
    .filter((task) => !task.done && task.due && task.due <= horizon)
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0))
    .slice(0, 10);

  return (
    <section className="card">
      <h2>Reminders</h2>
      <div className="muted small spaced-bottom">
        Active tasks overdue or due in the next 7 days. Remind posts to the team chat.
      </div>
      {due.length === 0 && <div className="muted">Nothing due soon.</div>}
      {due.map((task) => (
        <div key={task.id} className="reminder-row">
          <span>
            {task.name}{' '}
            <span className="muted small">
              ({task.owner}, <span className={task.due < today ? 'late' : undefined}>{formatDate(task.due)}</span>{' '}
              · {relativeDays(task.due)})
            </span>
          </span>
          {!readOnly && (
            <button type="button" className="small" onClick={() => onRemind(task)}>
              Remind
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
