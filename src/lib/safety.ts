import { useCallback, useEffect, useRef, useState } from 'react';
import {
  currentMode,
  loadEvents,
  loadSafety,
  logViolation,
  readEventCache,
  readSafetyCache,
  saveSafety,
  subscribeToSafety,
  writeSafetyCache,
  type SafetyEvent,
} from './safetyStore';

export { SAFETY_KEY } from './safetyStore';
export type { SafetyEvent } from './safetyStore';

/**
 * Age-aware safety layer for the hub.
 *
 * Three things happen here:
 *  1. An age band decides which features are available at all (music, videos, chat).
 *  2. Text (chat messages and video links) is screened for inappropriate content.
 *  3. Repeat offences escalate: the first one pauses chat for 15 minutes, the
 *     second one removes music, videos and chat for this browser.
 *
 * The age band is a guardian setting: only an adult/guardian should change it.
 */

export type AgeBand = 'kid' | 'teen' | 'adult';
export type RestrictedFeature = 'music' | 'videos' | 'chat';
export type Feature = RestrictedFeature | 'tasks' | 'schoolwork';

export interface SafetyState {
  ageBand: AgeBand;
  strikes: number;
  /** Epoch ms until which chat stays paused, or null. */
  blockedUntil: number | null;
  /** True once music, videos and chat have been taken away. */
  removed: boolean;
}

export const STRIKES_BEFORE_REMOVAL = 2;
export const LOCKOUT_MS = 15 * 60 * 1000;
export const MAX_MESSAGE_LENGTH = 500;

export const FEATURE_LABELS: Record<Feature, string> = {
  music: 'Background music',
  videos: 'Videos',
  chat: 'Team chat',
  tasks: 'Tasks & reminders',
  schoolwork: 'Schoolwork timer',
};

export const AGE_BANDS: { id: AgeBand; label: string; note: string }[] = [
  {
    id: 'kid',
    label: 'Under 13 (child)',
    note: 'Music and video links stay off. Chat is supervised and filtered.',
  },
  {
    id: 'teen',
    label: '13–17 (teen)',
    note: 'Music and video links are allowed. Chat is filtered and keeps a review log.',
  },
  {
    id: 'adult',
    label: '18 or older (adult)',
    note: 'Every feature is on. Chat still blocks clearly inappropriate content.',
  },
];

/* ------------------------------------------------------------------ */
/* Content filter                                                      */
/* ------------------------------------------------------------------ */

interface Rule {
  label: string;
  pattern: RegExp;
}

