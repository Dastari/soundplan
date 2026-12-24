"""Print candidate attack and sustain offsets in seconds, leaving the source files untouched."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf


def measure(path):
    data, rate = sf.read(path, always_2d=True)
    envelope = np.max(np.abs(data), axis=1)
    if not len(data) or not envelope.max():
        raise ValueError(f'Empty or silent sample {path}')
    threshold = .065 * envelope[:int(.19 * rate)].max()
    edge = max(0, int(np.argmax(envelope > threshold)) - round(.001 * rate))
    row = dict(frames=len(data), rate=rate, offset=edge / rate,
               sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    # Compare 160-frame stereo windows around rising zero crossings.
    wave = data.mean(axis=1)
    zero = np.flatnonzero((wave[:-1] < 0) & (wave[1:] >= 0)) + 1
    starts = zero[(zero > .3 * rate + edge) & (zero < .42 * len(data))]
    ends = zero[(zero > .65 * len(data)) & (zero < .81 * len(data))]
    if len(starts) and len(ends):
        starts = starts[::max(1, len(starts) // 256)]
        ends = ends[::max(1, len(ends) // 256)]
        windows = np.lib.stride_tricks.sliding_window_view(data, 160, axis=0)
        a = windows[starts - 80].reshape(len(starts), -1)
        b = windows[ends - 80].reshape(len(ends), -1)
        error = (a**2).sum(1)[:, None] + (b**2).sum(1) - 2 * a @ b.T
        i, j = np.unravel_index(error.argmin(), error.shape)
        row['loop'] = [starts[i] / rate, ends[j] / rate]
    return row


if __name__ == '__main__':
    print(json.dumps({name: measure(Path(name)) for name in sys.argv[1:]}, indent=2))
