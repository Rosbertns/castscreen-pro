/**
 * CastScreen Pro - Clipper & Extractor Dashboard
 * Controlador de Frontend para extracción y recorte de clips de video HD sin pérdida
 */

class ClipExtractorManager {
  constructor() {
    this.tabBtn = document.getElementById('tab-btn-clipper');
    this.tabView = document.getElementById('tab-clipper-view');

    // Elementos del Formulario
    this.inputUrl = document.getElementById('clipper-input-url');
    this.btnPaste = document.getElementById('clipper-btn-paste');
    this.btnAnalyze = document.getElementById('clipper-btn-analyze');
    this.metaBox = document.getElementById('clipper-meta-box');
    this.metaThumb = document.getElementById('clipper-meta-thumb');
    this.metaTitle = document.getElementById('clipper-meta-title');
    this.metaDuration = document.getElementById('clipper-meta-duration');
    this.metaSource = document.getElementById('clipper-meta-source');

    this.inputStart = document.getElementById('clipper-input-start');
    this.inputEnd = document.getElementById('clipper-input-end');
    this.inputFilename = document.getElementById('clipper-input-filename');
    this.liveDurationEl = document.getElementById('clipper-live-duration');
    this.durationChips = document.querySelectorAll('.duration-chip');

    this.btnSubmit = document.getElementById('clipper-btn-submit');
    this.btnSubmitText = document.getElementById('clipper-btn-submit-text');

    // Monitor de Progreso
    this.progressBox = document.getElementById('clipper-progress-box');
    this.statusTitle = document.getElementById('clipper-status-title');
    this.statusPercent = document.getElementById('clipper-status-percent');
    this.progressBarFill = document.getElementById('clipper-progress-bar-fill');
    this.consoleTerminal = document.getElementById('clipper-console-terminal');

    // Resultado y Reproductor
    this.resultBox = document.getElementById('clipper-result-box');
    this.outputVideo = document.getElementById('clipper-output-video');
    this.outputVideo.addEventListener('loadedmetadata', () => {
      document.getElementById('clipper-result-quality').textContent = `${this.outputVideo.videoWidth} × ${this.outputVideo.videoHeight}`;
      this.resultDuration.textContent = this.formatSeconds(this.outputVideo.duration);
    });
    this.outputVideo.addEventListener('error', () => {
      if (!this.outputVideo.getAttribute('src')) return;
      this.clearResult();
      this.statusTitle.textContent = 'No se puede reproducir este archivo. Vuelve a extraer el clip.';
      this.progressBox.style.display = 'block';
      window.showToast?.('El archivo no contiene un video reproducible', 'danger');
    });
    this.resultFilename = document.getElementById('clipper-result-filename');
    this.resultDuration = document.getElementById('clipper-result-duration');
    this.resultPillSize = document.getElementById('clipper-result-pill-size');
    this.btnDirectDownload = document.getElementById('clipper-btn-direct-download');
    this.btnPlayVlc = document.getElementById('clipper-btn-play-vlc');

    // Historial y Carpetas
    this.historyList = document.getElementById('clipper-history-list');
    this.historyCount = document.getElementById('clipper-history-count');
    this.btnOpenFolder = document.getElementById('clipper-btn-open-folder');
    this.btnRefreshHistory = document.getElementById('clipper-btn-refresh-history');

    this.currentClipPath = null;
    this.cachedHistory = [];

    this.initEvents();
  }

