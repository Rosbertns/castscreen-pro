/**
 * CastScreen Pro - USB & Cable Mirror Controller
 * Gestiona la conexión por cable USB con Depuración activada,
 * control de Scrcpy a 60 FPS, explorador de videos del celular y estados de batería.
 */

class UsbController {
  constructor() {
    this.pollInterval = null;
    this.isMirroring = false;
    this.currentDevice = null;
    this.deviceVideos = [];

    this._cacheDom();
    this._bindEvents();
    this._init();
  }

  _cacheDom() {
    // Pestañas
    this.tabBtnUsb = document.getElementById('tab-btn-usb');
    this.tabBtnPlayer = document.getElementById('tab-btn-player');
    this.tabBtnLibrary = document.getElementById('tab-btn-library');

    this.tabViewUsb = document.getElementById('tab-usb-view');
    this.tabViewPlayer = document.getElementById('tab-player-view');
    this.tabViewLibrary = document.getElementById('tab-library-view');

    // Header Badges
    this.usbStatusBadge = document.getElementById('usb-status-badge');
    this.usbStatusText = document.getElementById('usb-status-text');
    this.usbStatusDot = document.getElementById('usb-status-dot');
    this.usbTabDot = document.getElementById('usb-tab-dot');

    // Tarjeta del Dispositivo
    this.deviceBadge = document.getElementById('usb-device-badge');
    this.noDeviceState = document.getElementById('usb-no-device-state');
    this.connectedState = document.getElementById('usb-device-connected-state');
    this.deviceModelText = document.getElementById('usb-device-model-text');
    this.deviceSerialText = document.getElementById('usb-device-serial-text');
    this.batteryPctText = document.getElementById('usb-battery-pct-text');
    this.batteryBar = document.getElementById('usb-battery-bar');
    this.batteryChargingIndicator = document.getElementById('usb-battery-charging-indicator');
    this.deviceResText = document.getElementById('usb-device-res-text');
    this.deviceOsText = document.getElementById('usb-device-os-text');

    // Opciones de Proyección
    this.selectMirrorRes = document.getElementById('select-mirror-res');
    this.selectMirrorFps = document.getElementById('select-mirror-fps');
    this.selectMirrorBitrate = document.getElementById('select-mirror-bitrate');
    this.toggleScreenOff = document.getElementById('toggle-mirror-screen-off');
    this.toggleAudio = document.getElementById('toggle-mirror-audio');
    this.toggleControl = document.getElementById('toggle-mirror-control');
    this.toggleStayAwake = document.getElementById('toggle-mirror-stay-awake');

    // Botones de Acción
    this.btnLaunchXuper = document.getElementById('btn-launch-xuper');
    this.btnStartMirror = document.getElementById('btn-usb-start-mirror');
    this.btnStopMirror = document.getElementById('btn-usb-stop-mirror');
    this.mirrorStatusBadge = document.getElementById('usb-mirror-status-badge');
    this.btnDetect = document.getElementById('btn-usb-detect');
    this.btnHelp = document.getElementById('btn-usb-help');

    // Herramientas y Archivos
    this.toolsBanner = document.getElementById('usb-tools-banner');
    this.btnDownloadScrcpy = document.getElementById('btn-download-scrcpy');
    this.btnScanFiles = document.getElementById('btn-usb-scan-files');
    this.filesListContainer = document.getElementById('usb-device-files-list');
  }

  _bindEvents() {
    // Cambio a pestaña USB
    this.tabBtnUsb?.addEventListener('click', () => this.switchTab('usb'));
    this.tabBtnPlayer?.addEventListener('click', () => this.switchTab('player'));
    this.tabBtnLibrary?.addEventListener('click', () => this.switchTab('library'));

    // Botón de detección manual
    this.btnDetect?.addEventListener('click', () => {
      this.refreshStatus(/* showToastFeedback */ true);
    });

    // Botón de ayuda para depuración USB
    this.btnHelp?.addEventListener('click', () => {
      const troubleshootingModal = document.getElementById('modal-troubleshooting');
      if (troubleshootingModal) {
        troubleshootingModal.classList.add('active');
      }
    });

    // Descarga de herramientas portables Scrcpy
    this.btnDownloadScrcpy?.addEventListener('click', () => this._downloadTools());

    // Iniciar y Detener Proyección
    this.btnLaunchXuper?.addEventListener('click', () => this._launchXuperTv());
    this.btnStartMirror?.addEventListener('click', () => this._startMirror());
    this.btnStopMirror?.addEventListener('click', () => this._stopMirror());

    // Escanear videos del celular
    this.btnScanFiles?.addEventListener('click', () => this._scanDeviceVideos());
  }

