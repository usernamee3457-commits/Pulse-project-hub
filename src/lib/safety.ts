import { useEffect, useState } from 'react';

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

export const SAFETY_KEY = 'pulse_safety_v1';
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

const DEFAULT_STATE: SafetyState = {
  ageBand: 'teen',
  strikes: 0,
  blockedUntil: null,
  removed: false,
};

function readSafety(): SafetyState {
  try {
    const raw = localStorage.getItem(SAFETY_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw) as Partial<SafetyState>;
    const ageBand: AgeBand =
      parsed.ageBand === 'kid' || parsed.ageBand === 'adult' ? parsed.ageBand : 'teen';
    const strikes = Number(parsed.strikes);
    return {
      ageBand,
      strikes: Number.isFinite(strikes) && strikes > 0 ? Math.floor(strikes) : 0,
      blockedUntil: typeof parsed.blockedUntil === 'number' ? parsed.blockedUntil : null,
      removed: Boolean(parsed.removed),
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function saveSafety(next: SafetyState) {
  try {
    localStorage.setItem(SAFETY_KEY, JSON.stringify(next));
  } catch {
    /* private mode or full storage — the in-memory state still applies */
  }
}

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

export function useSafety() {
  const [safety, setSafety] = useState<SafetyState>(readSafety);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SAFETY_KEY) setSafety(readSafety());
    };
    window.addEventListener('storage', onStorage);
    const id = window.setInterval(() => setNow(Date.now()), 15000);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.clearInterval(id);
    };
  }, []);

  function update(next: SafetyState) {
    setSafety(next);
    saveSafety(next);
    setNow(Date.now());
  }

  const lockedOut = isLockedOut(safety, now);

  return {
    safety,
    now,
    lockedOut,
    allowed: (feature: Feature) => isAllowed(feature, safety, now),
    setAgeBand: (ageBand: AgeBand) => update({ ...safety, ageBand, blockedUntil: null }),
    /** Records one inappropriate attempt and escalates the consequence. */
    recordViolation: (): ViolationOutcome => {
      const strikes = safety.strikes + 1;
      if (strikes >= STRIKES_BEFORE_REMOVAL) {
        update({ ...safety, strikes, removed: true, blockedUntil: null });
        return { removed: true, strikes, lockedUntil: null };
      }
      const lockedUntil = Date.now() + LOCKOUT_MS;
      update({ ...safety, strikes, blockedUntil: lockedUntil });
      return { removed: false, strikes, lockedUntil };
    },
    /** Guardian action: give the features back after a removal. */
    restore: () => update({ ...safety, removed: false, strikes: 0, blockedUntil: null }),
    /** Guardian action: clear strikes and any running pause. */
    clearStrikes: () => update({ ...safety, strikes: 0, blockedUntil: null }),
  };
}
