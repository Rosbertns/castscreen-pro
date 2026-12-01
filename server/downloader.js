import fs from 'fs';
import path from 'path';
import axios from 'axios';
import http from 'http';
import https from 'https';
import { EventEmitter } from 'events';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { downloadHls } from './hls-download.js';
import { requireLibraryPath, cleanMediaName, requireHttpUrl } from './media-safety.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DOWNLOADS_DIR = path.join(__dirname, '..', 'downloads');

if (!fs.existsSync(DOWNLOADS_DIR)) {
  fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
}

// Agente HTTP con Keep-Alive para máxima estabilidad y evitar 'socket hang up'
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 50, keepAliveMsecs: 60000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 50, keepAliveMsecs: 60000 });

/**
 * Parser inteligente para nombres de series, temporadas y capítulos.
 * Formatea al estándar: T{Temporada}_{Capitulo}_{NombreCapitulo}_{Serie}
 * y asigna su subcarpeta correspondiente.
 * Ahora soporta opciones manuales y distingue si el capítulo fue detectado con certeza o no.
 */
export function parseMediaOrganization(rawTitle = '', url = '', referer = '', activeContext = null, manualOptions = null) {
  const clean = (str) => str ? cleanMediaName(str) : '';

  // Si se proporcionaron opciones manuales explícitas (desde el modal de descarga o renombrado)
  if (manualOptions) {
    if (manualOptions.isCustom) {
      const folder = clean(manualOptions.customFolder || manualOptions.folderName || 'Peliculas') || 'Peliculas';
      let customFile = clean(manualOptions.customFilename || manualOptions.filename || '');
      customFile = customFile.replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '');
      if (!customFile) customFile = `Video_${Date.now()}`;

      const folderPath = path.join(DOWNLOADS_DIR, folder);
      if (!fs.existsSync(folderPath)) fs.mkdirSync(folderPath, { recursive: true });

      return {
        isSeries: false,
        isCustom: true,
        chapterDetected: true,
        seriesDetected: true,
        isGuessed: false,
        requiresManualNaming: false,
        season: null,
        episode: null,
        seriesName: folder,
        folderName: folder,
        episodeName: '',
        formattedFilename: customFile,
        folderPath
      };
    }

    if (manualOptions.episode !== undefined && manualOptions.episode !== null && manualOptions.episode !== '') {
      const season = parseInt(manualOptions.season || '1', 10) || 1;
      const episode = parseInt(manualOptions.episode, 10);
      const seriesName = clean(manualOptions.seriesName || (activeContext && activeContext.seriesName) || 'Series') || 'Series';
      const episodeTitle = clean(manualOptions.episodeTitle || '');
      const epPadded = isNaN(episode) ? '01' : String(episode).padStart(2, '0');
      const formattedFilename = `T${season}_${epPadded}${episodeTitle ? '_' + episodeTitle : ''}_${seriesName}`;
      const folderPath = path.join(DOWNLOADS_DIR, seriesName);
      if (!fs.existsSync(folderPath)) fs.mkdirSync(folderPath, { recursive: true });

      return {
        isSeries: true,
        isCustom: false,
        chapterDetected: true,
        seriesDetected: true,
        isGuessed: false,
        requiresManualNaming: false,
        season,
        episode,
        seriesName,
        folderName: seriesName,
        episodeName: episodeTitle,
        formattedFilename,
        folderPath
      };
    }
  }

  let textToAnalyze = '';

  // 1. Filtrar títulos genéricos comunes de DLNA o reproductores web
  const isGenericTitle = !rawTitle ||
    /^(video recibido de tablet|dlna video|direct stream|stream|video|media|default|untitled|reproduciendo en vivo|video manual|video en reproduccion|web video caster|tubio|bubbleupnp)$/i.test(rawTitle.trim()) ||
    /^https?:\/\//i.test(rawTitle.trim());

  if (!isGenericTitle) {
    textToAnalyze = rawTitle;
  }

  // 2. Si el título es genérico, intentar extraer pistas de la URL o el Referer
  if (!textToAnalyze && (url || referer)) {
    try {
      const parsedUrl = new URL(url || referer, 'http://localhost');
      const queryCandidates = ['title', 'name', 'series', 'show', 'cap', 'capitulo', 'ep', 'episode', 'file', 'video'];
      for (const param of queryCandidates) {
        const val = parsedUrl.searchParams.get(param);
        if (val && val.length > 2) {
          textToAnalyze = decodeURIComponent(val);
          break;
        }
      }

      if (!textToAnalyze) {
        const pathSegments = parsedUrl.pathname.split('/').filter(Boolean);
        if (pathSegments.length > 0) {
          for (let i = pathSegments.length - 1; i >= 0; i--) {
            let seg = decodeURIComponent(pathSegments[i]);
            seg = seg.replace(/\.(mp4|mkv|webm|ts|mov|avi|m3u8)$/i, '');
            if (seg && !/^(master|index|playlist|video|chunk|stream|hls|live|segment\d*)$/i.test(seg)) {
              textToAnalyze = seg;
              break;
            }
          }
        }
      }
    } catch (e) {}
  }

  if (!textToAnalyze) {
    textToAnalyze = rawTitle || '';
  }

  let title = textToAnalyze.replace(/[._-]/g, ' ').replace(/\s+/g, ' ').trim();

  let season = null;
  let episode = null;
  let seriesName = (activeContext && activeContext.seriesName) ? activeContext.seriesName.trim() : '';
  let episodeName = '';
  let chapterDetected = false;
  let isGuessed = false;

  // Patrón 1: S01E02 / S1E2 / T01E02 / T1E2 / Temp 1 Cap 2 / 1x02
  const sMatch = title.match(/(?:temporada|temp|season|t|s)\s*0*(\d+)\s*(?:episodio|capitulo|cap|ep|e|x|_|-)\s*0*(\d+)/i)
              || title.match(/(\d+)\s*[xX]\s*0*(\d+)/);

  // Patrón 2: Solo capítulo explícito (ej. "Capitulo 5", "Cap 12", "Episodio 3", "E04", "Ep 07")
  // NOTA: No usamos regex numérico genérico para evitar falsos positivos con resoluciones como 720p, 1080p o años 2024
  const epOnlyMatch = title.match(/(?:capitulo|cap|episodio|ep|chapter)\s*0*(\d+)/i)
                   || title.match(/(?:^|[\s_.-])E0*(\d{1,4})(?:[\s_.-]|$)/i)
                   || title.match(/(?:^|[\s_.-])Cap\.?\s*0*(\d+)/i);

  if (sMatch) {
    season = parseInt(sMatch[1], 10);
    episode = parseInt(sMatch[2], 10);
    chapterDetected = true;
    const parts = title.split(sMatch[0]);
    if (!seriesName) {
      if (parts[0] && parts[0].trim().length > 1) {
        seriesName = parts[0].trim();
      } else if (parts[1] && parts[1].trim().length > 1) {
        seriesName = parts[1].trim();
      }
    }
    if (parts[1] && parts[1].trim().length > 1) {
      episodeName = parts[1].trim();
    }
  } else if (epOnlyMatch) {
    season = (activeContext && activeContext.season) ? activeContext.season : 1;
    episode = parseInt(epOnlyMatch[1], 10);
    chapterDetected = true;
    const parts = title.split(epOnlyMatch[0]);
    if (!seriesName) {
      if (parts[0] && parts[0].trim().length > 1) {
        seriesName = parts[0].trim();
      } else if (parts[1] && parts[1].trim().length > 1) {
        seriesName = parts[1].trim();
      }
    }
    if (parts[1] && parts[1].trim().length > 1) {
      episodeName = parts[1].trim();
    }
  }

  // 3. Si se configuró una Serie Activa en la UI, asignarla con prioridad
  let seriesDetected = false;
  if (activeContext && activeContext.seriesName) {
    seriesName = activeContext.seriesName.trim();
    seriesDetected = true;
    if (season === null) season = activeContext.season || 1;
  } else if (seriesName && !/^(series|peliculas|video|stream)$/i.test(seriesName.trim())) {
    seriesDetected = true;
  }

  // 4. Si no se detectó serie pero sí capítulo
  if (!seriesName) {
    if (episode !== null) {
      seriesName = 'Series';
    } else {
      seriesName = 'Peliculas';
    }
  }

  // 5. Si no se detectó capítulo pero la serie está activa, calcular número secuencial sugerido (marcando isGuessed)
  if (season !== null && episode === null && seriesName && seriesName !== 'Peliculas') {
    const cleanSeriesTemp = clean(seriesName);
    const seriesDir = path.join(DOWNLOADS_DIR, cleanSeriesTemp);
    let nextEp = 1;
    if (fs.existsSync(seriesDir)) {
      const files = fs.readdirSync(seriesDir);
      nextEp = files.filter(f => /\.(mp4|mkv|webm|ts|mov|avi)$/i.test(f)).length + 1;
    }
    episode = nextEp;
    isGuessed = true;
  }

  const cleanSeries = clean(seriesName) || 'Peliculas';
  const cleanEpName = clean(episodeName);

  let formattedFilename = '';
  if (season !== null && episode !== null && !isNaN(episode)) {
    const epPadded = String(episode).padStart(2, '0');
    formattedFilename = `T${season}_${epPadded}${cleanEpName ? '_' + cleanEpName : ''}_${cleanSeries}`;
  } else {
    const isGenericEnd = !title || /^(video|stream|dlna_video|video_recibido|peliculas)$/i.test(clean(title));
    if (isGenericEnd) {
      formattedFilename = `Video_Captura_${Date.now()}`;
    } else {
      formattedFilename = cleanSeries === 'Peliculas' ? clean(title) : `${cleanSeries}_${clean(title)}`;
    }
  }

  const folderPath = path.join(DOWNLOADS_DIR, cleanSeries);
  if (!fs.existsSync(folderPath)) {
    fs.mkdirSync(folderPath, { recursive: true });
  }

  return {
    isSeries: season !== null && episode !== null && !isNaN(episode),
    chapterDetected: chapterDetected && !isGuessed,
    seriesDetected,
    isGuessed,
    requiresManualNaming: (!chapterDetected && !seriesDetected) || isGuessed,
    season,
    episode,
    seriesName: cleanSeries,
    folderName: cleanSeries,
    episodeName: cleanEpName,
    formattedFilename,
    folderPath
  };
}

