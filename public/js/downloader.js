/**
 * Gestor del Panel de Descargas de Video en el Frontend
 * Con soporte para Auto-Resume, Reintentos, y Limpieza
 */
class DownloaderManager {
  constructor() {
    this.downloads = new Map();
    this.container = document.getElementById('downloads-container');
    this.countBadge = document.getElementById('dl-count-badge');

    // Elementos del Modal de Descarga Inteligente
    this.modalDl = document.getElementById('modal-download-naming');
    this.dlDetectionBanner = document.getElementById('dl-detection-banner');
    this.btnDlModeSeries = document.getElementById('btn-dl-mode-series');
    this.btnDlModeCustom = document.getElementById('btn-dl-mode-custom');
    this.panelDlSeries = document.getElementById('dl-panel-series');
    this.panelDlCustom = document.getElementById('dl-panel-custom');
    this.dlSeriesInput = document.getElementById('dl-series-input');
    this.dlSeasonInput = document.getElementById('dl-season-input');
    this.dlEpisodeInput = document.getElementById('dl-episode-input');
    this.dlTitleInput = document.getElementById('dl-title-input');
    this.dlCustomFolderInput = document.getElementById('dl-custom-folder-input');
    this.dlCustomFilenameInput = document.getElementById('dl-custom-filename-input');
    this.dlLivePreview = document.getElementById('dl-live-preview');
    this.dlTargetUrl = document.getElementById('dl-target-url');
    this.dlTargetRawTitle = document.getElementById('dl-target-raw-title');
    this.dlTargetExt = document.getElementById('dl-target-ext');
    this.btnConfirmDl = document.getElementById('btn-confirm-dl-modal');
    this.btnCancelDl = document.getElementById('btn-cancel-dl-modal');
    this.btnCloseDl = document.getElementById('btn-close-download-modal');

    this.currentDlMode = 'series'; // 'series' | 'custom'

    this.initEvents();
    this.initDownloadModal();
  }

  initEvents() {
    if (window.wsClient) {
      window.wsClient.on('init_state', (data) => {
        if (data.downloads && Array.isArray(data.downloads)) {
          data.downloads.forEach((d) => this.downloads.set(d.id, d));
          this.render();
        }
      });

      window.wsClient.on('download_status', (data) => {
        if (data.item) {
          this.downloads.set(data.item.id, data.item);
          this.render();
          if (data.item.status === 'completed') {
            window.showToast?.(`✅ Video descargado: ${data.item.title}`, 'success');
          } else if (data.item.status === 'error') {
            window.showToast?.(`❌ Fallo temporal: ${data.item.error || 'Fallo de red'}`, 'error');
          } else if (data.item.status === 'reconnecting') {
            window.showToast?.(`⚡ Reconectando descarga: ${data.item.title}...`, 'warning');
          }
        }
      });

      window.wsClient.on('download_progress', (data) => {
        if (data.item) {
          this.downloads.set(data.item.id, data.item);
          this.updateProgressItem(data.item);
        }
      });
    }
  }

  initDownloadModal() {
    if (!this.modalDl) return;

    const closeModal = () => this.modalDl.classList.remove('active');
    if (this.btnCancelDl) this.btnCancelDl.addEventListener('click', closeModal);
    if (this.btnCloseDl) this.btnCloseDl.addEventListener('click', closeModal);

    this.modalDl.addEventListener('click', (e) => {
      if (e.target === this.modalDl) closeModal();
    });

    if (this.btnDlModeSeries && this.btnDlModeCustom) {
      this.btnDlModeSeries.addEventListener('click', () => {
        this.currentDlMode = 'series';
        this.btnDlModeSeries.classList.add('active');
        this.btnDlModeCustom.classList.remove('active');
        if (this.panelDlSeries) this.panelDlSeries.style.display = 'flex';
        if (this.panelDlCustom) this.panelDlCustom.style.display = 'none';
        this.updateDlLivePreview();
      });

      this.btnDlModeCustom.addEventListener('click', () => {
        this.currentDlMode = 'custom';
        this.btnDlModeCustom.classList.add('active');
        this.btnDlModeSeries.classList.remove('active');
        if (this.panelDlSeries) this.panelDlSeries.style.display = 'none';
        if (this.panelDlCustom) this.panelDlCustom.style.display = 'flex';
        this.updateDlLivePreview();
      });
    }

    const inputs = [
      this.dlSeriesInput,
      this.dlSeasonInput,
      this.dlEpisodeInput,
      this.dlTitleInput,
      this.dlCustomFolderInput,
      this.dlCustomFilenameInput
    ];
    inputs.forEach((input) => {
      if (input) {
        input.addEventListener('input', () => this.updateDlLivePreview());
      }
    });

    if (this.btnConfirmDl) {
      this.btnConfirmDl.addEventListener('click', async () => {
        const url = this.dlTargetUrl?.value;
        const rawTitle = this.dlTargetRawTitle?.value || 'Video';
        if (!url) {
          window.showToast?.('No hay URL de video válida.', 'error');
          return;
        }

        let options = {};
        if (this.currentDlMode === 'series') {
          const seriesName = this.dlSeriesInput?.value.trim() || 'Series';
          const season = parseInt(this.dlSeasonInput?.value || '1', 10) || 1;
          const epVal = this.dlEpisodeInput?.value ? parseInt(this.dlEpisodeInput.value, 10) : null;
          const episodeTitle = this.dlTitleInput?.value.trim() || '';

          if (epVal === null || isNaN(epVal)) {
            window.showToast?.('Por favor indica el número de capítulo.', 'warning');
            this.dlEpisodeInput?.focus();
            return;
          }

          options = {
            seriesName,
            season,
            episode: epVal,
            episodeTitle,
            isCustom: false
          };
        } else {
          const customFolder = this.dlCustomFolderInput?.value.trim() || 'Peliculas';
          const customFilename = this.dlCustomFilenameInput?.value.trim() || 'Video';
          options = {
            customFolder,
            customFilename,
            isCustom: true
          };
        }

        closeModal();
        await this.triggerDownload(url, rawTitle, options);
      });
    }
  }

