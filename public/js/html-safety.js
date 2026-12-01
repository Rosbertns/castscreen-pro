window.escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
// Argumento JavaScript serializado, escapado para el atributo HTML que lo contiene.
window.htmlJsArg = value => window.escapeHtml(JSON.stringify(String(value ?? '')));
