import express from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import QRCode from 'qrcode';
import { fileURLToPath } from 'url';
import { getPrimaryLocalIp } from './network-detector.js';
import { handleStreamProxy, handleHlsManifestProxy } from './stream-proxy.js';
import { videoDownloader } from './downloader.js';
import { UpnpMediaRenderer } from './upnp-renderer.js';
import { usbMirrorManager } from './usb-mirror.js';
import { clipManager } from './clip-manager.js';
import { requireLibraryPath, parseByteRange, requireHttpUrl } from './media-safety.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const lanEnabled = process.env.CASTSCREEN_LAN === '1';
const localAddress = '127.0.0.1';
const listenAddress = lanEnabled ? '0.0.0.0' : localAddress;
let currentPort = parseInt(process.env.PORT || '3000', 10);
const currentIp = lanEnabled ? getPrimaryLocalIp() : localAddress;

function isAllowedRequest(req) {
  const { host, origin } = req.headers;
  if (!lanEnabled && host !== `localhost:${currentPort}` && host !== `${localAddress}:${currentPort}`) return false;
  return !origin || origin === `http://${host}`;
}

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, verifyClient: ({ req }) => isAllowedRequest(req) });

// Evitar caídas por errores no controlados si ocurre conflicto de puertos
wss.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') {
    console.warn('[WebSocket] Advertencia:', err.message);
  }
});