  updateDlLivePreview() {
    if (!this.dlLivePreview) return;
    const ext = this.dlTargetExt?.value || '.mp4';

    if (this.currentDlMode === 'series') {
      const series = (this.dlSeriesInput?.value.trim() || 'Series').replace(/[/\\?%*:|"<>]/g, '').replace(/\s+/g, '_');
      const season = parseInt(this.dlSeasonInput?.value || '1', 10) || 1;
      const epVal = this.dlEpisodeInput?.value ? parseInt(this.dlEpisodeInput.value, 10) : null;
      const title = (this.dlTitleInput?.value.trim() || '').replace(/[/\\?%*:|"<>]/g, '').replace(/\s+/g, '_');

      const epStr = (epVal !== null && !isNaN(epVal)) ? String(epVal).padStart(2, '0') : '??';
      const filename = `T${season}_${epStr}${title ? '_' + title : ''}_${series}${ext}`;
      this.dlLivePreview.textContent = `downloads/${series}/${filename}`;
    } else {
      const folder = (this.dlCustomFolderInput?.value.trim() || 'Peliculas').replace(/[/\\?%*:|"<>]/g, '').replace(/\s+/g, '_');
      let filename = (this.dlCustomFilenameInput?.value.trim() || 'Video').replace(/[/\\?%*:|"<>]/g, '').replace(/\s+/g, '_');
      filename = filename.replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '');
      this.dlLivePreview.textContent = `downloads/${folder}/${filename}${ext}`;
    }
  }

  async promptOrStartDownload(videoUrl, videoTitle, forceModal = false) {
    if (!videoUrl) {
      window.showToast?.('No hay ningún video en reproducción para descargar.', 'warning');
      return;
    }

    try {
      // 1. Analizar con el backend qué capítulo y serie se detectan
      const res = await fetch('/api/media/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: videoUrl, title: videoTitle })
      });
      const data = await res.json();
      const analysis = data.analysis || {};
      const existingFolders = data.existingFolders || [];

      // Poblar datalist de carpetas existentes
      const dlDatalist = document.getElementById('datalist-existing-folders');
      if (dlDatalist && Array.isArray(existingFolders)) {
        dlDatalist.innerHTML = existingFolders.map((f) => `<option value="${window.escapeHtml(f)}"></option>`).join('');
      }

      // Si no se forzó el modal y se detectó con total certeza el capítulo y la serie:
      if (!forceModal && analysis.chapterDetected && analysis.seriesDetected) {
        await this.triggerDownload(videoUrl, videoTitle);
        return;
      }

      // De lo contrario (o si se forzó la personalización), abrir el modal para que el usuario defina carpeta y capítulo
      if (!this.modalDl) {
        await this.triggerDownload(videoUrl, videoTitle);
        return;
      }

      if (this.dlTargetUrl) this.dlTargetUrl.value = videoUrl;
      if (this.dlTargetRawTitle) this.dlTargetRawTitle.value = videoTitle;
      const detectedExt = (videoUrl.includes('.m3u8') || videoUrl.includes('m3u8')) ? '.mp4' : (videoUrl.split('?')[0].match(/\.(mp4|mkv|webm|ts|mov|avi)$/i)?.[0] || '.mp4');
      if (this.dlTargetExt) this.dlTargetExt.value = detectedExt;

      // Actualizar mensaje del banner
      if (this.dlDetectionBanner) {
        if (analysis.chapterDetected) {
          this.dlDetectionBanner.className = 'naming-alert-banner success';
          this.dlDetectionBanner.innerHTML = `<span>🟢 Capítulo detectado (Temp. ${analysis.season || 1}, Cap. ${analysis.episode || 1}). Puedes confirmarlo o editar la carpeta y número:</span>`;
        } else {
          this.dlDetectionBanner.className = 'naming-alert-banner';
          this.dlDetectionBanner.innerHTML = `<span>⚠️ No se detectó qué capítulo es automáticamente. Personaliza la carpeta y el número:</span>`;
        }
      }

      // Prellenar campos
      if (this.dlSeriesInput) {
        this.dlSeriesInput.value = (analysis.seriesName && analysis.seriesName !== 'Peliculas' && analysis.seriesName !== 'Series')
          ? analysis.seriesName
          : (window.libraryManager?.inputSeriesName?.value || '');
      }
      if (this.dlSeasonInput) {
        this.dlSeasonInput.value = analysis.season || 1;
      }
      if (this.dlEpisodeInput) {
        this.dlEpisodeInput.value = analysis.episode || '';
      }
      if (this.dlTitleInput) {
        this.dlTitleInput.value = analysis.episodeName || '';
      }
      if (this.dlCustomFolderInput) {
        this.dlCustomFolderInput.value = (analysis.seriesName && analysis.seriesName !== 'Series') ? analysis.seriesName : 'Peliculas';
      }
      if (this.dlCustomFilenameInput) {
        this.dlCustomFilenameInput.value = analysis.formattedFilename || 'Video';
      }

      // Por defecto activar modo Serie
      this.currentDlMode = 'series';
      this.btnDlModeSeries?.classList.add('active');
      this.btnDlModeCustom?.classList.remove('active');
      if (this.panelDlSeries) this.panelDlSeries.style.display = 'flex';
      if (this.panelDlCustom) this.panelDlCustom.style.display = 'none';

      this.updateDlLivePreview();
      this.modalDl.classList.add('active');

      if (!analysis.chapterDetected) {
        setTimeout(() => this.dlEpisodeInput?.focus(), 150);
      }
    } catch (err) {
      console.warn('Error al analizar media:', err);
      this.triggerDownload(videoUrl, videoTitle);
    }
  }

  async triggerDownload(videoUrl, videoTitle, customOptions = null) {
    if (!videoUrl) {
      window.showToast?.('No hay ningún video cargado para descargar.', 'error');
      return;
    }

    try {
      window.showToast?.('Iniciando descarga en segundo plano...', 'info');
      const payload = {
        url: videoUrl,
        title: videoTitle || 'Video_Transmitido',
        ...(customOptions || {})
      };

      const res = await fetch('/api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (data.success && data.item) {
        this.downloads.set(data.item.id, data.item);
        this.render();
        window.showToast?.(`📥 Descargando: ${data.item.filename}`, 'success');
      } else {
        throw new Error(data.error || 'Error al iniciar descarga');
      }
    } catch (err) {
      console.error('[Downloader]', err);
      window.showToast?.(`Error: ${err.message}`, 'error');
    }
  }

  async cancelDownload(id) {
    try {
      await fetch(`/api/download/${id}/cancel`, { method: 'POST' });
      const item = this.downloads.get(id);
      if (item) {
        item.status = 'cancelled';
        this.render();
      }
    } catch (err) {
      console.error('[Downloader Cancel Error]', err);
    }
  }

  async retryDownload(id) {
    try {
      window.showToast?.('Reanudando descarga...', 'info');
      const res = await fetch(`/api/download/${id}/retry`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        const item = this.downloads.get(id);
        if (item) {
          item.status = 'starting';
          item.error = null;
          this.render();
        }
      } else window.showToast?.('La descarga anterior aún se está cerrando. Reintenta en un momento.', 'warning');
    } catch (err) {
      console.error('[Downloader Retry Error]', err);
    }
  }

  async removeDownloadRecord(id) {
    try {
      await fetch(`/api/download/${id}`, { method: 'DELETE' });
      this.downloads.delete(id);
      this.render();
    } catch (err) {
      console.error('[Downloader Remove Error]', err);
    }
  }

  updateProgressItem(item) {
    const card = document.getElementById(`dl-item-${item.id}`);
    if (!card) {
      this.render();
      return;
    }

    const fill = card.querySelector('.dl-item-progress-fill');
    const speedEl = card.querySelector('.dl-item-speed');
    const percentEl = card.querySelector('.dl-item-percent');

    if (fill) fill.style.width = `${item.progress || 0}%`;
    if (speedEl) speedEl.textContent = item.speed || '';
    if (percentEl) percentEl.textContent = `${item.progress || 0}%`;
  }

  render() {
    if (!this.container) return;
    const items = Array.from(this.downloads.values()).reverse();
    const activeCount = items.filter((i) => i.status === 'downloading' || i.status === 'starting' || i.status === 'reconnecting').length;

    if (this.countBadge) {
      this.countBadge.textContent = `${activeCount} activas`;
      this.countBadge.style.color = activeCount > 0 ? 'var(--primary)' : 'inherit';
    }

    if (items.length === 0) {
      this.container.innerHTML = `
        <div style="padding: 16px; text-align: center; color: var(--text-dim); font-size: 0.85rem;">
          No hay descargas en curso. Cuando se transmita un video presiona <strong>"Descargar Video"</strong>.
        </div>`;
      return;
    }

    this.container.innerHTML = items
      .map((item) => {
        const isDone = item.status === 'completed';
        const isError = item.status === 'error';
        const isReconnecting = item.status === 'reconnecting';
        const isCancelled = item.status === 'cancelled';
        const isProgress = item.status === 'downloading' || item.status === 'starting' || isReconnecting;

        let statusText = `${item.progress || 0}%`;
        let statusColor = 'var(--primary)';

        if (isDone) {
          statusText = 'Completado';
          statusColor = '#34d399';
        } else if (isReconnecting) {
          statusText = '⚡ Reanudando...';
          statusColor = '#fbbf24';
        } else if (isError) {
          statusText = 'Error';
          statusColor = '#f87171';
        } else if (isCancelled) {
          statusText = 'Cancelado';
          statusColor = 'var(--text-dim)';
        }

        let progressBg = 'linear-gradient(90deg, #10b981, #00f2fe)';
        if (isError) progressBg = '#f87171';
        else if (isDone) progressBg = '#10b981';
        else if (isReconnecting) progressBg = '#fbbf24';

        return `
        <div class="download-item-card" id="dl-item-${item.id}">
          <div class="dl-item-header">
            <span class="dl-item-title" title="${window.escapeHtml(item.title)}">${window.escapeHtml(item.title)}</span>
            <span class="dl-item-percent" style="font-size: 0.75rem; font-weight: 700; color: ${statusColor}">
              ${statusText}
            </span>
          </div>

          <div class="dl-item-progress-track">
            <div class="dl-item-progress-fill" style="width: ${item.progress || 0}%; background: ${progressBg}"></div>
          </div>

          <div class="dl-item-footer">
            <span class="dl-item-speed" style="font-size: 0.72rem; color: ${isReconnecting ? '#fbbf24' : 'var(--text-muted)'};">
              ${window.escapeHtml(item.error && isReconnecting ? item.error : (item.speed || (isDone ? 'Guardado en downloads/' : '')))}
            </span>
            <div style="display: flex; gap: 6px; align-items: center;">
              ${
                isDone
                  ? `<button class="btn btn-secondary" style="padding: 2px 8px; font-size: 0.7rem;" onclick="window.libraryManager?.switchTab('library')">Ver en Biblioteca</button>
                     <button class="btn btn-secondary btn-icon-only" style="width: 24px; height: 24px; font-size: 0.7rem;" title="Renombrar y organizar archivo" onclick="window.libraryManager?.openRenameModal(${window.htmlJsArg((item.filePath || ''))}, ${window.htmlJsArg((item.filename || item.title || ''))}, ${window.htmlJsArg((item.seriesName || ''))})">✏️</button>`
                  : isProgress
                  ? `<button class="btn btn-secondary" style="padding: 2px 8px; font-size: 0.7rem;" onclick="window.downloaderManager.cancelDownload(${window.htmlJsArg(item.id)})">Cancelar</button>`
                  : isError || isCancelled
                  ? `<button class="btn btn-primary" style="padding: 2px 8px; font-size: 0.7rem;" onclick="window.downloaderManager.retryDownload(${window.htmlJsArg(item.id)})">🔄 Reintentar</button>
                     <button class="btn btn-secondary btn-icon-only" style="width: 22px; height: 22px; font-size: 0.65rem;" title="Quitar" onclick="window.downloaderManager.removeDownloadRecord(${window.htmlJsArg(item.id)})">✕</button>`
                  : ''
              }
            </div>
          </div>
        </div>`;
      })
      .join('');
  }
}

window.downloaderManager = new DownloaderManager();
