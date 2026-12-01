/**
 * CastScreen Pro - Gestor de Biblioteca de Series y Películas
 * Manejo de pestañas, visualización de carpetas, episodios T1_1, renombrado en caliente y reproducción externa
 */

class LibraryManager {
  constructor() {
    this.tabPlayerBtn = document.getElementById('tab-btn-player');
    this.tabLibraryBtn = document.getElementById('tab-btn-library');
    this.tabPlayerView = document.getElementById('tab-player-view');
    this.tabLibraryView = document.getElementById('tab-library-view');
    this.libraryGrid = document.getElementById('library-series-grid');
    this.badgeCount = document.getElementById('library-badge-count');
    this.statSeries = document.getElementById('lib-total-series');
    this.statEpisodes = document.getElementById('lib-total-episodes');
    this.statSize = document.getElementById('lib-total-size');
    this.btnOpenFolder = document.getElementById('btn-open-downloads-folder');
    this.btnRefresh = document.getElementById('btn-refresh-library');

    // Buscador y Selector de Vista en la Biblioteca
    this.searchInput = document.getElementById('lib-search-input');
    this.btnViewList = document.getElementById('btn-view-list');
    this.btnViewGrid = document.getElementById('btn-view-grid');
    this.cachedItems = [];
    this.searchQuery = '';

    // Elementos de contexto de serie
    this.displayActiveSeries = document.getElementById('display-active-series');
    this.inputSeriesName = document.getElementById('input-series-name');
    this.selectSeriesSeason = document.getElementById('select-series-season');
    this.btnSaveSeriesContext = document.getElementById('btn-save-series-context');
    this.btnClearSeriesContext = document.getElementById('btn-clear-series-context');

    // Elementos de modal de renombrado de video
    this.modalRename = document.getElementById('modal-rename');
    this.btnRenameModeSeries = document.getElementById('btn-rename-mode-series');
    this.btnRenameModeCustom = document.getElementById('btn-rename-mode-custom');
    this.panelRenameSeries = document.getElementById('rename-panel-series');
    this.panelRenameCustom = document.getElementById('rename-panel-custom');
    this.renameSeriesInput = document.getElementById('rename-series-input');
    this.renameSeasonInput = document.getElementById('rename-season-input');
    this.renameEpisodeInput = document.getElementById('rename-episode-input');
    this.renameTitleInput = document.getElementById('rename-title-input');
    this.renameCustomFolderInput = document.getElementById('rename-custom-folder-input');
    this.renameCustomFilenameInput = document.getElementById('rename-custom-filename-input');
    this.renameLivePreview = document.getElementById('rename-live-preview');
    this.renameTargetFilePath = document.getElementById('rename-target-filepath');
    this.renameTargetExt = document.getElementById('rename-target-ext');
    this.btnConfirmRename = document.getElementById('btn-confirm-rename');
    this.btnCancelRename = document.getElementById('btn-cancel-rename');
    this.btnCloseRenameModal = document.getElementById('btn-close-rename-modal');

    this.currentRenameMode = 'series'; // 'series' | 'custom'

    // Elementos de modal de renombrado de carpeta de serie
    this.modalRenameFolder = document.getElementById('modal-rename-folder');
    this.renameFolderCurrentName = document.getElementById('rename-folder-current-name');
    this.renameFolderNewNameInput = document.getElementById('rename-folder-new-name-input');
    this.renameFolderTargetPath = document.getElementById('rename-folder-target-path');
    this.btnConfirmRenameFolder = document.getElementById('btn-confirm-rename-folder');
    this.btnCancelRenameFolder = document.getElementById('btn-cancel-rename-folder');
    this.btnCloseRenameFolderModal = document.getElementById('btn-close-rename-folder-modal');

    this.initEvents();
    this.initSeriesContext();
    this.initRenameModal();
  }

