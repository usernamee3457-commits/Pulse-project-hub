import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addMessage,
  addTask,
  addVideo,
  clearAll,
  currentMode,
  deleteTask,
  deleteVideo,
  loadData,
  replaceAll,
  setTaskDone,
  subscribeToChanges,
} from './data';
import type { HubData, NewTask, StorageMode } from './types';

type Status = 'loading' | 'ready' | 'error';

export interface HubActions {
  addTask: (input: NewTask) => Promise<void>;
  setTaskDone: (id: string, done: boolean) => Promise<void>;
  removeTask: (id: string) => Promise<void>;
  sendMessage: (author: string, body: string) => Promise<void>;
  addVideo: (url: string) => Promise<void>;
  removeVideo: (id: string) => Promise<void>;
  reset: () => Promise<void>;
  importData: (data: HubData) => Promise<void>;
  refresh: () => void;
}

export interface HubState extends HubData {
  status: Status;
  error: string | null;
  mode: StorageMode;
  actions: HubActions;
}

export function useHub(): HubState {
  const [data, setData] = useState<HubData>({ tasks: [], messages: [], videos: [] });
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await loadData();
      if (!mounted.current) return;
      setData(next);
      setStatus('ready');
      setError(null);
    } catch (err) {
      if (!mounted.current) return;
      setStatus('error');
      setError(err instanceof Error ? err.message : 'Could not reach the shared database.');
    }
  }, []);

  const refresh = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void load();
    }, 120);
  }, [load]);

  useEffect(() => {
    mounted.current = true;
    void load();
    const unsubscribe = subscribeToChanges(refresh);
    return () => {
      mounted.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
      unsubscribe();
    };
  }, [load, refresh]);

  const run = useCallback(
    async (fn: () => Promise<void>) => {
      try {
        await fn();
        setError(null);
        refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'That change could not be saved.');
      }
    },
    [refresh],
  );

  const actions = useMemo<HubActions>(
    () => ({
      addTask: (input) => run(() => addTask(input)),
      setTaskDone: (id, done) => run(() => setTaskDone(id, done)),
      removeTask: (id) => run(() => deleteTask(id)),
      sendMessage: (author, body) => run(() => addMessage(author, body)),
      addVideo: (url) => run(() => addVideo(url)),
      removeVideo: (id) => run(() => deleteVideo(id)),
      reset: () => run(() => clearAll()),
      importData: (next) => run(() => replaceAll(next)),
      refresh,
    }),
    [run, refresh],
  );

  return { ...data, status, error, mode: currentMode(), actions };
}
