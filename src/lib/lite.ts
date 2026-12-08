import { useEffect, useState } from 'react';

/**
 * Connection-aware settings for slow or metered links.
 *
 * Lite mode is deliberately conservative: it does not remove any feature, it
 * only makes the hub talk to the network less often. Video players never load
 * on their own in either mode — they wait for a tap.
 */

export type LiteSetting = 'auto' | 'on' | 'off';

const KEY = 'pulse_lite_v1';
export const LITE_EVENT = 'pulse-lite-change';

interface NetworkInformation {
  saveData?: boolean;
  effectiveType?: string;
  downlink?: number;
  addEventListener?: (type: string, listener: () => void) => void;
}

function connection(): NetworkInformation | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as Navigator & { connection?: NetworkInformation }).connection;
}

export function readLiteSetting(): LiteSetting {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === 'on' || raw === 'off' || raw === 'auto') return raw;
  } catch {
    /* storage blocked — fall back to automatic */
  }
  return 'auto';
}

export function writeLiteSetting(next: LiteSetting): void {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* ignore */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(LITE_EVENT));
}

/** True when the browser itself says the link is slow or the user is saving data. */
export function detectSlowConnection(): boolean {
  const info = connection();
  if (!info) return false;
  if (info.saveData) return true;
  const type = (info.effectiveType ?? '').toLowerCase();
  if (type === 'slow-2g' || type === '2g') return true;
  if (typeof info.downlink === 'number' && info.downlink > 0 && info.downlink < 1) return true;
  return false;
}

export function isLite(): boolean {
  const setting = readLiteSetting();
  if (setting === 'on') return true;
  if (setting === 'off') return false;
  return detectSlowConnection();
}

/** How often the hub asks the server for changes. Lite mode is gentler. */
export function pollIntervalMs(): number {
  return isLite() ? 15000 : 5000;
}

export function describeConnection(): string {
  const info = connection();
  if (!info) return 'This browser does not report its connection speed.';
  const parts: string[] = [];
  if (info.effectiveType) parts.push(info.effectiveType.toUpperCase());
  if (typeof info.downlink === 'number' && info.downlink > 0) {
    parts.push(`${info.downlink.toFixed(1)} Mbps`);
  }
  if (info.saveData) parts.push('data saver on');
  return parts.length ? parts.join(' · ') : 'This browser does not report its connection speed.';
}

export function useLite(): boolean {
  const [lite, setLite] = useState<boolean>(isLite);

  useEffect(() => {
    const update = () => setLite(isLite());
    window.addEventListener(LITE_EVENT, update);
    const info = connection();
    info?.addEventListener?.('change', update);
    return () => window.removeEventListener(LITE_EVENT, update);
  }, []);

  return lite;
}