  _init() {
    this.refreshStatus();
    // Sondeo de estado cada 4 segundos
    this.pollInterval = setInterval(() => this.refreshStatus(), 4000);

    // Escuchar mensajes WebSocket si existen
    if (window.wsClient) {
      window.wsClient.on('usb_mirror_state', (data) => {
        this.isMirroring = !!data.isMirroring;
        this._updateMirrorUI();
      });
      window.wsClient.on('usb_tool_completed', () => {
        if (window.showToast) window.showToast('✅ Herramientas Scrcpy y ADB instaladas correctamente', 'success');
        this.refreshStatus();
      });
    }
  }

  switchTab(tabName) {
    const tabBtnClipper = document.getElementById('tab-btn-clipper');
    const tabViewClipper = document.getElementById('tab-clipper-view');

    // Quitar active de botones
    this.tabBtnPlayer?.classList.remove('active');
    this.tabBtnLibrary?.classList.remove('active');
    this.tabBtnUsb?.classList.remove('active');
    tabBtnClipper?.classList.remove('active');

    // Ocultar vistas
    if (this.tabViewPlayer) this.tabViewPlayer.style.display = 'none';
    if (this.tabViewLibrary) this.tabViewLibrary.style.display = 'none';
    if (this.tabViewUsb) this.tabViewUsb.style.display = 'none';
    if (tabViewClipper) tabViewClipper.style.display = 'none';

    if (tabName === 'usb') {
      this.tabBtnUsb?.classList.add('active');
      if (this.tabViewUsb) this.tabViewUsb.style.display = 'block';
      this.refreshStatus();
    } else if (tabName === 'library') {
      this.tabBtnLibrary?.classList.add('active');
      if (this.tabViewLibrary) this.tabViewLibrary.style.display = 'block';
    } else if (tabName === 'clipper') {
      tabBtnClipper?.classList.add('active');
      if (tabViewClipper) tabViewClipper.style.display = 'block';
      window.clipManager?.loadHistory();
    } else {
      this.tabBtnPlayer?.classList.add('active');
      if (this.tabViewPlayer) this.tabViewPlayer.style.display = 'block';
    }
  }

