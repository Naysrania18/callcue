// Runs on the CallCue website. Passes the sign-in token from the website to the extension.
window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (!data || data.source !== 'callcue-site' || data.type !== 'link') return;
  if (typeof data.token !== 'string' || !data.token.startsWith('cc_ext_')) return;

  const reply = (ok) => window.postMessage({ source: 'callcue-extension', type: 'linked', ok }, location.origin);
  chrome.runtime
    .sendMessage({ target: 'background', type: 'store-token', token: data.token })
    .then((result) => reply(Boolean(result?.ok)))
    .catch(() => reply(false));
});
