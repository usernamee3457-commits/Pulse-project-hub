import { useMemo, useRef, useState } from 'react';
import type { NewTask, Priority, Task } from '../lib/types';
import { PRIORITIES } from '../lib/types';
import { formatDate, todayISO } from '../lib/date';

interface Props {
  tasks: Task[];
  readOnly?: boolean;
  onToggle: (id: string, done: boolean) => void;
  onRemove: (id: string) => void;
  onAdd: (input: NewTask) => Promise<void>;
}

type StatusFilter = 'All' | 'Active' | 'Completed';

export function TaskBoard({ tasks, readOnly, onToggle, onRemove, onAdd }: Props) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('All');
  const [priority, setPriority] = useState<'All' | Priority>('All');
  const [name, setName] = useState('');
  const [owner, setOwner] = useState('');
  const [due, setDue] = useState(todayISO());
  const [level, setLevel] = useState<Priority>('Medium');
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const today = todayISO();

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tasks.filter((task) => {
      const matchesQuery =
        !needle ||
        task.name.toLowerCase().includes(needle) ||
        task.owner.toLowerCase().includes(needle);
      const matchesStatus =
        status === 'All' || (status === 'Active' ? !task.done : task.done);
      const matchesPriority = priority === 'All' || task.priority === priority;
      return matchesQuery && matchesStatus && matchesPriority;
    });
  }, [tasks, query, status, priority]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || !owner.trim() || !due) return;
    setSaving(true);
    try {
      await onAdd({
        name: name.trim(),
        owner: owner.trim(),
        due,
        priority: level,
      });
      setName('');
      setOwner('');
      setDue(todayISO());
      setLevel('Medium');
      dialog.current?.close();
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card">
      <div className="row between">
        <h2 className="flush">Tasks</h2>
        {!readOnly && (
          <button type="button" onClick={() => dialog.current?.showModal()}>
            + Add task
          </button>
        )}
      </div>

      <div className="row filters">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search tasks"
          aria-label="Search tasks"
        />
        <select
          value={status}
          onChange={(event) => setStatus(event.target.value as StatusFilter)}
          aria-label="Filter by status"
        >
          <option value="All">All</option>
          <option value="Active">Active</option>
          <option value="Completed">Completed</option>
        </select>
        <select
          value={priority}
          onChange={(event) => setPriority(event.target.value as 'All' | Priority)}
          aria-label="Filter by priority"
        >
          <option value="All">All</option>
          {PRIORITIES.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th aria-label="Done" />
              <th>Task</th>
              <th>Owner</th>
              <th>Due</th>
              <th>Priority</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No tasks match these filters.
                </td>
              </tr>
            )}
            {visible.map((task) => {
              const late = !task.done && task.due && task.due < today;
              return (
                <tr key={task.id} className={task.done ? 'done' : undefined}>
                  <td>
                    <input
                      type="checkbox"
                      checked={task.done}
                      disabled={readOnly}
                      onChange={(event) => onToggle(task.id, event.target.checked)}
                      aria-label={`Mark ${task.name} ${task.done ? 'active' : 'complete'}`}
                    />
                  </td>
                  <td>{task.name}</td>
                  <td>{task.owner}</td>
                  <td className={late ? 'late' : undefined}>
                    {task.due ? formatDate(task.due) : '—'}
                  </td>
                  <td>
                    <span className={`tag ${task.priority}`}>{task.priority}</span>
                  </td>
                  <td>
                    {!readOnly && (
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => onRemove(task.id)}
                        aria-label={`Remove ${task.name}`}
                      >
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {!readOnly && (
        <dialog ref={dialog} className="dialog" aria-label="Add task">
          <form onSubmit={submit}>
            <h2>Add task</h2>
            <label htmlFor="task-name">
              Name
              <input
                id="task-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </label>
            <label htmlFor="task-owner">
              Owner
              <input
                id="task-owner"
                value={owner}
                onChange={(event) => setOwner(event.target.value)}
                required
              />
            </label>
            <label htmlFor="task-due">
              Due date
              <input
                id="task-due"
                type="date"
                value={due}
                onChange={(event) => setDue(event.target.value)}
                required
              />
            </label>
            <label htmlFor="task-priority">
              Priority
              <select
                id="task-priority"
                value={level}
                onChange={(event) => setLevel(event.target.value as Priority)}
              >
                {PRIORITIES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <div className="row spaced">
              <button type="submit" id="task-submit" disabled={saving}>
                {saving ? 'Saving…' : 'Add'}
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => dialog.current?.close()}
              >
                Cancel
              </button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  );
}
