import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { clipManager } from '../server/clip-manager.js';
import { downloadsRoot } from '../server/media-safety.js';
const exec = promisify(execFile);
const dir = fs.mkdtempSync(path.join(downloadsRoot, 'audit-clip-validation-'));
let task;
try {
  const source = path.join(dir, 'short.mp4');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=128x72:rate=24', '-t', '2', '-c:v', 'libx264', source], { windowsHide: true });
  const result = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('La extracción no terminó')), 15000);
    clipManager.on('update', data => {
      if (['completed', 'error'].includes(data.task.status)) { clearTimeout(timer); resolve(data.task); }
    });
  });
  task = clipManager.startExtraction({ filePath: source, start: '00:10', end: '00:12', filename: `audit-invalid-${Date.now()}` });
  const finished = await result;
  assert.equal(finished.status, 'error', 'Un recorte fuera del video no puede anunciarse como disponible');
  assert.ok(finished.error.includes('duración') || finished.error.includes('video'));
  console.log('Clips: se rechaza un intervalo fuera de la fuente sin anunciar éxito');
} finally {
  if (task && fs.existsSync(task.outputPath)) fs.unlinkSync(task.outputPath);
  for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
  fs.rmdirSync(dir);
}
