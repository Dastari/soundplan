"""Compare two folders of 48 kHz renders to the versioned MP3 references."""
import csv
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import correlate, find_peaks


def features(x):
    mono = x.mean(1)
    side = (x[:, 0] - x[:, 1]) / 2
    width = 10 * np.log10(max(1e-14, np.mean(side**2)) / np.mean(mono**2))
    # Quarter-second tonal windows. Ignore DC and upper percussion noise.
    hz = np.fft.rfftfreq(24000, 1 / 48000)
    band = (hz >= 45) & (hz <= 1800)
    classes = np.round(69 + 12 * np.log2(hz[band] / 440)).astype(int) % 12
    chroma = []
    window = np.hanning(12000)
    power = np.zeros(len(hz))
    for block in mono.reshape(-1, 12000):
        mag = np.abs(np.fft.rfft(block * window, 24000))
        power += mag**2
        bins = np.bincount(classes, mag[band] ** 1.5, minlength=12)
        chroma.append(bins / (np.linalg.norm(bins) + 1e-12))
    edges = [20, 120, 500, 2000, 8000, 16000]
    energy = np.array([power[(hz >= lo) & (hz < hi)].sum() for lo, hi in zip(edges, edges[1:])])
    spectrum = 10 * np.log10(energy + 1e-14)
    # Dominant onset interval and onset peaks, 10 ms hop, no supplied tempo.
    flux = []
    previous = np.zeros(350)
    window = np.hanning(2048)
    for i in range(0, len(mono) - 2048, 480):
        mag = np.log1p(abs(np.fft.rfft(mono[i:i + 2048] * window))[:350])
        flux.append(np.maximum(0, mag - previous).sum())
        previous = mag
    flux = np.array(flux)
    onsets = find_peaks(flux, distance=7, prominence=.18 * np.percentile(flux, 99))[0]
    flux -= flux.mean()
    ac = correlate(flux, flux)[len(flux)-1:]
    ac /= max(1e-12, ac[0])
    peaks = find_peaks(ac[32:122])[0] + 32
    pulse = max(peaks, key=lambda k: ac[k], default=60)
    levels = 10 * np.log10(1e-12 + np.mean(x.reshape(-1, 24000, 2)**2, axis=(1, 2)))
    return dict(levels=levels, chroma=np.array(chroma), bpm=round(6000/pulse),
                confidence=ac[pulse], width=width, spectrum=spectrum, onsets=onsets)


def compare(a, b):
    valid = a['levels'] > -55
    pitch = (a['chroma'] * b['chroma']).sum(1)[valid.repeat(2)]
    # One-to-one matching of onset peaks within 50 ms.
    ref, test = list(a['onsets']), list(b['onsets'])
    i = j = matches = 0
    while i < len(ref) and j < len(test):
        if abs(ref[i] - test[j]) <= 5:
            matches += 1
            i += 1
            j += 1
        elif ref[i] < test[j]:
            i += 1
        else:
            j += 1
    return [a['bpm'], b['bpm'], a['confidence'], b['confidence'],
            2 * matches / max(1, len(ref) + len(test)), pitch.mean(),
            np.corrcoef(a['levels'].clip(-65), b['levels'].clip(-65))[0, 1],
            abs(a['levels'] - b['levels'])[valid].mean(),
            a['width'], b['width'], *(b['spectrum'] - a['spectrum'])]


def load(path, frames=None):
    x, rate = sf.read(path, frames=frames if frames else -1, always_2d=True)
    if rate != 48000 or x.shape[1] != 2:
        raise ValueError('Expected stereo 48 kHz')
    return x


if __name__ == '__main__':
    originals, notes, phrases = map(Path, sys.argv[1:])
    out = csv.writer(sys.stdout, lineterminator='\n')
    out.writerow('score,mode,source_pulse,render_pulse,source_strength,render_strength,onset_f1,chroma,curve_correlation,mean_level_error_db,source_side_mid_db,render_side_mid_db,20_120,120_500,500_2k,2k_8k,8k_16k'.split(','))
    for path in sorted(originals.glob('*.mp3')):
        if path.name.endswith('-v01.mp3'):
            name = path.name.removesuffix('-v01.mp3')
        else:
            name = path.stem
        if not (notes / (name + '.wav')).is_file():
            continue
        x = load(path)
        x = x[:len(x) // 24000 * 24000]
        a = features(x)
        for mode, folder in [('notes', notes), ('phrases', phrases)]:
            y = load(folder / (name + '.wav'), len(x))
            row = compare(a, features(y))
            out.writerow([name, mode, *(round(float(n), 4) for n in row)])
            sys.stdout.flush()
