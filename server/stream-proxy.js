import axios from 'axios';
import http from 'http';
import https from 'https';
import { URL } from 'url';
import { requireHttpUrl } from './media-safety.js';

const proxyHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 50, keepAliveMsecs: 60000 });
const proxyHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 50, keepAliveMsecs: 60000 });

/**
 * Middleware y controlador del Proxy de Streaming Inteligente
 * Resuelve problemas de CORS, encabezados Referer requeridos y soporte de peticiones por rango (seek).
 */

export async function handleStreamProxy(req, res) {
  const targetUrl = req.query.url;
  if (!targetUrl) {
    return res.status(400).json({ error: 'Falta el parámetro "url"' });
  }

  let parsedUrl;
  try {
    parsedUrl = requireHttpUrl(targetUrl);
  } catch (err) {
    return res.status(400).json({ error: 'URL de video inválida', details: err.message });
  }

  // Configurar encabezados de solicitud
  const customReferer = req.query.referer || `${parsedUrl.protocol}//${parsedUrl.host}`;
  const incomingUa = req.headers['user-agent'];
  const userAgent = (!incomingUa || /^Lavf\//i.test(incomingUa))
    ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    : incomingUa;
  const requestHeaders = {
    'User-Agent': userAgent,
    'Referer': customReferer,
    'Origin': `${parsedUrl.protocol}//${parsedUrl.host}`,
    'Accept': '*/*',
    'Accept-Encoding': 'identity',
    'Connection': 'keep-alive'
  };

  // Pasar el encabezado Range si el reproductor está solicitando un fragmento
  if (req.headers.range) {
    requestHeaders['Range'] = req.headers.range;
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    let response;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await axios({
      method: 'GET',
      url: targetUrl,
      headers: requestHeaders,
      responseType: 'stream',
      signal: controller.signal,
      validateStatus: (status) => (status >= 200 && status < 400) || status === 416,
      decompress: false,
      timeout: 30000,
      httpAgent: proxyHttpAgent,
      httpsAgent: proxyHttpsAgent
        });
        break;
      } catch (error) {
        const transient = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE'].includes(error.code) || [502, 503, 504].includes(error.response?.status);
        error.response?.data?.destroy?.();
        if (!transient || attempt === 2 || controller.signal.aborted) throw error;
        await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
      }
    }

    // Headers CORS permisivos para el navegador
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Range');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');

    // Reenviar encabezados relevantes del stream
    const forwardHeaders = [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'content-disposition'
    ];

    forwardHeaders.forEach((header) => {
      if (response.headers[header]) {
        res.setHeader(header, response.headers[header]);
      }
    });

    // Asegurar soporte de rangos si no vino explícito
    if (!res.getHeader('accept-ranges')) {
      res.setHeader('Accept-Ranges', 'bytes');
    }

    res.status(response.status);
    res.on('close', () => response.data.destroy());
    response.data.pipe(res);

    response.data.on('error', (err) => {
      console.error('[StreamProxy] Error en el flujo de datos:', err.message);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Error durante la transmisión del video' });
      } else res.destroy();
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    console.error('[StreamProxy] Error al conectar con origen:', error.message);
    if (!res.headersSent) {
      const status = error.response ? error.response.status : 502;
      res.status(status).json({
        error: 'No se pudo obtener el video del servidor remoto',
        status,
        message: error.message
      });
    }
  }
}

/**
 * Proxy especializado para listas de reproducción HLS (.m3u8)
 * Reescribe las URLs relativas de los fragmentos .ts para que pasen a través del proxy.
 */
export async function handleHlsManifestProxy(req, res) {
  const targetUrl = req.query.url;
  if (!targetUrl) {
    return res.status(400).json({ error: 'Falta el parámetro "url"' });
  }

  let parsedUrl;
  try {
    parsedUrl = requireHttpUrl(targetUrl);
  } catch (err) {
    return res.status(400).json({ error: 'URL de manifiesto HLS inválida' });
  }

  const customReferer = req.query.referer || `${parsedUrl.protocol}//${parsedUrl.host}`;

  try {
    const response = await axios({
      method: 'GET',
      url: targetUrl,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        'Referer': customReferer,
        'Origin': `${parsedUrl.protocol}//${parsedUrl.host}`
      },
      responseType: 'text',
      timeout: 15000
    });

    const lines = response.data.split('\n');
    const baseUrl = response.request?.res?.responseUrl || targetUrl;
    const modifiedLines = lines.map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        // Tratar atributos URI="..." dentro de etiquetas EXT-X-KEY o EXT-X-MAP
        if (trimmed.includes('URI="')) {
          return trimmed.replace(/URI="([^"]+)"/g, (match, uri) => {
            const absoluteUri = uri.startsWith('http') ? uri : new URL(uri, baseUrl).toString();
            const route = /#EXT-X-(MEDIA|I-FRAME-STREAM-INF):/.test(trimmed) ? '/api/proxy/hls' : '/api/proxy';
            return `URI="${route}?url=${encodeURIComponent(absoluteUri)}&referer=${encodeURIComponent(customReferer)}"`;
          });
        }
        return line;
      }

      // Es una línea de URL de segmento .ts o sub-manifiesto .m3u8
      const absoluteSegmentUrl = trimmed.startsWith('http') ? trimmed : new URL(trimmed, baseUrl).toString();
      if (absoluteSegmentUrl.includes('.m3u8')) {
        return `/api/proxy/hls?url=${encodeURIComponent(absoluteSegmentUrl)}&referer=${encodeURIComponent(customReferer)}`;
      }
      return `/api/proxy?url=${encodeURIComponent(absoluteSegmentUrl)}&referer=${encodeURIComponent(customReferer)}`;
    });

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(modifiedLines.join('\n'));
  } catch (error) {
    console.error('[HlsProxy] Error al procesar manifiesto:', error.message);
    res.status(502).json({ error: 'Error al procesar manifiesto HLS', message: error.message });
  }
}
