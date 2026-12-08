import { normalizeHub } from './data';
import type { HubData } from './types';

/**
 * Portable backup of the hub: one JSON file the user can keep anywhere and
 * restore later. Works whatever the storage mode happens to be, so the data is
 * never trapped inside one browser or one server container.
 */

const APP_ID = 'pulse-project-hub';
const FORMAT_VERSION = 1;

export function makeBackup(data: HubData) {
  return {
    app: APP_ID,
    version: FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    tasks: data.tasks,
    messages: data.messages,
    videos: data.videos,
  };
}

export function backupFilename(now: Date = new Date()): string {
  return `pulse-hub-backup-${now.toISOString().slice(0, 10)}.json`;
}

export function downloadBackup(data: HubData) {
  const text = JSON.stringify(makeBackup(data), null, 2);
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = backupFilename();
  link.click();
  URL.revokeObjectURL(url);
}

export function parseBackup(text: string): HubData {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON, so nothing was changed.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('That file is not a Pulse backup, so nothing was changed.');
  }

  const record = raw as Record<string, unknown>;
  const looksLikeHub =
    Array.isArray(record.tasks) || Array.isArray(record.messages) || Array.isArray(record.videos);
  if (!looksLikeHub) {
    throw new Error('That file has no tasks, chat or video links, so nothing was changed.');
  }

  return normalizeHub(record as Partial<HubData>);
}
