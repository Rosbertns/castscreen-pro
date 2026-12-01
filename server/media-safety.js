import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export const downloadsRoot = fileURLToPath(new URL('../downloads/', import.meta.url));

export function requireLibraryPath(value) {
  if (typeof value !== 'string' || !value) throw new Error('Ruta de biblioteca inválida');
  const root = fs.realpathSync(downloadsRoot);
  const resolved = path.resolve(value);
  // Resolver enlaces existentes para impedir escapes mediante junctions/symlinks.
  let ancestor = resolved;
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  const actual = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, resolved));
  const relative = path.relative(root, actual);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('La ruta debe estar dentro de la biblioteca');
  }
  return resolved;
}

export function cleanMediaName(value) {
  const result = String(value || '').replace(/[/\\?%*:|"<>\x00-\x1f]/g, '').replace(/\s+/g, '_').replace(/[. ]+$/g, '');
  if (!result || result === '.' || result === '..' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(result)) {
    throw new Error('Nombre de archivo o carpeta inválido');
  }
  return result;
}

export function parseByteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] ? (match[2] ? Math.min(Number(match[2]), size - 1) : size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return null;
  return { start, end };
}

export function requireHttpUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Se requiere una URL HTTP o HTTPS');
  return url;
}
