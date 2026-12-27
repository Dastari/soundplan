import { referenceFile } from '../studio/files.js';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname } from 'node:path';

export async function studio(port = 4179, packedFile) {
  const songs = (await readdir('examples')).filter((f) => f.endsWith('.song.json')).sort();
  const allowed = new Set([
    'studio/index.html',
    'studio/player.js',
    'studio/style.css',
    'studio/files.js',
    'bank/instruments.json',
    ...songs.map((f) => 'examples/' + f),
  ]);
  for (const file of await readdir('dist')) if (file.endsWith('.js')) allowed.add('dist/' + file);
  for (const file of await readdir('bank')) if (file.endsWith('.mp3')) allowed.add('bank/' + file);
  for (const file of await readdir('phrases')) if (file.endsWith('.flac')) allowed.add('phrases/' + file);
  const references = (await readdir('references').catch(() => [])).filter((file) =>
    songs.some((song) => file === referenceFile(song)),
  );
  for (const file of references) allowed.add('references/' + file);
  const server = createServer(async (req, res) => {
    const path = req.url === '/' ? 'studio/index.html' : req.url.slice(1);
    if (packedFile && path === 'samples.bin') {
      // Avoid tunnelling large lossless sessions through the browser automation protocol.
      res.setHeader('Content-Type', 'application/octet-stream');
      const input = createReadStream(packedFile);
      input.on('error', () => {
        if (res.headersSent) res.destroy();
        else res.writeHead(500).end();
      });
      res.once('close', () => input.destroy());
      input.pipe(res);
      return;
    }
    if (path === 'references') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(references));
      return;
    }
    if (path === 'songs') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(songs));
      return;
    }
    if (!allowed.has(path)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const bytes = await readFile(path);
      res.setHeader(
        'Content-Type',
        {
          '.html': 'text/html; charset=utf-8',
          '.js': 'text/javascript',
          '.flac': 'audio/flac',
          '.mp3': 'audio/mpeg',
          '.css': 'text/css',
          '.json': 'application/json',
        }[extname(path)],
      );
      res.end(bytes);
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  return server;
}
if (process.argv[1] === import.meta.filename) {
  const server = await studio(Number(process.env.PORT ?? 4179));
  console.log('Listening at http://127.0.0.1:' + server.address().port);
}
