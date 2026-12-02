/**
 * CastScreen Pro - Main Application Controller
 * Manejo de Reproducción HLS/MP4, Sincronización UPnP, Controles UI y Diagnóstico
 */

document.addEventListener('DOMContentLoaded', () => {
  // Elementos DOM del Reproductor
  const video = document.getElementById('main-video-player');
  const standbyScreen = document.getElementById('standby-screen');
  const ambientGlow = document.getElementById('ambient-glow');
  const videoTitleEl = document.getElementById('video-title');
  const videoFormatTag = document.getElementById('video-format-tag');
  const videoResolutionTag = document.getElementById('video-resolution-tag');
  const videoSourceTag = document.getElementById('video-source-tag');
  const displayLocalIp = document.getElementById('display-local-ip');

  // Botones y Controles
  const btnPlayPause = document.getElementById('btn-play-pause');
  const iconPlay = document.getElementById('icon-play');
  const iconPause = document.getElementById('icon-pause');
  const btnRewind = document.getElementById('btn-rewind-10');
  const btnForward = document.getElementById('btn-forward-10');
  const btnVolToggle = document.getElementById('btn-volume-toggle');
  const iconVolHigh = document.getElementById('icon-vol-high');
  const iconVolMute = document.getElementById('icon-vol-mute');
  const volSlider = document.getElementById('volume-slider');
  const timeCurrent = document.getElementById('time-current');
  const timeDuration = document.getElementById('time-duration');
  const timelineContainer = document.getElementById('timeline-container');
  const timelineProgress = document.getElementById('timeline-progress');
  const timelineBuffer = document.getElementById('timeline-buffer');
  const timelineThumb = document.getElementById('timeline-thumb');
  const selectSpeed = document.getElementById('select-speed');
  const selectQuality = document.getElementById('select-quality');
  let preferredSpeed = 1;
  try { preferredSpeed = Number(localStorage.getItem('castscreen.playbackSpeed')) || 1; } catch {}
  if (![...selectSpeed.options].some(option => Number(option.value) === preferredSpeed)) preferredSpeed = 1;
  selectSpeed.value = String(preferredSpeed);
  const applySpeed = () => { video.defaultPlaybackRate = preferredSpeed; video.playbackRate = preferredSpeed; };
  applySpeed();
  video.addEventListener('loadedmetadata', applySpeed);
  video.addEventListener('play', applySpeed);
  const btnAspectRatio = document.getElementById('btn-aspect-ratio');
  const btnPip = document.getElementById('btn-pip');
  const btnFullscreen = document.getElementById('btn-fullscreen');
  const iconFullscreenEnter = document.getElementById('icon-fullscreen-enter');
  const iconFullscreenExit = document.getElementById('icon-fullscreen-exit');
  const btnQuickDownload = document.getElementById('btn-quick-download');
  const btnDownloadMeta = document.getElementById('btn-download-meta');

  // Modales
  const modalQr = document.getElementById('modal-qr');
  const btnShowQr = document.getElementById('btn-show-qr');
  const btnCloseQr = document.getElementById('btn-close-qr-modal');
  const qrImage = document.getElementById('qr-image');
  const modalQrLink = document.getElementById('modal-qr-link');

  const modalTroubleshooting = document.getElementById('modal-troubleshooting');
  const btnHelpGuide = document.getElementById('btn-help-guide');
  const btnCloseTroubleshooting = document.getElementById('btn-close-troubleshooting-modal');

  // Consola de Logs y Transmisión Manual
  const logConsole = document.getElementById('log-console');
  const btnClearLogs = document.getElementById('btn-clear-logs');
  const formDirectCast = document.getElementById('form-direct-cast');
  const inputDirectUrl = document.getElementById('input-direct-url');
  const presetChips = document.querySelectorAll('.preset-chip');

  // Variables de Estado
  let hls = null;
  let currentVideoUrl = '';
  let currentVideoTitle = '';
  let aspectModeIndex = 0;
  const aspectModes = ['contain', 'cover', 'fill'];

  // ----------------------------------------------------
  // Notificaciones Toast
  // ----------------------------------------------------
  window.showToast = function (message, type = 'info') {
    const toastContainer = document.getElementById('toast-container');
    if (!toastContainer) return;

    const toast = document.createElement('div');
    toast.className = `toast-message toast-${type}`;
    const text = document.createElement('span');
    text.textContent = message;
    toast.appendChild(text);
    toastContainer.appendChild(toast);
    while (toastContainer.children.length > 3) toastContainer.firstElementChild.remove();

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(100%)';
      toast.style.transition = 'all 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  };

  // ----------------------------------------------------
  // Formateador de Tiempo (Segundos a mm:ss o hh:mm:ss)
  // ----------------------------------------------------
  function formatTime(seconds) {
    if (!seconds || isNaN(seconds) || seconds === Infinity) return '00:00';
    const s = Math.floor(seconds);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }

  let hasTriedProxyFallback = false;
  let hasTriedTranscodeFallback = false;
  let hasTriedHevcFallback = false;
  let isHandingOffExternal = false;
  const isAndroid = /Android/i.test(navigator.userAgent);
  const qualityWidths = { '1080p': 1920, '720p': 1280, '480p': 854 };
  const supportsHevcMp4 = (() => {
    try {
      return Boolean(
        video.canPlayType('video/mp4; codecs="hvc1.1.6.L120.90"') ||
        video.canPlayType('video/mp4; codecs="hev1.1.6.L120.90"')
      );
    } catch {
      return false;
    }
  })();

  function buildTranscodeUrl(params) {
    if (supportsHevcMp4 && !hasTriedHevcFallback) params.set('hevc', '1');
    return `/api/transcode?${params}`;
  }

  function isTransportStream(url) {
    return /\.ts(?:$|[?#])|mpegts/i.test(url);
  }

  function findHlsLevel(levels, quality) {
    const maximumHeight = parseInt(quality, 10);
    const maximumWidth = qualityWidths[quality];
    let best = -1;
    levels.forEach(({ width, height }, index) => {
      if (!height || height > maximumHeight || width > maximumWidth) return;
      if (best === -1 || height > levels[best].height || (height === levels[best].height && width > levels[best].width)) best = index;
    });
    return best;
  }

  // ----------------------------------------------------
  // Carga y Reproducción de Videos (HLS y Directo)
  // ----------------------------------------------------
  function loadVideo(url, title = 'Video en Reproducción', isFallback = false) {
    if (!url) return;
    isHandingOffExternal = false;
    if (!isFallback) {
      hasTriedProxyFallback = false;
      hasTriedTranscodeFallback = false;
      hasTriedHevcFallback = false;
    }

    currentVideoUrl = url;
    selectQuality.value = '1080p';
    selectQuality.disabled = false;
    for (const option of selectQuality.options) option.disabled = false;
    currentVideoTitle = title;
    videoTitleEl.textContent = title;
    videoSourceTag.textContent = 'ORIGEN: Activo';
    mediaBaseOffset = 0;
    mediaTotalDuration = 0;

    // Ocultar pantalla de espera
    standbyScreen.classList.add('hidden');

    // Destruir instancia previa de HLS si existía
    if (hls) {
      hls.destroy();
      hls = null;
    }

    const isHlsStream = url.includes('.m3u8') || url.includes('m3u8');

    if (isHlsStream) {
      videoFormatTag.textContent = 'FORMATO: HLS (.m3u8)';
      if (window.Hls && window.Hls.isSupported()) {
        hls = new window.Hls({
          enableWorker: true,
          autoStartLoad: false,
          lowLatencyMode: true,
          backBufferLength: 30,
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          maxBufferSize: 60 * 1024 * 1024
        });

        // Manejo y recuperación de errores HLS
        hls.on(window.Hls.Events.ERROR, (event, data) => {
          if (data.fatal) {
            console.warn('[HLS Error Fatal]', data);
            if (!hasTriedProxyFallback) {
              hasTriedProxyFallback = true;
              window.showToast('Activando Proxy de streaming...', 'warning');
              const proxiedUrl = `/api/proxy/hls?url=${encodeURIComponent(url)}`;
              loadVideo(proxiedUrl, title, true);
              return;
            }
            switch (data.type) {
              case window.Hls.ErrorTypes.NETWORK_ERROR:
                window.showToast('Error de red en stream HLS, reconectando...', 'warning');
                hls.startLoad();
                break;
              case window.Hls.ErrorTypes.MEDIA_ERROR:
                window.showToast('Recuperando buffer de video...', 'warning');
                hls.recoverMediaError();
                break;
              default:
                window.showToast('Fallo irrecuperable en stream HLS', 'error');
                hls.destroy();
                break;
            }
          }
        });

        selectQuality.disabled = true;
        const selectSpanishHlsAudio = () => {
          if (!hls || !Array.isArray(hls.audioTracks) || hls.audioTracks.length <= 1) return;
          const idx = hls.audioTracks.findIndex((track) =>
            /^(?:es|spa)(?:[-_]|$)/i.test((track.lang || '').trim()) ||
            /espa[nñ]ol|spanish|latino|castellano/i.test((track.name || '').trim())
          );
          if (idx !== -1 && hls.audioTrack !== idx) {
            hls.audioTrack = idx;
          }
        };
        hls.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, selectSpanishHlsAudio);
        hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
          selectSpanishHlsAudio();
          const level = findHlsLevel(hls.levels, selectQuality.value);
          for (const option of selectQuality.options) {
            option.disabled = findHlsLevel(hls.levels, option.value) === -1;
          }
          if (level !== -1) {
            hls.startLevel = level;
            hls.autoLevelCapping = level;
            selectQuality.disabled = false;
          }
          hls.startLoad();
          video.play().catch((e) => console.log('[Autoplay bloqueado]', e));
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        // Soporte nativo de Safari/iOS
        selectQuality.disabled = true;
        video.src = url;
        video.play().catch((e) => console.log('[Autoplay bloqueado]', e));
      } else {
        window.showToast('El formato HLS no es compatible con este navegador', 'error');
      }
    } else {
      const isTranscoded = url.startsWith('/api/transcode');
      const isTs = isTransportStream(url);
      videoFormatTag.textContent = isTs || isTranscoded ? 'FORMATO: Transcodificación' : 'FORMATO: Directo (MP4/WebM)';

      // Si el video es formato .ts / HEVC, enrutar por el motor de transcodificación en tiempo real
      if (isTranscoded) {
        const quality = new URL(url, location.origin).searchParams.get('quality');
        if (Object.hasOwn(qualityWidths, quality)) selectQuality.value = quality;
      } else if (isTs) {
        const params = new URLSearchParams({ url: new URL(url, location.origin).href, quality: selectQuality.value });
        currentVideoUrl = buildTranscodeUrl(params);
      }
      video.src = currentVideoUrl;
      video.load();
      video.play().catch((e) => console.log('[Autoplay]', e));
    }

    fetchMediaDuration(currentVideoUrl);
    applySpeed();
    window.showToast(`🎬 Transmitiendo: ${title}`, 'info');
  }
  window.loadVideoExternal = loadVideo;
  window.getPlayerClipContext = () => {
    let source = new URL(currentVideoUrl || location.href, location.origin);
    let filePath = '';
    for (let i = 0; i < 4 && source.origin === location.origin && source.pathname.startsWith('/api/'); i++) {
      if (source.searchParams.get('path')) { filePath = source.searchParams.get('path'); break; }
      const wrapped = source.searchParams.get('url');
      if (!wrapped) break;
      source = new URL(wrapped, location.origin);
    }
    return { url: currentVideoUrl ? source.href : '', filePath, title: currentVideoTitle, position: mediaBaseOffset + video.currentTime, duration: mediaTotalDuration || (Number.isFinite(video.duration) ? video.duration : 0) };
  };

  // ----------------------------------------------------
  // Eventos Nativos del Elemento <video>
  // ----------------------------------------------------
  video.addEventListener('play', () => {
    iconPlay.style.display = 'none';
    iconPause.style.display = 'block';
    ambientGlow.style.boxShadow = '0 0 70px rgba(0, 242, 254, 0.35)';
    reportStateToServer('PLAYING');
  });

  video.addEventListener('pause', () => {
    iconPlay.style.display = 'block';
    iconPause.style.display = 'none';
    ambientGlow.style.boxShadow = '0 0 40px rgba(0, 242, 254, 0.15)';
    reportStateToServer('PAUSED_PLAYBACK');
  });

  let mediaTotalDuration = 0;
  let mediaBaseOffset = 0;

  async function fetchMediaDuration(url) {
    try {
      let infoUrl = '';
      if (url.startsWith('/api/transcode')) {
        const u = new URL(url, window.location.origin);
        const path = u.searchParams.get('path');
        const sourceUrl = u.searchParams.get('url');
        infoUrl = `/api/media-info?${path ? `path=${encodeURIComponent(path)}` : `url=${encodeURIComponent(sourceUrl)}`}`;
      } else {
        infoUrl = `/api/media-info?url=${encodeURIComponent(new URL(url, location.origin).href)}`;
      }

      const res = await fetch(infoUrl);
      const data = await res.json();
      if (url === currentVideoUrl && data.duration && data.duration > 0) {
        mediaTotalDuration = data.duration;
        timeDuration.textContent = formatTime(mediaTotalDuration);
      }
    } catch (e) {
      console.warn('[Duration Fetch Error]', e);
    }
  }

  function seekToPosition(targetSeconds) {
    const resume = !video.paused;
    if (!Number.isFinite(targetSeconds)) return;
    targetSeconds = Math.max(0, targetSeconds);
    if (mediaTotalDuration > 0) {
      targetSeconds = Math.max(0, Math.min(mediaTotalDuration, targetSeconds));
    }

    if (currentVideoUrl && currentVideoUrl.startsWith('/api/transcode')) {
      const u = new URL(currentVideoUrl, window.location.origin);
      u.searchParams.set('t', targetSeconds.toString());
      mediaBaseOffset = targetSeconds;
      video.src = u.pathname + u.search;
      video.load();
      if (resume) video.play().catch((e) => console.log(e));
      window.showToast(`⏩ Saltando a ${formatTime(targetSeconds)}`, 'info');
    } else {
      video.currentTime = targetSeconds;
    }
  }
  window.seekPlayerTo = seekToPosition;

  video.addEventListener('timeupdate', () => {
    const current = mediaBaseOffset + video.currentTime;
    const duration = mediaTotalDuration > 0 ? mediaTotalDuration : (video.duration || 0);

    timeCurrent.textContent = formatTime(current);
    if (duration > 0) {
      timeDuration.textContent = formatTime(duration);
      const progressPercent = Math.min(100, (current / duration) * 100);
      timelineProgress.style.width = `${progressPercent}%`;
      timelineThumb.style.left = `${progressPercent}%`;
    }

    // Actualizar barra de buffer
    if (video.buffered.length > 0 && duration > 0) {
      const bufferedEnd = mediaBaseOffset + video.buffered.end(video.buffered.length - 1);
      const bufferPercent = Math.min(100, (bufferedEnd / duration) * 100);
      timelineBuffer.style.width = `${bufferPercent}%`;
    }
  });

  video.addEventListener('loadedmetadata', () => {
    if (video.duration && !isNaN(video.duration) && video.duration !== Infinity && mediaTotalDuration === 0) {
      mediaTotalDuration = video.duration;
      timeDuration.textContent = formatTime(video.duration);
    }
    if (video.videoWidth && video.videoHeight) {
      videoResolutionTag.textContent = `RES: ${video.videoWidth}x${video.videoHeight}`;
    }
  });

  video.addEventListener('ended', () => {
    iconPlay.style.display = 'block';
    iconPause.style.display = 'none';
    reportStateToServer('STOPPED');
  });

  video.addEventListener('error', () => {
    if (isHandingOffExternal) return;
    const err = video.error;
    const errCode = err ? err.code : 0;
    console.warn('[Video Player Error Code]:', errCode, err);

    if (!hasTriedProxyFallback && currentVideoUrl && !currentVideoUrl.startsWith('/api/proxy') && !currentVideoUrl.startsWith('/api/transcode')) {
      hasTriedProxyFallback = true;
      window.showToast('Optimizando transmisión a través del Proxy...', 'info');
      const isHls = currentVideoUrl.includes('.m3u8') || currentVideoUrl.includes('m3u8');
      const proxiedUrl = isHls ? `/api/proxy/hls?url=${encodeURIComponent(currentVideoUrl)}` : `/api/proxy?url=${encodeURIComponent(currentVideoUrl)}`;
      video.src = proxiedUrl;
      video.load();
      video.play().catch((err) => console.log('[Autoplay Proxy]', err));
    } else {
      if (!hasTriedTranscodeFallback && currentVideoUrl && !currentVideoUrl.startsWith('/api/transcode')) {
        hasTriedTranscodeFallback = true;
        const source = window.getPlayerClipContext();
        const params = new URLSearchParams(source.filePath ? { path: source.filePath } : { url: source.url });
        params.set('quality', selectQuality.value);
        params.set('t', String(source.position || 0));
        currentVideoUrl = buildTranscodeUrl(params);
        mediaBaseOffset = source.position || 0;
        video.src = currentVideoUrl;
        video.load();
        applySpeed();
        video.play().catch(() => {});
        window.showToast('Recuperando reproducción con el motor de compatibilidad...', 'info');
        return;
      }
      if (currentVideoUrl && currentVideoUrl.startsWith('/api/transcode') && !hasTriedHevcFallback) {
        const u = new URL(currentVideoUrl, location.origin);
        if (u.searchParams.get('hevc') === '1') {
          hasTriedHevcFallback = true;
          u.searchParams.delete('hevc');
          const pos = mediaBaseOffset + (video.currentTime || 0);
          u.searchParams.set('t', String(pos));
          mediaBaseOffset = pos;
          currentVideoUrl = u.pathname + u.search;
          video.src = currentVideoUrl;
          video.load();
          applySpeed();
          video.play().catch(() => {});
          window.showToast('Ajustando compatibilidad de video...', 'info');
          return;
        }
      }
      window.showToast('No se pudo reproducir la fuente. Si el enlace expiró, vuelve a transmitir desde la tablet.', 'error');
    }
  });

  function reportStateToServer(state) {
    if (window.wsClient) {
      window.wsClient.send({
        type: 'player_state_update',
        state,
        duration: mediaTotalDuration || video.duration || 0,
        position: mediaBaseOffset + (video.currentTime || 0),
        volume: Math.round(video.volume * 100),
        muted: video.muted
      });
    }
  }

  // ----------------------------------------------------
  // Controles de Interfaz (Play, Seek, Volumen, etc.)
  // ----------------------------------------------------
  btnPlayPause.addEventListener('click', () => {
    if (video.paused) {
      video.play();
    } else {
      video.pause();
    }
  });

  btnRewind.addEventListener('click', () => {
    const current = mediaBaseOffset + video.currentTime;
    seekToPosition(Math.max(0, current - 10));
  });

  btnForward.addEventListener('click', () => {
    const current = mediaBaseOffset + video.currentTime;
    seekToPosition(current + 10);
  });

  volSlider.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    video.volume = val;
    video.muted = val === 0;
    updateVolumeIcons();
  });

  btnVolToggle.addEventListener('click', () => {
    video.muted = !video.muted;
    updateVolumeIcons();
  });

  function updateVolumeIcons() {
    if (video.muted || video.volume === 0) {
      iconVolHigh.style.display = 'none';
      iconVolMute.style.display = 'block';
      volSlider.value = 0;
    } else {
      iconVolHigh.style.display = 'block';
      iconVolMute.style.display = 'none';
      volSlider.value = video.volume;
    }
  }

  // Barra de Línea de Tiempo (Scrubbing)
  timelineContainer.addEventListener('click', (e) => {
    const rect = timelineContainer.getBoundingClientRect();
    const pos = (e.clientX - rect.left) / rect.width;
    const duration = mediaTotalDuration > 0 ? mediaTotalDuration : (video.duration || 0);
    if (duration > 0) {
      seekToPosition(pos * duration);
    }
  });

  // Selector de Velocidad
  selectSpeed.addEventListener('change', (e) => {
    preferredSpeed = parseFloat(e.target.value);
    applySpeed();
    try { localStorage.setItem('castscreen.playbackSpeed', String(preferredSpeed)); } catch {}
  });

  // Selector de Calidad / Resolución de Video
  selectQuality?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (hls && hls.levels && hls.levels.length > 0) {
      const level = findHlsLevel(hls.levels, val);
      if (level !== -1) {
        hls.autoLevelCapping = level;
        hls.nextLevel = level;
        window.showToast?.(`Calidad ajustada hasta ${val}`, 'info');
      }
    } else {
      if (!currentVideoUrl) { window.showToast('Carga un video para ajustar la calidad', 'info'); return; }
      const context = window.getPlayerClipContext();
      const params = new URLSearchParams(context.filePath ? { path: context.filePath } : { url: context.url });
      params.set('quality', val);
      params.set('t', String(context.position));
      currentVideoUrl = buildTranscodeUrl(params);
      mediaBaseOffset = context.position;
      video.src = currentVideoUrl;
      video.load();
      video.play().catch(() => {});
      window.showToast(`Procesando hasta ${val}, sin ampliar el original`, 'info');
    }
  });

  video.addEventListener('loadedmetadata', () => {
    if (video.videoWidth && video.videoHeight) {
      videoResolutionTag.textContent = `RES: ${video.videoWidth}x${video.videoHeight}`;
    }
  });

  // Aspect Ratio
  btnAspectRatio.addEventListener('click', () => {
    aspectModeIndex = (aspectModeIndex + 1) % aspectModes.length;
    const mode = aspectModes[aspectModeIndex];
    video.style.objectFit = mode;
    window.showToast(`Ajuste de pantalla: ${mode.toUpperCase()}`, 'info');
  });

  // Picture in Picture
  btnPip.addEventListener('click', async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await video.requestPictureInPicture();
      }
    } catch (err) {
      console.warn('[PiP]', err);
    }
  });

  // ----------------------------------------------------
  // Modo Pantalla Completa & Auto-Ocultamiento de Controles
  // ----------------------------------------------------
  const theater = document.getElementById('theater-container');
  let controlsHideTimeout = null;

  function showControlsWithAutoHide() {
    theater.classList.remove('hide-controls');
    clearTimeout(controlsHideTimeout);

    if (!video.paused) {
      controlsHideTimeout = setTimeout(() => {
        const isFullscreen = document.fullscreenElement || document.webkitFullscreenElement;
        if (isFullscreen) {
          theater.classList.add('hide-controls');
        }
      }, 2500);
    }
  }

  theater.addEventListener('mousemove', showControlsWithAutoHide);
  theater.addEventListener('touchstart', showControlsWithAutoHide, { passive: true });
  theater.addEventListener('click', (e) => {
    if (e.target === video) {
      btnPlayPause.click();
    }
    showControlsWithAutoHide();
  });

  // Fullscreen
  btnFullscreen.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      theater.requestFullscreen().catch((err) => console.warn(err));
    } else {
      document.exitFullscreen().catch((err) => console.warn(err));
    }
  });

  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) {
      iconFullscreenEnter.style.display = 'none';
      iconFullscreenExit.style.display = 'block';
      showControlsWithAutoHide();
    } else {
      iconFullscreenEnter.style.display = 'block';
      iconFullscreenExit.style.display = 'none';
      theater.classList.remove('hide-controls');
      clearTimeout(controlsHideTimeout);
    }
  });

  // Atajos de Teclado
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      btnPlayPause.click();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      btnRewind.click();
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      btnForward.click();
    } else if (e.code === 'KeyF') {
      e.preventDefault();
      btnFullscreen.click();
    } else if (e.code === 'KeyM') {
      e.preventDefault();
      btnVolToggle.click();
    }
  });

  // ----------------------------------------------------
  // Botones de Descarga y Reproductor Externo
  // ----------------------------------------------------
  const handleDownloadClick = (forceModal = false) => {
    if (!currentVideoUrl) {
      window.showToast('No hay ningún video en reproducción para descargar.', 'warning');
      return;
    }
    if (window.downloaderManager) {
      const source = window.getPlayerClipContext();
      if (source.filePath) { window.showToast('Este video ya está guardado en tu biblioteca. Usa Recortar para descargar un fragmento.', 'info'); return; }
      window.downloaderManager.promptOrStartDownload(source.url, currentVideoTitle, forceModal);
    }
  };

  btnQuickDownload.addEventListener('click', () => handleDownloadClick(false));
  btnDownloadMeta.addEventListener('click', () => handleDownloadClick(false));

  const btnDownloadCustomMeta = document.getElementById('btn-download-custom-meta');
  if (btnDownloadCustomMeta) {
    btnDownloadCustomMeta.addEventListener('click', () => handleDownloadClick(true));
  }

  function getExternalVlcStreamUrl(source) {
    if (source?.url) {
      const isHls = source.url.includes('.m3u8') || source.url.includes('m3u8');
      return new URL(`${isHls ? '/api/proxy/hls' : '/api/proxy'}?url=${encodeURIComponent(source.url)}`, location.origin);
    }
    if (currentVideoUrl && (currentVideoUrl.startsWith('/downloads/') || currentVideoUrl.startsWith('/api/stream-file/'))) {
      return new URL(currentVideoUrl, location.origin);
    }
    return null;
  }

  function buildAndroidVlcIntent(streamUrl, title, positionSeconds) {
    const scheme = streamUrl.protocol.replace(':', '');
    const target = `${streamUrl.host}${streamUrl.pathname}${streamUrl.search}`;
    const parts = [
      `scheme=${scheme}`,
      'action=android.intent.action.VIEW',
      'type=video/*',
      'package=org.videolan.vlc'
    ];
    if (title) parts.push(`S.title=${encodeURIComponent(title)}`);
    if (Number.isFinite(positionSeconds) && positionSeconds > 1) {
      parts.push(`l.position=${Math.round(positionSeconds * 1000)}`);
    }
    return `intent://${target}#Intent;${parts.join(';')};end`;
  }

  async function handleOpenExternal() {
    if (isAndroid) {
      const source = window.getPlayerClipContext();
      const streamUrl = getExternalVlcStreamUrl(source);
      if (!streamUrl) {
        window.showToast('Envía o carga un video primero para abrirlo en VLC.', 'warning');
        return;
      }
      const intentUrl = buildAndroidVlcIntent(streamUrl, source.title || currentVideoTitle, source.position);
      isHandingOffExternal = true;
      if (hls) { hls.destroy(); hls = null; }
      video.pause();
      video.removeAttribute('src');
      video.load();
      window.showToast('🚀 Abriendo en VLC...', 'success');
      window.location.href = intentUrl;
      return;
    }
    try {
      const res = await fetch('/api/downloads');
      const downloads = await res.json();
      if (downloads && downloads.length > 0) {
        const latest = downloads[downloads.length - 1];
        const openRes = await fetch(`/api/open-external/${latest.id}`, { method: 'POST' });
        const openData = await openRes.json();
        if (openData.success) {
          window.showToast('🚀 Abriendo en tu Reproductor de Windows / VLC...', 'success');
        } else {
          window.showToast(openData.error || 'Aún se está preparando el archivo...', 'info');
        }
      } else {
        window.showToast('No hay ninguna descarga activa para abrir.', 'warning');
      }
    } catch (err) {
      console.error(err);
    }
  }

  const btnOpenExternal = document.getElementById('btn-open-external');
  if (btnOpenExternal) {
    if (isAndroid) {
      const labelSpan = btnOpenExternal.querySelector('span');
      if (labelSpan) labelSpan.textContent = 'Abrir en VLC';
      btnOpenExternal.title = 'Abrir el video actual en VLC';
    }
    btnOpenExternal.addEventListener('click', handleOpenExternal);
  }

  const btnPlayerVlc = document.getElementById('btn-player-vlc');
  if (btnPlayerVlc) {
    btnPlayerVlc.addEventListener('click', handleOpenExternal);
  }

  // ----------------------------------------------------
  // Modales (QR, Guía de Solución de Errores y Gestión)
  // ----------------------------------------------------
  btnShowQr.addEventListener('click', () => modalQr.classList.add('active'));
  btnCloseQr.addEventListener('click', () => modalQr.classList.remove('active'));

  btnHelpGuide.addEventListener('click', () => modalTroubleshooting.classList.add('active'));
  btnCloseTroubleshooting.addEventListener('click', () => modalTroubleshooting.classList.remove('active'));

  const allModals = [
    modalQr,
    modalTroubleshooting,
    document.getElementById('modal-rename'),
    document.getElementById('modal-download-naming'),
    document.getElementById('modal-rename-folder')
  ].filter(Boolean);

  allModals.forEach((modal) => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.remove('active');
    });
  });

  // ----------------------------------------------------
  // Transmisión Manual y Presets
  // ----------------------------------------------------
  formDirectCast.addEventListener('submit', (e) => {
    e.preventDefault();
    const url = inputDirectUrl.value.trim();
    if (url) {
      loadVideo(url, 'Video Manual');
      inputDirectUrl.value = '';
    }
  });

  presetChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      const url = chip.getAttribute('data-url');
      const title = chip.getAttribute('data-title');
      loadVideo(url, title);
    });
  });

  // ----------------------------------------------------
  // Consola de Logs
  // ----------------------------------------------------
  btnClearLogs.addEventListener('click', () => {
    logConsole.innerHTML = '';
  });

  function renderLogEntry(log) {
    if (!logConsole) return;
    const entry = document.createElement('div');
    entry.className = 'log-entry';
    for (const [className, value] of [['log-time', log.timestamp], ['log-level', String(log.level).toUpperCase()], ['log-msg', log.message]]) {
      const span = document.createElement('span');
      span.className = className;
      span.textContent = value;
      entry.appendChild(span);
    }
    logConsole.prepend(entry);
    while (logConsole.children.length > 100) logConsole.lastElementChild.remove();
  }

  // ----------------------------------------------------
  // Cargar Información de Red al Iniciar
  // ----------------------------------------------------
  async function fetchNetworkInfo() {
    try {
      const res = await fetch('/api/network-info');
      const data = await res.json();

      if (data.primaryIp) {
        displayLocalIp.textContent = `http://${data.primaryIp}:${data.port}`;
        modalQrLink.textContent = `http://${data.primaryIp}:${data.port}`;
      }
      if (data.qrDataUrl) {
        qrImage.src = data.qrDataUrl;
      }
      if (data.friendlyName) {
        document.getElementById('dlna-device-name').textContent = data.friendlyName;
      }
    } catch (e) {
      console.warn('[Network Info Error]', e);
    }
  }

  fetchNetworkInfo();

  // ----------------------------------------------------
  // Integración WebSocket y Comandos Remotos
  // ----------------------------------------------------
  if (window.wsClient) {
    window.wsClient.connect();

    window.wsClient.on('connected', () => {
      document.getElementById('wifi-status-text').textContent = 'Wi-Fi Activo & Listo';
      document.getElementById('wifi-status-badge').className = 'status-badge online';
    });

    window.wsClient.on('disconnected', () => {
      document.getElementById('wifi-status-text').textContent = 'Reconectando...';
      document.getElementById('wifi-status-badge').className = 'status-badge';
    });

    window.wsClient.on('init_state', (data) => {
      if (data.logs && Array.isArray(data.logs)) {
        data.logs.forEach((log) => renderLogEntry(log));
      }
      if (data.state && data.state.currentUri && data.state.currentUri.length > 5) {
        loadVideo(data.state.currentUri, data.state.currentTitle);
      }
    });

    window.wsClient.on('log', (data) => {
      if (data.log) renderLogEntry(data.log);
    });

    window.wsClient.on('remote_command', (data) => {
      const cmd = data.command;
      if (!cmd) return;

      console.log('[Remote Command Received]', { action: cmd.action, title: cmd.title });

      if (cmd.action === 'set_uri') {
        const isHls = cmd.uri.includes('.m3u8') || cmd.uri.includes('m3u8');
        let streamUrl = cmd.uri;
        if (isHls || !isTransportStream(cmd.uri)) {
          streamUrl = `${isHls ? '/api/proxy/hls' : '/api/proxy'}?url=${encodeURIComponent(cmd.uri)}`;
        }
        loadVideo(streamUrl, cmd.title || 'Video de Tablet');

        if (cmd.detection) {
          if (!cmd.detection.chapterDetected) {
            window.showToast('🎬 Video recibido de tablet. Pulsa "Descargar Video" si deseas guardarlo y definir su capítulo.', 'info');
          } else {
            window.showToast(`🎬 Video recibido: T${cmd.detection.season}_${cmd.detection.episode} (${cmd.detection.seriesName})`, 'success');
          }
        }
      } else if (cmd.action === 'play') {
        video.play().catch(() => window.showToast('Pulsa Play en el PC para permitir la reproducción', 'info'));
      } else if (cmd.action === 'toggle_play') {
        btnPlayPause.click();
      } else if (cmd.action === 'seek_relative') {
        seekToPosition(mediaBaseOffset + video.currentTime + Number(cmd.seconds || 0));
      } else if (cmd.action === 'request_download') {
        handleDownloadClick(true);
      } else if (cmd.action === 'pause') {
        video.pause();
      } else if (cmd.action === 'stop') {
        video.pause();
        seekToPosition(0);
        video.pause();
      } else if (cmd.action === 'seek') {
        if (cmd.seconds !== undefined) {
          seekToPosition(cmd.seconds);
        }
      } else if (cmd.action === 'set_volume') {
        if (cmd.volume !== undefined) {
          video.volume = Math.max(0, Math.min(1, cmd.volume / 100));
          updateVolumeIcons();
        }
      } else if (cmd.action === 'set_mute') {
        video.muted = !!cmd.muted;
        updateVolumeIcons();
      }
    });
  }
});
