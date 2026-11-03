(() => {
  if (window.__callcueOverlay) return;
  window.__callcueOverlay = true;

  const LAYOUT_KEY = 'callcueOverlayLayout';
  const MAX_HISTORY = 4;
  const DEFAULT_LAYOUT = { x: null, y: 90, w: 440, h: 320, fontSize: 20 };
  const STATUS_TEXT = {
    listening: 'Listening',
    hearing: 'Hearing speech',
    thinking: 'Thinking',
    answering: 'Answering',
    stopped: 'Stopped',
    error: 'Connection problem'
  };

  // Closed shadow root: the call page's styles cannot change the overlay, and ours cannot leak out.
  const host = document.createElement('div');
  host.style.cssText = 'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647;';
  const root = host.attachShadow({ mode: 'closed' });

  root.innerHTML = `
    <style>
      * { box-sizing: border-box; }
      .panel {
        --fs: 20px;
        position: fixed;
        display: none;
        flex-direction: column;
        min-width: 300px;
        min-height: 150px;
        max-width: 95vw;
        max-height: 90vh;
        resize: both;
        overflow: hidden;
        color: #F4F6FF;
        background: rgba(22, 33, 62, 0.8);
        backdrop-filter: blur(14px) saturate(140%);
        -webkit-backdrop-filter: blur(14px) saturate(140%);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 20px;
        box-shadow: 0 6px 0 rgba(76, 51, 199, 0.85), 0 18px 40px rgba(0, 0, 0, 0.35);
        font-family: "Nunito", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif;
      }
      .panel.visible { display: flex; }
      .panel.min { height: auto !important; min-height: 0; resize: none; }
      .panel.min .body, .panel.min .heard { display: none; }
      header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 8px 8px 14px;
        cursor: grab;
        user-select: none;
        touch-action: none;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      }
      header.dragging { cursor: grabbing; }
      .dot { width: 11px; height: 11px; border-radius: 50%; background: #7B86AA; flex: none; }
      .dot.listening { background: #2BD49B; }
      .dot.hearing { background: #FFC738; }
      .dot.thinking, .dot.answering { background: #8EA8FF; }
      .dot.error { background: #E5484D; }
      .status { font-size: 15px; font-weight: 700; color: #A9B3D6; white-space: nowrap; }
      .timer { font-size: 15px; font-weight: 800; font-variant-numeric: tabular-nums; }
      .spacer { flex: 1; }
      button {
        all: unset;
        cursor: pointer;
        font: 800 15px/1 inherit;
        font-family: inherit;
        color: #F4F6FF;
        background: rgba(255, 255, 255, 0.1);
        padding: 7px 9px;
        border-radius: 9px;
      }
      button:hover { background: rgba(255, 255, 255, 0.2); }
      button:focus-visible { outline: 2px solid #8EA8FF; }
      .body { flex: 1; overflow-y: auto; padding: 14px 18px 16px; font-size: var(--fs); line-height: 1.45; }
      .empty { color: #A9B3D6; font-size: 16px; margin: 0; }
      .say { margin: 0 0 0.5em; font-weight: 800; color: #FFFFFF; }
      ul { margin: 0; padding-left: 1.1em; }
      li { margin: 0 0 0.4em; }
      li::marker { color: #2BD49B; }
      .history {
        margin-top: 14px;
        padding-top: 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
        font-size: calc(var(--fs) * 0.8);
        opacity: 0.55;
      }
      .history .answer + .answer { margin-top: 10px; }
      .history .say { font-weight: 700; }
      .error { color: #FFB4B8; font-size: 15px; margin: 8px 0 0; }
      .heard {
        padding: 8px 14px 10px;
        font-size: 14px;
        color: #A9B3D6;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
      }
      @media (prefers-reduced-motion: no-preference) {
        .dot.hearing, .dot.thinking { animation: pulse 1s ease-in-out infinite; }
        @keyframes pulse { 50% { opacity: 0.35; } }
      }
    </style>
    <section class="panel" role="complementary" aria-label="CallCue answers">
      <header>
        <span class="dot"></span>
        <span class="status">Stopped</span>
        <span class="timer"></span>
        <span class="spacer"></span>
        <button type="button" data-action="smaller" aria-label="Smaller text">A−</button>
        <button type="button" data-action="larger" aria-label="Larger text">A+</button>
        <button type="button" data-action="minimize" aria-label="Minimize">–</button>
        <button type="button" data-action="hide" aria-label="Hide until the next answer">✕</button>
      </header>
      <div class="body" aria-live="polite">
        <p class="empty">Listening. Your talking points appear here when the other person finishes a question.</p>
        <div class="current"></div>
        <p class="error" hidden></p>
        <div class="history" hidden></div>
      </div>
      <div class="heard">Heard: nothing yet</div>
    </section>
  `;

  const panel = root.querySelector('.panel');
  const header = root.querySelector('header');
  const dot = root.querySelector('.dot');
  const statusEl = root.querySelector('.status');
  const timerEl = root.querySelector('.timer');
  const emptyEl = root.querySelector('.empty');
  const currentEl = root.querySelector('.current');
  const errorEl = root.querySelector('.error');
  const historyEl = root.querySelector('.history');
  const heardEl = root.querySelector('.heard');

  let layout = { ...DEFAULT_LAYOUT };
  let currentId = null;
  let currentText = '';
  const history = [];
  let drag = null;
  let saveTimer = null;
  let expiresAt = 0;
  let clock = null;

  function mount() {
    if (!host.isConnected) (document.body || document.documentElement).appendChild(host);
  }

  function place(x, y) {
    const rect = panel.getBoundingClientRect();
    const width = rect.width || layout.w;
    layout.x = Math.min(Math.max(0, x), Math.max(0, window.innerWidth - width));
    layout.y = Math.min(Math.max(0, y), Math.max(0, window.innerHeight - 40));
    panel.style.left = `${layout.x}px`;
    panel.style.top = `${layout.y}px`;
  }

  function applyLayout() {
    panel.style.width = `${layout.w}px`;
    panel.style.height = `${layout.h}px`;
    panel.style.setProperty('--fs', `${layout.fontSize}px`);
    place(layout.x ?? window.innerWidth - layout.w - 24, layout.y);
  }

  function saveLayout() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      chrome.storage.local.set({ [LAYOUT_KEY]: layout }).catch(() => {});
    }, 300);
  }

  async function loadLayout() {
    try {
      const stored = await chrome.storage.local.get(LAYOUT_KEY);
      if (stored[LAYOUT_KEY]) layout = { ...DEFAULT_LAYOUT, ...stored[LAYOUT_KEY] };
    } catch {
      layout = { ...DEFAULT_LAYOUT };
    }
    applyLayout();
  }

  function show() {
    mount();
    panel.classList.add('visible');
    applyLayout();
  }

  function setStatus(state) {
    dot.className = `dot ${state}`;
    statusEl.textContent = STATUS_TEXT[state] || state;
  }

  function tickClock() {
    const remaining = Math.max(0, expiresAt - Date.now());
    const minutes = Math.floor(remaining / 60000);
    const seconds = Math.floor((remaining % 60000) / 1000);
    timerEl.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function cleanLine(line) {
    return line.replace(/^([-*•]|\d+[.)])\s*/, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').trim();
  }

  function buildAnswer(text) {
    const block = document.createElement('div');
    block.className = 'answer';
    let list = null;
    text.split('\n').map((line) => line.trim()).filter(Boolean).forEach((line) => {
      const isBullet = /^([-*•]|\d+[.)])\s+/.test(line);
      const clean = cleanLine(line);
      if (!clean) return;
      if (isBullet) {
        if (!list) {
          list = document.createElement('ul');
          block.append(list);
        }
        const item = document.createElement('li');
        item.textContent = clean;
        list.append(item);
      } else {
        list = null;
        const say = document.createElement('p');
        say.className = 'say';
        say.textContent = clean;
        block.append(say);
      }
    });
    return block;
  }

  function render() {
    const hasAnswer = Boolean(currentText.trim());
    emptyEl.hidden = hasAnswer || history.length > 0;
    currentEl.replaceChildren(hasAnswer ? buildAnswer(currentText) : '');
    historyEl.replaceChildren(...history.map(buildAnswer));
    historyEl.hidden = history.length === 0;
  }

  function reset() {
    currentText = '';
    currentId = null;
    history.length = 0;
    errorEl.hidden = true;
    emptyEl.textContent = 'Listening. Your talking points appear here when the other person finishes a question.';
    heardEl.textContent = 'Heard: nothing yet';
    render();
  }

  function handle(payload) {
    switch (payload.event) {
      case 'start':
        reset();
        show();
        setStatus('listening');
        expiresAt = new Date(payload.expiresAt).getTime();
        clearInterval(clock);
        clock = setInterval(tickClock, 1000);
        tickClock();
        break;
      case 'status':
        setStatus(payload.state);
        break;
      case 'transcript':
        heardEl.textContent = `Heard: ${payload.text}`;
        heardEl.title = payload.text;
        break;
      case 'answer-start':
        show();
        if (currentText.trim()) {
          history.unshift(currentText);
          history.length = Math.min(history.length, MAX_HISTORY);
        }
        currentId = payload.id;
        currentText = '';
        errorEl.hidden = true;
        setStatus('answering');
        render();
        break;
      case 'answer-delta':
        if (payload.id !== currentId) break;
        currentText += payload.text;
        render();
        break;
      case 'error':
        errorEl.textContent = payload.message;
        errorEl.hidden = false;
        setStatus('error');
        break;
      case 'stopped':
        clearInterval(clock);
        timerEl.textContent = '';
        setStatus('stopped');
        if (!currentText.trim() && !history.length) emptyEl.textContent = payload.text;
        else {
          errorEl.textContent = payload.text;
          errorEl.hidden = false;
        }
        break;
      default:
        break;
    }
  }

  header.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'smaller' || action === 'larger') {
      layout.fontSize = Math.min(40, Math.max(14, layout.fontSize + (action === 'larger' ? 2 : -2)));
      applyLayout();
      saveLayout();
    } else if (action === 'minimize') {
      panel.classList.toggle('min');
      const minimized = panel.classList.contains('min');
      button.textContent = minimized ? '+' : '–';
      button.setAttribute('aria-label', minimized ? 'Expand' : 'Minimize');
    } else if (action === 'hide') {
      panel.classList.remove('visible');
    }
  });

  header.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('button')) return;
    const rect = panel.getBoundingClientRect();
    drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    header.classList.add('dragging');
    header.setPointerCapture(event.pointerId);
  });

  header.addEventListener('pointermove', (event) => {
    if (drag) place(event.clientX - drag.dx, event.clientY - drag.dy);
  });

  const endDrag = () => {
    if (!drag) return;
    drag = null;
    header.classList.remove('dragging');
    saveLayout();
  };
  header.addEventListener('pointerup', endDrag);
  header.addEventListener('pointercancel', endDrag);

  new ResizeObserver(() => {
    if (!panel.classList.contains('visible') || panel.classList.contains('min')) return;
    const rect = panel.getBoundingClientRect();
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w === layout.w && h === layout.h) return;
    layout.w = w;
    layout.h = h;
    saveLayout();
  }).observe(panel);

  window.addEventListener('resize', () => {
    if (panel.classList.contains('visible')) place(layout.x ?? 0, layout.y);
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'callcue-ping') {
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === 'callcue' && message.payload) handle(message.payload);
    return false;
  });

  mount();
  loadLayout();
})();
