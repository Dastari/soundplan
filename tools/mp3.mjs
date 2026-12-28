import { spawn } from 'node:child_process';

/** Bit rates in kbit/s that MP3 has at 48 kHz. */
export const MP3_RATES = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

/**
 * An MP3 to write 24-bit stereo frames at 48 kHz to, like a file. LAME puts the exact length into its
 * header, so a player can loop the file without a gap.
 */
export async function mp3(path, bitrate, command = 'ffmpeg') {
  const input = ['-f', 's24le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0'];
  const output = ['-c:a', 'libmp3lame', '-b:a', bitrate + 'k', '-write_xing', '1', '-f', 'mp3', path];
  const encoder = spawn(command, ['-nostdin', '-v', 'error', '-y', ...input, ...output], {
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let message = '';
  encoder.stderr.on('data', (text) => (message += text));
  const missing = 'Writing MP3 needs ffmpeg with libmp3lame. Install it, or render to a .wav file.';
  const done = new Promise((resolve, reject) => {
    encoder.on('error', (error) => reject(Error(error.code === 'ENOENT' ? missing : error.message)));
    encoder.on('close', (code) => {
      if (!code) resolve();
      else reject(Error(/unknown encoder/i.test(message) ? missing : 'ffmpeg: ' + message.trim()));
    });
  });
  // The encoder may end before the first frame arrives. Report why, and not that the pipe is closed.
  done.catch(() => {});
  encoder.stdin.on('error', () => {});
  await Promise.race([done, new Promise((resolve) => encoder.once('spawn', resolve))]);
  return {
    async writeFile(bytes) {
      if (encoder.exitCode !== null) await done;
      if (!encoder.stdin.write(bytes))
        await Promise.race([done, new Promise((resolve) => encoder.stdin.once('drain', resolve))]);
    },
    async close() {
      encoder.stdin.end();
      await done;
    },
  };
}
