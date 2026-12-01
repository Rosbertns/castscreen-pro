document.addEventListener('DOMContentLoaded', () => {
  const video = document.getElementById('main-video-player');
  const button = document.getElementById('btn-mark-moment');
  const panel = document.getElementById('moment-panel');
  const list = document.getElementById('moment-list');
  const storageKey = 'castscreen.shortMoments';
  let records = {};
  let revision = 0;
  try { records = JSON.parse(sessionStorage.getItem(storageKey) || '{}'); if (!records || typeof records !== 'object' || Array.isArray(records)) records = {}; } catch {}
  const ready = () => video.readyState >= 2 && !!window.getPlayerClipContext?.().url;
  const sourceKey = async context => {
    // Guardar una huella evita conservar enlaces privados de transmisión.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(context.filePath || context.url));
    return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  };
  const save = () => {
    try { sessionStorage.setItem(storageKey, JSON.stringify(records)); }
    catch { window.showToast?.('Los momentos se conservarán solo hasta recargar esta página', 'warning'); }
  };
  const time = seconds => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60].map(value => String(value).padStart(2, '0')).join(':');
  async function render() {
    const version = ++revision;
    button.disabled = !ready();
    list.replaceChildren();
    panel.hidden = true;
    const context = window.getPlayerClipContext?.();
    if (!context?.url) return;
    const key = await sourceKey(context);
    if (version !== revision) return;
    const moments = Array.isArray(records[key]) ? records[key] : [];
    panel.hidden = moments.length === 0;
    for (const moment of moments) {
      const row = document.createElement('div');
      row.className = 'moment-row';
      const jump = document.createElement('button');
      jump.className = 'btn btn-secondary';
      jump.textContent = time(moment.position);
      jump.title = 'Volver a este momento';
      jump.onclick = () => window.seekPlayerTo?.(moment.position);
      const label = document.createElement('input');
      label.className = 'input-text';
      label.value = moment.label;
      label.maxLength = 100;
      label.setAttribute('aria-label', `Nota del momento ${time(moment.position)}`);
      label.onchange = () => { moment.label = label.value.trim() || 'Momento'; save(); };
      const clip = document.createElement('button');
      clip.className = 'btn btn-secondary';
      clip.textContent = 'Recortar';
      clip.onclick = () => {
        const manager = window.clipManager;
        if (!manager?.usePlayer()) return;
        manager.inputStart.value = manager.formatSeconds(moment.position);
        const duration = window.getPlayerClipContext().duration;
        manager.inputEnd.value = manager.formatSeconds(duration > 0 ? Math.min(duration, moment.position + 30) : moment.position + 30);
        manager.updateLiveDuration();
        manager.switchTab('clipper');
      };
      const remove = document.createElement('button');
      remove.className = 'btn btn-secondary';
      remove.textContent = 'Quitar';
      remove.setAttribute('aria-label', `Quitar momento ${time(moment.position)}`);
      remove.onclick = () => { records[key] = moments.filter(item => item !== moment); save(); render(); };
      row.append(jump, label, clip, remove);
      list.append(row);
    }
  }
  button.addEventListener('click', async () => {
    if (!ready()) return;
    const context = window.getPlayerClipContext();
    const key = await sourceKey(context);
    const currentKey = await sourceKey(window.getPlayerClipContext());
    if (currentKey !== key) return;
    const moments = records[key] ||= [];
    const position = Math.floor(context.position);
    if (moments.some(moment => moment.position === position)) { window.showToast?.('Este momento ya está marcado', 'info'); return; }
    moments.push({ position, label: `Momento ${moments.length + 1}` });
    moments.sort((a, b) => a.position - b.position);
    save();
    await render();
    window.showToast?.(`Momento marcado: ${time(position)}`, 'success');
  });
  for (const event of ['loadeddata', 'loadedmetadata', 'emptied', 'error']) video.addEventListener(event, render);
  render();
});
