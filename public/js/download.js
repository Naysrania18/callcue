// Shows the Windows and Mac download buttons once the server says where the installers are hosted.
const windows = document.getElementById('downloadButton');
const mac = document.getElementById('downloadButtonMac');
const missing = document.getElementById('downloadMissing');

async function load() {
  let config = {};
  try {
    const response = await fetch('/api/config');
    config = response.ok ? await response.json() : {};
  } catch {
    config = {};
  }
  const links = [
    [windows, config.desktopDownloadUrl || ''],
    [mac, config.desktopDownloadUrlMac || '']
  ];
  let shown = 0;
  links.forEach(([button, url]) => {
    if (!url) return;
    button.href = url;
    button.hidden = false;
    shown += 1;
  });
  if (!shown) {
    missing.hidden = false;
    return;
  }
  // On a Mac, show the Mac button first.
  if (/Mac/i.test(navigator.platform || '') && !mac.hidden) windows.before(mac);
}

load();
