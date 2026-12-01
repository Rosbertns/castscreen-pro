import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { streamVideoToBrowser } from '../server/transcoder.js';

const exec = promisify(execFile);
const dir = await mkdtemp(path.join(tmpdir(), 'castscreen-audio-'));
const source = path.join(dir, 'source.ts');
const output = path.join(dir, 'output.mp4');
const server = createServer((req, res) => streamVideoToBrowser(source, res, 0.5));

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  for (const [inputLanguages, expected] of [[['por', 'spa', 'eng'], ['spa']], [['por', 'eng'], ['por']], [[], []]]) {
    await exec('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=size=128x72:rate=24',
      ...inputLanguages.flatMap((_, index) => ['-f', 'lavfi', '-i', `sine=frequency=${440 + index * 110}`]),
      '-map', '0:v:0',
      ...inputLanguages.flatMap((language, index) => ['-map', `${index + 1}:a:0`, `-metadata:s:a:${index}`, `language=${language}`]),
      '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', source
    ], { windowsHide: true, timeout: 15000 });

    const response = await fetch(`http://127.0.0.1:${server.address().port}`, { signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200);
    await writeFile(output, Buffer.from(await response.arrayBuffer()));
    const { stdout } = await exec('ffprobe', [
      '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream_tags=language', '-of', 'json', output
    ], { windowsHide: true, timeout: 15000 });
    assert.deepEqual(JSON.parse(stdout).streams.map(stream => stream.tags?.language), expected);
  }
  console.log('Transcodificación: español preferido, primera pista como alternativa y video sin audio.');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