const RULES: Rule[] = [
  // sexual content
  { label: 'sexual content', pattern: /\b(?:porn|porno|pornography|nsfw|xxx|hentai|nudes?|sexting|blowjob|handjob|dildo|orgasm|milf|cumshot)\b/i },
  { label: 'sexual content', pattern: /\b(?:sex|sexy|naked|nude|boobs|breasts|penis|vagina|erotic|horny|fetish)\b/i },
  { label: 'sexual content', pattern: /\bonlyfans\b/i },
  // hate speech and slurs
  { label: 'hate speech', pattern: /\bn[i1]gg(?:er|a)s?\b/i },
  { label: 'hate speech', pattern: /\bf[a4]gg?(?:ot|s)\b/i },
  { label: 'hate speech', pattern: /\b(?:retard(?:ed)?|tranny|kike|spic|chink|wetback)\b/i },
  { label: 'hate speech', pattern: /\bwhite power\b|\bheil hitler\b/i },
  // violence and threats
  { label: 'threats or violence', pattern: /\bkill (?:you|him|her|them|myself|yourself)\b/i },
  { label: 'threats or violence', pattern: /\bi(?:'m| am) going to (?:hurt|beat|shoot|stab)\b/i },
  { label: 'threats or violence', pattern: /\b(?:kys|kill yourself)\b/i },
  { label: 'threats or violence', pattern: /\b(?:shoot up|school shooting|bomb (?:the|a) school)\b/i },
  // self-harm
  { label: 'self-harm', pattern: /\b(?:self[- ]?harm|cut myself|kill myself|suicide|suicidal)\b/i },
  { label: 'self-harm', pattern: /\b(?:anorexia|bulimi(?:a|c))\b/i },
  // drugs, alcohol, weapons
  { label: 'drugs or alcohol', pattern: /\b(?:cocaine|heroin|meth|methamphetamine|ecstasy|mdma|weed|marijuana|vape|vaping|cigarettes?|vodka|beer|whiskey|alcohol)\b/i },
  { label: 'weapons', pattern: /\b(?:gun|guns|glock|ar-?15|rifle|ammo|silencer)\b/i },
  // profanity and crude insults
  { label: 'profanity', pattern: /\b(?:fuck|fucking|fucked|fucker|shit|shitty|bitch|bastard|dick|pussy|cunt|whore|slut|asshole)\b/i },
  { label: 'crude language', pattern: /\b(?:ass|damn|hell|piss)\b/i },
  // contact sharing (child-safety)
  { label: 'sharing personal contact details', pattern: /\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/ },
  { label: 'sharing personal contact details', pattern: /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/ },
  // scams and links
  { label: 'suspicious links or scams', pattern: /\b(?:free (?:robux|v-?bucks|gift ?cards?)|crypto giveaway|click here to win)\b/i },
];

export interface ModerationResult {
  allowed: boolean;
  reason: string;
  matches: string[];
}

/**
 * Screens a piece of user text. `allowed: false` means it must not be posted,
 * and the caller should record a safety strike.
 */
export function screen(text: string): ModerationResult {
  const value = text ?? '';
  if (!value.trim()) return { allowed: true, reason: '', matches: [] };
  const matches = new Set<string>();
  for (const rule of RULES) {
    if (rule.pattern.test(value)) matches.add(rule.label);
  }
  if (matches.size === 0) return { allowed: true, reason: '', matches: [] };
  return { allowed: false, reason: Array.from(matches).join(', '), matches: Array.from(matches) };
}

/* ------------------------------------------------------------------ */
/* Policy helpers                                                      */
/* ------------------------------------------------------------------ */

export function isLockedOut(safety: SafetyState, now = Date.now()): boolean {
  if (safety.removed) return false;
  return safety.blockedUntil !== null && safety.blockedUntil > now;
}

export function isAllowed(feature: Feature, safety: SafetyState, now = Date.now()): boolean {
  if (safety.removed) return feature === 'tasks';
  if (feature === 'music' || feature === 'videos') return safety.ageBand !== 'kid';
  if (feature === 'chat') return !isLockedOut(safety, now);
  return true;
}

/* ------------------------------------------------------------------ */
/* React hook                                                          */
/* ------------------------------------------------------------------ */

export interface ViolationOutcome {
  removed: boolean;
  strikes: number;
  lockedUntil: number | null;
}

export type ViolationSurface = 'chat' | 'video link';

export interface SafetySync {
  /** True when the shared database holds the settings. */
  shared: boolean;
  /** False when a change has not been confirmed by the shared database. */
  synced: boolean;
  error: string | null;
  events: SafetyEvent[];
}

export function useSafety() {
  const [safety, setSafety] = useState<SafetyState>(readSafetyCache);
  const [events, setEvents] = useState<SafetyEvent[]>(readEventCache);
  const [synced, setSynced] = useState(() => currentMode() === 'local');
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(safety);

  /** Applies a change locally straight away, then mirrors it to the database. */
  const apply = useCallback((next: SafetyState) => {
    latest.current = next;
    setSafety(next);
    writeSafetyCache(next);
    setNow(Date.now());
    if (currentMode() === 'local') return;
    void saveSafety(next)
      .then(() => {
        setSynced(true);
        setError(null);
      })
      .catch((err: unknown) => {
        setSynced(false);
        setError(
          err instanceof Error ? err.message : 'The shared safety settings could not be saved.',
        );
      });
  }, []);

  useEffect(() => {
    let active = true;
    const pull = () => {
      if (currentMode() === 'local') {
        const cached = readSafetyCache();
        latest.current = cached;
        setSafety(cached);
        setEvents(readEventCache());
        return;
      }
      void loadSafety()
        .then((remote) => {
          if (!active) return;
          latest.current = remote;
          setSafety(remote);
          writeSafetyCache(remote);
          setSynced(true);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setSynced(false);
          setError(
            err instanceof Error ? err.message : 'The shared safety settings could not be loaded.',
          );
        });
      void loadEvents()
        .then((list) => {
          if (active) setEvents(list);
        })
        .catch(() => {
          /* the local review log still shows what this browser recorded */
        });
    };

    pull();
    const unsubscribe = subscribeToSafety(pull);
    const id = window.setInterval(() => setNow(Date.now()), 15000);
    return () => {
      active = false;
      unsubscribe();
      window.clearInterval(id);
    };
  }, []);

  const lockedOut = isLockedOut(safety, now);

  return {
    safety,
    now,
    lockedOut,
    shared: currentMode() !== 'local',
    mode: currentMode(),
    synced,
    error,
    events,
    allowed: (feature: Feature) => isAllowed(feature, safety, now),
    setAgeBand: (ageBand: AgeBand) => apply({ ...latest.current, ageBand, blockedUntil: null }),
    /** Records one inappropriate attempt and escalates the consequence. */
    recordViolation: (
      reason = 'inappropriate content',
      surface: ViolationSurface = 'chat',
    ): ViolationOutcome => {
      const current = latest.current;
      const strikes = current.strikes + 1;
      const removed = strikes >= STRIKES_BEFORE_REMOVAL;
      const lockedUntil = removed ? null : Date.now() + LOCKOUT_MS;
      apply({ ...current, strikes, removed, blockedUntil: lockedUntil });
      void logViolation(reason, surface)
        .then((list) => setEvents(list))
        .catch(() => {
          /* the strike still counts locally and is retried on the next write */
        });
      return { removed, strikes, lockedUntil };
    },
    /** Guardian action: give the features back after a removal. */
    restore: () => apply({ ...latest.current, removed: false, strikes: 0, blockedUntil: null }),
    /** Guardian action: clear strikes and any running pause. */
    clearStrikes: () => apply({ ...latest.current, strikes: 0, blockedUntil: null }),
  };
}
