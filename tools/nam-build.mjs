// Keep the normal TypeScript build independent of the Rust toolchain.
// Stage the binary alongside the ES modules for a portable optional package.
import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';

const target = 'wasm32-unknown-unknown';
execFileSync(
  'cargo',
  [
    'build',
    '--locked',
    '--release',
    '--target',
    target,
    '--manifest-path',
    'dsp/Cargo.toml',
    '--target-dir',
    'dsp/target',
  ],
  { stdio: 'inherit' },
);
copyFileSync('dsp/target/' + target + '/release/soundplan_dsp.wasm', 'dist/soundplan_dsp.wasm');
