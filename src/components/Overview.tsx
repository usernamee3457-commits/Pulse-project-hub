import type { Task } from '../lib/types';
import { dayOffset, formatDate, todayISO } from '../lib/date';

export function Overview({ tasks }: { tasks: Task[] }) {
  const today = todayISO();
  const active = tasks.filter((task) => !task.done);
  const overdue = active.filter((task) => task.due && task.due < today);
  const thisWeek = active.filter((task) => task.due && task.due >= today && task.due <= dayOffset(7));
  const completed = tasks.length - active.length;
  const percent = tasks.length ? Math.round((completed * 100) / tasks.length) : 0;

  const owners = new Map<string, { done: number; total: number }>();
  tasks.forEach((task) => {
    const entry = owners.get(task.owner) ?? { done: 0, total: 0 };
    entry.total += 1;
    if (task.done) entry.done += 1;
    owners.set(task.owner, entry);
  });

  return (
    <section className="card">
      <h2>Overview</h2>
      <div className="stats">
        <div className="stat">
          <b>{percent}%</b>
          <span>Complete</span>
        </div>
        <div className="stat">
          <b>{active.length}</b>
          <span>Active</span>
        </div>
        <div className="stat">
          <b>{thisWeek.length}</b>
          <span>Due this week</span>
        </div>
        <div className="stat">
          <b className={overdue.length ? 'danger' : undefined}>{overdue.length}</b>
          <span>Overdue</span>
        </div>
      </div>
      <div className="bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${percent}%` }} />
      </div>
      <div className="muted small">
        {completed} of {tasks.length} tasks completed
        {overdue.length ? ` · oldest overdue ${formatDate(overdue[0].due)}` : ''}
      </div>
      <h2 className="spaced">By owner</h2>
      <div className="owners muted">
        {owners.size === 0
          ? 'No tasks yet'
          : [...owners.entries()].map(([name, entry]) => (
              <span key={name} className="owner-chip">
                {name}: {entry.done}/{entry.total} done
              </span>
            ))}
      </div>
    </section>
  );
}