  initEvents() {
    if (this.tabPlayerBtn && this.tabLibraryBtn) {
      this.tabPlayerBtn.addEventListener('click', () => this.switchTab('player'));
      this.tabLibraryBtn.addEventListener('click', () => {
        this.switchTab('library');
        this.loadLibrary();
      });
    }

    if (this.btnRefresh) {
      this.btnRefresh.addEventListener('click', () => {
        window.showToast?.('Actualizando biblioteca de series...', 'info');
        this.loadLibrary();
      });
    }

    if (this.btnOpenFolder) {
      this.btnOpenFolder.addEventListener('click', () => this.openFolderInExplorer());
    }

    if (this.searchInput) {
      this.searchInput.addEventListener('input', (e) => {
        this.searchQuery = (e.target.value || '').toLowerCase().trim();
        this.filterAndRender();
      });
    }

    if (this.btnViewList && this.btnViewGrid) {
      this.btnViewList.addEventListener('click', () => {
        this.btnViewList.classList.add('active');
        this.btnViewGrid.classList.remove('active');
        this.libraryGrid?.classList.remove('grid-mode');
      });

      this.btnViewGrid.addEventListener('click', () => {
        this.btnViewGrid.classList.add('active');
        this.btnViewList.classList.remove('active');
        this.libraryGrid?.classList.add('grid-mode');
      });
    }

    // Cargar biblioteca inicial en segundo plano
    this.loadLibrary();

    // Actualizar biblioteca si websocket notifica descarga completada o actualización
    if (window.wsClient) {
      window.wsClient.on('download_status', (data) => {
        if (data.item && data.item.status === 'completed') {
          this.loadLibrary();
        }
      });
      window.wsClient.on('library_updated', () => {
        this.loadLibrary();
      });
      window.wsClient.on('series_context', (data) => {
        if (data && data.context) {
          this.applySeriesContextToUI(data.context);
        }
      });
    }
  }

