import { handleApi } from './api.js';
import { withSecurityHeaders } from './lib/http.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env);
    const response = await env.ASSETS.fetch(request);
    return withSecurityHeaders(response, env);
  }
};
