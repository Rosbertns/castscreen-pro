import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { EventEmitter } from 'events';
import { createInterface } from 'readline';
import { cleanMediaName, requireHttpUrl, requireLibraryPath } from './media-safety.js';
import { inspectVideo, validateClip } from './clip-validation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = path.join(__dirname, '..');
const SCRIPT_PATH = process.env.CASTSCREEN_CLIP_SCRIPT && path.resolve(process.env.CASTSCREEN_CLIP_SCRIPT);
const DOWNLOADS_DIR = path.join(__dirname, '..', 'downloads');
const CLIPS_DIR = path.join(DOWNLOADS_DIR, 'Clips');

if (!fs.existsSync(CLIPS_DIR)) {
  fs.mkdirSync(CLIPS_DIR, { recursive: true });
}

function getPythonPath() {
  if (process.env.CASTSCREEN_PYTHON) return process.env.CASTSCREEN_PYTHON;
  for (const env of ['.venv', 'venv']) {
    const candidate = path.join(ROOT_DIR, env, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'python';
}

export function parseClipTime(value) {
  if (!/^\d+(?::[0-5]?\d){0,2}(?:\.\d+)?$/.test(String(value))) throw new Error('Tiempo inválido');
  const seconds = String(value).split(':').reduce((total, part) => total * 60 + Number(part), 0);
  if (!Number.isFinite(seconds)) throw new Error('Tiempo inválido');
  return seconds;
}

class ClipManager extends EventEmitter {
  constructor() {
    super();
    this.activeTask = null;
  }

  getClipsDir() {
    return CLIPS_DIR;
  }

  getDirectSource(source) {
    if (!/^https?:\/\//i.test(source) || !this.receiverPort) return source;
    return `http://127.0.0.1:${this.receiverPort}/api/proxy?${new URLSearchParams({ url: source })}`;
  }

  async getVideoInfo(url) {
    requireHttpUrl(url);
    if (/\.(mp4|mkv|webm|ts|mov|m3u8)$/i.test(new URL(url).pathname)) {
      const info = await inspectVideo(this.getDirectSource(url));
      return { ...info, title: 'Video directo', duration_str: `${Math.floor(info.duration / 60)}:${String(Math.floor(info.duration % 60)).padStart(2, '0')}`, extractor: 'Video directo', thumbnail: '' };
    }
    if (!SCRIPT_PATH || !fs.existsSync(SCRIPT_PATH)) throw new Error('Usa un archivo de la biblioteca o un enlace directo de video.');
    return new Promise((resolve, reject) => {
      const pythonBin = getPythonPath();
      const proc = spawn(pythonBin, [SCRIPT_PATH, url, '--info'], {
        cwd: ROOT_DIR,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
      });

      let infoData = null;
      let stderr = '';

      createInterface({ input: proc.stdout }).on('line', (line) => {
          if (line.includes('CLIP_EVENT:')) {
            try {
              const rawJson = line.substring(line.indexOf('CLIP_EVENT:') + 11).trim();
              const event = JSON.parse(rawJson);
              if (event.type === 'info') {
                infoData = event;
              }
            } catch (e) {
              console.warn('[ClipManager] Error parsing event:', e);
            }
          }
      });

      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      proc.on('close', (code) => {
        if (code === 0 && infoData) {
          resolve(infoData);
        } else {
          reject(new Error(stderr || 'No se pudo obtener información del video'));
        }
      });

      proc.on('error', (err) => {
        reject(err);
      });
    });
  }

  startExtraction({ url, filePath, start, end, filename }) {
    if (this.activeTask) {
      throw new Error('Ya hay una extracción de clip en curso. Espera a que finalice.');
    }

    const startSeconds = parseClipTime(start);
    const endSeconds = parseClipTime(end);
    if (endSeconds <= startSeconds) throw new Error('El final debe ser mayor que el inicio');
    const source = filePath ? requireLibraryPath(filePath) : requireHttpUrl(url).href;
    const direct = !!filePath || /\.(mp4|mkv|webm|ts|mov|m3u8)$/i.test(new URL(url).pathname);
    if (!direct && (!SCRIPT_PATH || !fs.existsSync(SCRIPT_PATH))) throw new Error('Usa un archivo de la biblioteca o un enlace directo de video.');
    const safeName = cleanMediaName((filename || `Clip_${Date.now()}`).replace(/\.mp4$/i, ''));
    let outFilename = `${safeName}.mp4`;
    let suffix = 1;
    while (fs.existsSync(path.join(CLIPS_DIR, outFilename))) outFilename = `${safeName}_${suffix++}.mp4`;
    const outputPath = path.join(CLIPS_DIR, outFilename);
    const stagingPath = `${outputPath}.partial.mp4`;

    const task = {
      id: 'clip_' + Date.now(),
      url,
      start,
      end,
      outFilename,
      outputPath,
      webUrl: `/downloads/Clips/${encodeURIComponent(outFilename)}`,
      status: 'running',
      percent: 0,
      message: 'Iniciando proceso...',
      startedAt: new Date().toISOString(),
      logs: []
    };

    this.activeTask = task;
    this.lastTask = task;
    this.emitStatus('started', task);

    const launch = async () => {
    const input = direct ? this.getDirectSource(source) : source;
    if (direct) {
      task.message = 'Comprobando duración y marcas de recorte...';
      this.emitStatus('progress', task);
      const info = await inspectVideo(input);
      if (startSeconds >= info.duration || endSeconds > info.duration + 0.1) throw new Error(`El intervalo excede la duración del video (${Math.floor(info.duration)} segundos)`);
    }
    const pythonBin = getPythonPath();
    const proc = spawn(direct ? 'ffmpeg' : pythonBin, direct ? [
      '-hide_banner', '-loglevel', 'error', '-xerror', '-n', '-ss', String(startSeconds), '-i', input,
      '-t', String(endSeconds - startSeconds), '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '4', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-movflags', '+faststart', stagingPath
    ] : [SCRIPT_PATH, url, String(start), String(end), stagingPath, '--json'], {
      cwd: ROOT_DIR,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });

    task.process = proc;

    createInterface({ input: proc.stdout }).on('line', (line) => {
        if (task.logs.length > 100) task.logs.splice(0, task.logs.length - 100);
        const trimmed = line.trim();
        if (!trimmed) return;
        if (trimmed.includes('CLIP_EVENT:')) {
          try {
            const rawJson = trimmed.substring(trimmed.indexOf('CLIP_EVENT:') + 11);
            const event = JSON.parse(rawJson);

            if (event.type === 'progress') {
              task.percent = event.percent || task.percent;
              task.message = event.message || task.message;
              task.logs.push(`[${new Date().toLocaleTimeString()}] ${task.message}`);
              this.emitStatus('progress', task);
            } else if (event.type === 'done') {
              task.doneReceived = true;
              task.message = event.message || 'Completado';
              task.sizeMb = event.size_mb;
              task.duration = event.duration;
              task.logs.push(`[${new Date().toLocaleTimeString()}] ✅ ${task.message} (${task.sizeMb} MB)`);
            } else if (event.type === 'error') {
              task.status = 'error';
              task.error = event.message;
              task.logs.push(`[${new Date().toLocaleTimeString()}] ❌ Error: ${event.message}`);
              this.emitStatus('error', task);
            }
          } catch (e) {
            task.logs.push(trimmed);
          }
        } else {
          task.logs.push(trimmed);
        }
    });

    proc.stderr.on('data', (chunk) => {
      const errText = chunk.toString().trim();
      if (errText) {
        task.logs.push(`[stderr] ${errText}`);
        if (task.logs.length > 100) task.logs.splice(0, task.logs.length - 100);
      }
    });

    proc.on('close', async (code) => {
      try {
      if (code === 0 && task.status === 'running' && (direct || task.doneReceived) && fs.existsSync(stagingPath) && fs.statSync(stagingPath).size > 0) {
        task.message = 'Validando video y duración del recorte...';
        this.emitStatus('progress', task);
        const info = await validateClip(stagingPath, endSeconds - startSeconds);
        fs.renameSync(stagingPath, outputPath);
        task.status = 'completed';
        task.percent = 100;
        task.message = 'Clip listo para descargar';
        task.duration = info.duration;
        task.width = info.width;
        task.height = info.height;
        task.sizeMb = (fs.statSync(outputPath).size / 1048576).toFixed(2);
        this.emitStatus('completed', task);
      } else if (task.status === 'running') {
        task.status = 'error';
        task.error = `El proceso terminó con código ${code}`;
        this.emitStatus('error', task);
      }
      } catch (err) {
        task.status = 'error';
        task.error = err.message.replace(/https?:\/\/\S+/g, '[origen]');
        task.message = 'El recorte no contiene el video solicitado';
        this.emitStatus('error', task);
      }
      if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
      if (this.activeTask === task) this.activeTask = null;
    });

    proc.on('error', (err) => {
      task.status = 'error';
      task.error = err.message;
      this.emitStatus('error', task);
      if (this.activeTask === task) this.activeTask = null;
    });
    };
    launch().catch(err => {
      task.status = 'error';
      task.error = err.message.replace(/https?:\/\/\S+/g, '[origen]');
      task.message = 'No se pudo crear el recorte';
      this.emitStatus('error', task);
      if (this.activeTask === task) this.activeTask = null;
    });

    return task;
  }

  emitStatus(type, task) {
    const data = {
      type: 'clip_status',
      action: type,
      task: this.serializeTask(task)
    };
    this.emit('update', data);
  }

  serializeTask(task) {
    return {
        id: task.id,
        url: task.url,
        start: task.start,
        end: task.end,
        outFilename: task.outFilename,
        webUrl: task.webUrl,
        outputPath: task.outputPath,
        status: task.status,
        percent: task.percent,
        message: task.message,
        sizeMb: task.sizeMb,
        duration: task.duration,
        width: task.width,
        height: task.height,
        error: task.error,
        logs: task.logs.slice(-30)
    };
  }

  async getClipsHistory() {
    if (!fs.existsSync(CLIPS_DIR)) return [];
    try {
      const files = fs.readdirSync(CLIPS_DIR);
      this.historyValidation ||= new Map();
      const items = [];
      for (const f of files.filter(f => /\.(mp4|mkv|webm)$/i.test(f) && !f.endsWith('.partial.mp4'))) {
          const filePath = path.join(CLIPS_DIR, f);
          const stat = fs.statSync(filePath);
          const key = `${filePath}:${stat.size}:${stat.mtimeMs}`;
          let validation = this.historyValidation.get(key);
          if (!validation) {
            try { validation = { valid: true, ...await inspectVideo(filePath) }; }
            catch { validation = { valid: false, error: 'Archivo vacío o dañado: vuelve a extraer el clip' }; }
            this.historyValidation.set(key, validation);
          }
          items.push({
            ...validation,
            filename: f,
            filePath,
            webUrl: `/downloads/Clips/${encodeURIComponent(f)}`,
            sizeMb: (stat.size / (1024 * 1024)).toFixed(2),
            createdAt: stat.birthtime || stat.mtime
          });
      }
      return items.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    } catch (err) {
      console.error('[ClipManager] Error reading history:', err);
      return [];
    }
  }
}

export const clipManager = new ClipManager();