  async refreshStatus(showToastFeedback = false) {
    try {
      const res = await fetch('/api/usb/status');
      if (!res.ok) return;

      const data = await res.json();
      const { tools, devices, selectedDeviceDetails, isMirroring } = data;

      this.isMirroring = isMirroring;
      this._updateMirrorUI();

      // Banner de herramientas
      if (!tools.hasScrcpy && !tools.hasAdb) {
        if (this.toolsBanner) this.toolsBanner.style.display = 'flex';
      } else {
        if (this.toolsBanner) this.toolsBanner.style.display = 'none';
      }

      // Dispositivos conectados
      if (devices && devices.length > 0) {
        const primary = devices[0];
        this.currentDevice = { ...primary, ...(selectedDeviceDetails || {}) };

        // Actualizar Header Badge
        if (this.usbStatusBadge) {
          this.usbStatusBadge.className = 'status-badge online';
        }
        if (this.usbStatusDot) this.usbStatusDot.style.background = 'var(--color-success)';
        if (this.usbTabDot) this.usbTabDot.style.background = 'var(--color-success)';
        if (this.usbStatusText) {
          const batt = selectedDeviceDetails?.battery?.level ? ` (${selectedDeviceDetails.battery.level}%)` : '';
          this.usbStatusText.textContent = `USB: ${primary.model}${batt}`;
        }

        // Actualizar Tarjeta Móvil
        if (this.noDeviceState) this.noDeviceState.style.display = 'none';
        if (this.connectedState) this.connectedState.style.display = 'block';
        if (this.deviceBadge) {
          this.deviceBadge.className = 'status-badge online';
          this.deviceBadge.textContent = 'En Línea (USB)';
        }

        if (this.deviceModelText) this.deviceModelText.textContent = primary.model || 'Android Phone';
        if (this.deviceSerialText) this.deviceSerialText.textContent = `ID: ${primary.serial}`;

        // Protección especial para Infinix / Tecno / Transsion
        const isTranssion = /infinix|tecno|itel|transsion|x6871/i.test(`${primary.model || ''}`);
        if (isTranssion && this.toggleScreenOff) {
          this.toggleScreenOff.checked = false;
          this.toggleScreenOff.disabled = true;
          const descEl = document.getElementById('label-screen-off-desc');
          if (descEl) {
            descEl.textContent = 'Atenuación automática de brillo (Protegido por Infinix)';
          }
        }

        if (selectedDeviceDetails) {
          const { battery, resolution, androidVersion } = selectedDeviceDetails;
          if (battery) {
            const level = battery.level ?? 100;
            if (this.batteryPctText) this.batteryPctText.textContent = `${level}%`;
            if (this.batteryBar) {
              this.batteryBar.style.width = `${level}%`;
              if (level <= 20) this.batteryBar.style.background = 'var(--color-danger)';
              else if (level <= 45) this.batteryBar.style.background = 'var(--color-warning)';
              else this.batteryBar.style.background = 'var(--color-success)';
            }
            if (this.batteryChargingIndicator) {
              this.batteryChargingIndicator.style.display = battery.isCharging ? 'inline' : 'none';
            }
          }

          if (this.deviceResText && resolution) this.deviceResText.textContent = resolution;
          if (this.deviceOsText && androidVersion) this.deviceOsText.textContent = `Android ${androidVersion}`;
        }

        if (showToastFeedback && window.showToast) {
          window.showToast(`📱 Móvil conectado: ${primary.model}`, 'success');
        }
      } else {
        this.currentDevice = null;

        // Header Badge Desconectado
        if (this.usbStatusBadge) {
          this.usbStatusBadge.className = 'status-badge';
        }
        if (this.usbStatusDot) this.usbStatusDot.style.background = '#64748b';
        if (this.usbTabDot) this.usbTabDot.style.background = '#64748b';
        if (this.usbStatusText) this.usbStatusText.textContent = 'USB: Desconectado';

        // Tarjeta Móvil
        if (this.noDeviceState) this.noDeviceState.style.display = 'block';
        if (this.connectedState) this.connectedState.style.display = 'none';
        if (this.deviceBadge) {
          this.deviceBadge.className = 'status-badge';
          this.deviceBadge.textContent = 'Desconectado';
        }

        if (showToastFeedback && window.showToast) {
          window.showToast('ℹ️ No se detectó ningún celular por USB. Verifica que la depuración USB esté activa.', 'info');
        }
      }
    } catch (e) {
      console.warn('[UsbController] Error al consultar status:', e);
    }
  }

