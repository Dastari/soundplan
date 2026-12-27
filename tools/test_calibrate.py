import unittest
import numpy as np
from calibrate import calibrate, compare, onset_f1, apply_gain, gain_map


class Calibration(unittest.TestCase):
    def test_unity_and_silence(self):
        x = np.random.default_rng(7).normal(0, .03, (48017, 2)).astype('f')
        for static in [False, True]:
            np.testing.assert_allclose(calibrate(x, x, static), x, atol=1e-6)
            self.assertFalse(calibrate(x, x*0, static).any())

    def test_stems_and_preroll(self):
        x = np.random.default_rng(22).normal(0, .04, (48000, 2)).astype('f')
        guide = gain_map(x*.75, x)
        full = apply_gain(x, guide, -1440)
        split = apply_gain(.3*x, guide, -1440) + apply_gain(.7*x, guide, -1440)
        np.testing.assert_allclose(full, split, atol=1e-6)

    def test_envelope_and_width(self):
        a = np.random.default_rng(3).normal(0, .1, (96000, 2)).astype('f')
        b = a * .6 + a.mean(1)[:, None] * .4
        b[:48000] *= .72
        c = calibrate(a, b)
        before, after = compare(a, b), compare(a, c)
        for key in ['width_db', 'level_db', 'spectrum_db']:
            self.assertLess(after[key], before[key])
        self.assertAlmostEqual(onset_f1([1, 2, 3], [2]), .5)


if __name__ == '__main__':
    unittest.main()