// Middleware
app.use((req, res, next) => {
  if (!isAllowedRequest(req)) return res.sendStatus(403);
  next();
});
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/api', (req, res, next) => {
  try {
    for (const name of ['filePath', 'folderPath', 'oldFolderPath']) {
      if (req.body?.[name]) requireLibraryPath(req.body[name]);
    }
    if (req.query.path && !req.path.startsWith('/usb/')) requireLibraryPath(req.query.path);
    if (req.query.url) requireHttpUrl(req.query.url);
    next();
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
// Middleware para capturar cuerpo de peticiones SOAP UPnP como texto plano
app.use('/upnp/control', express.text({ type: ['text/xml', 'application/xml', 'text/plain', '*/*'] }));

// Archivos estáticos de la interfaz web con no-cache para recarga instantánea
app.use(express.static(PUBLIC_DIR, { maxAge: 0, etag: false }));
app.use('/downloads', express.static(videoDownloader.getDownloadsDir(), { maxAge: 0, etag: false }));

// Instanciar el renderizador UPnP / DLNA
const upnpRenderer = new UpnpMediaRenderer({
  port: currentPort,
  localIp: currentIp,
  friendlyName: process.env.CASTSCREEN_TABLET === '1' ? 'CSP (Tablet)' : 'CastScreen Pro (PC)'
});

// Logs del sistema para transmitir a la UI
const systemLogs = [];
function addLog(level, message, meta = null) {
  if (meta?.uri || meta?.metadata) {
    meta = { ...meta, ...(meta.uri ? { uri: String(meta.uri).split('?')[0] } : {}), ...(meta.metadata ? { metadata: '[metadatos omitidos]' } : {}) };
  }
  const logEntry = {
    id: Date.now() + Math.random().toString(36).substring(2, 6),
    timestamp: new Date().toLocaleTimeString(),
    level,
    message,
    meta
  };
  systemLogs.unshift(logEntry);
  if (systemLogs.length > 100) systemLogs.pop();
  broadcastToClients({ type: 'log', log: logEntry });
}

// ----------------------------------------------------
// Rutas UPnP / DLNA
// ----------------------------------------------------
app.get('/upnp/description.xml', (req, res) => {
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  res.send(upnpRenderer.getDeviceDescriptionXml());
});

app.get('/upnp/avtransport.xml', (req, res) => {
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  res.send(upnpRenderer.getAvTransportScpdXml());
});

app.get('/upnp/renderingcontrol.xml', (req, res) => {
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  res.send(upnpRenderer.getRenderingControlScpdXml());
});

app.get('/upnp/connectionmanager.xml', (req, res) => {
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  res.send(upnpRenderer.getConnectionManagerScpdXml());
});

app.post('/upnp/control/:service', (req, res) => {
  const service = req.params.service;
  const soapAction = req.headers['soapaction'] || '';
  const body = req.body || '';

  addLog('info', `Comando UPnP [${service}] -> ${soapAction.replace(/.*#/, '').replace(/"/g, '')}`);

  const xmlResponse = upnpRenderer.handleSoapRequest(service, soapAction, body);
  res.setHeader('Content-Type', 'text/xml; charset="utf-8"');
  res.setHeader('EXT', '');
  res.send(xmlResponse);
});

import fs from 'fs';
import { execFile } from 'child_process';

// Eventos desde el renderizador UPnP hacia los clientes WebSocket (reproductor web)
upnpRenderer.on('command', async (cmd) => {
  addLog('action', `Acción recibida de Tablet: ${cmd.action.toUpperCase()}`, cmd);

  if (cmd.action === 'set_uri' && cmd.uri) {
    // Analizar la organización del medio recibido
    const detection = videoDownloader.analyzeMedia(cmd.title || '', cmd.uri);
    cmd.detection = detection;

    // Solo descargar automáticamente si hay una serie activa fijada o si se detectó el capítulo con total certeza
    if (detection.chapterDetected || (videoDownloader.getActiveSeriesContext().seriesName)) {
      try {
        const dlItem = await videoDownloader.startDownload({ url: cmd.uri, title: cmd.title });
        cmd.downloadId = dlItem.id;
        cmd.localStreamUrl = `/api/stream-file/${dlItem.id}`;
        addLog('info', `📥 Descarga y streaming local iniciados: ${dlItem.title}`);
      } catch (e) {
        console.warn('Auto download error:', e.message);
      }
    } else {
      addLog('info', `🎬 Video recibido de tablet: "${cmd.title || 'Video'}" (Capítulo no detectado, usa "Descargar Video" para nombrarlo a tu gusto)`);
    }
  }

  const { metadata, ...browserCommand } = cmd;
  broadcastToClients({ type: 'remote_command', command: browserCommand });
});

import { streamVideoToBrowser, getMediaDuration } from './transcoder.js';

// ----------------------------------------------------
// Rutas de Streaming, Transcodificación y Proxy
// ----------------------------------------------------
app.get('/api/proxy', handleStreamProxy);
app.get('/api/proxy/hls', handleHlsManifestProxy);

// Endpoint de Información de Medios (Duración exacta para adelantar/retroceder)
app.get('/api/media-info', async (req, res) => {
  const filePath = req.query.path;
  const targetUrl = req.query.url;
  const source = (filePath && fs.existsSync(filePath)) ? filePath : (targetUrl ? `http://127.0.0.1:${currentPort}/api/proxy?${new URLSearchParams({ url: targetUrl })}` : null);

  if (!source) {
    return res.status(400).json({ duration: 0 });
  }

  try {
    const duration = await getMediaDuration(source);
    res.json({ duration, source });
  } catch (err) {
    res.json({ duration: 0, error: err.message });
  }
});

// Endpoint de Streaming en Tiempo Real compatible con todos los navegadores
app.get('/api/transcode', (req, res) => {
  const targetUrl = req.query.url;
  const filePath = req.query.path;
  const startTime = parseFloat(req.query.t || '0');
  const allowHevc = req.query.hevc === '1';

  if (filePath && fs.existsSync(filePath)) {
    return streamVideoToBrowser(filePath, res, startTime, req.query.quality, { allowHevc });
  }

  if (targetUrl) {
    const input = `http://127.0.0.1:${currentPort}/api/proxy?${new URLSearchParams({ url: targetUrl, ...(req.query.referer ? { referer: req.query.referer } : {}) })}`;
    return streamVideoToBrowser(input, res, startTime, req.query.quality, { allowHevc });
  }

  const library = videoDownloader.getLibrary();
  let allFiles = [];
  library.forEach((item) => {
    if (item.type === 'series' && item.episodes) allFiles.push(...item.episodes);
    else if (item.type === 'movie') allFiles.push(item);
  });

  if (allFiles.length > 0) {
    allFiles.sort((a, b) => new Date(b.modified) - new Date(a.modified));
    return streamVideoToBrowser(allFiles[0].fullPath, res, startTime);
  }

  res.status(404).json({ error: 'No se encontró fuente de video' });
});

// Streaming local en vivo desde el archivo que se está descargando
app.get('/api/stream-file/:id', (req, res) => {
  const downloadId = req.params.id;
  const item = videoDownloader.getDownload(downloadId);

  if (!item || !fs.existsSync(item.filePath)) {
    if (item && item.url) {
      return res.redirect(`/api/proxy?url=${encodeURIComponent(item.url)}`);
    }
    return res.status(404).json({ error: 'Archivo no encontrado' });
  }

  try {
    const stat = fs.statSync(item.filePath);
    const fileSize = stat.size;
    const range = req.headers.range;

    if (range) {
      const parsed = parseByteRange(range, fileSize);
      if (!parsed) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`);
        return res.end();
      }
      const { start, end } = parsed;

      const chunksize = end - start + 1;
      const file = fs.createReadStream(item.filePath, { start, end });
      const head = {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': 'video/mp4',
        'Access-Control-Allow-Origin': '*'
      };

      res.writeHead(206, head);
      file.pipe(res);
      file.on('error', () => res.destroy());
      res.on('close', () => file.destroy());
    } else {
      const head = {
        'Content-Length': fileSize,
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*'
      };
      res.writeHead(200, head);
      const file = fs.createReadStream(item.filePath);
      file.on('error', () => res.destroy());
      res.on('close', () => file.destroy());
      file.pipe(res);
    }
  } catch (err) {
    if (res.headersSent) res.destroy();
    else res.status(500).json({ error: 'Error al transmitir archivo local', details: err.message });
  }
});

// Función para abrir directamente en VLC o reproductor del sistema con ventana visible en escritorio
export async function launchMediaFile(filePath) {
  requireLibraryPath(filePath);
  if (!/\.(mp4|mkv|webm|ts|mov|avi|m4v)$/i.test(filePath)) throw new Error('Solo se pueden abrir archivos de video');
  const launch = command => new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true }, err => err ? reject(err) : resolve());
  });
  const vlcPaths = [
    'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe',
    'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe',
    (process.env.LOCALAPPDATA || '') + '\\Programs\\VLC\\vlc.exe'
  ];

  const vlcExecutable = vlcPaths.find((p) => p && fs.existsSync(p));

  if (vlcExecutable) {
    const escapedVlc = vlcExecutable.replace(/'/g, "''");
    const escapedFile = filePath.replace(/'/g, "''");
    await launch(`Start-Process -FilePath '${escapedVlc}' -ArgumentList '\"${escapedFile}\"' -ErrorAction Stop`);
    return { success: true, player: 'VLC Media Player' };
  } else {
    const escapedFile = filePath.replace(/'/g, "''");
    await launch(`Start-Process -FilePath '${escapedFile}' -ErrorAction Stop`);
    return { success: true, player: 'Reproductor Predeterminado' };
  }
}

// Abrir directamente en VLC / Reproductor de Windows
app.post(['/api/open-external', '/api/open-external/:id'], async (req, res) => {
  const downloadId = req.params.id;
  let targetFile = null;

  if (downloadId && downloadId !== 'latest') {
    const item = videoDownloader.getDownload(downloadId);
    if (item && fs.existsSync(item.filePath)) {
      targetFile = item.filePath;
    }
  }

  // Fallback: Si no está por ID, abrir el archivo descargado más reciente
  if (!targetFile && (!downloadId || downloadId === 'latest')) {
    const library = videoDownloader.getLibrary();
    let allFiles = [];
    library.forEach((item) => {
      if (item.type === 'series' && item.episodes) {
        allFiles.push(...item.episodes);
      } else if (item.type === 'movie') {
        allFiles.push(item);
      }
    });

    if (allFiles.length > 0) {
      allFiles.sort((a, b) => new Date(b.modified) - new Date(a.modified));
      targetFile = allFiles[0].fullPath;
    }
  }

  if (targetFile && fs.existsSync(targetFile)) {
    const result = await launchMediaFile(targetFile);
    res.json({ success: true, message: `Abriendo en ${result.player}`, filePath: targetFile });
  } else {
    res.status(404).json({ error: 'El archivo aún se está iniciando' });
  }
});

// ----------------------------------------------------
// Rutas de Información de Red y Diagnóstico
// ----------------------------------------------------
app.get('/api/network-info', async (req, res) => {
  try {
    const primaryIp = currentIp;
    const receiverUrl = `http://${primaryIp}:${currentPort}`;
    const qrDataUrl = await QRCode.toDataURL(receiverUrl, {
      margin: 2,
      scale: 6,
      color: { dark: '#00f2ff', light: '#0d1117' }
    });

    res.json({
      primaryIp,
      port: currentPort,
      receiverUrl,
      qrDataUrl,
      friendlyName: upnpRenderer.friendlyName,
      activeDownloads: videoDownloader.getAllDownloads().filter((d) => d.status === 'downloading').length
    });
  } catch (err) {
    res.status(500).json({ error: 'Error al generar información de red', details: err.message });
  }
});

// ----------------------------------------------------
// Rutas de Biblioteca y Organización de Series
// ----------------------------------------------------
app.get('/api/library', (req, res) => {
  try {
    const library = videoDownloader.getLibrary();
    res.json(library);
  } catch (err) {
    res.status(500).json({ error: 'Error al escanear biblioteca', details: err.message });
  }
});

app.post('/api/library/open-folder', (req, res) => {
  const { folderPath } = req.body;
  const target = folderPath && fs.existsSync(folderPath) ? folderPath : videoDownloader.getDownloadsDir();
  videoDownloader.openInExplorer(target);
  res.json({ success: true, message: 'Carpeta abierta en el Explorador de Windows' });
});

app.post('/api/library/open-file', async (req, res) => {
  const { filePath } = req.body;
  if (filePath && fs.existsSync(filePath)) {
    const result = await launchMediaFile(filePath);
    res.json({ success: true, message: `Abriendo en ${result.player}` });
  } else {
    res.status(404).json({ error: 'Archivo no encontrado en disco' });
  }
});

app.delete('/api/library/file', (req, res) => {
  const { filePath } = req.body;
  if (filePath && fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
      res.json({ success: true, message: 'Archivo eliminado correctamente' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  } else {
    res.status(404).json({ error: 'Archivo no encontrado' });
  }
});

app.post('/api/library/rename', (req, res) => {
  const {
    filePath,
    targetFolder,
    targetFilename,
    seriesName,
    season,
    episode,
    episodeTitle,
    isCustom,
    newTitle
  } = req.body;

  try {
    const result = videoDownloader.renameMediaFile(filePath, {
      targetFolder,
      targetFilename,
      seriesName,
      season,
      episode,
      episodeTitle,
      isCustom,
      newTitle
    });
    addLog('info', `✏️ Archivo renombrado a: ${result.newFilename} en carpeta "${result.folderName || 'downloads'}"`);
    broadcastToClients({ type: 'library_updated' });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/library/rename-folder', (req, res) => {
  const { oldFolderPath, newFolderName } = req.body;
  try {
    const result = videoDownloader.renameSeriesFolder(oldFolderPath, newFolderName);
    addLog('info', `📁 Carpeta renombrada a: "${result.newFolderName}"`);
    broadcastToClients({ type: 'library_updated' });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/library/folders', (req, res) => {
  res.json(videoDownloader.getExistingFolders());
});

app.post('/api/media/parse', (req, res) => {
  const { url, title, referer } = req.body;
  try {
    const analysis = videoDownloader.analyzeMedia(title || '', url || '', referer || '');
    const existingFolders = videoDownloader.getExistingFolders();
    res.json({ success: true, analysis, existingFolders });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/series-context', (req, res) => {
  res.json(videoDownloader.getActiveSeriesContext());
});

app.post('/api/series-context', (req, res) => {
  const { seriesName, season } = req.body;
  videoDownloader.setActiveSeriesContext({ seriesName, season });
  addLog('info', `📺 Serie activa configurada: ${seriesName || 'Ninguna (Automático)'} (Temp. ${season || 1})`);
  broadcastToClients({ type: 'series_context', context: videoDownloader.getActiveSeriesContext() });
  res.json({ success: true, context: videoDownloader.getActiveSeriesContext() });
});

// ----------------------------------------------------
// Rutas de Descargas de Video
// ----------------------------------------------------
app.get('/api/downloads', (req, res) => {
  res.json(videoDownloader.getAllDownloads());
});

app.post('/api/download', async (req, res) => {
  const {
    url,
    title,
    referer,
    seriesName,
    season,
    episode,
    episodeTitle,
    customFilename,
    customFolder,
    isCustom
  } = req.body;

  if (!url) {
    return res.status(400).json({ error: 'Se requiere la URL del video' });
  }

  try {
    const item = await videoDownloader.startDownload({
      url,
      title,
      referer,
      seriesName,
      season,
      episode,
      episodeTitle,
      customFilename,
      customFolder,
      isCustom
    });
    addLog('info', `Iniciando descarga: ${item.title} -> ${item.filename}`);
    res.json({ success: true, item: videoDownloader.getAllDownloads().find(d => d.id === item.id) });
  } catch (err) {
    addLog('error', `Fallo al iniciar descarga: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/download/:id/cancel', (req, res) => {
  const success = videoDownloader.cancelDownload(req.params.id);
  res.json({ success });
});

app.post('/api/download/:id/retry', (req, res) => {
  const success = videoDownloader.retryDownload(req.params.id);
  res.json({ success });
});

app.delete('/api/download/:id', (req, res) => {
  const success = videoDownloader.deleteDownloadRecord(req.params.id);
  res.json({ success });
});

// Transmisión de eventos de descarga vía WebSocket
videoDownloader.on('status-change', (item) => {
  const publicItem = videoDownloader.getAllDownloads().find(d => d.id === item.id);
  if (publicItem) broadcastToClients({ type: 'download_status', item: publicItem });
});

videoDownloader.on('progress', (item) => {
  const publicItem = videoDownloader.getAllDownloads().find(d => d.id === item.id);
  if (publicItem) broadcastToClients({ type: 'download_progress', item: publicItem });
});

// Transmisión de eventos de extracción de clips vía WebSocket
clipManager.on('update', (data) => {
  broadcastToClients(data);
  if (data.action === 'completed') {
    broadcastToClients({ type: 'library_updated' });
  }
});

// ----------------------------------------------------
// Rutas del Motor de Recorte y Extracción de Clips (Facebook DASH / VOD / General)
// ----------------------------------------------------
app.post('/api/clip/info', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'Se requiere la URL del video' });
  try {
    const info = await clipManager.getVideoInfo(url);
    res.json({ success: true, info });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/clip/extract', (req, res) => {
  const { url, filePath, start, end, filename } = req.body;
  if ((!url && !filePath) || start === undefined || end === undefined || start === '' || end === '') {
    return res.status(400).json({ error: 'Faltan parámetros obligatorios (url, start, end)' });
  }
  try {
    const task = clipManager.startExtraction({ url, filePath, start, end, filename });
    addLog('info', `✂️ Extracción de clip iniciada: ${start} a ${end} -> ${task.outFilename}`);
    res.json({ success: true, task: clipManager.serializeTask(task) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/clip/history', async (req, res) => {
  res.json(await clipManager.getClipsHistory());
});

app.post('/api/clip/open-folder', (req, res) => {
  const clipsDir = clipManager.getClipsDir();
  videoDownloader.openInExplorer(clipsDir);
  res.json({ success: true, message: 'Carpeta de clips abierta en el Explorador' });
});

// ----------------------------------------------------
// Rutas para Lanzar Cast Directo
// ----------------------------------------------------
app.post('/api/cast', (req, res) => {
  const { url, title, referer } = req.body;
  if (!url) {
    return res.status(400).json({ error: 'Se requiere la URL del video' });
  }

  const castCommand = {
    action: 'set_uri',
    uri: url,
    title: title || 'Video transmitido directamente',
    referer: referer || ''
  };

  addLog('action', `Transmisión manual iniciada: ${castCommand.title}`);
  broadcastToClients({ type: 'remote_command', command: castCommand });
  res.json({ success: true, message: 'Video enviado al reproductor' });
});

app.get('/api/logs', (req, res) => {
  res.json(systemLogs);
});

// ----------------------------------------------------
// Rutas para Conexión por Cable USB & Proyección (ADB / Scrcpy)
// ----------------------------------------------------
usbMirrorManager.on('state', state => broadcastToClients({ type: 'usb_mirror_state', ...state }));
app.get('/api/usb/status', async (req, res) => {
  try {
    const status = await usbMirrorManager.getStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/usb/start-mirror', async (req, res) => {
  try {
    const options = req.body || {};
    const result = await usbMirrorManager.startMirror(options);
    addLog('action', `Proyección de pantalla USB iniciada (${options.resolution || '1080p'} @ ${options.maxFps || 60}fps)`);
    broadcastToClients({ type: 'usb_mirror_state', isMirroring: true, options });
    res.json(result);
  } catch (err) {
    addLog('warn', `Error al iniciar proyección USB: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/usb/launch-app', async (req, res) => {
  try {
    const { serial, packageName = 'com.msandroid.mobile', mirrorOptions = {} } = req.body || {};
    addLog('info', `Abriendo app ${packageName} en el celular...`);
    if (!await usbMirrorManager.launchApp(serial, packageName)) throw new Error('No se pudo abrir la aplicación en el dispositivo');
    const result = await usbMirrorManager.startMirror({ serial, ...mirrorOptions });
    addLog('action', `Proyección de ${packageName} iniciada`);
    broadcastToClients({ type: 'usb_mirror_state', isMirroring: true, options: mirrorOptions });
    res.json(result);
  } catch (err) {
    addLog('warn', `Error al lanzar app: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/usb/stop-mirror', (req, res) => {
  try {
    const result = usbMirrorManager.stopMirror();
    addLog('info', 'Proyección de pantalla USB detenida.');
    broadcastToClients({ type: 'usb_mirror_state', isMirroring: false });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/usb/device-files', async (req, res) => {
  try {
    const serial = req.query.serial;
    const files = await usbMirrorManager.listDeviceVideos(serial);
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/usb/stream-device-video', (req, res) => {
  const { serial, path: remotePath } = req.query;
  if (!remotePath) {
    return res.status(400).json({ error: 'Ruta de archivo no especificada' });
  }
  usbMirrorManager.streamDeviceVideo(serial, remotePath, res, req);
});

app.post('/api/usb/setup-tools', async (req, res) => {
  try {
    addLog('info', 'Descargando paquete oficial portable de Scrcpy/ADB...');
    usbMirrorManager.downloadOfficialScrcpy((progress) => {
      broadcastToClients({ type: 'usb_tool_progress', progress });
    }).then((result) => {
      addLog('info', 'Herramientas Scrcpy y ADB listas para proyección USB.');
      broadcastToClients({ type: 'usb_tool_completed', result });
    }).catch((err) => {
      addLog('warn', `Error al descargar Scrcpy: ${err.message}`);
      broadcastToClients({ type: 'usb_tool_error', error: err.message });
    });

    res.json({ started: true, message: 'Descarga de herramientas iniciada en segundo plano' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// WebSocket Server: Sincronización en Tiempo Real
// ----------------------------------------------------
function broadcastToClients(data) {
  const payload = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

wss.on('connection', (ws, req) => {
  const clientIp = req.socket.remoteAddress;
  addLog('info', `Dispositivo conectado a la interfaz web (${clientIp})`);

  // Enviar estado actual del reproductor al nuevo cliente
  const { currentMetadata, ...playerState } = upnpRenderer.state;
  ws.send(JSON.stringify({
    type: 'init_state',
    state: playerState,
    downloads: videoDownloader.getAllDownloads(),
    clipTask: clipManager.lastTask ? clipManager.serializeTask(clipManager.lastTask) : null,
    logs: systemLogs.slice(0, 20)
  }));

  ws.on('message', (message) => {
    try {
      const msg = JSON.parse(message.toString());

      // Sincronización de estado desde el reproductor web hacia el renderizador UPnP
      if (msg.type === 'player_state_update') {
        upnpRenderer.updatePlaybackState({
          state: msg.state,
          duration: msg.duration,
          position: msg.position,
          volume: msg.volume,
          muted: msg.muted
        });
      }

      // Reenvío de comandos de control manual (play, pause, seek, volume)
      if (msg.type === 'control') {
        broadcastToClients({ type: 'remote_command', command: msg.command });
      }
    } catch (err) {
      console.error('[WebSocket] Error al procesar mensaje:', err.message);
    }
  });

  ws.on('close', () => {
    // Cliente desconectado
  });
});

// ----------------------------------------------------
// Inicio y Gestión de Puertos A Prueba de Fallos
// ----------------------------------------------------
let openBrowserAttempted = false;

function openBrowserWhenReady(port) {
  if (process.platform !== 'win32' || openBrowserAttempted || process.argv.includes('--no-open')) return;
  openBrowserAttempted = true;
  const targetUrl = `http://localhost:${port}`;
  import('child_process').then(({ exec }) => {
    exec(`start "" "${targetUrl}"`, (err) => {
      if (err) {
        console.log(`💡 Abre ${targetUrl} en tu navegador.`);
      }
    });
  }).catch(() => {});
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.warn(`⚠️ [Servidor] El puerto ${currentPort} está ocupado. Intentando en ${currentPort + 1}...`);
    const nextPort = currentPort + 1;
    setTimeout(() => startListening(nextPort), 250);
  } else {
    console.error('❌ [Servidor] Error fatal al iniciar:', err);
  }
});

function startListening(port) {
  currentPort = port;
  server.listen(port, listenAddress, () => {
    upnpRenderer.updateConfig(currentIp, currentPort);
    usbMirrorManager.receiverPort = currentPort;
    clipManager.receiverPort = currentPort;
    if (lanEnabled && currentIp !== localAddress && process.env.CASTSCREEN_DISABLE_SSDP !== '1') {
      upnpRenderer.startSsdp()
        .then(() => addLog('info', 'Receptor DLNA anunciado en la red Wi-Fi.'))
        .catch(err => addLog('warn', `No se pudo anunciar el receptor DLNA: ${err.message}`));
    }

    console.log('====================================================');
    console.log('🎬 CastScreen Pro - Receptor de Video Wi-Fi Iniciado');
    console.log('====================================================');
    console.log(`🌐 Interfaz Web:        http://${localAddress}:${currentPort}`);
    if (lanEnabled) {
      console.log(`📡 IP en tu red Wi-Fi:   http://${currentIp}:${currentPort}`);
      if (currentIp === localAddress) console.warn('No se encontró una interfaz IPv4 para anunciar el receptor DLNA.');
    }
    console.log(`📺 Nombre DLNA en TV:    ${upnpRenderer.friendlyName}`);
    console.log(`💾 Carpeta de Descargas: ${videoDownloader.getDownloadsDir()}`);
    console.log('====================================================');

    // Abrir el navegador automáticamente solo cuando el servidor ya esté escuchando con éxito
    openBrowserWhenReady(currentPort);
  });
}

startListening(currentPort);
