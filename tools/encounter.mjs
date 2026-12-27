import { readFile, writeFile } from 'node:fs/promises';
import { arrangeEncounter } from '../dist/index.js';

const score = JSON.parse(await readFile(new URL('../examples/19-riff-combat.song.json', import.meta.url)));
delete score.recording;
score.channels = score.channels.map((channel) => ({
  ...channel,
  layer: channel.sample === 'picked' ? 0 : channel.sample === 'riff' ? 1 : 2,
}));
const beat = score.stepsPerBeat;
const kit = (sample, vol) => ({ patch: 'wavetable', sample, vol, locked: true, articulation: 'oneShot' });
const result = arrangeEncounter(score, {
  engageAt: 10.75,
  clearAt: 40.2,
  combatBpm: 92,
  calmLevel: 1,
  fill: [
    {
      channel: kit('snare', 0.57),
      notes: [
        [0, 'C3', 24, 0.75],
        [beat / 2, 'C3', 24, 0.55],
      ],
    },
    {
      channel: kit('lowtom', 0.64),
      notes: [
        [beat, 'C3', 48, 0.73],
        [beat * 1.75, 'C3', 48, 0.92],
      ],
    },
  ],
  layers: [{ channel: kit('hat', 0.18), notes: [0.5, 1.5, 2.5, 3.5].map((b) => [b * beat, 'C3', 24, 0.68]) }],
});
await writeFile(process.argv[2] ?? 'encounter.song.json', JSON.stringify(result), { flag: 'wx' });