export class VideoDownloader extends EventEmitter {
  constructor() {
    super();
    this.downloads = new Map();
    this.activeSeriesContext = { seriesName: '', season: 1 };
  }

  setActiveSeriesContext(ctx) {
    if (!ctx) return;
    this.activeSeriesContext = {
      seriesName: ctx.seriesName ? ctx.seriesName.trim() : '',
      season: parseInt(ctx.season || '1', 10) || 1
    };
  }

  getActiveSeriesContext() {
    return this.activeSeriesContext || { seriesName: '', season: 1 };
  }

  getDownloadsDir() {
    return DOWNLOADS_DIR;
  }

  getAllDownloads() {
    return Array.from(this.downloads.values()).map((d) => ({
      id: d.id,
      title: d.title,
      filename: d.filename,
      filePath: d.filePath,
      seriesName: d.seriesName,
      status: d.status,
      progress: d.progress,
      downloadedBytes: d.downloadedBytes,
      totalBytes: d.totalBytes,
      speed: d.speed,
      resolution: d.resolution || 'Máxima (Original)',
      error: d.error,
      createdAt: d.createdAt,
      type: d.type
    }));
  }

  getDownload(id) {
    return this.downloads.get(id);
  }

  analyzeMedia(title = '', url = '', referer = '') {
    return parseMediaOrganization(title, url, referer, this.activeSeriesContext);
  }

