// Talks to the CallCue server. The token lives here in the main process and never reaches the window.

export class ServerError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class ServerClient {
  constructor({ siteUrl, getToken, fetchImpl = fetch }) {
    this.siteUrl = siteUrl;
    this.getToken = getToken;
    this.fetch = fetchImpl;
  }

  async request(path, { method = 'POST', json, body, headers = {}, signal } = {}) {
    const token = this.getToken();
    if (!token) throw new ServerError(401, 'not_signed_in', 'Sign in to continue.');
    const finalHeaders = { authorization: `Bearer ${token}`, ...headers };
    if (json !== undefined) finalHeaders['content-type'] = 'application/json';
    let response;
    try {
      response = await this.fetch(`${this.siteUrl}${path}`, {
        method,
        headers: finalHeaders,
        body: json !== undefined ? JSON.stringify(json) : body,
        signal
      });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new ServerError(0, 'offline', 'Connection problem. The next question will try again.');
    }
    if (!response.ok) {
      let detail = null;
      try {
        detail = (await response.json()).error;
      } catch {
        detail = null;
      }
      throw new ServerError(response.status, detail?.code || 'error', detail?.message || 'Something went wrong.');
    }
    return response;
  }

  async me() {
    return (await this.request('/api/me', { method: 'GET' })).json();
  }

  async saveProfile({ about, context }) {
    const response = await this.request('/api/profile', { method: 'PUT', json: { cv: about, jobDescription: context } });
    return response.json();
  }

  async startSession() {
    return (await this.request('/api/sessions')).json();
  }

  async transcribe(sessionId, audio, mimeType, signal) {
    const response = await this.request(`/api/sessions/${sessionId}/transcribe`, {
      body: audio,
      headers: { 'content-type': mimeType },
      signal
    });
    return (await response.json()).text || '';
  }

  answer(sessionId, body, signal) {
    return this.request(`/api/sessions/${sessionId}/answer`, { json: body, signal });
  }

  async endSession(sessionId) {
    return (await this.request(`/api/sessions/${sessionId}/end`)).json();
  }

  unlink() {
    return this.request('/api/extension/unlink');
  }
}