  initEvents() {
    this.resultBox.style.display = 'none';
    this.metaBox.style.display = 'none';
    document.getElementById('clipper-use-player')?.addEventListener('click', () => this.usePlayer());
    document.getElementById('btn-quick-clip')?.addEventListener('click', () => {
      if (this.usePlayer()) this.switchTab('clipper');
    });
    document.getElementById('clipper-return-player')?.addEventListener('click', () => this.switchTab('player'));
    for (const [id, input] of [['clipper-mark-start', this.inputStart], ['clipper-mark-end', this.inputEnd]]) {
      document.getElementById(id)?.addEventListener('click', () => {
        const context = window.getPlayerClipContext?.();
        if (!context?.url) { window.showToast?.('Carga un video en el reproductor', 'warning'); return; }
        if (this.playerSource && (context.url !== this.playerSource.url || context.filePath !== this.playerSource.filePath)) {
          window.showToast?.('El video cambió. Pulsa Usar video del reproductor primero.', 'warning'); return;
        }
        if (!this.playerSource && !this.usePlayer()) return;
        input.value = this.formatSeconds(context.position);
        this.updateLiveDuration();
      });
    }
    this.inputUrl?.addEventListener('input', () => { this.playerSource = null; });
    // 1. Navegación por Pestañas
    if (this.tabBtn) {
      this.tabBtn.addEventListener('click', () => {
        this.switchTab('clipper');
        this.loadHistory();
      });
    }

    // 2. Pegar desde el portapapeles
    if (this.btnPaste) {
      this.btnPaste.addEventListener('click', async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (text) {
            this.inputUrl.value = text.trim();
            window.showToast?.('Enlace pegado del portapapeles', 'info');
            this.analyzeVideo();
          }
        } catch (e) {
          window.showToast?.('Permiso de portapapeles denegado', 'warning');
        }
      });
    }

    // 3. Analizar Video
    if (this.btnAnalyze) {
      this.btnAnalyze.addEventListener('click', () => this.analyzeVideo());
    }

    // 4. Cambios en tiempos y cálculo de duración en vivo
    if (this.inputStart && this.inputEnd) {
      this.inputStart.addEventListener('input', () => this.updateLiveDuration());
      this.inputEnd.addEventListener('input', () => this.updateLiveDuration());
    }

    // 5. Chips de duración rápida (+15s, +30s, +1m, etc.)
    this.durationChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        const addSecs = parseInt(chip.getAttribute('data-secs'), 10) || 60;
        this.addDurationToEnd(addSecs);
      });
    });

    // 6. Iniciar Extracción
    if (this.btnSubmit) {
      this.btnSubmit.addEventListener('click', () => this.startExtraction());
    }

    // 7. Acciones de Salida (VLC, Carpeta)
    if (this.btnPlayVlc) {
      this.btnPlayVlc.addEventListener('click', () => {
        if (this.currentClipPath) {
          this.openInVlc(this.currentClipPath);
        }
      });
    }

    if (this.btnOpenFolder) {
      this.btnOpenFolder.addEventListener('click', () => this.openFolder());
    }

    if (this.btnRefreshHistory) {
      this.btnRefreshHistory.addEventListener('click', () => {
        this.loadHistory();
        window.showToast?.('Historial actualizado', 'info');
      });
    }

    // 8. Escuchar eventos de WebSocket
    if (window.wsClient) {
      window.wsClient.on('clip_status', (data) => this.handleClipStatus(data));
      window.wsClient.on('init_state', data => {
        if (data.clipTask) this.handleClipStatus({ task: data.clipTask });
      });
    }

    // Cargar historial inicial
    this.loadHistory();
    this.updateLiveDuration();
  }

  switchTab(tabName) {
    const tabPlayerBtn = document.getElementById('tab-btn-player');
    const tabLibraryBtn = document.getElementById('tab-btn-library');
    const tabUsbBtn = document.getElementById('tab-btn-usb');
    const tabClipperBtn = document.getElementById('tab-btn-clipper');

    const tabPlayerView = document.getElementById('tab-player-view');
    const tabLibraryView = document.getElementById('tab-library-view');
    const tabUsbView = document.getElementById('tab-usb-view');
    const tabClipperView = document.getElementById('tab-clipper-view');

    [tabPlayerBtn, tabLibraryBtn, tabUsbBtn, tabClipperBtn].forEach((btn) => btn?.classList.remove('active'));
    [tabPlayerView, tabLibraryView, tabUsbView, tabClipperView].forEach((view) => {
      if (view) view.style.display = 'none';
    });

    if (tabName === 'clipper') {
      tabClipperBtn?.classList.add('active');
      if (tabClipperView) tabClipperView.style.display = 'block';
    } else if (tabName === 'library') {
      tabLibraryBtn?.classList.add('active');
      if (tabLibraryView) tabLibraryView.style.display = 'block';
      window.libraryManager?.loadLibrary();
    } else if (tabName === 'usb') {
      tabUsbBtn?.classList.add('active');
      if (tabUsbView) tabUsbView.style.display = 'block';
      window.usbController?.refreshStatus();
    } else {
      tabPlayerBtn?.classList.add('active');
      if (tabPlayerView) tabPlayerView.style.display = 'block';
    }
  }

  parseSeconds(timeStr) {
    if (!timeStr) return 0;
    if (!/^\d+(?::[0-5]?\d){0,2}(?:\.\d+)?$/.test(timeStr.toString().trim())) return NaN;
    const parts = timeStr.toString().trim().split(':').map(Number);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  }

  formatSeconds(totalSecs) {
    const s = Math.max(0, Math.floor(totalSecs));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }

  usePlayer() {
    const context = window.getPlayerClipContext?.();
    if (!context?.url) { window.showToast?.('Carga un video primero', 'warning'); return false; }
    this.playerSource = context;
    this.inputUrl.value = context.filePath || context.url;
    this.inputStart.value = this.formatSeconds(context.position);
    this.inputEnd.value = this.formatSeconds(context.duration > 0 ? Math.min(context.duration, context.position + 30) : context.position + 30);
    document.getElementById('clipper-selection-help').textContent = `Video: ${context.title}. Ajusta el final o elige una duración rápida; después pulsa Extraer clip.`;
    this.updateLiveDuration();
    return true;
  }

  updateLiveDuration() {
    const s = this.parseSeconds(this.inputStart?.value || '0');
    const e = this.parseSeconds(this.inputEnd?.value || '0');
    const diff = e - s;

    if (diff > 0) {
      const formatted = this.formatSeconds(diff);
      this.liveDurationEl.textContent = `${formatted} (${diff}s)`;
      this.liveDurationEl.style.color = 'var(--primary)';
    } else {
      this.liveDurationEl.textContent = 'Fin debe ser > Inicio';
      this.liveDurationEl.style.color = 'var(--color-danger)';
    }
  }

  addDurationToEnd(seconds) {
    const s = this.parseSeconds(this.inputStart?.value || '0');
    if (!Number.isFinite(s)) { window.showToast?.('Escribe un inicio válido', 'warning'); return; }
    const newEnd = this.playerSource?.duration > 0 ? Math.min(this.playerSource.duration, s + seconds) : s + seconds;
    this.inputEnd.value = this.formatSeconds(newEnd);
    this.updateLiveDuration();
  }

  async analyzeVideo() {
    const url = (this.inputUrl?.value || '').trim();
    if (!url) {
      window.showToast?.('Ingresa una URL de video para analizar', 'warning');
      return;
    }

    this.btnAnalyze.disabled = true;
    this.metaBox.style.display = 'flex';
    this.btnAnalyze.innerHTML = `<span>Analizando...</span>`;
    this.metaTitle.textContent = 'Analizando información y metadatos con yt-dlp...';

    try {
      const res = await fetch('/api/clip/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo analizar el video');
      }

      const info = data.info;
      this.metaTitle.textContent = info.title || 'Video detectado';
      this.metaDuration.textContent = `Duración total: ${info.duration_str}`;
      this.metaSource.textContent = info.extractor || (info.is_live_vod ? 'Live VOD (DASH)' : 'Web Video');

      if (info.thumbnail && this.metaThumb) {
        this.metaThumb.src = info.thumbnail;
        this.metaThumb.style.display = 'block';
      }

      // Sugerir nombre de archivo automático
      if (!this.inputFilename.value) {
        const cleanTitle = (info.title || 'clip').replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 30);
        this.inputFilename.value = `clip_${cleanTitle}`;
      }

      window.showToast?.('Información del video obtenida', 'success');
    } catch (err) {
      this.metaTitle.textContent = 'Error al analizar video';
      window.showToast?.(err.message, 'danger');
    } finally {
      this.btnAnalyze.disabled = false;
      this.btnAnalyze.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
        <span>Analizar</span>
      `;
    }
  }

  async startExtraction() {
    const url = (this.inputUrl?.value || '').trim();
    const start = (this.inputStart?.value || '').trim();
    const end = (this.inputEnd?.value || '').trim();
    const filename = (this.inputFilename?.value || '').trim();

    if (!url || !start || !end) {
      window.showToast?.('Completa la URL, el tiempo de inicio y el tiempo de fin', 'warning');
      return;
    }

    const startSec = this.parseSeconds(start);
    const endSec = this.parseSeconds(end);

    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
      window.showToast?.('El tiempo de fin debe ser mayor al de inicio', 'warning');
      return;
    }

    this.btnSubmit.disabled = true;
    this.clearResult();
    this.btnSubmitText.textContent = 'EXTRAYENDO CLIP...';

    // Mostrar monitor de progreso
    this.progressBox.style.display = 'block';
    this.progressBarFill.style.width = '5%';
    this.statusPercent.textContent = '5%';
    this.statusTitle.textContent = 'Conectando con el motor...';
    this.consoleTerminal.textContent = `[${new Date().toLocaleTimeString()}] Iniciando extracción de ${start} a ${end}...\n`;

    try {
      const res = await fetch('/api/clip/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: this.playerSource?.filePath ? undefined : url, filePath: this.playerSource?.filePath, start, end, filename })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Error al iniciar extracción');
      }

      window.showToast?.('Tarea de extracción en marcha...', 'info');
    } catch (err) {
      this.btnSubmit.disabled = false;
      this.btnSubmitText.textContent = 'EXTRAER CLIP EN ALTA CALIDAD';
      this.statusTitle.textContent = 'Error en extracción';
      this.consoleTerminal.textContent += `\n[ERROR] ${err.message}\n`;
      window.showToast?.(err.message, 'danger');
    }
  }

  handleClipStatus(data) {
    const task = data.task;
    if (!task) return;
    if (task.status === 'running') {
      this.clearResult();
      this.btnSubmit.disabled = true;
      this.progressBox.style.display = 'block';
      this.btnSubmitText.textContent = 'EXTRAYENDO CLIP...';
    }

    if (task.percent !== undefined) {
      this.progressBarFill.style.width = `${task.percent}%`;
      this.statusPercent.textContent = `${task.percent}%`;
    }

    if (task.message) {
      this.statusTitle.textContent = task.message;
    }

    if (task.logs && task.logs.length > 0) {
      this.consoleTerminal.textContent = task.logs.join('\n');
      this.consoleTerminal.scrollTop = this.consoleTerminal.scrollHeight;
    }

    if (task.status === 'completed') {
      this.btnSubmit.disabled = false;
      this.btnSubmitText.textContent = 'EXTRAER OTRO CLIP';
      this.currentClipPath = task.outputPath;

      // Actualizar reproductor de salida
      this.resultBox.style.display = 'block';
      this.outputVideo.src = `${task.webUrl}?t=${Date.now()}`;
      this.resultFilename.textContent = task.outFilename;
      this.resultDuration.textContent = this.formatSeconds(task.duration || 0);
      document.getElementById('clipper-result-quality').textContent = task.width && task.height ? `${task.width} × ${task.height}` : 'Comprobando…';
      this.resultPillSize.textContent = `${task.sizeMb || 0} MB`;
      this.btnDirectDownload.href = task.webUrl;
      this.btnDirectDownload.setAttribute('download', task.outFilename);

      window.showToast?.('¡Clip extraído y listo para reproducir!', 'success');
      this.loadHistory();
      window.libraryManager?.loadLibrary();
    } else if (task.status === 'error') {
      this.clearResult();
      this.progressBox.style.display = 'block';
      this.btnSubmit.disabled = false;
      this.btnSubmitText.textContent = 'REINTENTAR EXTRACCIÓN';
      this.statusTitle.textContent = `Fallo: ${task.error || 'Error desconocido'}`;
      window.showToast?.(`Error al procesar clip: ${task.error}`, 'danger');
    }
  }

  async loadHistory() {
    try {
      const res = await fetch('/api/clip/history');
      const items = await res.json();
      this.cachedHistory = items || [];
      this.renderHistory();
    } catch (err) {
      console.warn('[Clip History Error]', err);
    }
  }

  clearResult() {
    this.resultBox.style.display = 'none';
    this.currentClipPath = null;
    this.outputVideo.pause();
    this.outputVideo.removeAttribute('src');
    this.outputVideo.load();
    this.btnDirectDownload.removeAttribute('href');
    document.getElementById('clipper-result-quality').textContent = '—';
  }

  renderHistory() {
    if (!this.historyList) return;
    this.historyCount.textContent = this.cachedHistory.length;

    if (this.cachedHistory.length === 0) {
      this.historyList.innerHTML = `
        <div style="padding: 20px; text-align: center; color: var(--text-dim); font-size: 0.85rem;">
          No hay clips recortados aún. Los clips que extraigas aparecerán aquí.
        </div>
      `;
      return;
    }

    this.historyList.innerHTML = this.cachedHistory
      .map(
        (clip) => `
        <div style="background: rgba(0, 0, 0, 0.25); border: 1px solid var(--border-glass); border-radius: 8px; padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 12px;">
          <div style="min-width: 0; flex: 1;">
            <div style="font-size: 0.85rem; font-weight: 600; color: var(--text-main); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
              ${window.escapeHtml(clip.filename)}
            </div>
            <div style="font-size: 0.72rem; color: var(--text-dim); margin-top: 2px;">
              ${clip.valid === false ? window.escapeHtml(clip.error) : `${clip.sizeMb} MB • Guardado en downloads/Clips/`}
            </div>
          </div>
          <div style="display: ${clip.valid === false ? 'none' : 'flex'}; gap: 6px; align-items: center;">
            <button class="btn btn-secondary btn-icon-only" title="Cargar en reproductor" style="width: 28px; height: 28px; padding: 0;" onclick="window.clipManager?.loadClipToPlayer(${window.htmlJsArg(clip.webUrl)}, ${window.htmlJsArg(clip.filename)}, ${window.htmlJsArg(clip.sizeMb)})">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                <polygon points="5 3 19 12 5 21 5 3"></polygon>
              </svg>
            </button>
            <button class="btn btn-secondary btn-icon-only" title="Abrir en VLC de Windows" style="width: 28px; height: 28px; padding: 0;" onclick="window.clipManager?.openInVlc(${window.htmlJsArg(clip.filePath)})">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
                <line x1="8" y1="21" x2="16" y2="21"></line>
                <line x1="12" y1="17" x2="12" y2="21"></line>
              </svg>
            </button>
            <a href="${clip.webUrl}" download="${window.escapeHtml(clip.filename)}" class="btn btn-secondary btn-icon-only" title="Descargar archivo" style="width: 28px; height: 28px; padding: 0; display: inline-flex; align-items: center; justify-content: center; text-decoration: none;">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                <polyline points="7 10 12 15 17 10"></polyline>
                <line x1="12" y1="15" x2="12" y2="3"></line>
              </svg>
            </a>
          </div>
        </div>
      `
      )
      .join('');
  }

  loadClipToPlayer(webUrl, filename, sizeMb) {
    const clip = this.cachedHistory.find(item => item.webUrl === webUrl);
    if (clip?.valid === false) return;
    this.resultBox.style.display = 'block';
    this.currentClipPath = clip?.filePath || null;
    this.resultDuration.textContent = clip?.duration ? this.formatSeconds(clip.duration) : '—';
    document.getElementById('clipper-result-quality').textContent = 'Comprobando…';
    this.outputVideo.src = webUrl;
    this.resultFilename.textContent = filename;
    this.resultPillSize.textContent = `${sizeMb} MB`;
    this.btnDirectDownload.href = webUrl;
    this.btnDirectDownload.setAttribute('download', filename);
    this.outputVideo.play().catch(() => {});
    window.showToast?.(`Reproduciendo: ${filename}`, 'info');
  }

  async openInVlc(filePath) {
    try {
      const res = await fetch('/api/library/open-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath })
      });
      const data = await res.json();
      if (data.success) {
        window.showToast?.(data.message || 'Abriendo en VLC...', 'info');
      } else {
        window.showToast?.(data.error || 'No se pudo abrir VLC', 'warning');
      }
    } catch (e) {
      window.showToast?.('Error al invocar reproductor de Windows', 'danger');
    }
  }

  async openFolder() {
    try {
      const res = await fetch('/api/clip/open-folder', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        window.showToast?.('Carpeta de clips abierta en el Explorador', 'success');
      }
    } catch (e) {
      window.showToast?.('Error al abrir carpeta', 'danger');
    }
  }
}

// Inicializar globalmente
document.addEventListener('DOMContentLoaded', () => {
  window.clipManager = new ClipExtractorManager();
});