  getExistingFolders() {
    if (!fs.existsSync(DOWNLOADS_DIR)) return [];
    return fs.readdirSync(DOWNLOADS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }

  async startDownload({
    url,
    title,
    referer = '',
    seriesName = '',
    season = null,
    episode = null,
    episodeTitle = '',
    customFilename = '',
    customFolder = '',
    isCustom = false
  }) {
    requireHttpUrl(url);
    // De-duplicación: Si ya existe una descarga activa para esta misma URL, reutilizarla
    for (const existing of this.downloads.values()) {
      if (existing.url === url && (existing.status === 'downloading' || existing.status === 'starting' || existing.status === 'reconnecting')) {
        return existing;
      }
    }

    const id = `dl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const isHls = url.includes('.m3u8') || url.includes('m3u8');

    const manualOptions = (isCustom || (episode !== null && episode !== undefined && episode !== '') || seriesName || customFilename || customFolder)
      ? { seriesName, season, episode, episodeTitle, customFilename, customFolder, isCustom }
      : null;

    const org = parseMediaOrganization(title, url, referer, this.activeSeriesContext, manualOptions);
    const extension = isHls ? '.mp4' : (path.extname(new URL(url, 'http://localhost').pathname) || '.mp4');
    let filename = `${org.formattedFilename}${extension}`;
    let filePath = requireLibraryPath(path.join(org.folderPath, filename));
    let suffix = 1;
    while (fs.existsSync(filePath) || [...this.downloads.values()].some(d => d.filePath === filePath)) {
      filename = `${org.formattedFilename}_${suffix++}${extension}`;
      filePath = requireLibraryPath(path.join(org.folderPath, filename));
    }

    const downloadItem = {
      id,
      url,
      title: org.formattedFilename.replace(/_/g, ' '),
      seriesName: org.seriesName.replace(/_/g, ' '),
      filename,
      filePath,
      relativeFolder: org.seriesName,
      referer,
      status: 'starting',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      speed: '0 KB/s',
      resolution: 'Máxima Resolución',
      error: null,
      createdAt: new Date().toISOString(),
      type: isHls ? 'hls' : 'direct',
      abortController: new AbortController()
    };

    this.downloads.set(id, downloadItem);
    this.emit('status-change', downloadItem);

    if (isHls) {
      this._downloadHls(downloadItem, referer);
    } else {
      this._downloadDirect(downloadItem, referer, 0);
    }

    return downloadItem;
  }

  async _downloadDirect(item, referer, retryCount = 0) {
    const MAX_RETRIES = 12;
    const controller = item.abortController;
    const isCurrent = () => item.abortController === controller && !controller.signal.aborted;

    try {
      item.status = 'downloading';
      item.error = null;
      this.emit('status-change', item);

      let currentFileBytes = 0;
      if (fs.existsSync(item.filePath)) {
        currentFileBytes = fs.statSync(item.filePath).size;
        item.downloadedBytes = currentFileBytes;
      }

      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Connection': 'keep-alive',
        'Accept-Encoding': 'identity'
      };
      if (referer) headers['Referer'] = referer;

      // Solicitar reanudación por rango (Range Resume) si ya se descargó una parte
      if (currentFileBytes > 0) {
        headers['Range'] = `bytes=${currentFileBytes}-`;
        if (item.etag || item.lastModified) headers['If-Range'] = item.etag || item.lastModified;
        item.speed = `Auto-reanudando desde ${(currentFileBytes / (1024 * 1024)).toFixed(1)} MB...`;
        this.emit('progress', item);
      }

      const response = await axios({
        method: 'GET',
        url: item.url,
        headers,
        responseType: 'stream',
        decompress: false,
        signal: controller.signal,
        timeout: 45000,
        httpAgent,
        httpsAgent,
        validateStatus: (status) => status >= 200 && status < 400
      });
      if (/mpegurl/i.test(response.headers['content-type'] || '')) {
        response.data.destroy();
        item.type = 'hls';
        return this._downloadHls(item, referer);
      }

      if (response.status === 206) {
        const contentRange = response.headers['content-range'];
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange || '');
        if (!match || Number(match[1]) !== currentFileBytes || Number(match[2]) < currentFileBytes || Number(match[3]) <= Number(match[2])) {
          response.data.destroy();
          throw new Error('El servidor devolvió un rango incompatible con la descarga');
        }
        item.totalBytes = Number(match[3]);
      } else {
        const totalBytes = parseInt(response.headers['content-length'] || '0', 10);
        item.totalBytes = totalBytes;
        if (currentFileBytes > 0 && response.status === 200) {
          currentFileBytes = 0;
          item.downloadedBytes = 0;
        }
      }

      item.etag = response.headers.etag;
      item.lastModified = response.headers['last-modified'];
      const writer = fs.createWriteStream(item.filePath, { flags: currentFileBytes > 0 ? 'a' : 'w' });
      item.writer = writer;
      let settled = false;
      const retry = (err) => {
        if (settled) return;
        settled = true;
        response.data.destroy();
        writer.destroy();
        if (isCurrent()) this._handleRetry(item, referer, retryCount + 1, err);
      };
      const abort = () => { settled = true; response.data.destroy(); writer.destroy(); };
      controller.signal.addEventListener('abort', abort, { once: true });
      writer.once('close', () => {
        controller.signal.removeEventListener('abort', abort);
        if (item.writer === writer) item.writer = null;
      });
      let downloaded = currentFileBytes;
      let lastLoaded = downloaded;
      let lastTime = Date.now();

      response.data.on('data', (chunk) => {
        downloaded += chunk.length;
        item.downloadedBytes = downloaded;

        if (item.totalBytes > 0) {
          item.progress = Math.min(100, Math.round((downloaded / item.totalBytes) * 100));
        }

        const now = Date.now();
        if (now - lastTime >= 1000) {
          const bytesDiff = downloaded - lastLoaded;
          const kbps = Math.round(bytesDiff / (now - lastTime));
          item.speed = kbps > 1024 ? `${(kbps / 1024).toFixed(2)} MB/s` : `${kbps} KB/s`;
          lastLoaded = downloaded;
          lastTime = now;
          this.emit('progress', item);
        }
      });

      response.data.pipe(writer);

      writer.on('finish', () => {
        if (settled || !isCurrent()) return;
        // Si el archivo terminó pero faltan bytes, auto-reanudar
        if (item.totalBytes > 0 && downloaded !== item.totalBytes) {
          console.warn(`[AutoResume] Archivo truncado (${downloaded}/${item.totalBytes}). Reanudando descarga...`);
          retry(new Error('Descarga incompleta: el tamaño no coincide con el origen'));
          return;
        }

        settled = true;
        item.status = 'completed';
        item.progress = 100;
        item.speed = 'Completado';
        this.emit('status-change', item);
      });

      writer.on('error', (err) => {
        retry(err);
      });

      response.data.on('error', (err) => {
        retry(err);
      });

    } catch (err) {
      if (item.abortController !== controller) return;
      if (controller.signal.aborted) {
        item.status = 'cancelled';
        this.emit('status-change', item);
      } else {
        const remoteSize = /^bytes \*\/(\d+)$/.exec(err.response?.headers?.['content-range'] || '');
        if (err.response?.status === 416 && remoteSize && Number(remoteSize[1]) > 0 && fs.existsSync(item.filePath) && fs.statSync(item.filePath).size === Number(remoteSize[1])) {
          err.response.data?.destroy?.();
          item.status = 'completed';
          item.totalBytes = item.downloadedBytes = Number(remoteSize[1]);
          item.progress = 100;
          item.speed = 'Completado';
          this.emit('status-change', item);
          return;
        }
        this._handleRetry(item, referer, retryCount + 1, err);
      }
    }
  }

  _handleRetry(item, referer, retryCount, err = null) {
    const MAX_RETRIES = 12;
    err?.response?.data?.destroy?.();
    if (item.abortController.signal.aborted) return;

    // Detectar si el enlace remoto expiró (HTTP 410 Gone, 403 Forbidden, 404 Not Found)
    const statusCode = (err && err.response && err.response.status) || 0;
    const msg = (err && err.message) || '';
    const isExpired = statusCode === 410 || statusCode === 403 || statusCode === 404 || msg.includes('410') || msg.includes('403') || msg.includes('404');

    if (isExpired) {
      item.status = 'error';
      item.error = 'El enlace expiró en la web de origen. Dale Transmitir/Play de nuevo en tu tablet para refrescarlo.';
      item.speed = 'Enlace Expirado';
      this.emit('status-change', item);
      return;
    }

    if (retryCount <= MAX_RETRIES) {
      const waitSec = Math.min(Math.pow(1.4, retryCount), 8);
      item.status = 'reconnecting';
      item.error = `Reconectando en ${Math.round(waitSec)}s (intento ${retryCount}/${MAX_RETRIES})...`;
      item.speed = 'Auto-Reanudando...';
      this.emit('status-change', item);

      const controller = item.abortController;
      item.retryTimer = setTimeout(() => {
        if (item.abortController === controller && !controller.signal.aborted) {
          this._downloadDirect(item, referer, retryCount);
        }
      }, waitSec * 1000);
    } else {
      item.status = 'error';
      item.error = err ? err.message : 'Desconexión persistente del servidor origen';
      this.emit('status-change', item);
    }
  }

  /**
   * Descarga HLS seleccionando SIEMPRE la MÁXIMA RESOLUCIÓN con reintento por segmento
   */
  async _downloadHls(item, referer) {
    return downloadHls(this, item, referer);
  }

  cancelDownload(id) {
    const item = this.downloads.get(id);
    if (item && ['starting', 'downloading', 'reconnecting'].includes(item.status)) {
      clearTimeout(item.retryTimer);
      item.abortController.abort();
      item.status = 'cancelled';
      this.emit('status-change', item);
      return true;
    }
    return false;
  }

  retryDownload(id) {
    const item = this.downloads.get(id);
    if (item?.writer || item?.process) return false;
    if (item && (item.status === 'error' || item.status === 'cancelled')) {
      item.abortController = new AbortController();
      item.status = 'starting';
      item.error = null;
      this.emit('status-change', item);
      if (item.type === 'hls') {
        this._downloadHls(item, item.referer);
      } else {
        this._downloadDirect(item, item.referer, 0);
      }
      return true;
    }
    return false;
  }

  deleteDownloadRecord(id) {
    this.cancelDownload(id);
    return this.downloads.delete(id);
  }

  getLibrary() {
    const results = [];

    function scanDir(dirPath, relativeDir = '') {
      if (!fs.existsSync(dirPath)) return;
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);

        if (entry.isDirectory()) {
          const subFiles = [];
          const subEntries = fs.readdirSync(fullPath, { withFileTypes: true });
          for (const sub of subEntries) {
            if (sub.isFile() && /\.(mp4|mkv|webm|ts|mov|avi)$/i.test(sub.name)) {
              const subStat = fs.statSync(path.join(fullPath, sub.name));
              subFiles.push({
                name: sub.name,
                fullPath: path.join(fullPath, sub.name),
                downloadUrl: `/downloads/${encodeURIComponent(entry.name)}/${encodeURIComponent(sub.name)}`,
                sizeBytes: subStat.size,
                sizeFormatted: formatFileSize(subStat.size),
                modified: subStat.mtime
              });
            }
          }

          if (subFiles.length > 0) {
            results.push({
              type: 'series',
              name: entry.name.replace(/_/g, ' '),
              folderName: entry.name,
              folderPath: fullPath,
              episodeCount: subFiles.length,
              totalSizeBytes: subFiles.reduce((acc, f) => acc + f.sizeBytes, 0),
              totalSizeFormatted: formatFileSize(subFiles.reduce((acc, f) => acc + f.sizeBytes, 0)),
              episodes: subFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
            });
          }
        } else if (entry.isFile() && /\.(mp4|mkv|webm|ts|mov|avi)$/i.test(entry.name)) {
          const stat = fs.statSync(fullPath);
          results.push({
            type: 'movie',
            name: entry.name.replace(/_/g, ' '),
            filename: entry.name,
            fullPath,
            downloadUrl: `/downloads/${encodeURIComponent(entry.name)}`,
            sizeBytes: stat.size,
            sizeFormatted: formatFileSize(stat.size),
            modified: stat.mtime
          });
        }
      }
    }

    scanDir(DOWNLOADS_DIR);
    return results;
  }

  renameMediaFile(oldFilePath, options = {}) {
    oldFilePath = requireLibraryPath(oldFilePath);
    if ([...this.downloads.values()].some(d => d.filePath === oldFilePath && ['starting', 'downloading', 'reconnecting'].includes(d.status))) {
      throw new Error('Espera a que termine la descarga antes de renombrar');
    }
    if (!oldFilePath || !fs.existsSync(oldFilePath)) {
      throw new Error('El archivo original no existe en disco.');
    }

    const clean = (str) => str ? cleanMediaName(str) : '';
    const ext = path.extname(oldFilePath);

    // Compatibilidad si se llama en estilo legado (oldFilePath, newTitle, seriesName, season, episode)
    const opts = typeof options === 'string'
      ? { newTitle: options, seriesName: arguments[2] || '', season: arguments[3] || 1, episode: arguments[4] || null }
      : (options || {});

    const isCustom = !!opts.isCustom;
    let newFilename = '';
    let targetDir = '';
    let folderName = '';

    if (isCustom) {
      folderName = clean(opts.targetFolder || opts.customFolder || opts.seriesName || '');
      targetDir = folderName ? path.join(DOWNLOADS_DIR, folderName) : DOWNLOADS_DIR;

      let baseName = (opts.targetFilename || opts.customFilename || opts.newTitle || path.basename(oldFilePath, ext)).trim();
      baseName = baseName.replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '');
      const cleanBase = clean(baseName) || `Video_${Date.now()}`;
      newFilename = `${cleanBase}${ext}`;
    } else {
      const series = clean(opts.seriesName || opts.targetFolder || (this.activeSeriesContext && this.activeSeriesContext.seriesName) || 'Series') || 'Series';
      folderName = series;
      targetDir = path.join(DOWNLOADS_DIR, series);

      const season = parseInt(opts.season || '1', 10) || 1;
      const epVal = (opts.episode !== null && opts.episode !== undefined && opts.episode !== '') ? parseInt(opts.episode, 10) : null;
      const cleanEpTitle = clean(opts.episodeTitle || opts.newTitle || '');

      if (epVal !== null && !isNaN(epVal)) {
        const epPadded = String(epVal).padStart(2, '0');
        newFilename = `T${season}_${epPadded}${cleanEpTitle ? '_' + cleanEpTitle : ''}_${series}${ext}`;
      } else {
        newFilename = `${series}_${cleanEpTitle || clean(path.basename(oldFilePath, ext))}${ext}`;
      }
    }

    requireLibraryPath(targetDir);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const newFilePath = path.join(targetDir, newFilename);

    if (oldFilePath === newFilePath) {
      return {
        success: true,
        oldFilePath,
        newFilePath,
        newFilename,
        folderName,
        folderPath: targetDir,
        message: 'El nombre y ubicación ya son los mismos'
      };
    }

    if (fs.existsSync(newFilePath)) {
      throw new Error(`Ya existe un archivo con el nombre: "${newFilename}" en esa carpeta.`);
    }

    fs.renameSync(oldFilePath, newFilePath);
    for (const item of this.downloads.values()) {
      if (item.filePath === oldFilePath) {
        item.filePath = newFilePath;
        item.filename = newFilename;
        item.relativeFolder = folderName;
        item.seriesName = folderName.replace(/_/g, ' ');
        this.emit('status-change', item);
      }
    }

    // Limpiar carpeta antigua si quedó vacía y no es la raíz de descargas
    const oldDir = path.dirname(oldFilePath);
    if (oldDir !== DOWNLOADS_DIR) {
      try {
        const remaining = fs.readdirSync(oldDir);
        if (remaining.length === 0) {
          fs.rmdirSync(oldDir);
        }
      } catch (e) {}
    }

    return {
      success: true,
      oldFilePath,
      newFilePath,
      newFilename,
      folderName,
      folderPath: targetDir,
      seriesName: folderName
    };
  }

  renameSeriesFolder(oldFolderPath, newFolderName) {
    oldFolderPath = requireLibraryPath(oldFolderPath);
    if (path.resolve(oldFolderPath) === path.resolve(DOWNLOADS_DIR)) throw new Error('No se puede renombrar la raíz de la biblioteca');
    if ([...this.downloads.values()].some(d => d.filePath.startsWith(oldFolderPath + path.sep) && ['starting', 'downloading', 'reconnecting'].includes(d.status))) {
      throw new Error('La carpeta contiene descargas activas');
    }
    if (!oldFolderPath || !fs.existsSync(oldFolderPath)) {
      throw new Error('La carpeta a renombrar no existe en disco.');
    }
    const clean = cleanMediaName;
    const cleanName = clean(newFolderName);
    if (!cleanName) {
      throw new Error('El nuevo nombre de carpeta no puede estar vacío.');
    }

    const newFolderPath = requireLibraryPath(path.join(DOWNLOADS_DIR, cleanName));
    if (oldFolderPath === newFolderPath) {
      return { success: true, oldFolderPath, newFolderPath, newFolderName: cleanName };
    }

    if (fs.existsSync(newFolderPath)) {
      throw new Error(`Ya existe una carpeta con el nombre "${cleanName}".`);
    }

    fs.renameSync(oldFolderPath, newFolderPath);
    for (const item of this.downloads.values()) {
      if (item.filePath.startsWith(oldFolderPath + path.sep)) {
        item.filePath = path.join(newFolderPath, path.relative(oldFolderPath, item.filePath));
        item.relativeFolder = cleanName;
        item.seriesName = cleanName.replace(/_/g, ' ');
        this.emit('status-change', item);
      }
    }
    return {
      success: true,
      oldFolderPath,
      newFolderPath,
      newFolderName: cleanName
    };
  }

  openInExplorer(targetPath = DOWNLOADS_DIR) {
    execFile('explorer.exe', [requireLibraryPath(targetPath)], { windowsHide: true }, err => {
      if (err) console.warn('[Biblioteca] No se pudo abrir el explorador:', err.message);
    });
  }
}

function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(1)} MB`;
}

export const videoDownloader = new VideoDownloader();
