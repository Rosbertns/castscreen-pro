/** Guarda únicamente el fotograma visible, con sus dimensiones originales. */
document.addEventListener('DOMContentLoaded', () => {
  const video = document.getElementById('main-video-player');
  const button = document.getElementById('btn-capture-frame');
  let busy = false;
  const available = () => video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
  const update = () => { button.disabled = busy || !available(); };
  for (const event of ['loadeddata', 'emptied', 'error', 'seeked']) video.addEventListener(event, update);
  button.addEventListener('click', async () => {
    if (busy || !available()) return;
    busy = true;
    button.setAttribute('aria-busy', 'true');
    update();
    try {
      const context = window.getPlayerClipContext?.();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('No se pudo crear la imagen')), 'image/png'));
      const title = (context?.title || 'Video').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 80) || 'Video';
      const seconds = Math.max(0, Math.floor(context?.position ?? video.currentTime));
      const stamp = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(value => String(value).padStart(2, '0')).join('-');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${title}_${stamp}_${Date.now()}.png`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      window.showToast?.('Imagen PNG enviada a descargas', 'success');
    } catch (error) {
      window.showToast?.(error.name === 'SecurityError' ? 'Este origen bloquea la captura de imágenes. Abre el video desde la biblioteca o mediante el proxy del receptor.' : 'No se pudo capturar la imagen. Espera a que el video cargue y vuelve a intentarlo.', 'danger');
    } finally {
      busy = false;
      button.removeAttribute('aria-busy');
      update();
    }
  });
  update();
});
