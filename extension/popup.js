const CALL_URLS = [
  /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/,
  /^https:\/\/teams\.microsoft\.com\//,
  /^https:\/\/teams\.live\.com\//,
  /^https:\/\/([a-z0-9-]+\.)*teams\.cloud\.microsoft\//
];

const $ = (id) => document.getElementById(id);
let activeTab = null;

function send(message) {
  return chrome.runtime.sendMessage({ target: 'background', ...message });
}

function showView(name) {
  document.querySelectorAll('[data-view]').forEach((section) => {
    section.hidden = section.dataset.view !== name;
  });
}

function showMessage(text) {
  $('message').textContent = text || '';
  $('message').hidden = !text;
}

function renderBalance(me) {
  if (me.freeInterviewAvailable) {
    $('count').textContent = '1';
    $('balanceTitle').textContent = 'Free session';
    $('balanceText').textContent = 'Up to 30 minutes';
    return true;
  }
  $('count').textContent = String(me.credits);
  if (me.credits > 0) {
    $('balanceTitle').textContent = me.credits === 1 ? '1 session left' : `${me.credits} sessions left`;
    $('balanceText').textContent = 'Up to 60 minutes each';
    return true;
  }
  $('balanceTitle').textContent = 'No sessions left';
  $('balanceText').textContent = 'Buy one to start';
  return false;
}

async function refresh() {
  showMessage('');
  const status = await send({ type: 'status' });
  $('signOut').hidden = !status?.linked;
  $('email').textContent = status?.me?.email || '';

  if (!status?.linked) {
    showView('signin');
    if (status?.error) showMessage(status.error);
    return;
  }
  if (status.live) {
    showView('live');
    return;
  }
  showView('ready');
  if (status.error || !status.me) {
    $('start').disabled = true;
    showMessage(status.error || 'Could not load your account.');
    return;
  }
  const hasInterview = renderBalance(status.me);
  const onCall = CALL_URLS.some((pattern) => pattern.test(activeTab?.url || ''));
  $('start').disabled = !hasInterview || !onCall;
  $('hint').hidden = onCall;
}

async function run(button, label, action) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    const result = await action();
    if (result && result.ok === false) showMessage(result.error);
    else await refresh();
  } catch (err) {
    showMessage(err.message);
  } finally {
    button.textContent = original;
    button.disabled = false;
  }
}

$('signIn').addEventListener('click', async () => {
  await send({ type: 'open-site', path: '/app.html?link=extension' });
  window.close();
});

$('buy').addEventListener('click', async () => {
  await send({ type: 'open-site', path: '/app.html' });
  window.close();
});

$('start').addEventListener('click', () =>
  run($('start'), 'Starting…', () => send({ type: 'start', tabId: activeTab.id }))
);

$('stop').addEventListener('click', () => run($('stop'), 'Ending…', () => send({ type: 'stop' })));

$('signOut').addEventListener('click', () => run($('signOut'), 'Signing out…', () => send({ type: 'sign-out' })));

(async () => {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await refresh();
})().catch((err) => {
  showView('signin');
  showMessage(err.message);
});