  async _launchXuperTv() {
    if (this.isProcessingAction) return;
    if (!this.currentDevice) {
      if (window.showToast) window.showToast('⚠️ Conecta tu celular por USB primero.', 'warning');
      return;
    }

    this.isProcessingAction = true;
    const resolution = this.selectMirrorRes?.value || '1080p';
    const maxFps = parseInt(this.selectMirrorFps?.value || '60', 10);
    const bitRate = this.selectMirrorBitrate?.value || '8M';
    const turnScreenOff = !!this.toggleScreenOff?.checked;
    const forwardAudio = !!this.toggleAudio?.checked;

    if (this.btnLaunchXuper) {
      this.btnLaunchXuper.disabled = true;
      this.btnLaunchXuper.innerHTML = `<span>Abriendo Xuper TV...</span>`;
    }
    if (this.btnStartMirror) this.btnStartMirror.disabled = true;

    try {
      const res = await fetch('/api/usb/launch-app', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serial: this.currentDevice.serial,
          packageName: 'com.msandroid.mobile',
          mirrorOptions: {
            serial: this.currentDevice.serial,
            resolution,
            maxFps,
            bitRate,
            turnScreenOff,
            forwardAudio,
            stayAwake: true,
            noControl: false
          }
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al lanzar Xuper TV');

      this.isMirroring = true;
      this._updateMirrorUI();
      if (window.showToast) {
        window.showToast('🎬 Xuper TV proyectándose en pantalla a 60 FPS con sonido', 'success');
      }
    } catch (e) {
      if (window.showToast) window.showToast(`Error: ${e.message}`, 'error');
    } finally {
      this.isProcessingAction = false;
      if (this.btnLaunchXuper) {
        this.btnLaunchXuper.disabled = false;
        this.btnLaunchXuper.innerHTML = `
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="5 3 19 12 5 21 5 3"></polygon>
          </svg>
          <span>📺 Proyectar App Xuper TV</span>
        `;
      }
      if (this.btnStartMirror) this.btnStartMirror.disabled = false;
    }
  }

  async _startMirror() {
    if (this.isProcessingAction) return;
    this.isProcessingAction = true;

    const resolution = this.selectMirrorRes?.value || '1080p';
    const maxFps = parseInt(this.selectMirrorFps?.value || '60', 10);
    const bitRate = this.selectMirrorBitrate?.value || '8M';
    const turnScreenOff = !!this.toggleScreenOff?.checked;
    const forwardAudio = !!this.toggleAudio?.checked;
    const noControl = !this.toggleControl?.checked;
    const stayAwake = !!this.toggleStayAwake?.checked;

    const payload = {
      serial: this.currentDevice ? this.currentDevice.serial : undefined,
      resolution,
      maxFps,
      bitRate,
      turnScreenOff,
      forwardAudio,
      noControl,
      stayAwake
    };

    if (this.btnStartMirror) {
      this.btnStartMirror.disabled = true;
      this.btnStartMirror.innerHTML = `<span>Iniciando proyección...</span>`;
    }
    if (this.btnLaunchXuper) this.btnLaunchXuper.disabled = true;

    try {
      const res = await fetch('/api/usb/start-mirror', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al iniciar proyección');

      this.isMirroring = true;
      this._updateMirrorUI();
      if (window.showToast) {
        window.showToast(`🚀 Proyección activa a ${resolution} @ ${maxFps}fps`, 'success');
      }
    } catch (err) {
      if (window.showToast) {
        window.showToast(`❌ Error: ${err.message}`, 'error');
      }
    } finally {
      this.isProcessingAction = false;
      if (this.btnStartMirror) {
        this.btnStartMirror.disabled = false;
        this.btnStartMirror.innerHTML = `
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="5 3 19 12 5 21 5 3"></polygon>
          </svg>
          <span>🚀 Iniciar Proyección de Pantalla</span>
        `;
      }
      if (this.btnLaunchXuper) this.btnLaunchXuper.disabled = false;
    }
  }

  async _stopMirror() {
    try {
      const res = await fetch('/api/usb/stop-mirror', { method: 'POST' });
      const data = await res.json();
      this.isMirroring = false;
      this._updateMirrorUI();
      if (window.showToast) {
        window.showToast('⏹ Proyección de pantalla detenida.', 'info');
      }
    } catch (err) {
      console.warn('[UsbController] Error al detener espejo:', err);
    }
  }

  _updateMirrorUI() {
    if (this.isMirroring) {
      if (this.btnStopMirror) this.btnStopMirror.disabled = false;
      if (this.mirrorStatusBadge) {
        this.mirrorStatusBadge.className = 'meta-pill';
        this.mirrorStatusBadge.style.background = 'rgba(16, 185, 129, 0.2)';
        this.mirrorStatusBadge.style.color = 'var(--color-success)';
        this.mirrorStatusBadge.style.border = '1px solid var(--color-success)';
        this.mirrorStatusBadge.textContent = 'En Vivo (60 FPS)';
      }
    } else {
      if (this.btnStopMirror) this.btnStopMirror.disabled = true;
      if (this.mirrorStatusBadge) {
        this.mirrorStatusBadge.className = 'meta-pill';
        this.mirrorStatusBadge.style.background = 'rgba(255, 255, 255, 0.08)';
        this.mirrorStatusBadge.style.color = 'var(--text-muted)';
        this.mirrorStatusBadge.style.border = 'none';
        this.mirrorStatusBadge.textContent = 'Inactivo';
      }
    }
  }

  async _scanDeviceVideos() {
    if (!this.currentDevice) {
      if (window.showToast) window.showToast('⚠️ Conecta tu celular por USB primero para buscar videos.', 'warning');
      return;
    }

    if (this.btnScanFiles) {
      this.btnScanFiles.disabled = true;
      this.btnScanFiles.innerHTML = `<span>Escaneando móvil...</span>`;
    }

    try {
      const res = await fetch(`/api/usb/device-files?serial=${encodeURIComponent(this.currentDevice.serial)}`);
      const files = await res.json();
      this.deviceVideos = files || [];
      this._renderDeviceVideos();

      if (window.showToast) {
        window.showToast(`📂 Se encontraron ${this.deviceVideos.length} videos en tu celular`, 'info');
      }
    } catch (err) {
      console.warn('[UsbController] Error al escanear videos:', err);
      if (window.showToast) window.showToast(`Error al escanear: ${err.message}`, 'error');
    } finally {
      if (this.btnScanFiles) {
        this.btnScanFiles.disabled = false;
        this.btnScanFiles.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="23 4 23 10 17 10"></polyline>
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
          </svg>
          <span>Escanear Videos del Móvil</span>
        `;
      }
    }
  }

  _renderDeviceVideos() {
    if (!this.filesListContainer) return;

    if (!this.deviceVideos || this.deviceVideos.length === 0) {
      this.filesListContainer.innerHTML = `
        <div style="padding: 24px; text-align: center; color: var(--text-dim); font-size: 0.85rem; grid-column: 1 / -1; background: rgba(0, 0, 0, 0.15); border-radius: var(--radius-md);">
          No se encontraron archivos de video (.mp4/.mkv) en las carpetas comunes del teléfono (/Movies, /Download, /DCIM).
        </div>
      `;
      return;
    }

    this.filesListContainer.innerHTML = '';
    this.deviceVideos.forEach((vid, index) => {
      const card = document.createElement('div');
      card.className = 'panel-card';
      card.style.padding = '12px 14px';
      card.style.background = 'rgba(255, 255, 255, 0.03)';
      card.style.display = 'flex';
      card.style.flexDirection = 'column';
      card.style.justifyContent = 'space-between';
      card.style.gap = '10px';

      card.innerHTML = `
        <div>
          <div style="display: flex; align-items: flex-start; gap: 8px; margin-bottom: 4px;">
            <span style="font-size: 1.1rem;">🎬</span>
            <div style="font-weight: 600; font-size: 0.85rem; color: var(--text-main); word-break: break-all; line-height: 1.3;">
              ${window.escapeHtml(vid.name)}
            </div>
          </div>
          <div style="font-size: 0.72rem; color: var(--text-dim); font-family: var(--font-mono);">
            ${vid.folder}
          </div>
        </div>

        <div style="display: flex; gap: 8px;">
          <button class="btn btn-primary btn-play-device-vid" data-index="${index}" style="padding: 6px 12px; font-size: 0.78rem; flex: 1;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="5 3 19 12 5 21 5 3"></polygon>
            </svg>
            <span>Reproducir en PC</span>
          </button>
        </div>
      `;

      this.filesListContainer.appendChild(card);
    });

    // Delegar clics de reproducción
    this.filesListContainer.querySelectorAll('.btn-play-device-vid').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const idx = parseInt(e.currentTarget.getAttribute('data-index'), 10);
        const vid = this.deviceVideos[idx];
        if (vid) this._playDeviceVideo(vid);
      });
    });
  }

  _playDeviceVideo(videoItem) {
    const streamUrl = `/api/usb/stream-device-video?serial=${encodeURIComponent(videoItem.serial)}&path=${encodeURIComponent(videoItem.remotePath)}`;

    // Cambiar al reproductor y cargar el stream
    this.switchTab('player');

    const videoEl = document.getElementById('main-video-player');
    const standbyScreen = document.getElementById('standby-screen');
    const videoTitleEl = document.getElementById('video-title');
    const videoSourceTag = document.getElementById('video-source-tag');

    if (standbyScreen) standbyScreen.classList.add('hidden');
    if (videoTitleEl) videoTitleEl.textContent = videoItem.name;
    if (videoSourceTag) videoSourceTag.textContent = 'ORIGEN: Cable USB Móvil';

    if (videoEl) {
      videoEl.src = streamUrl;
      videoEl.play().catch(e => console.warn('Autoplay error:', e));
    }

    if (window.showToast) {
      window.showToast(`▶ Reproduciendo desde el celular por USB: ${videoItem.name}`, 'success');
    }
  }

  async _downloadTools() {
    if (this.btnDownloadScrcpy) {
      this.btnDownloadScrcpy.disabled = true;
      this.btnDownloadScrcpy.textContent = 'Descargando paquete Scrcpy (40MB)...';
    }

    try {
      const res = await fetch('/api/usb/setup-tools', { method: 'POST' });
      if (res.ok) {
        if (window.showToast) {
          window.showToast('📥 Descarga iniciada en segundo plano. Te avisaremos cuando esté lista.', 'info');
        }
      }
    } catch (e) {
      if (window.showToast) window.showToast(`Error al descargar: ${e.message}`, 'error');
    }
  }
}

// Inicializar cuando el DOM esté listo
document.addEventListener('DOMContentLoaded', () => {
  window.usbController = new UsbController();
});
