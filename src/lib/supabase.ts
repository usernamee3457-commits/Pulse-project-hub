import { createClient, type SupabaseClient } from '@supabase/supabase-js';

declare global {
  interface Window {
    __PULSE_ENV__?: { supabaseUrl?: string; supabaseKey?: string };
  }
}

/**
 * Keys can arrive two ways:
 *  - build time: VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (inlined by Vite)
 *  - serve time: SUPABASE_URL / SUPABASE_ANON_KEY, injected by server.js into
 *    window.__PULSE_ENV__, so adding them in Settings works without a rebuild.
 * Only the public anon/publishable key belongs here — never the service key.
 */
const runtime = typeof window !== 'undefined' ? window.__PULSE_ENV__ : undefined;

const url = (runtime?.supabaseUrl || import.meta.env.VITE_SUPABASE_URL)?.trim();
const anonKey = (
  runtime?.supabaseKey ||
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
)?.trim();

export const cloudConfigured = Boolean(url && anonKey);

/**
 * A Supabase request must never hold the hub hostage. A blocked, slow or
 * unreachable project would otherwise leave the page stuck on "Loading your
 * hub…" forever, because the promise never settles. Every call is aborted
 * after REQUEST_TIMEOUT_MS so the caller can fall back to the hub's own
 * server database.
 */
const REQUEST_TIMEOUT_MS = 4000;

async function timedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export const supabase: SupabaseClient | null = cloudConfigured
  ? createClient(url as string, anonKey as string, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: timedFetch },
    })
  : null;
