import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export async function inspectVideo(source) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,nb_frames:format=duration', '-of', 'json', source], { windowsHide: true, timeout: 30000 });
  const data = JSON.parse(stdout);
  const video = data.streams?.find(stream => stream.codec_type === 'video');
  const duration = Number(data.format?.duration);
  if (!video || !Number.isFinite(duration) || duration <= 0 || video.nb_frames === '0') {
    throw new Error('El archivo no contiene video reproducible con duración válida');
  }
  return { duration, width: video.width, height: video.height };
}

export async function validateClip(source, expectedDuration) {
  const info = await inspectVideo(source);
  if (Math.abs(info.duration - expectedDuration) > Math.max(0.5, expectedDuration * 0.01)) {
    throw new Error('El recorte está incompleto: su duración no coincide con el intervalo solicitado');
  }
  // Decodificar el primer fotograma comprueba que no sea solo un contenedor/índice.
  await exec('ffmpeg', ['-v', 'error', '-xerror', '-i', source, '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'], { windowsHide: true, timeout: 30000 });
  return info;
}
