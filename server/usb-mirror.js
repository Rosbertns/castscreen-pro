import { spawn, exec, execFile, execSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import http from 'http';
import https from 'https';
import { fileURLToPath } from 'url';
import { EventEmitter } from 'events';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const BIN_DIR = path.join(PROJECT_ROOT, 'bin', 'scrcpy');

/**
 * UsbMirrorManager
 * Administrador de conexión USB, detección ADB, Scrcpy y exploración multimedia del celular.
 */
class UsbMirrorManager extends EventEmitter {
  constructor() {
    super();
    this.activeMirrorProcess = null;
    this.mirrorOptions = {
      resolution: '1080p',
      maxFps: 60,
      bitRate: '8M',
      turnScreenOff: false,
      forwardAudio: true,
      stayAwake: true,
      noControl: false
    };
    this.lastKnownDevices = [];
    this.adbPath = this._locateAdb();
    this.scrcpyPath = this._locateScrcpy();
  }

  /**
   * Localiza el binario de adb.exe
   */
  _locateAdb() {
    // 1. Verificar en bin local del proyecto
    const localAdb = path.join(BIN_DIR, 'adb.exe');
    if (fs.existsSync(localAdb)) return localAdb;

    // 2. Verificar en PATH
    try {
      const output = execSync('where.exe adb', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
      if (output) {
        const firstPath = output.split('\r\n')[0].trim();
        if (fs.existsSync(firstPath)) return firstPath;
      }
    } catch {
      // Ignorar si no está en PATH
    }

    // 3. Verificar en Android SDK estándar de Windows
    const localAppData = process.env.LOCALAPPDATA || '';
    const sdkAdb = path.join(localAppData, 'Android', 'Sdk', 'platform-tools', 'adb.exe');
    if (fs.existsSync(sdkAdb)) return sdkAdb;

    return null;
  }

  /**
   * Localiza el binario de scrcpy.exe
   */
  _locateScrcpy() {
    // 1. Verificar en bin local del proyecto
    const localScrcpy = path.join(BIN_DIR, 'scrcpy.exe');
    if (fs.existsSync(localScrcpy)) return localScrcpy;

    // 2. Verificar en PATH
    try {
      const output = execSync('where.exe scrcpy', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
      if (output) {
        const firstPath = output.split('\r\n')[0].trim();
        if (fs.existsSync(firstPath)) return firstPath;
      }
    } catch {
      // Ignorar si no está en PATH
    }

    return null;
  }

  /**
   * Revalida la presencia de herramientas
   */
  refreshTools() {
    this.adbPath = this._locateAdb();
    this.scrcpyPath = this._locateScrcpy();
    return {
      hasAdb: !!this.adbPath,
      hasScrcpy: !!this.scrcpyPath,
      adbPath: this.adbPath,
      scrcpyPath: this.scrcpyPath
    };
  }

  /**
   * Ejecuta un comando ADB y retorna stdout
   */
  async _execAdb(args) {
    if (!this.adbPath) {
      this.adbPath = this._locateAdb();
      if (!this.adbPath) throw new Error('ADB no encontrado en el sistema ni en bin/scrcpy.');
    }

    return new Promise((resolve, reject) => {
      const argv = [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(match => match[1] ?? match[2] ?? match[3]);
      execFile(this.adbPath, argv, { encoding: 'utf8', timeout: 10000, windowsHide: true }, (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(stderr.trim() || err.message));
        }
        resolve(stdout.trim());
      });
    });
  }

  /**
   * Obtiene la lista de dispositivos conectados por USB o Wi-Fi
   */
  async getConnectedDevices() {
    this.refreshTools();
    if (!this.adbPath) {
      return [];
    }

    try {
      const rawOutput = await this._execAdb('devices -l');
      const lines = rawOutput.split('\n').map(l => l.trim()).filter(Boolean);
      const devices = [];

      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;

        // Formato: serial device product:xxx model:xxx device:xxx transport_id:x
        const parts = line.split(/\s+/);
        if (parts.length < 2) continue;

        const serial = parts[0];
        const status = parts[1]; // device, unauthorized, offline

        let model = 'Dispositivo Android';
        const modelMatch = line.match(/model:([^\s]+)/);
        if (modelMatch) {
          model = modelMatch[1].replace(/_/g, ' ');
        }

        const isUsb = !serial.includes(':'); // Si no tiene IP:puerto es USB

        devices.push({
          serial,
          status,
          model,
          isUsb,
          connectionType: isUsb ? 'USB' : 'Wi-Fi'
        });
      }

      this.lastKnownDevices = devices;
      return devices;
    } catch (err) {
      console.warn('[UsbMirror] Error al listar dispositivos:', err.message);
      return [];
    }
  }

  /**
   * Obtiene detalles avanzados del dispositivo: batería, resolución, versión
   */
  async getDeviceDetails(serial) {
    if (!this.adbPath || !serial) return null;

    try {
      const sFlag = `-s "${serial}"`;

      // Batería
      let battery = { level: 100, isCharging: false, temperature: 0 };
      try {
        const batteryRaw = await this._execAdb(`${sFlag} shell dumpsys battery`);
        const levelMatch = batteryRaw.match(/level:\s*(\d+)/);
        const statusMatch = batteryRaw.match(/status:\s*(\d+)/); // 2 = charging
        const tempMatch = batteryRaw.match(/temperature:\s*(\d+)/);

        if (levelMatch) battery.level = parseInt(levelMatch[1], 10);
        if (statusMatch) battery.isCharging = statusMatch[1] === '2';
        if (tempMatch) battery.temperature = (parseInt(tempMatch[1], 10) / 10).toFixed(1);
      } catch {
        // Fallback si dumpsys requiere permisos
      }

      // Resolución de pantalla física
      let resolution = '1080x2400';
      try {
        const wmRaw = await this._execAdb(`${sFlag} shell wm size`);
        const resMatch = wmRaw.match(/Physical size:\s*(\d+x\d+)/);
        if (resMatch) resolution = resMatch[1];
      } catch {
        // Ignorar
      }

      // Versión de Android
      let androidVersion = '13';
      try {
        androidVersion = await this._execAdb(`${sFlag} shell getprop ro.build.version.release`);
      } catch {
        // Ignorar
      }

      return {
        serial,
        battery,
        resolution,
        androidVersion: androidVersion || 'Android'
      };
    } catch (err) {
      console.warn(`[UsbMirror] Error al obtener detalles de ${serial}:`, err.message);
      return null;
    }
  }

  /**
   * Configura ADB Reverse para que el celular acceda al servidor de CastScreen Pro directamente por USB
   */
  async setupReversePort(serial, port = 3000) {
    if (!this.adbPath) return false;
    try {
      const sFlag = serial ? `-s "${serial}"` : '';
      await this._execAdb(`${sFlag} reverse tcp:${port} tcp:${port}`);
      return true;
    } catch (err) {
      console.warn(`[UsbMirror] No se pudo configurar reverse port ${port}:`, err.message);
      return false;
    }
  }

  /**
   * Lanza una aplicación específica en el dispositivo (ej: Xuper TV)
   */
  async launchApp(serial, packageName = 'com.msandroid.mobile') {
    if (!/^[a-zA-Z][\w]*(?:\.[\w]+)+$/.test(packageName)) throw new Error('Nombre de aplicación inválido');
    if (!this.adbPath) return false;
    try {
      const sFlag = serial ? `-s "${serial}"` : '';
      await this._execAdb(`${sFlag} shell monkey -p ${packageName} -c android.intent.category.LAUNCHER 1`);
      return true;
    } catch (err) {
      console.warn(`[UsbMirror] No se pudo abrir la app ${packageName}:`, err.message);
      return false;
    }
  }

  /**
   * Inicia la proyección de pantalla a 60 FPS con Scrcpy
   */
  async startMirror(options = {}) {
    this.refreshTools();
    if (!this.scrcpyPath) {
      throw new Error('Scrcpy no está instalado o no se encuentra en bin/scrcpy.');
    }

    // Evitar llamadas simultáneas o doble clics rápidos
    if (this.isStarting) {
      console.log('[UsbMirror] Proyección en proceso de inicio. Ignorando solicitud duplicada.');
      return {
        success: true,
        message: 'Iniciando proyección...',
        pid: this.activeMirrorProcess?.pid,
        options: this.mirrorOptions
      };
    }

    // Si ya existe un proceso de Scrcpy activo y respondiendo, reutilizarlo para evitar parpadeos
    if (this.activeMirrorProcess && !this.activeMirrorProcess.killed) {
      console.log(`[UsbMirror] Proyección ya activa con PID ${this.activeMirrorProcess.pid}. Manteniendo ventana abierta.`);
      return {
        success: true,
        alreadyRunning: true,
        pid: this.activeMirrorProcess.pid,
        options: this.mirrorOptions
      };
    }

    this.isStarting = true;

    try {
      const {
        serial,
        resolution = '1080p',
        maxFps = 60,
        bitRate = '8M',
        turnScreenOff = false,
        forwardAudio = true,
        stayAwake = true,
        noControl = false
      } = options;

      const args = [
        '--window-title=CastScreen Pro - Proyección de Pantalla',
        '--always-on-top'
      ];

      if (serial) {
        args.push(`--serial=${serial}`);
      }

      // Resolución
      if (resolution === '1080p') args.push('--max-size=1920');
      else if (resolution === '720p') args.push('--max-size=1280');
      else if (resolution === '480p') args.push('--max-size=854');
      else if (resolution === '1440p') args.push('--max-size=2560');

      // FPS
      if (maxFps) args.push(`--max-fps=${maxFps}`);

      // Bitrate
      if (bitRate) args.push(`--video-bit-rate=${bitRate}`);

      // Detección de dispositivos Transsion (Infinix, Tecno, Itel)
      if (!this.lastKnownDevices.length && this.adbPath) {
        await this.getConnectedDevices();
      }
      const currentDev = this.lastKnownDevices.find(d => d.serial === serial) || this.lastKnownDevices[0];
      const modelName = `${currentDev?.model || ''}`.toLowerCase();
      const isTranssion = /infinix|tecno|itel|transsion|x6871/i.test(modelName);

      // Pantalla del móvil apagada:
      // En Infinix / Tecno el flag nativo --turn-screen-off causa abort del servidor
      // (TranTrancareCtrlNative crash). Se evita el flag y se atenúa el brillo.
      if (turnScreenOff) {
        if (isTranssion) {
          console.log('[UsbMirror] Dispositivo Infinix/Transsion: Se evita --turn-screen-off para prevenir parpadeo o cierre forzado.');
          if (this.adbPath) {
            const sFlag = serial ? `-s "${serial}"` : '';
            this._execAdb(`${sFlag} shell settings put system screen_brightness 1`).catch(() => {});
          }
        } else {
          args.push('--turn-screen-off');
        }
      }

      // Mantener despierto
      if (stayAwake) args.push('--stay-awake');

      // Audio (si es false se desactiva; por defecto activado en PC)
      if (!forwardAudio) args.push('--no-audio');

      // Control de teclado/ratón
      if (noControl) args.push('--no-control');

      console.log(`[UsbMirror] Ejecutando Scrcpy sin parpadeo:`, args.join(' '));

      const proc = spawn(this.scrcpyPath, args, {
        shell: false,
        detached: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });

      this.activeMirrorProcess = proc;
      this.mirrorOptions = { ...this.mirrorOptions, ...options };

      proc.stdout.on('data', (d) => {
        console.log(`[Scrcpy] ${d.toString().trim()}`);
      });

      proc.stderr.on('data', (d) => {
        console.warn(`[Scrcpy Warning] ${d.toString().trim()}`);
      });

      proc.on('error', (err) => {
        console.error('[UsbMirror] Error en proceso Scrcpy:', err);
        if (this.activeMirrorProcess === proc) {
          this.activeMirrorProcess = null;
          this.isStarting = false;
          this.emit('state', { isMirroring: false, error: err.message });
        }
      });

      proc.on('exit', (code, signal) => {
        console.log(`[UsbMirror] Proceso Scrcpy finalizado con código: ${code}`);
        if (this.activeMirrorProcess === proc) {
          this.activeMirrorProcess = null;
          this.isStarting = false;
          this.emit('state', { isMirroring: false });
        }
      });
      await new Promise((resolve, reject) => {
        proc.once('spawn', resolve);
        proc.once('error', reject);
      });

      // Liberar el seguro de inicio tras 1.5s
      setTimeout(() => {
        this.isStarting = false;
      }, 1500);

      return {
        success: true,
        pid: proc.pid,
        options: this.mirrorOptions
      };
    } catch (err) {
      this.isStarting = false;
      throw err;
    }
  }

  /**
   * Detiene la proyección activa
   */
  stopMirror() {
    this.isStarting = false;
    if (this.activeMirrorProcess) {
      try {
        const procToKill = this.activeMirrorProcess;
        this.activeMirrorProcess = null;

        if (process.platform === 'win32') {
          // Intentar cierre elegante primero sin congelar Node
          procToKill.kill('SIGTERM');
          const pid = procToKill.pid;
          if (pid) {
            setTimeout(() => {
              try {
                exec(`taskkill /pid ${pid} /F`, { windowsHide: true }, () => {});
              } catch {}
            }, 500);
          }
        } else {
          procToKill.kill('SIGTERM');
        }
      } catch (err) {
        console.warn('[UsbMirror] Aviso al cerrar Scrcpy:', err.message);
      }
      return { success: true };
    }
    return { success: true, message: 'No había proyección activa' };
  }

  /**
   * Estado actual del motor USB
   */
  async getStatus() {
    const tools = this.refreshTools();
    const devices = await this.getConnectedDevices();
    let selectedDeviceDetails = null;

    if (devices.length > 0) {
      const primaryDevice = devices.find(d => d.status === 'device') || devices[0];
      if (primaryDevice && primaryDevice.status === 'device') {
        selectedDeviceDetails = await this.getDeviceDetails(primaryDevice.serial);
        // Auto reverse port 3000 para navegación directa por cable
        this.setupReversePort(primaryDevice.serial, this.receiverPort || 3000);
      }
    }

    return {
      tools,
      devices,
      selectedDeviceDetails,
      isMirroring: !!(this.activeMirrorProcess && !this.activeMirrorProcess.killed),
      activeOptions: this.mirrorOptions
    };
  }

  /**
   * Escanea videos y capítulos en la memoria del celular conectado
   */
  async listDeviceVideos(serial) {
    if (!this.adbPath) return [];

    const targetSerial = serial || (this.lastKnownDevices[0] ? this.lastKnownDevices[0].serial : null);
    if (!targetSerial) return [];

    const sFlag = `-s "${targetSerial}"`;
    const searchDirs = [
      '/sdcard/Movies',
      '/sdcard/Download',
      '/sdcard/DCIM/Camera',
      '/sdcard/WhatsApp/Media/WhatsApp\\ Video',
      '/sdcard/Android/media'
    ];

    const results = [];
    for (const dir of searchDirs) {
      try {
        // Buscar archivos mp4, mkv, webm, avi
        const cmd = `${sFlag} shell "find ${dir} -maxdepth 3 -type f \\( -name '*.mp4' -o -name '*.mkv' -o -name '*.webm' \\) 2>/dev/null"`;
        const output = await this._execAdb(cmd);
        const paths = output.split('\n').map(p => p.trim()).filter(Boolean);

        for (const filePath of paths) {
          const fileName = path.basename(filePath);
          results.push({
            name: fileName,
            remotePath: filePath,
            folder: path.dirname(filePath),
            serial: targetSerial
          });
        }
      } catch {
        // Continuar con el siguiente directorio
      }
    }

    return results;
  }

  /**
   * Transmite un video almacenado en el celular directamente hacia una respuesta HTTP Express
   */
  streamDeviceVideo(serial, remotePath, res, req) {
    if (typeof remotePath !== 'string' || !remotePath.startsWith('/sdcard/') || /[\r\n\x00]/.test(remotePath)) return res.status(400).json({ error: 'Ruta de video inválida' });
    if (!this.adbPath) {
      return res.status(500).json({ error: 'ADB no disponible' });
    }

    const sFlag = serial ? `-s "${serial}"` : '';
    // Lanzar adb exec-out cat "path"
    const catProc = spawn(this.adbPath, [
      ...(serial ? ['-s', serial] : []),
      'exec-out',
      'cat',
      `'${remotePath.replace(/'/g, "'\\''")}'`
    ], {
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore']
    });

    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'none',
      'Access-Control-Allow-Origin': '*'
    });

    catProc.stdout.pipe(res);

    res.on('close', () => {
      if (!catProc.killed) catProc.kill('SIGTERM');
    });

    catProc.on('error', (err) => {
      console.error('[UsbMirror] Error en streaming de video móvil:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Fallo de streaming' });
      else res.destroy();
    });
  }

  /**
   * Descargador automático del paquete oficial portable de Scrcpy (Win64)
   */
  async downloadOfficialScrcpy(onProgress = () => {}) {
    if (!fs.existsSync(BIN_DIR)) {
      fs.mkdirSync(BIN_DIR, { recursive: true });
    }

    const zipUrl = 'https://github.com/Genymobile/scrcpy/releases/download/v2.7/scrcpy-win64-v2.7.zip';
    const zipPath = path.join(BIN_DIR, 'scrcpy.zip');

    return new Promise((resolve, reject) => {
      const fileStream = fs.createWriteStream(zipPath);
      fileStream.on('error', reject);

      const request = (url, redirects = 0) => {
        if (redirects > 5) { fileStream.destroy(); reject(new Error('Demasiadas redirecciones descargando Scrcpy')); return; }
        const outgoing = https.get(url, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return request(new URL(res.headers.location, url).href, redirects + 1);
          }

          if (res.statusCode !== 200) {
            res.resume();
            fileStream.destroy();
            return reject(new Error(`Error descargando Scrcpy: HTTP ${res.statusCode}`));
          }

          const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
          let downloadedBytes = 0;

          res.on('data', (chunk) => {
            downloadedBytes += chunk.length;
            if (totalBytes > 0) {
              onProgress({
                percentage: Math.round((downloadedBytes / totalBytes) * 100),
                downloadedBytes,
                totalBytes
              });
            }
          });

          res.on('error', err => { fileStream.destroy(); reject(err); });
          res.pipe(fileStream);

          fileStream.on('finish', () => {
            fileStream.close(() => {
              // Descomprimir usando PowerShell Expand-Archive
              try {
                const psCmd = `powershell -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${BIN_DIR}' -Force; Get-ChildItem -Path '${BIN_DIR}\\scrcpy-win64-*\\*' | Move-Item -Destination '${BIN_DIR}' -Force; Remove-Item '${zipPath}' -Force"`;
                exec(psCmd, (err) => {
                  this.refreshTools();
                  if (err) {
                    return reject(new Error('No se pudo descomprimir Scrcpy: ' + err.message));
                  }
                  if (!this.adbPath || !this.scrcpyPath) return reject(new Error('La instalación no contiene ADB y Scrcpy'));
                  resolve({ success: true, message: 'Scrcpy y ADB instalados correctamente' });
                });
              } catch (unzipErr) {
                reject(unzipErr);
              }
            });
          });
        }).on('error', (err) => {
          fileStream.destroy();
          fs.unlink(zipPath, () => {});
          reject(err);
        });
        outgoing.setTimeout(30000, () => outgoing.destroy(new Error('Tiempo agotado descargando Scrcpy')));
      };

      request(zipUrl);
    });
  }
}

export const usbMirrorManager = new UsbMirrorManager();
