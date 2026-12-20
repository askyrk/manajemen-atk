// Adapter sesi admin Supply, dimuat sebelum app.js.
const supplySso = (function() {
  const key = 'veropsa-auth';
  const shared = location.hostname === 'veropsa.com' || location.hostname.endsWith('.veropsa.com');
  const attributes = '; Domain=.veropsa.com; Path=/; SameSite=Lax; Secure';

  // Match Veropsa Account's cookie-storage.js: .n is the count, .0, .1, ... are
  // independently URL-encoded chunks of at most 3000 bytes each.
  function cookies() {
    return new Map(document.cookie.split(/;\s*/).map(pair => {
      const i = pair.indexOf('=');
      return [pair.slice(0, i), pair.slice(i + 1)];
    }));
  }

  function expire(name) {
    document.cookie = name + '=; Max-Age=0' + attributes;
  }

  function removeChunks(name, keep) {
    for (const part of cookies().keys()) {
      if (!part.startsWith(name + '.')) continue;
      const suffix = part.slice(name.length + 1);
      if (/^\d+$/.test(suffix) && Number(suffix) >= keep) expire(part);
    }
  }

  const storage = {
    getItem(name) {
      const parts = cookies();
      const count = Number(parts.get(name + '.n'));
      if (!Number.isInteger(count) || count < 1 || count > parts.size) return null;
      let value = '';
      try {
        for (let i = 0; i < count; i++) {
          const part = parts.get(name + '.' + i);
          if (part === undefined) return null;
          value += decodeURIComponent(part);
        }
      } catch {
        return null;
      }
      return value;
    },
    setItem(name, value) {
      const chunks = [''];
      for (const char of value) {
        const encoded = encodeURIComponent(char);
        if (chunks[chunks.length - 1].length + encoded.length > 3000) chunks.push('');
        chunks[chunks.length - 1] += encoded;
      }
      const attrs = '; Max-Age=34560000' + attributes;
      chunks.forEach((part, i) => { document.cookie = name + '.' + i + '=' + part + attrs; });
      document.cookie = name + '.n=' + chunks.length + attrs;
      removeChunks(name, chunks.length);
    },
    removeItem(name) {
      expire(name + '.n');
      removeChunks(name, 0);
      expire(name);
    }
  };

  function clearSession(projectUrl) {
    const legacy = 'sb-' + new URL(projectUrl).hostname.split('.')[0] + '-auth-token';
    for (const suffix of ['', '-code-verifier', '-user']) {
      if (shared) storage.removeItem(key + suffix);
      try {
        localStorage.removeItem(key + suffix);
        localStorage.removeItem(legacy + suffix);
      } catch { /* Browser storage may be disabled. */ }
    }
  }

  return {
    options: shared ? { auth: { storageKey: key, storage } } : undefined,
    clearSession
  };
})();
