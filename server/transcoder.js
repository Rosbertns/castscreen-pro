import { spawn, execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';

const execFileAsync = promisify(execFile);
const PROBE_CACHE_TTL_MS = 15 * 60 * 1000;
const PROBE_CACHE_MAX_ENTRIES = 100;
const QUALITY_HEIGHTS = new Set(['360p', '480p', '720p', '1080p', '1440p', '2160p']);
const probeCache = new Map();
const pendingProbes = new Map();

function isHttpSource(inputSource) {
  return typeof inputSource === 'string' && /^https?:\/\//i.test(inputSource);
}

function getCachedProbe(key) {
  const entry = probeCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    probeCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedProbe(key, value) {
  if (probeCache.size >= PROBE_CACHE_MAX_ENTRIES) {
    const oldestKey = probeCache.keys().next().value;
    if (oldestKey !== undefined) probeCache.delete(oldestKey);
  }
  probeCache.set(key, { value, expiresAt: Date.now() + PROBE_CACHE_TTL_MS });
}

async function runProbe(inputSource) {
  const args = [
    '-v', 'error',
    ...(isHttpSource(inputSource) ? ['-rw_timeout', '15000000'] : []),
    '-show_entries', 'format=duration,format_name:stream=index,id,codec_type,codec_name,width,height,channels,pix_fmt:stream_tags=language,title',
    '-of', 'json',
    inputSource
  ];

  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { stdout } = await execFileAsync('ffprobe', args, { timeout: 20000, windowsHide: true });
      const parsed = JSON.parse(stdout || '{}');
      const duration = parseFloat(parsed.format?.duration);
      const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
      return {
        duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
        formatName: typeof parsed.format?.format_name === 'string' ? parsed.format.format_name : '',
        streams
      };
    } catch (err) {
      lastError = err;
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  console.warn('[Transcoder] No se pudo sondear el medio:', lastError?.message || lastError);
  return null;
}

async function probeMedia(inputSource) {
  if (typeof inputSource !== 'string' || !inputSource) return null;
  const cached = getCachedProbe(inputSource);
  if (cached) return cached;

  const existing = pendingProbes.get(inputSource);
  if (existing) return existing;

  const promise = runProbe(inputSource)
    .then((result) => {
      if (result) {
        const audioStreams = result.streams.filter((stream) => stream.codec_type === 'audio');
        const hasMissingTags = audioStreams.length > 1 && audioStreams.every(
          (stream) => !stream.tags?.language?.trim() && !stream.tags?.title?.trim()
        );
        if (!hasMissingTags) setCachedProbe(inputSource, result);
      }
      return result;
    })
    .finally(() => {
      pendingProbes.delete(inputSource);
    });

  pendingProbes.set(inputSource, promise);
  return promise;
}

function pickAudioStream(audioStreams) {
  if (!Array.isArray(audioStreams) || audioStreams.length === 0) return null;
  const byLanguage = audioStreams.find((stream) =>
    /^(?:es|spa)(?:[-_]|$)/i.test(stream.tags?.language?.trim() ?? '')
  );
  if (byLanguage) return byLanguage;

  const byTitle = audioStreams.find((stream) =>
    /espa[nñ]ol|spanish|latino|castellano/i.test(stream.tags?.title?.trim() ?? '')
  );
  return byTitle || audioStreams[0];
}

/**
 * Obtiene la duración total exacta de cualquier archivo de video usando ffprobe
 */
export async function getMediaDuration(inputSource) {
  const probe = await probeMedia(inputSource);
  return probe && probe.duration > 0 ? probe.duration : 0;
}

/**
 * Motor de Transcodificación y Remuxing en tiempo real con FFmpeg
 * Soporta adelantar / retroceder instantáneamente (Seek con -ss antes de -i)
 */
export async function streamVideoToBrowser(inputSource, res, startTime = 0, quality = 'auto', options = {}) {
  const isHttp = isHttpSource(inputSource);
  const isFile = typeof inputSource === 'string' && fs.existsSync(inputSource);

  if (!isHttp && !isFile) {
    if (!res.headersSent) {
      res.status(404).json({ error: 'Fuente de video no válida' });
    }
    return;
  }

  const probe = await probeMedia(inputSource);
  if (res.destroyed) return;

  const streams = probe?.streams || [];
  const videoStream = streams.find((stream) => stream.codec_type === 'video') || null;
  const audioStreams = streams.filter((stream) => stream.codec_type === 'audio');
  const selectedAudio = pickAudioStream(audioStreams);
  const audioMap = selectedAudio
    ? (probe?.formatName?.includes('mpegts') && /^0x[0-9a-f]+$/i.test(selectedAudio.id || '') ? `0:i:${selectedAudio.id}` : `0:${selectedAudio.index}`)
    : '0:a:0?';

  const allowHevc = Boolean(options?.allowHevc);
  const targetHeight = QUALITY_HEIGHTS.has(quality) ? parseInt(quality, 10) : 0;
  const sourceHeight = Number(videoStream?.height) || 0;
  const needsScale = Boolean(targetHeight && (!sourceHeight || sourceHeight > targetHeight));

  const canCopyVideo = Boolean(videoStream) && !needsScale && (
    (videoStream.codec_name === 'h264' && (!videoStream.pix_fmt || videoStream.pix_fmt === 'yuv420p')) ||
    (allowHevc && videoStream.codec_name === 'hevc' && (!videoStream.pix_fmt || videoStream.pix_fmt === 'yuv420p' || videoStream.pix_fmt === 'yuv420p10le'))
  );
  const canCopyAudio = Boolean(selectedAudio) && selectedAudio.codec_name === 'aac' && (!selectedAudio.channels || selectedAudio.channels <= 2);

  console.log(`[Transcoder] video=${videoStream?.codec_name || 'unknown'}(${canCopyVideo ? 'copy' : 'h264'}) audio=${audioMap}(${selectedAudio?.tags?.language || 'und'},${canCopyAudio ? 'copy' : 'aac'}) pistas=[${audioStreams.map(s => `${s.index}:${s.id || ''}=${s.tags?.language || s.tags?.title || 'und'}`).join(',')}]`);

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
    ...(canCopyVideo
      ? [
          '-c:v', 'copy',
          ...(videoStream.codec_name === 'hevc' ? ['-tag:v', 'hvc1'] : []),
          '-avoid_negative_ts', 'make_zero'
        ]
      : [
          ...(needsScale ? ['-vf', `scale=-2:min(ih\\,${targetHeight}):force_divisible_by=2`] : []),
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-tune', 'zerolatency',
          '-crf', process.env.CASTSCREEN_TABLET === '1' ? '26' : '22',
          '-pix_fmt', 'yuv420p',
          '-threads', '0',
          '-g', '48'
        ]),
    ...(canCopyAudio
      ? [
          '-c:a', 'copy',
          ...(probe?.formatName?.includes('mpegts') ? ['-bsf:a', 'aac_adtstoasc'] : [])
        ]
      : [
          '-c:a', 'aac',
          '-b:a', '128k',
          '-ac', '2'
        ]),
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
