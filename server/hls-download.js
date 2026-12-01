import axios from 'axios';
import { spawn } from 'child_process';
import { createInterface } from 'readline';
import fs from 'fs';

// Remuxar conserva la resolución original y maneja claves, init segments y audio separado.
export async function downloadHls(manager, item, referer) {
  const controller = item.abortController;
  const isCurrent = () => item.abortController === controller;
  let proc;
  try {
    item.status = 'downloading';
    manager.emit('status-change', item);
    const headers = { 'User-Agent': 'Mozilla/5.0', ...(referer ? { Referer: referer } : {}) };
    const manifest = await axios.get(item.url, { headers, responseType: 'text', signal: controller.signal, timeout: 20000 });
    const base = manifest.request?.res?.responseUrl || item.url;
    const lines = manifest.data.split(/\r?\n/);
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
      const next = lines[i + 1]?.trim();
      if (!next || next.startsWith('#')) continue;
      const resolution = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]);
      variants.push({ url: new URL(next, base).href, height: Number(resolution?.[2] || 0), bandwidth: Number(/(?:^|,)BANDWIDTH=(\d+)/.exec(lines[i].split(':').slice(1).join(':'))?.[1] || 0), audio: /AUDIO="([^"]+)"/.exec(lines[i])?.[1] });
    }
    variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
    const selected = variants[0];
    const input = selected?.url || base;
    const audioLine = selected?.audio && lines.find(line => line.startsWith('#EXT-X-MEDIA:') && line.includes('TYPE=AUDIO') && line.includes(`GROUP-ID="${selected.audio}"`) && line.includes('URI="'));
    const audio = audioLine && new URL(/URI="([^"]+)"/.exec(audioLine)[1], base).href;
    const playlist = selected ? await axios.get(input, { headers, responseType: 'text', signal: controller.signal, timeout: 20000 }) : manifest;
    const duration = [...playlist.data.matchAll(/#EXTINF:([\d.]+)/g)].reduce((total, match) => total + Number(match[1]), 0);
    const finite = playlist.data.includes('#EXT-X-ENDLIST');
    item.resolution = selected?.height ? `Original: ${selected.height}p` : 'Original HLS';
    const inputArgs = url => ['-rw_timeout', '30000000', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_on_network_error', '1', '-reconnect_on_http_error', '5xx', '-reconnect_delay_max', '5', '-headers', Object.entries(headers).map(([key, value]) => `${key}: ${value}\r\n`).join(''), '-i', url];
    if (controller.signal.aborted) return;
    const args = ['-hide_banner', '-loglevel', 'error', '-xerror', '-y', ...inputArgs(input), ...(audio ? inputArgs(audio) : []), '-map', '0:v:0', '-map', audio ? '1:a:0' : '0:a:0?', '-c', 'copy', '-movflags', '+faststart', '-progress', 'pipe:1', item.filePath];
    proc = spawn('ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    item.process = proc;
    let stderr = '';
    let outputSeconds = 0;
    proc.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
    createInterface({ input: proc.stdout }).on('line', line => {
      if (line.startsWith('out_time_us=')) outputSeconds = Number(line.split('=')[1]) / 1e6;
      if (line.startsWith('total_size=')) item.downloadedBytes = Number(line.split('=')[1]) || 0;
      if (line.startsWith('progress=') && isCurrent() && !controller.signal.aborted) {
        item.progress = finite && duration > 0 ? Math.min(99, Math.round(outputSeconds / duration * 100)) : 0;
        item.speed = finite ? 'Guardando calidad original...' : 'Grabando transmisión en vivo...';
        manager.emit('progress', item);
      }
    });
    const abort = () => proc.kill();
    controller.signal.addEventListener('abort', abort, { once: true });
    try {
      await new Promise((resolve, reject) => {
        proc.once('error', reject);
        proc.once('close', code => code === 0 ? resolve() : reject(new Error(stderr || `FFmpeg terminó con código ${code}`)));
      });
    } finally { controller.signal.removeEventListener('abort', abort); }
    if (!isCurrent() || controller.signal.aborted) return;
    if (!fs.existsSync(item.filePath) || fs.statSync(item.filePath).size === 0 || (finite && duration > 0 && outputSeconds < duration - 2)) throw new Error('La descarga HLS está incompleta');
    item.status = 'completed';
    item.progress = 100;
    item.totalBytes = item.downloadedBytes = fs.statSync(item.filePath).size;
    item.speed = 'Completado';
  } catch (err) {
    if (!isCurrent()) return;
    item.status = controller.signal.aborted ? 'cancelled' : 'error';
    item.error = controller.signal.aborted ? null : err.message;
  } finally {
    if (isCurrent()) { item.process = null; manager.emit('status-change', item); }
  }
}
