"""Compare aligned stereo renders and adjust an existing performance. Requires NumPy, SciPy, SoundFile and ffmpeg."""
import argparse
import json
import re
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.fft import rfft, irfft
from scipy.ndimage import gaussian_filter1d
from scipy.signal import find_peaks

RATE, SIZE, HOP = 48000, 4096, 960
EDGES = np.array([0, 65, 130, 250, 500, 1000, 2000, 4000, 8000, 16000, 24001])
WINDOW = np.hanning(SIZE).astype('f')
BINS = np.searchsorted(np.fft.rfftfreq(SIZE, 1 / RATE), EDGES[:-1])
CENTRES = (EDGES[:-1] + EDGES[1:]) / 2


def db(power):
    return 10 * np.log10(np.maximum(power, 1e-12))


def frames(x):
    # Overlap-add in limited batches, even for a long score.
    stereo = np.stack([x[:, 0] + x[:, 1], x[:, 0] - x[:, 1]], axis=1) * 0.5
    padded = np.pad(stereo, ((SIZE // 2, SIZE // 2), (0, 0)))
    blocks = np.lib.stride_tricks.sliding_window_view(padded, SIZE, axis=0)[::HOP]
    for i in range(0, len(blocks), 128):
        yield i, rfft(blocks[i:i+128] * WINDOW)


def bands(x):
    return np.concatenate([np.add.reduceat(abs(z)**2, BINS, axis=-1)
                           for _, z in frames(x)]) * (2 / (SIZE * (WINDOW**2).sum()))


def smooth(x, width):
    return gaussian_filter1d(x, width, axis=0, mode='nearest')


def gain_map(reference, tracker, static=False):
    """Use only broad-band energy ratios. Keep the tracker's phase, attacks, rests and duration."""
    a, b = bands(reference), bands(tracker)
    strength = np.minimum(a.sum((1, 2)), b.sum((1, 2)))
    active = np.clip((db(strength) + 64) / 20, 0, 1)[:, None, None]
    if static:
        # Different arrangements must not follow one another's timing or silences.
        delta = np.clip(db(a.mean(0)) - db(b.mean(0)), -3, 3) * 0.65
        change = np.broadcast_to(delta, b.shape)
    else:
        # Slow colour and width, faster level ride and a restrained transient correction.
        colour = db(smooth(a, 6) + 1e-8) - db(smooth(b, 6) + 1e-8)
        overall = lambda p: db(p.sum((1, 2)))[:, None, None]
        level = overall(a) - overall(b)
        fast = np.clip(level - smooth(level, 3), -2, 2)
        change = smooth(active * (0.77 * np.clip(colour, -5, 5)
                                  + 0.55 * fast), 0.8)
    return change


def calibrate(reference, tracker, static=False):
    return apply_gain(tracker, gain_map(reference, tracker, static))


def apply_gain(tracker, change, start_frame=0):
    """Apply a mix correction to a stem or phrase, including its signed pre-roll."""
    if change.ndim != 3 or change.shape[1:] != (2, len(CENTRES)) or not len(change):
        raise ValueError('Expected mid/side gains for every band')
    # Interpolate between bands instead of switching filters at band boundaries.
    hz = np.fft.rfftfreq(SIZE, 1 / RATE)
    right = np.clip(np.searchsorted(CENTRES, hz), 1, len(CENTRES)-1)
    left = right - 1
    w = np.clip((hz - CENTRES[left]) / (CENTRES[right] - CENTRES[left]), 0, 1).astype('f')
    y = np.zeros((len(tracker) + SIZE, 2), 'f')
    norm = np.zeros(len(y), 'f')
    for i, z in frames(tracker):
        position = np.clip(np.arange(i, i+len(z)) + start_frame / HOP, 0, len(change)-1)
        index = position.astype(int)
        fraction = (position-index).astype('f')[:, None, None]
        delta = change[index]*(1-fraction) + change[np.minimum(index+1, len(change)-1)]*fraction
        gain = delta[..., left] * (1-w) + delta[..., right] * w
        samples = irfft(z * 10**(gain / 20)) * WINDOW
        for j, block in enumerate(samples):
            k = (i+j) * HOP
            y[k:k+SIZE] += block.T
            norm[k:k+SIZE] += WINDOW**2
    ix = slice(SIZE//2, SIZE//2+len(tracker))
    mid, side = (y[ix] / norm[ix, None]).T
    return np.stack([mid + side, mid - side], axis=1)


def attacks(p):
    energy = np.sqrt(p.sum(1))
    flux = np.maximum(0, np.diff(energy, axis=0)).sum(1)
    return find_peaks(flux, distance=4, prominence=max(1e-5, np.percentile(flux, 95)*0.5))[0]


def onset_f1(a, b):
    i = j = hits = 0
    while i < len(a) and j < len(b):
        if abs(a[i]-b[j]) <= 2:
            hits += 1
            i += 1
            j += 1
        elif a[i] < b[j]:
            i += 1
        else:
            j += 1
    return 2*hits / (len(a)+len(b)) if len(a)+len(b) else 1.


def compare(reference, tracker):
    a, b = bands(reference), bands(tracker)
    level = lambda p: db(smooth(p.sum((1, 2)), 5))
    width = lambda p: np.clip(db(smooth(p[:, 1].sum(1), 5)) - db(smooth(p[:, 0].sum(1), 5)), -45, 15)
    mask = np.maximum(level(a), level(b)) > -60
    def error(x, y):
        return float(np.mean(abs(x[mask] - y[mask]))) if mask.any() else 0.
    def crest(x, p):
        peaks = np.maximum.reduceat(np.max(abs(x), axis=1), np.arange(0, len(x), HOP))
        return db(np.pad(peaks, (0, len(p)-len(peaks)), mode='edge')**2) - level(p)
    spectrum = lambda p: db(smooth(p.sum(1), 5) + 1e-8)
    return dict(level_db=error(level(a), level(b)), width_db=error(width(a), width(b)),
                transient_db=error(crest(reference, a), crest(tracker, b)),
                onset_f1=onset_f1(attacks(a), attacks(b)),
                spectrum_db=error(spectrum(a), spectrum(b)),
                bands_db=[error(x, y) for x, y in zip(spectrum(a).T, spectrum(b).T)])


def loudness(audio):
    result = subprocess.run(['ffmpeg', '-nostats', '-hide_banner', '-f', 'f32le', '-ar', str(RATE),
                             '-ac', '2', '-i', '-', '-af', 'ebur128', '-f', 'null', '-'],
                            input=audio.astype('<f', copy=False).tobytes(), capture_output=True, check=True)
    return float(re.findall(rb'I:\s+(-?[\d.]+) LUFS', result.stderr)[-1])


def pair(original, tracker, out, static=False):
    x, y = [sf.read(path, dtype='float32', always_2d=True) for path in (original, tracker)]
    if x[1] != RATE or y[1] != RATE or x[0].shape != y[0].shape or x[0].shape[1] != 2:
        raise ValueError('Expected matching stereo 48 kHz renders')
    out.mkdir(parents=True, exist_ok=False)
    a, b = x[0], y[0]
    levels = [loudness(a), loudness(b)]
    b *= 10**((levels[0]-levels[1])/20)
    c = calibrate(a, b, static)
    c *= 10**((levels[0]-loudness(c))/20)
    scale = min(10**((-20-levels[0])/20), 0.89 / max(np.max(abs(v)) for v in (a,b,c)))
    for name, audio in [('original',a), ('before',b), ('tracker',c)]:
        audio *= scale
        sf.write(out/(name+'.flac'), audio, RATE, subtype='PCM_24')
    stats = dict(before=compare(a,b), after=compare(a,c), static=static,
                 lufs=[loudness(v) for v in (a,b,c)], edges_hz=EDGES.tolist())
    (out/'measurements.json').write_text(json.dumps(stats,indent=2)+'\n')
    return stats


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('original','tracker','out'):
        parser.add_argument(key, type=Path)
    parser.add_argument('--static', action='store_true', help='Different arrangements, match overall tone only')
    print(json.dumps(pair(**vars(parser.parse_args()))))
