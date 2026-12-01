/**
 * CastScreen Pro - Episode Navigator
 * Detecta la serie y capítulo que se está reproduciendo.
 * Expone botones ⏮ Anterior / ⏭ Siguiente y un selector de capítulos.
 * Escucha el evento 'ended' del video para auto-avanzar al siguiente capítulo.
 */

class EpisodeNavigator {
  constructor() {
    // --- Elementos DOM ---
    this.navBar        = document.getElementById('episode-nav-bar');
    this.seriesNameEl  = document.getElementById('epnav-series-name');
    this.epBadgeEl     = document.getElementById('epnav-ep-badge');
    this.btnPrev       = document.getElementById('btn-prev-episode');
    this.btnNext       = document.getElementById('btn-next-episode');
    this.selectJump    = document.getElementById('select-episode-jump');
    this.autoplayToggle = document.getElementById('toggle-autoplay');

    // --- Elementos del Modal de Capítulos ---
    this.btnOpenChapters       = document.getElementById('btn-open-chapters');
    this.modalChapterSelector  = document.getElementById('modal-chapter-selector');
    this.btnCloseChaptersModal = document.getElementById('btn-close-chapters-modal');
    this.modalSeriesNameEl     = document.getElementById('modal-chapters-series-name');
    this.inputSearchChapters   = document.getElementById('input-search-chapters');
    this.modalChaptersList     = document.getElementById('modal-chapters-list');

    // --- Estado interno ---
    /** @type {{ name: string, folderName: string, episodes: Array }[]} */
    this.seriesList    = [];
    this.currentSeriesIndex = -1;
    this.currentEpIndex     = -1;

    this._init();
  }

  // ----------------------------------------------------------------
  // INICIALIZACIÓN
  // ----------------------------------------------------------------
  _init() {
    // Escuchar cuando app.js carga un video nuevo (hook global)
    window.onEpisodeLoaded = (url, title, fullPath) => {
      this._syncFromPlayback(url, title, fullPath);
    };

    // Escuchar cuando el video termina → auto-avance
    const videoEl = document.getElementById('main-video-player');
    if (videoEl) {
      videoEl.addEventListener('ended', () => {
        if (this.autoplayToggle?.checked && this.currentEpIndex !== -1) {
          this._navigateDelta(+1, /* isAutoplay */ true);
        }
      });
    }

    // Botones
    this.btnPrev?.addEventListener('click', () => this._navigateDelta(-1));
    this.btnNext?.addEventListener('click', () => this._navigateDelta(+1));

    // Selector de capítulo
    this.selectJump?.addEventListener('change', (e) => {
      const idx = parseInt(e.target.value, 10);
      if (!isNaN(idx)) {
        this._playEpisodeByIndex(this.currentSeriesIndex, idx);
      }
      e.target.value = '';  // reset visual
    });

    // Modal Selector de Capítulos
    this.btnOpenChapters?.addEventListener('click', () => this._openChaptersModal());
    this.btnCloseChaptersModal?.addEventListener('click', () => this._closeChaptersModal());
    this.modalChapterSelector?.addEventListener('click', (e) => {
      if (e.target === this.modalChapterSelector) this._closeChaptersModal();
    });
    this.inputSearchChapters?.addEventListener('input', (e) => {
      this._renderChaptersList(e.target.value);
    });

    // Cuando la biblioteca se actualice, refrescar el cache interno
    if (window.wsClient) {
      window.wsClient.on('library_updated', () => this._refreshLibraryCache());
    }

    // Cargar lista de series al arrancar
    this._refreshLibraryCache();
  }

  // ----------------------------------------------------------------
  // CACHÉ DE BIBLIOTECA
  // ----------------------------------------------------------------
  async _refreshLibraryCache() {
    try {
      const res  = await fetch('/api/library');
      const items = await res.json();
      this.seriesList = (items || []).filter(i => i.type === 'series');
    } catch (e) {
      console.warn('[EpisodeNavigator] No se pudo cargar la biblioteca:', e);
    }
  }

