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
let currentSource = '';
let currentQuality = 'auto';
let currentOptions = {};
const server = createServer((req, res) => streamVideoToBrowser(currentSource, res, 0.5, currentQuality, currentOptions));

async function probeOutput(file) {
  const { stdout } = await exec('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_type,codec_name:stream_tags=language', '-of', 'json', file
  ], { windowsHide: true, timeout: 15000 });
  return JSON.parse(stdout).streams || [];
}

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let caseId = 0;

  for (const [inputLanguages, expected] of [[['por', 'spa', 'eng'], ['spa']], [['por', 'eng'], ['por']], [[], []]]) {
    currentSource = path.join(dir, `source-${++caseId}.ts`);
    currentQuality = 'auto';
    currentOptions = {};
    const output = path.join(dir, `output-${caseId}.mp4`);

    await exec('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=size=128x72:rate=24',
      ...inputLanguages.flatMap((_, index) => ['-f', 'lavfi', '-i', `sine=frequency=${440 + index * 110}`]),
      '-map', '0:v:0',
      ...inputLanguages.flatMap((language, index) => ['-map', `${index + 1}:a:0`, `-metadata:s:a:${index}`, `language=${language}`]),
      '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', currentSource
    ], { windowsHide: true, timeout: 15000 });

    const response = await fetch(`http://127.0.0.1:${server.address().port}`, { signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200);
    await writeFile(output, Buffer.from(await response.arrayBuffer()));
    const streams = await probeOutput(output);
    const audioLangs = streams.filter(s => s.codec_type === 'audio').map(s => s.tags?.language);
    assert.deepEqual(audioLangs, expected);
  }

  // Caso 4: idioma por title tag (language=und, title=Español Latino) en contenedor MKV
  currentSource = path.join(dir, `source-${++caseId}.mkv`);
  currentQuality = 'auto';
  currentOptions = {};
  const titleOutput = path.join(dir, `output-${caseId}.mp4`);
  await exec('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=size=128x72:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-f', 'lavfi', '-i', 'sine=frequency=660',
    '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
    '-metadata:s:a:0', 'language=por',
    '-metadata:s:a:1', 'language=und', '-metadata:s:a:1', 'title=Español Latino',
    '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', currentSource
  ], { windowsHide: true, timeout: 15000 });
  const titleResp = await fetch(`http://127.0.0.1:${server.address().port}`, { signal: AbortSignal.timeout(15000) });
  assert.equal(titleResp.status, 200);
  await writeFile(titleOutput, Buffer.from(await titleResp.arrayBuffer()));
  const titleStreams = await probeOutput(titleOutput);
  assert.deepEqual(titleStreams.filter(s => s.codec_type === 'audio').map(s => s.tags?.language), ['und']);

  // Caso 5: H.264 720p con quality=1080p hace remux directo (h264)
  currentSource = path.join(dir, `source-${++caseId}.ts`);
  currentQuality = '1080p';
  currentOptions = {};
  const h264Output = path.join(dir, `output-${caseId}.mp4`);
  await exec('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=size=1280x720:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-map', '0:v:0', '-map', '1:a:0', '-metadata:s:a:0', 'language=spa',
    '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', currentSource
  ], { windowsHide: true, timeout: 15000 });
  const h264Resp = await fetch(`http://127.0.0.1:${server.address().port}`, { signal: AbortSignal.timeout(15000) });
  assert.equal(h264Resp.status, 200);
  await writeFile(h264Output, Buffer.from(await h264Resp.arrayBuffer()));
  const h264Streams = await probeOutput(h264Output);
  assert.equal(h264Streams.find(s => s.codec_type === 'video')?.codec_name, 'h264');

  // Caso 6: HEVC con allowHevc=true hace remux como hevc+spa, y con allowHevc=false transcodifica a h264+spa
  currentSource = path.join(dir, `source-${++caseId}.ts`);
  currentQuality = '1080p';
  await exec('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=size=320x180:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-f', 'lavfi', '-i', 'sine=frequency=550',
    '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
    '-metadata:s:a:0', 'language=por', '-metadata:s:a:1', 'language=spa',
    '-t', '2', '-c:v', 'libx265', '-pix_fmt', 'yuv420p', '-c:a', 'aac', currentSource
  ], { windowsHide: true, timeout: 20000 });

  currentOptions = { allowHevc: true };
  const hevcOutput = path.join(dir, `output-${caseId}-hevc.mp4`);
  const hevcResp = await fetch(`http://127.0.0.1:${server.address().port}`, { signal: AbortSignal.timeout(15000) });
  assert.equal(hevcResp.status, 200);
  await writeFile(hevcOutput, Buffer.from(await hevcResp.arrayBuffer()));
  const hevcStreams = await probeOutput(hevcOutput);
  assert.equal(hevcStreams.find(s => s.codec_type === 'video')?.codec_name, 'hevc');
  assert.deepEqual(hevcStreams.filter(s => s.codec_type === 'audio').map(s => s.tags?.language), ['spa']);

  currentOptions = { allowHevc: false };
  const fallbackOutput = path.join(dir, `output-${caseId}-h264.mp4`);
  const fallbackResp = await fetch(`http://127.0.0.1:${server.address().port}`, { signal: AbortSignal.timeout(15000) });
  assert.equal(fallbackResp.status, 200);
  await writeFile(fallbackOutput, Buffer.from(await fallbackResp.arrayBuffer()));
  const fallbackStreams = await probeOutput(fallbackOutput);
  assert.equal(fallbackStreams.find(s => s.codec_type === 'video')?.codec_name, 'h264');
  assert.deepEqual(fallbackStreams.filter(s => s.codec_type === 'audio').map(s => s.tags?.language), ['spa']);

  console.log('Transcodificación y remuxing: español preferido (language/title), H.264/HEVC remux y fallback H.264 verificados.');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
