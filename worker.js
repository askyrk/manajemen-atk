// Workers Builds memakai handler yang sama dengan Cloudflare Pages Functions.
import { onRequestPost } from './functions/api/scan-nota.js';

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/scan-nota') {
      return env.ASSETS.fetch(request);
    }
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    }
    return onRequestPost({ request, env });
  }
};
