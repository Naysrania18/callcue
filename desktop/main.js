import { app, BrowserWindow, desktopCapturer, ipcMain, net, safeStorage, screen, session, shell } from 'electron';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from './src/config.js';
import { PROTOCOL, findLinkArg, isSiteUrl, newState, parseLinkUrl, signInUrl, statesMatch } from './src/link.js';
import { AppCapture, listApps, loadNative } from './src/appaudio.js';
import { LiveSession } from './src/live.js';
import { ServerClient } from './src/server.js';
import { JsonStore, PendingLink, TokenStore } from './src/store.js';
import { parseFontSize, parseProfile, parseSegment, parseSize, parseStart } from './src/validate.js';

const here = dirname(fileURLToPath(import.meta.url));
const RENDERER_FILE = join(here, 'renderer', 'index.html');
const RENDERER_URL = pathToFileURL(RENDERER_FILE).href;
const DEFAULT_BOUNDS = { width: 460, height: 340 };
const EVENT_CHANNEL = 'callcue:event';

app.setAppUserModelId('app.callcue.desktop');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start() {
  const config = loadConfig(app.isPackaged ? join(process.resourcesPath, 'config.json') : join(here, 'config.json'));
  const userData = app.getPath('userData');
  const tokens = new TokenStore(join(userData, 'token.bin'), safeStorage);
  const pending = new PendingLink(join(userData, 'pending-link.json'));
  const prefs = new JsonStore(join(userData, 'window.json'));

  let token = null;
  let win = null;
  let live = null;
  let capture = null;
  const native = loadNative();
  let queuedLink = findLinkArg(process.argv);
  let saveTimer = null;

  const client = new ServerClient({
    siteUrl: config.siteUrl,
    getToken: () => token,
    fetchImpl: (url, init) => net.fetch(url, init)
  });

  // The "callcue://" address opens this app. In development Windows must be told to start electron with this folder.
  if (process.defaultApp) {
    if (process.argv.length >= 2) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }

  function send(event) {
    if (win && !win.isDestroyed()) win.webContents.send(EVENT_CHANNEL, event);
  }

  function isOwnFrame(frame) {
    return Boolean(win && frame && frame === win.webContents.mainFrame);
  }

  // Permission requests come from our own window and page only. Capturing the screen's sound asks for "media"
  // with no media types listed; a microphone request lists "audio" and is refused.
  function isOwnRequest(contents, permission, details) {
    if (!win || contents !== win.webContents || details?.requestingUrl !== RENDERER_URL) return false;
    if (permission === 'display-capture') return true;
    return permission === 'media' && (details.mediaTypes || []).length === 0;
  }

  function trusted(event) {
    return isOwnFrame(event.senderFrame);
  }

  /* ---------- Window ---------- */

  function startBounds() {
    const saved = prefs.read();
    const width = Number.isFinite(saved.width) ? saved.width : DEFAULT_BOUNDS.width;
    const height = Number.isFinite(saved.height) ? saved.height : DEFAULT_BOUNDS.height;
    const visible = Number.isFinite(saved.x) && Number.isFinite(saved.y) && screen.getAllDisplays().some(({ workArea: a }) => (
      saved.x + 80 > a.x && saved.x < a.x + a.width - 80 && saved.y >= a.y && saved.y < a.y + a.height - 40
    ));
    return visible ? { x: saved.x, y: saved.y, width, height } : { width, height, center: true };
  }

  function remember(extra = {}) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || win.isMinimized()) return;
      const { x, y, width, height } = win.getBounds();
      prefs.write({ ...prefs.read(), x, y, width, height, ...extra });
    }, 400);
  }

  function createWindow() {
    win = new BrowserWindow({
      ...startBounds(),
      minWidth: 340,
      minHeight: 220,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      resizable: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      title: 'CallCue',
      icon: join(here, 'build', 'icon.png'),
      webPreferences: {
        preload: join(here, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        devTools: !app.isPackaged
      }
    });
    win.setAlwaysOnTop(true, 'floating');
    win.once('ready-to-show', () => win.show());
    win.on('resize', () => remember());
    win.on('move', () => remember());
    win.on('close', (event) => {
      if (!live) return;
      // Give the session back to the server before the window goes away.
      event.preventDefault();
      live.end('user').finally(() => win.destroy());
    });
    win.on('closed', () => {
      win = null;
    });

    const contents = win.webContents;
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadFile(RENDERER_FILE);
  }

  function hardenSession() {
    const ses = session.defaultSession;
    // Only our own window may ask for screen sound. The microphone and everything else is refused.
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(isOwnRequest(contents, permission, details));
    });
    ses.setPermissionCheckHandler((contents, permission, _origin, details) => isOwnRequest(contents, permission, details));
    // Share the primary screen's sound (Windows "loopback") without showing a picker. The renderer drops the video.
    ses.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        if (request.frame?.url !== RENDERER_URL) return callback({});
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        const primary = String(screen.getPrimaryDisplay().id);
        const source = sources.find((item) => item.display_id === primary) || sources[0];
        return source ? callback({ video: source, audio: 'loopback' }) : callback({});
      } catch {
        return callback({});
      }
    }, { useSystemPicker: false });
  }

  /* ---------- Sign-in ---------- */

  async function currentState() {
    const fontSize = parseFontSize(prefs.read().fontSize) || 19;
    if (!token) return { signedIn: false, fontSize };
    try {
      const me = await client.me();
      return {
        signedIn: true,
        fontSize,
        email: me.email || '',
        freeAvailable: Boolean(me.freeInterviewAvailable),
        credits: Number.isFinite(me.credits) ? me.credits : 0,
        hasProfile: Boolean((me.cv || '').trim() || (me.jobDescription || '').trim())
      };
    } catch (err) {
      if (err.status === 401) {
        token = null;
        tokens.clear();
        return { signedIn: false, fontSize };
      }
      return { signedIn: true, fontSize, email: '', freeAvailable: false, credits: 0, offline: true, error: err.message };
    }
  }

  function handleLink(value) {
    if (!win) {
      queuedLink = value;
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    const link = parseLinkUrl(value);
    const waiting = pending.peek();
    if (!link || !waiting || !statesMatch(waiting, link.state)) {
      send({ type: 'auth-error', message: 'That sign-in link is not valid or has expired. Press Sign in to try again.' });
      return;
    }
    pending.clear();
    try {
      tokens.save(link.token);
    } catch (err) {
      send({ type: 'auth-error', message: err.message });
      return;
    }
    token = link.token;
    send({ type: 'auth-changed' });
  }

  async function signOut() {
    if (live) await live.end('user');
    if (token) {
      try {
        await client.unlink();
      } catch {
        // The token is removed from this computer either way.
      }
    }
    token = null;
    tokens.clear();
    pending.clear();
  }

  /* ---------- Messages from the window ---------- */

  function bindIpc() {
    ipcMain.handle('callcue:get-state', (event) => (trusted(event) ? currentState() : null));

    ipcMain.handle('callcue:sign-in', async (event) => {
      if (!trusted(event)) return { ok: false };
      const state = newState();
      pending.save(state);
      const url = signInUrl(config.siteUrl, state);
      if (!isSiteUrl(url, config.siteUrl)) return { ok: false };
      await shell.openExternal(url);
      return { ok: true };
    });

    ipcMain.handle('callcue:sign-out', async (event) => {
      if (!trusted(event)) return null;
      await signOut();
      return currentState();
    });

    ipcMain.handle('callcue:open-buy', async (event) => {
      if (!trusted(event)) return { ok: false };
      const url = `${config.siteUrl}/app.html`;
      if (!isSiteUrl(url, config.siteUrl)) return { ok: false };
      await shell.openExternal(url);
      return { ok: true };
    });

    ipcMain.handle('callcue:get-profile', async (event) => {
      if (!trusted(event)) return { ok: false };
      try {
        const me = await client.me();
        return { ok: true, about: me.cv || '', context: me.jobDescription || '' };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });

    ipcMain.handle('callcue:save-profile', async (event, payload) => {
      if (!trusted(event)) return { ok: false };
      const profile = parseProfile(payload);
      if (!profile) return { ok: false, message: 'That text is too long. Keep each box under 20,000 characters.' };
      try {
        await client.saveProfile(profile);
        return { ok: true };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });

    ipcMain.handle('callcue:list-sources', (event) => (
      trusted(event) ? listApps(native).map(({ pid, label }) => ({ pid, label })) : []
    ));

    ipcMain.handle('callcue:start-session', async (event, payload) => {
      if (!trusted(event)) return { ok: false, message: 'Not allowed.' };
      const request = parseStart(payload);
      if (!request) return { ok: false, message: 'Choose Meeting or Interview.' };
      const { mode, source } = request;
      if (live) return { ok: false, message: 'A session is already running.' };
      let app = null;
      if (source.kind === 'app') {
        app = listApps(native).find((item) => item.pid === source.pid);
        if (!app) return { ok: false, message: 'That app is not open. Open it, join your meeting and try again.' };
      }
      try {
        const started = await client.startSession();
        const expiresAt = new Date(started.expiresAt).getTime();
        if (!started.sessionId || !Number.isFinite(expiresAt)) throw new Error('The server sent an unexpected reply.');
        live = new LiveSession({
          client,
          sessionId: started.sessionId,
          mode,
          expiresAt,
          emit: send,
          onEnded: (ended) => {
            if (live === ended) live = null;
            capture?.stop();
            capture = null;
          }
        });
        if (app) {
          try {
            capture = new AppCapture({
              native,
              processName: app.processName,
              onSegment: (segment) => live?.handleSegment(segment),
              onSpeech: () => live?.speech(),
              onLost: () => send({ type: 'error', message: `${app.label} sound stopped. Waiting for it to come back.` }),
              onRecovered: () => {
                send({ type: 'recovered' });
              }
            });
            capture.start(app.pid);
          } catch {
            await live.end('user');
            return { ok: false, message: `Could not listen to ${app.label}. Try again.` };
          }
        }
        return { ok: true, expiresAt, kind: started.kind };
      } catch (err) {
        return { ok: false, code: err.code, message: err.message };
      }
    });

    ipcMain.handle('callcue:end-session', async (event) => {
      if (!trusted(event)) return { ok: false };
      await live?.end('user');
      return { ok: true };
    });

    ipcMain.on('callcue:segment', (event, payload) => {
      if (!trusted(event) || !live) return;
      const segment = parseSegment(payload);
      if (segment) live.handleSegment(segment);
    });
    ipcMain.on('callcue:reconnect-source', (event) => {
      if (trusted(event)) capture?.reconnect();
    });
    ipcMain.on('callcue:speech', (event) => {
      if (trusted(event)) live?.speech();
    });
    ipcMain.on('callcue:capture-ended', (event) => {
      if (trusted(event)) live?.end('stopped');
    });

    ipcMain.on('callcue:minimize', (event) => {
      if (trusted(event)) win.minimize();
    });
    ipcMain.on('callcue:close', (event) => {
      if (trusted(event)) win.close();
    });
    ipcMain.on('callcue:resize', (event, payload) => {
      const size = parseSize(payload);
      if (trusted(event) && size) win.setSize(size.width, size.height);
    });
    ipcMain.on('callcue:set-font', (event, value) => {
      const size = parseFontSize(value);
      if (trusted(event) && size) prefs.write({ ...prefs.read(), fontSize: size });
    });
  }

  /* ---------- Start ---------- */

  // macOS delivers callcue:// links through this event (Windows passes them as a start-up argument).
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleLink(url);
  });

  app.on('second-instance', (_event, argv) => {
    const link = findLinkArg(argv);
    if (link) handleLink(link);
    else if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.on('window-all-closed', () => app.quit());

  app.whenReady().then(() => {
    token = tokens.load();
    hardenSession();
    bindIpc();
    createWindow();
    if (queuedLink) {
      const link = queuedLink;
      queuedLink = null;
      win.webContents.once('did-finish-load', () => handleLink(link));
    }
  });
}
