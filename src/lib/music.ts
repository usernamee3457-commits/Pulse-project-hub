type StyleName = 'lo-fi' | 'ambient' | 'classical' | 'jazz' | 'upbeat';

interface StyleDef {
  steps: number[];
  base: number;
  stepDur: number;
  wave: OscillatorType;
}

const STYLES: Record<StyleName, StyleDef> = {
  'lo-fi': { steps: [0, 3, 7, 10, 12, 10, 7, 3], base: 261.6, stepDur: 0.5, wave: 'triangle' },
  ambient: { steps: [0, 7, 12, 7, 14, 7, 12, 5], base: 196, stepDur: 0.9, wave: 'sine' },
  classical: { steps: [0, 4, 7, 12, 7, 4, 2, 5], base: 329.6, stepDur: 0.35, wave: 'sine' },
  jazz: { steps: [0, 3, 7, 10, 14, 10, 8, 5], base: 220, stepDur: 0.4, wave: 'triangle' },
  upbeat: { steps: [0, 4, 7, 4, 12, 7, 9, 5], base: 293.7, stepDur: 0.22, wave: 'square' },
};

export const STYLE_NAMES = Object.keys(STYLES) as StyleName[];
export type { StyleName };

type Listener = () => void;

/**
 * Small generative background-music engine built on the Web Audio API, so the hub
 * ships without audio files.
 */
class MusicEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private timer: number | null = null;
  private step = 0;
  private playing = false;
  private muted = false;
  private volume = 0.4;
  private style: StyleName = 'lo-fi';
  private listeners = new Set<Listener>();

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify() {
    this.listeners.forEach((fn) => fn());
  }

  isPlaying() {
    return this.playing;
  }

  isMuted() {
    return this.muted;
  }

  getVolume() {
    return this.volume;
  }

  getStyle() {
    return this.style;
  }

  private ensureContext() {
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.applyVolume();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  private applyVolume() {
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
  }

  private schedule() {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const def = STYLES[this.style];
    const semitone = def.steps[this.step % def.steps.length];
    this.step += 1;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = def.wave;
    osc.frequency.value = def.base * Math.pow(2, semitone / 12);
    osc.connect(gain);
    gain.connect(master);

    const now = ctx.currentTime;
    const length = def.stepDur * 1.8;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.25, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + length);
    osc.start(now);
    osc.stop(now + length);

    this.timer = window.setTimeout(() => this.schedule(), def.stepDur * 1000);
  }

  toggle() {
    if (this.playing) {
      this.stop();
      return false;
    }
    this.ensureContext();
    if (!this.ctx) return false;
    this.playing = true;
    this.step = 0;
    this.schedule();
    this.notify();
    return true;
  }

  stop() {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.playing = false;
    this.notify();
  }

  setVolume(value: number) {
    this.volume = Math.min(1, Math.max(0, value));
    this.applyVolume();
    this.notify();
  }

  toggleMute() {
    this.muted = !this.muted;
    this.applyVolume();
    this.notify();
    return this.muted;
  }

  setStyle(style: StyleName) {
    this.style = style;
    this.step = 0;
    this.notify();
  }

  dispose() {
    this.stop();
    void this.ctx?.close();
    this.ctx = null;
    this.master = null;
  }
}

export const music = new MusicEngine();