  // ----------------------------------------------------------------
  // DETECCIÓN: Serie y Capítulo a partir de la URL/título/fullPath
  // ----------------------------------------------------------------
  _syncFromPlayback(url, title, fullPath = '') {
    // Refrescar cache en segundo plano por si hay cambios
    this._refreshLibraryCache().then(() => {
      const match = this._detectEpisode(url, title, fullPath);
      if (match) {
        this.currentSeriesIndex = match.seriesIdx;
        this.currentEpIndex     = match.epIdx;
        this._updateUI();
      } else {
        this._hideNavBar();
      }
    });
  }

  /**
   * Intenta cruzar la URL/título/fullPath con la biblioteca.
   * Devuelve { seriesIdx, epIdx } o null.
   */
  _detectEpisode(url, title, fullPath) {
    const normalizeStr = (s) => (s || '').toLowerCase().replace(/\\/g, '/');
    const normUrl   = normalizeStr(url);
    const normPath  = normalizeStr(fullPath);
    const normTitle = normalizeStr(title);

    for (let si = 0; si < this.seriesList.length; si++) {
      const series = this.seriesList[si];
      const episodes = series.episodes || [];

      for (let ei = 0; ei < episodes.length; ei++) {
        const ep = episodes[ei];
        const epUrl  = normalizeStr(ep.downloadUrl);
        const epPath = normalizeStr(ep.fullPath);
        const epName = normalizeStr(ep.name);

        // Match por URL, fullPath o nombre de archivo contenido en el título/url
        const isMatch =
          (normUrl  && epUrl  && normUrl  === epUrl)  ||
          (normPath && epPath && normPath === epPath) ||
          (normUrl  && epPath && normUrl.includes(encodeURIComponent(epPath.replace(/\//g, '\\')))) ||
          (epName   && normTitle && normTitle.includes(epName.replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '')));

        if (isMatch) {
          return { seriesIdx: si, epIdx: ei };
        }
      }
    }
    return null;
  }

  // ----------------------------------------------------------------
  // ACTUALIZACIÓN DE UI
  // ----------------------------------------------------------------
  _updateUI() {
    const series   = this.seriesList[this.currentSeriesIndex];
    const episodes = series?.episodes || [];
    const ep       = episodes[this.currentEpIndex];

    if (!series || !ep) {
      this._hideNavBar();
      return;
    }

    // Info
    if (this.seriesNameEl) this.seriesNameEl.textContent = series.name;
    if (this.epBadgeEl) {
      const info = this._parseEpBadge(ep.name);
      this.epBadgeEl.textContent = info;
    }

    // Botones prev/next
    const hasPrev = this.currentEpIndex > 0;
    const hasNext = this.currentEpIndex < episodes.length - 1;
    if (this.btnPrev) this.btnPrev.disabled = !hasPrev;
    if (this.btnNext) this.btnNext.disabled = !hasNext;

    // Poblar selector
    if (this.selectJump) {
      this.selectJump.innerHTML = episodes
        .map((e, idx) => {
          const badge = this._parseEpBadge(e.name);
          const selected = idx === this.currentEpIndex ? ' selected' : '';
          return `<option value="${idx}"${selected}>${badge} — ${e.name.replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '')}</option>`;
        })
        .join('');
    }

    // Mostrar barra
    if (this.navBar) {
      this.navBar.style.display = 'flex';
      // Pequeña animación de entrada
      this.navBar.style.opacity = '0';
      requestAnimationFrame(() => {
        this.navBar.style.transition = 'opacity 0.35s ease';
        this.navBar.style.opacity    = '1';
      });
    }
  }

  _hideNavBar() {
    if (this.navBar) this.navBar.style.display = 'none';
    this.currentSeriesIndex = -1;
    this.currentEpIndex     = -1;
  }

  /** Extrae el badge legible del nombre de archivo */
  _parseEpBadge(filename) {
    const base = (filename || '').replace(/\.(mp4|mkv|webm|ts|mov|avi)$/i, '');

    // Patrón T1_04 o S1E04
    const tMatch = base.match(/^T(\d+)_(\d+)/i) || base.match(/S(\d+)E(\d+)/i) || base.match(/(\d+)x(\d+)/i);
    if (tMatch) return `T${tMatch[1]} · Cap. ${parseInt(tMatch[2], 10)}`;

    // cap_12 / capitulo_3
    const capMatch = base.match(/(?:capitulo|cap|ep|e)_?0*(\d+)/i);
    if (capMatch) return `Cap. ${parseInt(capMatch[1], 10)}`;

    return base.length > 30 ? base.substring(0, 28) + '…' : base;
  }

  // ----------------------------------------------------------------
  // NAVEGACIÓN
  // ----------------------------------------------------------------
  _navigateDelta(delta, isAutoplay = false) {
    const newIdx = this.currentEpIndex + delta;
    this._playEpisodeByIndex(this.currentSeriesIndex, newIdx, isAutoplay);
  }

  _playEpisodeByIndex(seriesIdx, epIdx, isAutoplay = false) {
    const series   = this.seriesList[seriesIdx];
    const episodes = series?.episodes || [];
    const ep       = episodes[epIdx];

    if (!ep) {
      window.showToast?.('No hay más capítulos en esa dirección.', 'info');
      return;
    }

    // Determinar URL final (igual que library.js › playInBrowser)
    const url      = ep.downloadUrl || '';
    const fullPath = ep.fullPath    || '';
    const title    = ep.name;
    const isTs     = url.includes('.ts') || (fullPath && fullPath.endsWith('.ts'));
    const finalUrl = isTs ? `/api/transcode?path=${encodeURIComponent(fullPath || url)}` : url;

    // Actualizar estado antes de cargar
    this.currentSeriesIndex = seriesIdx;
    this.currentEpIndex     = epIdx;

    // Reproducir
    if (window.loadVideoExternal) {
      window.loadVideoExternal(finalUrl, title);
    }

    // Si viene de auto-avance, mostrar countdown toast
    if (isAutoplay) {
      window.showToast?.(`▶ Auto-avance: ${title}`, 'success');
    } else {
      window.showToast?.(`🎬 Reproduciendo: ${title}`, 'success');
    }

    // Actualizar UI de la barra sin esperar al hook (optimista)
    this._updateUI();
  }

  // ----------------------------------------------------------------
  // MODAL: SELECTOR Y LISTA COMPLETA DE CAPÍTULOS
  // ----------------------------------------------------------------
  async _openChaptersModal() {
    await this._refreshLibraryCache();

    if (this.modalSeriesNameEl) {
      if (this.currentSeriesIndex !== -1 && this.seriesList[this.currentSeriesIndex]) {
        this.modalSeriesNameEl.textContent = this.seriesList[this.currentSeriesIndex].name;
      } else if (this.seriesList.length > 0) {
        this.modalSeriesNameEl.textContent = 'Capítulos de tus Series Descargadas';
      } else {
        this.modalSeriesNameEl.textContent = 'No hay series descargadas aún';
      }
    }

    if (this.inputSearchChapters) this.inputSearchChapters.value = '';
    this._renderChaptersList('');

    if (this.modalChapterSelector) {
      this.modalChapterSelector.classList.add('active');
    }
  }

  _closeChaptersModal() {
    if (this.modalChapterSelector) {
      this.modalChapterSelector.classList.remove('active');
    }
  }

  _renderChaptersList(filterText = '') {
    if (!this.modalChaptersList) return;

    const normFilter = (filterText || '').toLowerCase().trim();
    let allChapters = [];

    // Si hay una serie activa seleccionada
    if (this.currentSeriesIndex !== -1 && this.seriesList[this.currentSeriesIndex]) {
      const activeSeries = this.seriesList[this.currentSeriesIndex];
      (activeSeries.episodes || []).forEach((ep, idx) => {
        allChapters.push({
          seriesIdx: this.currentSeriesIndex,
          epIdx: idx,
          seriesName: activeSeries.name,
          name: ep.name,
          number: ep.number || (idx + 1),
          isActive: idx === this.currentEpIndex
        });
      });
    } else {
      // Mostrar todos los capítulos disponibles en la biblioteca agrupados
      this.seriesList.forEach((series, sIdx) => {
        (series.episodes || []).forEach((ep, eIdx) => {
          allChapters.push({
            seriesIdx: sIdx,
            epIdx: eIdx,
            seriesName: series.name,
            name: ep.name,
            number: ep.number || (eIdx + 1),
            isActive: sIdx === this.currentSeriesIndex && eIdx === this.currentEpIndex
          });
        });
      });
    }

    if (normFilter) {
      allChapters = allChapters.filter(ch =>
        ch.name.toLowerCase().includes(normFilter) ||
        ch.seriesName.toLowerCase().includes(normFilter) ||
        String(ch.number).includes(normFilter)
      );
    }

    if (allChapters.length === 0) {
      this.modalChaptersList.innerHTML = `
        <div style="padding: 24px; text-align: center; color: var(--text-dim); font-size: 0.85rem;">
          ${normFilter ? 'No se encontraron capítulos con ese filtro.' : 'No hay capítulos disponibles. Transmite un video o descarga una serie para ver sus episodios aquí.'}
        </div>
      `;
      return;
    }

    this.modalChaptersList.innerHTML = '';
    allChapters.forEach((ch) => {
      const row = document.createElement('div');
      row.className = 'chapter-modal-row';
      row.style.display = 'flex';
      row.style.alignItems = 'center';
      row.style.justifyContent = 'space-between';
      row.style.padding = '10px 14px';
      row.style.borderRadius = 'var(--radius-md)';
      row.style.background = ch.isActive ? 'rgba(0, 242, 254, 0.12)' : 'rgba(255, 255, 255, 0.03)';
      row.style.border = ch.isActive ? '1px solid var(--border-glass-glow)' : '1px solid var(--border-glass)';
      row.style.cursor = 'pointer';
      row.style.transition = 'all 0.2s ease';

      row.innerHTML = `
        <div style="display: flex; align-items: center; gap: 10px; overflow: hidden;">
          <span class="meta-pill" style="font-size: 0.75rem; background: ${ch.isActive ? 'var(--primary)' : 'rgba(255, 255, 255, 0.08)'}; color: ${ch.isActive ? '#000' : 'var(--text-bright)'}; font-weight: 700; white-space: nowrap;">
            Cap. ${ch.number}
          </span>
          <div style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
            <div style="font-size: 0.88rem; font-weight: ${ch.isActive ? '700' : '500'}; color: ${ch.isActive ? 'var(--accent-cyan)' : 'var(--text-main)'}; overflow: hidden; text-overflow: ellipsis;">
              ${ch.name}
            </div>
            ${this.currentSeriesIndex === -1 ? `<div style="font-size: 0.72rem; color: var(--text-dim);">${ch.seriesName}</div>` : ''}
          </div>
        </div>

        <button class="btn btn-primary" style="padding: 6px 12px; font-size: 0.78rem; white-space: nowrap; ${ch.isActive ? 'background: var(--color-success); border-color: var(--color-success);' : ''}">
          <span>${ch.isActive ? '▶ Reproduciendo' : 'Reproducir'}</span>
        </button>
      `;

      row.addEventListener('click', () => {
        this._playEpisodeByIndex(ch.seriesIdx, ch.epIdx);
        this._closeChaptersModal();
      });

      this.modalChaptersList.appendChild(row);
    });
  }
}

// ----------------------------------------------------------------
// INTEGRACIÓN CON library.js › playInBrowser
// Parchar la función original para que notifique al navegador.
// ----------------------------------------------------------------
(function patchLibraryManager() {
  const waitForLibrary = setInterval(() => {
    if (!window.libraryManager) return;
    clearInterval(waitForLibrary);

    const originalPlay = window.libraryManager.playInBrowser.bind(window.libraryManager);

    window.libraryManager.playInBrowser = function(url, title, fullPath = '') {
      originalPlay(url, title, fullPath);
      // Notificar al navegador de episodios con un pequeño delay
      // para darle tiempo a loadVideoExternal de inicializarse
      setTimeout(() => {
        window.onEpisodeLoaded?.(url, title, fullPath);
      }, 150);
    };
  }, 100);
})();

// ----------------------------------------------------------------
// INSTANCIAR (después de que el DOM y los otros scripts estén listos)
// ----------------------------------------------------------------
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    window.episodeNavigator = new EpisodeNavigator();
  });
} else {
  window.episodeNavigator = new EpisodeNavigator();
}
