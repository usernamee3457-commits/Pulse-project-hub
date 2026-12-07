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

export const supabase: SupabaseClient | null = cloudConfigured
  ? createClient(url as string, anonKey as string, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;
