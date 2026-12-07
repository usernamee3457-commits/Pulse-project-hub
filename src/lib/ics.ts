import type { Task } from './types';

function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

export function buildICS(tasks: Task[]): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Pulse Project Hub//EN',
    'CALSCALE:GREGORIAN',
  ];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

  tasks
    .filter((task) => !task.done && task.due)
    .forEach((task) => {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${task.id}@pulse-hub`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${task.due.replace(/-/g, '')}`,
        `SUMMARY:${escapeText(`${task.name} (${task.owner})`)}`,
        'BEGIN:VALARM',
        'TRIGGER:-P1D',
        'ACTION:DISPLAY',
        `DESCRIPTION:${escapeText(task.name)}`,
        'END:VALARM',
        'END:VEVENT',
      );
    });

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function downloadICS(tasks: Task[]) {
  const blob = new Blob([buildICS(tasks)], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'pulse-reminders.ics';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
