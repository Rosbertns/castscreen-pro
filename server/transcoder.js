import { spawn, execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';

const execFileAsync = promisify(execFile);

/**
 * Obtiene la duración total exacta de cualquier archivo de video usando ffprobe
 */
export async function getMediaDuration(inputSource) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      inputSource
    ], { timeout: 20000, windowsHide: true });
    const duration = parseFloat(stdout.trim());
    return !isNaN(duration) && duration > 0 ? duration : 0;
  } catch (e) {
    return 0;
  }
}

async function getAudioMap(inputSource, signal) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'a',
      '-show_entries', 'stream=index:stream_tags=language', '-of', 'json', inputSource
    ], { timeout: 8000, windowsHide: true, signal });
    const preferred = JSON.parse(stdout).streams.find(stream =>
      /^(?:es|spa)(?:[-_]|$)/i.test(stream.tags?.language?.trim() ?? '')
    );
    if (preferred) return `0:${preferred.index}`;
  } catch {
    // Si no se puede identificar el idioma, conserva el audio original.
  }
  return '0:a:0?';
}

/**
 * Motor de Transcodificación y Remuxing en tiempo real con FFmpeg
 * Soporta adelantar / retroceder instantáneamente (Seek con -ss antes de -i)
 */
export async function streamVideoToBrowser(inputSource, res, startTime = 0, quality = 'auto') {
  const isHttp = typeof inputSource === 'string' && inputSource.startsWith('http');
  const isFile = typeof inputSource === 'string' && fs.existsSync(inputSource);

  if (!isHttp && !isFile) {
    if (!res.headersSent) {
      res.status(404).json({ error: 'Fuente de video no válida' });
    }
    return;
  }

  const probe = new AbortController();
  const abortProbe = () => probe.abort();
  res.once('close', abortProbe);
  const audioMap = await getAudioMap(inputSource, probe.signal);
  res.removeListener('close', abortProbe);
  if (res.destroyed || probe.signal.aborted) return;

  // Encabezados HTTP para streaming de video continuo al navegador
  const responseHeaders = {
    'Content-Type': 'video/mp4',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache, no-store',
    'Connection': 'keep-alive'
  };

  const parsedStartTime = Math.max(0, parseFloat(startTime) || 0);

  // Ubicar -ss antes de -i para búsqueda rápida por fotograma clave (Fast Seeking)
  const args = [
    '-hide_banner',
    '-loglevel', 'error',
    ...(parsedStartTime > 0 ? ['-ss', parsedStartTime.toString()] : []),
    ...(isHttp ? ['-rw_timeout', '30000000', '-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5'] : []),
    '-i', inputSource,
    '-map', '0:v:0', '-map', audioMap,
    ...(['360p', '480p', '720p', '1080p', '1440p', '2160p'].includes(quality) ? ['-vf', `scale=-2:min(ih\\,${parseInt(quality, 10)}):force_divisible_by=2`] : []),
    // Codificar a H.264 ultrafast con cero latencia para reproducción instantánea
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-tune', 'zerolatency',
    '-crf', '22',
    '-pix_fmt', 'yuv420p',
    '-threads', '4', '-g', '48',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ac', '2',
    '-f', 'mp4',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    'pipe:1'
  ];

  const ffmpegProcess = spawn('ffmpeg', args, {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  let stderr = '';
  ffmpegProcess.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  ffmpegProcess.stdout.once('data', () => {
    if (!res.headersSent) res.writeHead(200, responseHeaders);
  });
  ffmpegProcess.stdout.pipe(res, { end: false });

  ffmpegProcess.on('error', (err) => {
    console.error('[Transcoder Error]:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Error en el motor de video' });
    } else res.destroy();
  });
  ffmpegProcess.on('close', code => {
    if (res.destroyed || res.writableEnded) return;
    if (code !== 0 && !res.headersSent) res.status(502).json({ error: 'No se pudo procesar el video', details: stderr });
    else if (code !== 0) res.destroy();
    else res.end();
  });

  res.on('close', () => {
    try {
      ffmpegProcess.kill('SIGKILL');
    } catch (e) {}
  });
}
