import os
import wave
import struct
import numpy as np

os.makedirs("assets/audio", exist_ok=True)
SR = 44100


def save_wav(path: str, samples: np.ndarray):
    samples = np.clip(samples, -1.0, 1.0)
    pcm = (samples * 32767.0).astype(np.int16)
    with wave.open(path, "w") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def lowpass(x: np.ndarray, cutoff_hz: float) -> np.ndarray:
    rc = 1.0 / (2.0 * np.pi * cutoff_hz)
    dt = 1.0 / SR
    alpha = dt / (rc + dt)
    y = np.zeros_like(x)
    acc = 0.0
    for i in range(len(x)):
        acc += alpha * (x[i] - acc)
        y[i] = acc
    return y


def bandpass_noise(n: int, low_hz: float, high_hz: float, seed: int = 1) -> np.ndarray:
    rng = np.random.default_rng(seed)
    noise = rng.standard_normal(n)
    lp = lowpass(noise, high_hz)
    hp = lp - lowpass(lp, low_hz)
    m = np.max(np.abs(hp)) + 1e-6
    return hp / m


# 1. Launch whoosh + joyful ascending chime
def make_launch():
    dur = 0.75
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    wind = bandpass_noise(len(t), 280, 1400, seed=11) * np.sin(np.pi * t / dur) ** 0.7 * 0.45
    # Rising breeze pitch sweep
    f = 220 + 520 * (t / dur) ** 1.2
    phase = 2 * np.pi * np.cumsum(f) / SR
    whoosh_tone = np.sin(phase) * np.exp(-t * 3.5) * 0.25
    # Bright 2-note chime (C5 -> G5)
    c1 = np.sin(2 * np.pi * 523.25 * t) * np.exp(-t * 6.0) * 0.3
    c2 = np.where(t > 0.12, np.sin(2 * np.pi * 783.99 * (t - 0.12)) * np.exp(-(t - 0.12) * 5.0) * 0.35, 0.0)
    save_wav("assets/audio/sfx_launch.wav", (wind + whoosh_tone + c1 + c2) * 0.85)


# 2. Reel in (crisp wooden spool click, slightly higher pitch)
def make_reel_in():
    dur = 0.07
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    click = np.sin(2 * np.pi * (820 + 260 * np.exp(-t * 45)) * t) * np.exp(-t * 55) * 0.55
    wood = bandpass_noise(len(t), 900, 3200, seed=21) * np.exp(-t * 70) * 0.35
    save_wav("assets/audio/sfx_reel_in.wav", (click + wood) * 0.8)


# 3. Reel out (softer wooden spool unspool click, slightly lower pitch)
def make_reel_out():
    dur = 0.075
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    click = np.sin(2 * np.pi * (560 - 120 * (t / dur)) * t) * np.exp(-t * 48) * 0.45
    wood = bandpass_noise(len(t), 600, 2200, seed=31) * np.exp(-t * 60) * 0.3
    save_wav("assets/audio/sfx_reel_out.wav", (click + wood) * 0.75)


# 4. Wind gust / thermal boost
def make_gust():
    dur = 0.9
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    env = np.sin(np.pi * t / dur) ** 1.1
    whoosh = bandpass_noise(len(t), 350, 1800, seed=41) * env * 0.5
    shimmer = (
        np.sin(2 * np.pi * 659.25 * t) * 0.18
        + np.sin(2 * np.pi * 987.77 * t) * 0.14
        + np.sin(2 * np.pi * 1318.5 * t) * 0.10
    ) * env * np.exp(-t * 1.4)
    save_wav("assets/audio/sfx_gust.wav", (whoosh + shimmer) * 0.8)


# 5. Passing through clouds (airy sparkle)
def make_cloud():
    dur = 0.65
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    env = np.sin(np.pi * t / dur)
    airy = bandpass_noise(len(t), 800, 3600, seed=51) * env * 0.25
    notes = [587.33, 880.0, 1174.66]
    bell = np.zeros_like(t)
    for i, freq in enumerate(notes):
        start = i * 0.07
        tt = np.maximum(0.0, t - start)
        bell += np.where(t >= start, np.sin(2 * np.pi * freq * tt) * np.exp(-tt * 6.5) * 0.22, 0.0)
    save_wav("assets/audio/sfx_cloud.wav", (airy + bell) * 0.85)


# 6. Clear fanfare (bright celebratory Japanese arpeggio + chord)
def make_clear():
    dur = 2.2
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    out = np.zeros_like(t)
    melody = [
        (0.00, 523.25, 0.22),  # C5
        (0.14, 659.25, 0.22),  # E5
        (0.28, 783.99, 0.24),  # G5
        (0.44, 1046.50, 0.35), # C6
        (0.62, 783.99, 0.18),  # G5
        (0.76, 1046.50, 0.40), # C6
    ]
    for start, freq, amp in melody:
        tt = np.maximum(0.0, t - start)
        env = np.where(t >= start, np.exp(-tt * 2.8) * (1.0 - np.exp(-tt * 80.0)), 0.0)
        out += (np.sin(2 * np.pi * freq * tt) + 0.35 * np.sin(4 * np.pi * freq * tt)) * env * amp
    # Warm final major chord pad
    for freq in [523.25, 659.25, 783.99, 1046.50]:
        tt = np.maximum(0.0, t - 0.76)
        env = np.where(t >= 0.76, np.exp(-tt * 1.4) * (1.0 - np.exp(-tt * 25.0)), 0.0)
        out += np.sin(2 * np.pi * freq * tt) * env * 0.14
    m = np.max(np.abs(out)) + 1e-6
    save_wav("assets/audio/sfx_clear.wav", out / m * 0.85)


# 7. UI button click
def make_click():
    dur = 0.06
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    s = np.sin(2 * np.pi * 740 * t) * np.exp(-t * 60) * 0.5
    s += np.sin(2 * np.pi * 1110 * t) * np.exp(-t * 75) * 0.25
    save_wav("assets/audio/sfx_click.wav", s)


if __name__ == "__main__":
    make_launch()
    make_reel_in()
    make_reel_out()
    make_gust()
    make_cloud()
    make_clear()
    make_click()
    print("Generated 7 SFX wav files in assets/audio/")