  async initSeriesContext() {
    try {
      const res = await fetch('/api/series-context');
      const ctx = await res.json();
      this.applySeriesContextToUI(ctx);
    } catch (e) {
      console.warn('Error al cargar contexto de serie:', e);
    }

    if (this.btnSaveSeriesContext) {
      this.btnSaveSeriesContext.addEventListener('click', async () => {
        const seriesName = this.inputSeriesName?.value.trim() || '';
        const season = parseInt(this.selectSeriesSeason?.value || '1', 10);

        try {
          const res = await fetch('/api/series-context', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ seriesName, season })
          });
          const data = await res.json();
          if (data.success) {
            this.applySeriesContextToUI(data.context);
            window.showToast?.(seriesName ? `📺 Serie fijada: ${seriesName} (Temp. ${season})` : 'Modo automático activado', 'success');
          }
        } catch (err) {
          window.showToast?.('Error al guardar serie', 'error');
        }
      });
    }

    if (this.btnClearSeriesContext) {
      this.btnClearSeriesContext.addEventListener('click', async () => {
        if (this.inputSeriesName) this.inputSeriesName.value = '';
        if (this.selectSeriesSeason) this.selectSeriesSeason.value = '1';
        try {
          const res = await fetch('/api/series-context', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ seriesName: '', season: 1 })
          });
          const data = await res.json();
          this.applySeriesContextToUI(data.context);
          window.showToast?.('🧹 Modo de auto-detección activado', 'info');
        } catch (err) {}
      });
    }
  }

  applySeriesContextToUI(ctx) {
    if (!ctx) return;
    if (this.displayActiveSeries) {
      if (ctx.seriesName) {
        this.displayActiveSeries.textContent = `${ctx.seriesName} (Temp. ${ctx.season || 1})`;
        this.displayActiveSeries.style.color = '#38ef7d';
      } else {
        this.displayActiveSeries.textContent = 'Detección Automática';
        this.displayActiveSeries.style.color = 'var(--accent-cyan)';
      }
    }
    if (this.inputSeriesName && ctx.seriesName && !this.inputSeriesName.value) {
      this.inputSeriesName.value = ctx.seriesName;
    }
    if (this.selectSeriesSeason && ctx.season) {
      this.selectSeriesSeason.value = String(ctx.season);
    }
  }

  initRenameModal() {
    if (!this.modalRename) return;

    const closeModal = () => this.modalRename.classList.remove('active');
    if (this.btnCancelRename) this.btnCancelRename.addEventListener('click', closeModal);
    if (this.btnCloseRenameModal) this.btnCloseRenameModal.addEventListener('click', closeModal);

    this.modalRename.addEventListener('click', (e) => {
      if (e.target === this.modalRename) closeModal();
    });

    if (this.btnRenameModeSeries && this.btnRenameModeCustom) {
      this.btnRenameModeSeries.addEventListener('click', () => {
        this.currentRenameMode = 'series';
        this.btnRenameModeSeries.classList.add('active');
        this.btnRenameModeCustom.classList.remove('active');
        if (this.panelRenameSeries) this.panelRenameSeries.style.display = 'flex';
        if (this.panelRenameCustom) this.panelRenameCustom.style.display = 'none';
        this.updateRenameLivePreview();
      });

      this.btnRenameModeCustom.addEventListener('click', () => {
        this.currentRenameMode = 'custom';
        this.btnRenameModeCustom.classList.add('active');
        this.btnRenameModeSeries.classList.remove('active');
        if (this.panelRenameSeries) this.panelRenameSeries.style.display = 'none';
        if (this.panelRenameCustom) this.panelRenameCustom.style.display = 'flex';
        this.updateRenameLivePreview();
      });
    }

    const inputs = [
      this.renameSeriesInput,
      this.renameSeasonInput,
      this.renameEpisodeInput,
      this.renameTitleInput,
      this.renameCustomFolderInput,
      this.renameCustomFilenameInput
    ];
    inputs.forEach((input) => {
      if (input) {
        input.addEventListener('input', () => this.updateRenameLivePreview());
      }
    });

    if (this.btnConfirmRename) {
      this.btnConfirmRename.addEventListener('click', async () => {
        const filePath = this.renameTargetFilePath?.value;
        if (!filePath) return;

        let payload = { filePath };
        if (this.currentRenameMode === 'series') {
          const seriesName = this.renameSeriesInput?.value.trim() || 'Series';
          const season = parseInt(this.renameSeasonInput?.value || '1', 10) || 1;
          const episode = this.renameEpisodeInput?.value ? parseInt(this.renameEpisodeInput.value, 10) : null;
          const episodeTitle = this.renameTitleInput?.value.trim() || '';

          if (episode === null || isNaN(episode)) {
            window.showToast?.('Por favor ingresa el número de capítulo.', 'warning');
            this.renameEpisodeInput?.focus();
            return;
          }

          payload.seriesName = seriesName;
          payload.season = season;
          payload.episode = episode;
          payload.episodeTitle = episodeTitle;
          payload.isCustom = false;
        } else {
          const targetFolder = this.renameCustomFolderInput?.value.trim() || '';
          const targetFilename = this.renameCustomFilenameInput?.value.trim() || '';
          if (!targetFilename) {
            window.showToast?.('Por favor ingresa el nombre del archivo.', 'warning');
            this.renameCustomFilenameInput?.focus();
            return;
          }

          payload.targetFolder = targetFolder;
          payload.targetFilename = targetFilename;
          payload.isCustom = true;
        }

        try {
          const res = await fetch('/api/library/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          const data = await res.json();
          if (data.success) {
            window.showToast?.(`✅ Renombrado a: ${data.newFilename}`, 'success');
            closeModal();
            this.loadLibrary();
          } else {
            window.showToast?.(data.error || 'Error al renombrar', 'error');
          }
        } catch (err) {
          window.showToast?.(err.message || 'Error de conexión', 'error');
        }
      });
    }

    // Modal de renombramiento de carpeta completa
    if (this.modalRenameFolder) {
      const closeFolderModal = () => this.modalRenameFolder.classList.remove('active');
      if (this.btnCancelRenameFolder) this.btnCancelRenameFolder.addEventListener('click', closeFolderModal);
      if (this.btnCloseRenameFolderModal) this.btnCloseRenameFolderModal.addEventListener('click', closeFolderModal);

      this.modalRenameFolder.addEventListener('click', (e) => {
        if (e.target === this.modalRenameFolder) closeFolderModal();
      });

      if (this.btnConfirmRenameFolder) {
        this.btnConfirmRenameFolder.addEventListener('click', async () => {
          const oldFolderPath = this.renameFolderTargetPath?.value;
          const newFolderName = this.renameFolderNewNameInput?.value.trim();
          if (!oldFolderPath || !newFolderName) {
            window.showToast?.('Por favor ingresa el nuevo nombre de la carpeta.', 'warning');
            return;
          }

          try {
            const res = await fetch('/api/library/rename-folder', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ oldFolderPath, newFolderName })
            });
            const data = await res.json();
            if (data.success) {
              window.showToast?.(`📁 Carpeta renombrada a: "${data.newFolderName}"`, 'success');
              closeFolderModal();
              this.loadLibrary();
            } else {
              window.showToast?.(data.error || 'Error al renombrar carpeta', 'error');
            }
          } catch (err) {
            window.showToast?.(err.message || 'Error de conexión', 'error');
          }
        });
      }
    }
  }

  updateRenameLivePreview() {
    if (!this.renameLivePreview) return;
    const ext = this.renameTargetExt?.value || '.mp4';

    if (this.currentRenameMode === 'series') {
      const series = (this.renameSeriesInput?.value.trim() || 'Series').replace(/[/\\?%*:|"<>]/g, '').replace(/\s+/g, '_');
      const season = parseInt(this.renameSeasonInput?.value || '1', 10) || 1;
      const epVal = this.renameEpisodeInput?.value ? parseInt(this.renameEpisodeInput.value, 10) : null;
      const title = (this.renameTitleInput?.value.trim() || '').replace(/[/\\?%*:|"<>]/g, '').replace(/\s+/g, '_');

      const epStr = (epVal !== null && !isNaN(epVal)) ? String(epVal).padStart(2, '0') : '??';
      const filename = `T${season}_${epStr}${title ? '_' + title : ''}_${series}${ext}`;
      this.renameLivePreview.textContent = `downloads/${series}/${filename}`;
    } else {
      const folder = (this.renameCustomFolderInput?.value.trim() || '').replace(/[/\\?%*:|"<>]/g, '').replace(/\s+/g, '_');
      let filename = (this.renameCustomFilenameInput?.value.trim() || 'Video').replace(/[/\\?%*:|"<>]/g, '').replace(/\s+/g, '_');
      filename = filename.replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '');
      const folderPart = folder ? `${folder}/` : '';
      this.renameLivePreview.textContent = `downloads/${folderPart}${filename}${ext}`;
    }
  }

  async openRenameModal(filePath, currentName = '', currentSeries = '') {
    if (!this.modalRename) return;

    // Obtener carpetas existentes para el datalist
    try {
      const foldersRes = await fetch('/api/library/folders');
      const folders = await foldersRes.json();
      const datalist = document.getElementById('datalist-existing-folders');
      if (datalist && Array.isArray(folders)) {
        datalist.innerHTML = folders.map((f) => `<option value="${window.escapeHtml(f)}"></option>`).join('');
      }
    } catch (e) {}

    const extMatch = currentName.match(/\.(mp4|mkv|webm|ts|mov|avi)$/i);
    const ext = extMatch ? extMatch[0] : '.mp4';
    if (this.renameTargetExt) this.renameTargetExt.value = ext;
    if (this.renameTargetFilePath) this.renameTargetFilePath.value = filePath;

    const nameWithoutExt = currentName.replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '');

    // Intentar deducir temporada, capítulo y título del nombre actual
    let season = 1;
    let episode = '';
    let epTitle = '';
    let isSeriesPattern = false;

    const tMatch = nameWithoutExt.match(/^T(\d+)_(\d+)(?:_(.*?))?_(.+)$/i)
                || nameWithoutExt.match(/S(\d+)E(\d+)/i)
                || nameWithoutExt.match(/(\d+)x(\d+)/i);

    if (tMatch) {
      isSeriesPattern = true;
      season = parseInt(tMatch[1], 10) || 1;
      episode = parseInt(tMatch[2], 10) || '';
      if (tMatch[3]) epTitle = tMatch[3].replace(/_/g, ' ').trim();
    } else {
      const epMatch = nameWithoutExt.match(/(?:capitulo|cap|episodio|ep|e)_?0*(\d+)/i);
      if (epMatch) {
        isSeriesPattern = true;
        episode = parseInt(epMatch[1], 10);
      }
    }

    const cleanSeriesVal = (currentSeries && currentSeries !== 'Peliculas' && currentSeries !== 'Series') ? currentSeries : '';
    if (this.renameSeriesInput) this.renameSeriesInput.value = cleanSeriesVal;
    if (this.renameSeasonInput) this.renameSeasonInput.value = season || 1;
    if (this.renameEpisodeInput) this.renameEpisodeInput.value = episode || '';
    if (this.renameTitleInput) this.renameTitleInput.value = epTitle;

    if (this.renameCustomFolderInput) this.renameCustomFolderInput.value = cleanSeriesVal || (currentSeries === 'Peliculas' ? 'Peliculas' : '');
    if (this.renameCustomFilenameInput) this.renameCustomFilenameInput.value = nameWithoutExt;

    // Si coincide con patrón de serie o tiene serie, seleccionar modo serie; si no, personalizado
    if (isSeriesPattern || (currentSeries && currentSeries !== 'Peliculas')) {
      this.currentRenameMode = 'series';
      this.btnRenameModeSeries?.classList.add('active');
      this.btnRenameModeCustom?.classList.remove('active');
      if (this.panelRenameSeries) this.panelRenameSeries.style.display = 'flex';
      if (this.panelRenameCustom) this.panelRenameCustom.style.display = 'none';
    } else {
      this.currentRenameMode = 'custom';
      this.btnRenameModeCustom?.classList.add('active');
      this.btnRenameModeSeries?.classList.remove('active');
      if (this.panelRenameSeries) this.panelRenameSeries.style.display = 'none';
      if (this.panelRenameCustom) this.panelRenameCustom.style.display = 'flex';
    }

    this.updateRenameLivePreview();
    this.modalRename.classList.add('active');
  }

  openRenameFolderModal(folderPath, currentFolderName) {
    if (!this.modalRenameFolder) return;
    if (this.renameFolderCurrentName) this.renameFolderCurrentName.textContent = currentFolderName;
    if (this.renameFolderNewNameInput) {
      this.renameFolderNewNameInput.value = currentFolderName;
      setTimeout(() => this.renameFolderNewNameInput?.focus(), 150);
    }
    if (this.renameFolderTargetPath) this.renameFolderTargetPath.value = folderPath;
    this.modalRenameFolder.classList.add('active');
  }

  switchTab(tabName) {
    const tabUsbBtn = document.getElementById('tab-btn-usb');
    const tabUsbView = document.getElementById('tab-usb-view');
    const tabClipperBtn = document.getElementById('tab-btn-clipper');
    const tabClipperView = document.getElementById('tab-clipper-view');

    this.tabPlayerBtn?.classList.remove('active');
    this.tabLibraryBtn?.classList.remove('active');
    tabUsbBtn?.classList.remove('active');
    tabClipperBtn?.classList.remove('active');

    if (this.tabPlayerView) this.tabPlayerView.style.display = 'none';
    if (this.tabLibraryView) this.tabLibraryView.style.display = 'none';
    if (tabUsbView) tabUsbView.style.display = 'none';
    if (tabClipperView) tabClipperView.style.display = 'none';

    if (tabName === 'player') {
      this.tabPlayerBtn?.classList.add('active');
      if (this.tabPlayerView) this.tabPlayerView.style.display = 'block';
    } else if (tabName === 'library') {
      this.tabLibraryBtn?.classList.add('active');
      if (this.tabLibraryView) this.tabLibraryView.style.display = 'block';
    } else if (tabName === 'usb') {
      tabUsbBtn?.classList.add('active');
      if (tabUsbView) tabUsbView.style.display = 'block';
    } else if (tabName === 'clipper') {
      tabClipperBtn?.classList.add('active');
      if (tabClipperView) tabClipperView.style.display = 'block';
      window.clipManager?.loadHistory();
    }
  }

  async loadLibrary() {
    try {
      const res = await fetch('/api/library');
      const items = await res.json();
      this.cachedItems = items || [];
      this.filterAndRender();
    } catch (err) {
      console.error('[Library Load Error]', err);
    }
  }

  filterAndRender() {
    if (!this.cachedItems) return;
    if (!this.searchQuery) {
      this.renderLibrary(this.cachedItems);
      return;
    }

    const q = this.searchQuery;
    const filtered = [];

    for (const item of this.cachedItems) {
      if (item.type === 'series') {
        const matchesSeries = (item.name && item.name.toLowerCase().includes(q)) ||
                              (item.folderName && item.folderName.toLowerCase().includes(q));
        const matchedEpisodes = (item.episodes || []).filter(ep =>
          ep.name.toLowerCase().includes(q) || (ep.fullPath && ep.fullPath.toLowerCase().includes(q))
        );

        if (matchesSeries) {
          filtered.push(item);
        } else if (matchedEpisodes.length > 0) {
          filtered.push({
            ...item,
            episodes: matchedEpisodes,
            episodeCount: matchedEpisodes.length
          });
        }
      } else {
        if ((item.name && item.name.toLowerCase().includes(q)) ||
            (item.filename && item.filename.toLowerCase().includes(q))) {
          filtered.push(item);
        }
      }
    }

    this.renderLibrary(filtered);
  }

  formatDate(dateStr) {
    if (!dateStr) return '';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleDateString('es-ES', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (e) {
      return '';
    }
  }

  parseVideoInfo(filename, seriesName = '') {
    const extMatch = filename.match(/\.(mp4|mkv|webm|ts|mov|avi)$/i);
    const ext = (extMatch ? extMatch[0] : '.mp4').toLowerCase();
    const cleanExt = ext.replace('.', '').toUpperCase();
    const base = filename.replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '');

    // 1. Patrón formal de serie T1_04_titulo_serie
    const tMatch = base.match(/^T(\d+)_(\d+)(?:_(.*?))?_(.+)$/i)
                || base.match(/S(\d+)E(\d+)/i)
                || base.match(/(\d+)x(\d+)/i);

    if (tMatch) {
      const s = parseInt(tMatch[1], 10) || 1;
      const ep = parseInt(tMatch[2], 10) || 1;
      const subTitle = tMatch[3] ? tMatch[3].replace(/_/g, ' ').trim() : '';
      return {
        displayTitle: subTitle ? `${subTitle} (Capítulo ${ep})` : `Temporada ${s} • Capítulo ${ep}`,
        badgeText: `T${s} : E${String(ep).padStart(2, '0')}`,
        badgeClass: 'badge-series',
        formatText: `${cleanExt} STREAM`,
        cleanExt
      };
    }

    // 2. capitulo 12 o cap 12
    const epMatch = base.match(/(?:capitulo|cap|episodio|ep|e)_?0*(\d+)/i);
    if (epMatch) {
      const ep = parseInt(epMatch[1], 10);
      return {
        displayTitle: `Capítulo ${ep} - ${seriesName || 'Serie'}`,
        badgeText: `Cap. ${ep}`,
        badgeClass: 'badge-series',
        formatText: `${cleanExt} VIDEO`,
        cleanExt
      };
    }

    // 3. Video_Captura_1788...
    if (base.startsWith('Video_Captura_')) {
      const ts = base.replace('Video_Captura_', '');
      const idPart = ts.length > 4 ? ts.slice(-4) : ts;
      return {
        displayTitle: `Captura de Transmisión Wi-Fi (#${idPart})`,
        badgeText: '⚠️ Sin Asignar',
        badgeClass: 'badge-unclassified',
        formatText: `${cleanExt} CAPTURA`,
        cleanExt
      };
    }

    return {
      displayTitle: base.replace(/_/g, ' '),
      badgeText: cleanExt,
      badgeClass: 'badge-series',
      formatText: `${cleanExt} VIDEO`,
      cleanExt
    };
  }

  renderLibrary(items) {
    if (!this.libraryGrid) return;

    if (!items || items.length === 0) {
      this.libraryGrid.innerHTML = `
        <div class="empty-library-box" style="width: 100%;">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
          </svg>
          <h3 style="font-size: 1.15rem; font-weight: 700; color: #ffffff;">
            ${this.searchQuery ? `No se encontraron resultados para "${this.searchQuery}"` : 'No hay videos o series descargadas aún'}
          </h3>
          <p style="font-size: 0.85rem; max-width: 460px; color: var(--text-muted);">
            ${this.searchQuery ? 'Prueba con otro término de búsqueda o borra el filtro.' : 'Transmite un video desde tu tablet o pulsa "Descargar Video" en el reproductor para guardarlo organizado por series y carpetas.'}
          </p>
        </div>`;
      if (this.badgeCount) this.badgeCount.textContent = '0';
      return;
    }

    let totalEpisodesCount = 0;
    let totalSizeBytes = 0;
    let seriesCount = 0;

    items.forEach((item) => {
      if (item.type === 'series') {
        seriesCount++;
        totalEpisodesCount += item.episodeCount || 0;
        totalSizeBytes += item.totalSizeBytes || 0;
      } else {
        totalEpisodesCount++;
        totalSizeBytes += item.sizeBytes || 0;
      }
    });

    if (this.badgeCount) this.badgeCount.textContent = totalEpisodesCount;
    if (this.statSeries) this.statSeries.textContent = `${seriesCount} Series`;
    if (this.statEpisodes) this.statEpisodes.textContent = `${totalEpisodesCount} Videos / Capítulos`;
    if (this.statSize) {
      const mb = totalSizeBytes / (1024 * 1024);
      this.statSize.textContent = mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
    }

    this.libraryGrid.innerHTML = items
      .map((item) => {
        if (item.type === 'series') {
          return `
          <div class="series-card">
            <div class="series-header-info">
              <div class="series-title-group">
                <div class="series-folder-icon-badge">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                  </svg>
                </div>
                <div>
                  <div class="series-title-text">${window.escapeHtml(item.name)}</div>
                  <div class="series-meta-row">
                    <span class="series-folder-path">📁 downloads/${window.escapeHtml(item.folderName || item.name)}</span>
                    <span class="status-badge" style="font-size: 0.78rem;">🎞️ ${item.episodeCount} Capítulos / Videos</span>
                    <span class="status-badge" style="font-size: 0.78rem;">💾 ${item.totalSizeFormatted}</span>
                  </div>
                </div>
              </div>

              <div style="display: flex; gap: 8px; align-items: center;">
                <button class="btn btn-secondary" style="padding: 8px 14px; font-size: 0.82rem;" title="Renombrar Carpeta de Serie" onclick="window.libraryManager.openRenameFolderModal(${window.htmlJsArg(item.folderPath)}, ${window.htmlJsArg((item.folderName || item.name))})">
                  <span>✏️ Renombrar Carpeta</span>
                </button>
                <button class="btn btn-secondary" style="padding: 8px 14px; font-size: 0.82rem;" title="Abrir carpeta en Windows" onclick="window.libraryManager.openFolderInExplorer(${window.htmlJsArg(item.folderPath)})">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                    <polyline points="15 3 21 3 21 9"></polyline>
                    <line x1="10" y1="14" x2="21" y2="3"></line>
                  </svg>
                  <span>Abrir en Windows</span>
                </button>
              </div>
            </div>

            <div class="episode-list">
              ${item.episodes.map(ep => {
                const info = this.parseVideoInfo(ep.name, item.name);
                const dateText = this.formatDate(ep.modified);

                return `
                <div class="episode-item">
                  <div class="episode-main-info">
                    <div class="episode-thumb-box" title="Formato: ${info.formatText}">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                        <polygon points="5 3 19 12 5 21 5 3"></polygon>
                      </svg>
                      <span>${info.cleanExt}</span>
                    </div>

                    <div class="episode-name-col">
                      <div class="episode-header-line">
                        <span class="episode-display-title">${window.escapeHtml(info.displayTitle)}</span>
                        <span class="episode-tag-badge ${info.badgeClass}">${info.badgeText}</span>
                      </div>

                      <div class="episode-filename" title="${window.escapeHtml(ep.name)}">${window.escapeHtml(ep.name)}</div>

                      <div class="episode-meta-row">
                        <span class="episode-meta-pill highlight">💾 ${ep.sizeFormatted}</span>
                        ${dateText ? `<span class="episode-meta-pill">📅 ${dateText}</span>` : ''}
                        <span class="episode-meta-pill">📁 downloads/${window.escapeHtml(item.folderName || item.name)}</span>
                      </div>
                    </div>
                  </div>

                  <div class="episode-actions-group">
                    <button class="btn-action-primary" title="Reproducir en Navegador" onclick="window.libraryManager.playInBrowser(${window.htmlJsArg(ep.downloadUrl)}, ${window.htmlJsArg(ep.name)}, ${window.htmlJsArg(ep.fullPath)})">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                      <span>Ver Video</span>
                    </button>
                    <button class="btn-action-secondary" title="Renombrar / Organizar Capítulo" onclick="window.libraryManager.openRenameModal(${window.htmlJsArg(ep.fullPath)}, ${window.htmlJsArg(ep.name)}, ${window.htmlJsArg((item.folderName || item.name))})">
                      <span>✏️ Renombrar</span>
                    </button>
                    <button class="btn-action-secondary" title="Abrir en VLC o Windows" onclick="window.libraryManager.openFileInExplorer(${window.htmlJsArg(ep.fullPath)})">
                      <span>🚀 VLC / PC</span>
                    </button>
                    <a href="${ep.downloadUrl}" download="${window.escapeHtml(ep.name)}" class="btn-action-secondary" title="Guardar copia en navegador">
                      <span>⬇ Guardar</span>
                    </a>
                    <button class="btn-action-danger" title="Eliminar archivo" onclick="window.libraryManager.deleteFile(${window.htmlJsArg(ep.fullPath)})">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"></polyline>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                      </svg>
                    </button>
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>`;
        } else {
          // Video o Película Suelta
          const info = this.parseVideoInfo(item.filename || item.name, 'Peliculas');
          const dateText = this.formatDate(item.modified);

          return `
          <div class="series-card">
            <div class="series-header-info">
              <div class="series-title-group">
                <div class="series-folder-icon-badge" style="background: linear-gradient(135deg, rgba(251, 191, 36, 0.2), rgba(245, 158, 11, 0.3)); border-color: rgba(251, 191, 36, 0.4); color: #fbbf24;">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polygon points="5 3 19 12 5 21 5 3"></polygon>
                  </svg>
                </div>
                <div>
                  <div class="series-title-text">${window.escapeHtml(info.displayTitle)}</div>
                  <div class="series-meta-row">
                    <span class="series-folder-path">📁 downloads/</span>
                    <span class="status-badge" style="font-size: 0.78rem;">🎞️ Video Individual</span>
                    <span class="status-badge" style="font-size: 0.78rem;">💾 ${item.sizeFormatted}</span>
                  </div>
                </div>
              </div>
            </div>

            <div class="episode-list">
              <div class="episode-item">
                <div class="episode-main-info">
                  <div class="episode-thumb-box" title="Formato: ${info.formatText}">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <polygon points="5 3 19 12 5 21 5 3"></polygon>
                    </svg>
                    <span>${info.cleanExt}</span>
                  </div>

                  <div class="episode-name-col">
                    <div class="episode-header-line">
                      <span class="episode-display-title">${window.escapeHtml(info.displayTitle)}</span>
                      <span class="episode-tag-badge ${info.badgeClass}">${info.badgeText}</span>
                    </div>

                    <div class="episode-filename" title="${window.escapeHtml(item.filename || item.name)}">${window.escapeHtml(item.filename || item.name)}</div>

                    <div class="episode-meta-row">
                      <span class="episode-meta-pill highlight">💾 ${item.sizeFormatted}</span>
                      ${dateText ? `<span class="episode-meta-pill">📅 ${dateText}</span>` : ''}
                      <span class="episode-meta-pill">📁 downloads/</span>
                    </div>
                  </div>
                </div>

                <div class="episode-actions-group">
                  <button class="btn-action-primary" onclick="window.libraryManager.playInBrowser(${window.htmlJsArg(item.downloadUrl)}, ${window.htmlJsArg((item.filename || item.name))}, ${window.htmlJsArg(item.fullPath)})">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                    <span>Ver Video</span>
                  </button>
                  <button class="btn-action-secondary" title="Mover a Serie / Renombrar" onclick="window.libraryManager.openRenameModal(${window.htmlJsArg(item.fullPath)}, ${window.htmlJsArg((item.filename || item.name))}, 'Peliculas')">
                    <span>✏️ Organizar</span>
                  </button>
                  <button class="btn-action-secondary" onclick="window.libraryManager.openFileInExplorer(${window.htmlJsArg(item.fullPath)})">
                    <span>🚀 VLC / PC</span>
                  </button>
                  <a href="${item.downloadUrl}" download="${window.escapeHtml(item.filename || item.name)}" class="btn-action-secondary">
                    <span>⬇ Guardar</span>
                  </a>
                  <button class="btn-action-danger" onclick="window.libraryManager.deleteFile(${window.htmlJsArg(item.fullPath)})">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <polyline points="3 6 5 6 21 6"></polyline>
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          </div>`;
        }
      })
      .join('');
  }

  playInBrowser(url, title, fullPath = '') {
    this.switchTab('player');
    const isTs = (url && url.includes('.ts')) || (fullPath && fullPath.endsWith('.ts'));
    const finalUrl = isTs ? `/api/transcode?path=${encodeURIComponent(fullPath || url)}` : url;

    if (window.loadVideoExternal) {
      window.loadVideoExternal(finalUrl, title);
    } else {
      const v = document.getElementById('main-video-player');
      if (v) {
        v.src = finalUrl;
        v.play();
        const t = document.getElementById('video-title');
        if (t) t.textContent = title;
      }
    }
    window.showToast?.(`🎬 Reproduciendo: ${title}`, 'success');
  }

  async openFolderInExplorer(folderPath = '') {
    try {
      await fetch('/api/library/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath })
      });
      window.showToast?.('📂 Carpeta abierta en el Explorador de Windows', 'info');
    } catch (err) {
      console.error(err);
    }
  }

  async openFileInExplorer(filePath) {
    try {
      const res = await fetch('/api/library/open-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath })
      });
      const data = await res.json();
      if (data.success) {
        window.showToast?.('🚀 Abriendo en tu Reproductor de Windows / VLC...', 'success');
      } else {
        window.showToast?.(data.error || 'No se pudo abrir el archivo', 'error');
      }
    } catch (err) {
      console.error(err);
    }
  }

  async deleteFile(filePath) {
    if (!confirm('¿Estás seguro de eliminar este archivo del disco?')) return;

    try {
      const res = await fetch('/api/library/file', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath })
      });
      const data = await res.json();
      if (data.success) {
        window.showToast?.('🗑 Archivo eliminado de la biblioteca', 'info');
        this.loadLibrary();
      } else {
        window.showToast?.(data.error || 'Error al eliminar archivo', 'error');
      }
    } catch (err) {
      console.error(err);
    }
  }
}

window.libraryManager = new LibraryManager();
