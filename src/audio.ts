import { createAudio } from '@pillowfort/web-kit/audio';

export class KiteAudio {
  private audio = createAudio({
    bgmVolume: 0.38,
    sfxVolume: 0.65,
    muteStorageKey: 'koutei_kite_muted',
    defaultSfxMinGapMs: 55,
  });

  private loaded = false;
  private windNodeStarted = false;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private lastWindTarget = -1;

  async preload(): Promise<void> {
    if (this.loaded) return;
    await this.audio.load({
      bgm: 'assets/audio/bgm_sky.mp3',
      launch: 'assets/audio/sfx_launch.wav',
      reelIn: 'assets/audio/sfx_reel_in.wav',
      reelOut: 'assets/audio/sfx_reel_out.wav',
      gust: 'assets/audio/sfx_gust.wav',
      cloud: 'assets/audio/sfx_cloud.wav',
      clear: 'assets/audio/sfx_clear.wav',
      click: 'assets/audio/sfx_click.wav',
    });
    this.loaded = true;
  }

  unlockAndStartBgm(): void {
    this.audio.unlock();
    this.audio.playBgm('bgm', { loop: true, volume: 0.4, fadeMs: 600 });
    this.ensureWindLoop();
  }

  private ensureWindLoop(): void {
    if (this.windNodeStarted) return;
    const ctx = this.audio.context;
    const sfxGain = this.audio.sfxGain;
    if (!ctx || !sfxGain) return;

    // Synthesize a gentle looping filtered-noise breeze on the shared AudioContext
    const bufLen = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < bufLen; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.04 * white) / 1.04;
      data[i] = last * 2.2;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 360;
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.value = 0.02;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(sfxGain);
    src.start();

    this.windFilter = filter;
    this.windGain = gain;
    this.windNodeStarted = true;
  }

  updateWindAmbience(windSpeed: number, altitude: number, active: boolean): void {
    if (!this.windGain || !this.windFilter || !this.audio.context) return;
    const targetGain = active ? Math.min(0.22, 0.025 + (windSpeed / 18) * 0.08 + (altitude / 100) * 0.09) : 0.015;
    if (Math.abs(targetGain - this.lastWindTarget) < 0.008) return;
    this.lastWindTarget = targetGain;
    const now = this.audio.context.currentTime;
    this.windGain.gain.setTargetAtTime(targetGain, now, 0.15);
    const freq = 260 + Math.min(900, windSpeed * 28 + altitude * 4.5);
    this.windFilter.frequency.setTargetAtTime(freq, now, 0.18);
  }

  private playKotoNote(freq: number, startOffset: number, duration: number, peakGain: number): void {
    const ctx = this.audio.context;
    const sfxGain = this.audio.sfxGain;
    if (!ctx || !sfxGain || this.audio.isMuted()) return;

    const t0 = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const harm = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    // Plucked koto timbre: triangle fundamental + bright 2nd harmonic through decaying lowpass
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t0);
    harm.type = 'sine';
    harm.frequency.setValueAtTime(freq * 2.0, t0);

    const harmGain = ctx.createGain();
    harmGain.gain.setValueAtTime(0.35, t0);
    harmGain.gain.exponentialRampToValueAtTime(0.02, t0 + duration * 0.45);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(5200, freq * 6.5), t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(450, freq * 1.4), t0 + duration);

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peakGain, t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(filter);
    harm.connect(harmGain);
    harmGain.connect(filter);
    filter.connect(gain);
    gain.connect(sfxGain);

    osc.start(t0);
    harm.start(t0);
    osc.stop(t0 + duration + 0.04);
    harm.stop(t0 + duration + 0.04);
  }

  private playTaikoAccent(startOffset = 0, peakGain = 0.28): void {
    const ctx = this.audio.context;
    const sfxGain = this.audio.sfxGain;
    if (!ctx || !sfxGain || this.audio.isMuted()) return;

    const t0 = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(128, t0);
    osc.frequency.exponentialRampToValueAtTime(56, t0 + 0.26);

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peakGain, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.42);

    osc.connect(gain);
    gain.connect(sfxGain);
    osc.start(t0);
    osc.stop(t0 + 0.46);
  }

  playLaunch(): void {
    this.audio.playSfx('launch', { volume: 0.85, minGapMs: 300 });
    // Crisp Japanese pentatonic (Yo scale) koto chime accent on takeoff
    const notes = [587.33, 783.99, 880.0]; // D5 -> G5 -> A5
    notes.forEach((freq, i) => {
      this.playKotoNote(freq, i * 0.065, 0.55, 0.14);
    });
  }

  playReelIn(): void {
    this.audio.playSfx('reelIn', { volume: 0.42, jitter: 0.08, minGapMs: 80 });
  }

  playReelOut(): void {
    this.audio.playSfx('reelOut', { volume: 0.36, jitter: 0.08, minGapMs: 85 });
  }

  playGust(): void {
    this.audio.playSfx('gust', { volume: 0.68, minGapMs: 1200 });
  }

  playCloud(): void {
    this.audio.playSfx('cloud', { volume: 0.72, minGapMs: 2000 });
  }

  playClear(): void {
    this.audio.playSfx('clear', { volume: 0.9, minGapMs: 500 });
    // Celebratory Japanese New Year taiko + ascending koto glissando
    this.playTaikoAccent(0.0, 0.26);
    this.playTaikoAccent(0.22, 0.18);
    const gliss = [293.66, 329.63, 392.0, 440.0, 587.33, 659.25, 783.99, 880.0, 1174.66];
    gliss.forEach((freq, i) => {
      this.playKotoNote(freq, 0.08 + i * 0.055, 0.95, 0.13);
    });
  }

  playClick(): void {
    this.audio.playSfx('click', { volume: 0.5, minGapMs: 60 });
  }

  toggleMute(): boolean {
    this.audio.toggleMute();
    return this.audio.isMuted();
  }

  isMuted(): boolean {
    return this.audio.isMuted();
  }

  suspend(): void {
    if (this.audio.context && this.audio.context.state === 'running') {
      void this.audio.context.suspend();
    }
  }

  resume(): void {
    if (this.audio.context && this.audio.context.state === 'suspended' && !this.audio.isMuted()) {
      void this.audio.context.resume();
    }
  }
}
