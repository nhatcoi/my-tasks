// External MV3 CSP-safe FOUC prevention script (loaded synchronously before CSS/React)
try {
  var scheme = localStorage.getItem('color-scheme');
  var meta = document.querySelector('meta[name="color-scheme"]');
  if (meta && (scheme === 'light' || scheme === 'dark')) {
    meta.setAttribute('content', scheme);
  }
  var tint = localStorage.getItem('paseo-tint') || 'paseo';
  document.documentElement.setAttribute('data-paseo-tint', tint);
} catch (_e) {
  // ignore blocked storage
}
