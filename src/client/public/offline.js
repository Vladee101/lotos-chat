const retry = document.querySelector('main a');
const target = location.pathname === '/offline.html' ? '/' : location.href;
retry.href = target;
let checking = false;

async function checkConnection() {
  if (checking || document.hidden) return;
  checking = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch('/health', { cache: 'no-store', signal: controller.signal });
    if (response.ok && (await response.json()).status === 'ok') {
      location.replace(target);
    }
  } catch {
    // The next check also covers a stalled TLS handshake while the device is online.
  } finally {
    clearTimeout(timer);
    checking = false;
  }
}

window.addEventListener('online', checkConnection);
document.addEventListener('visibilitychange', checkConnection);
setInterval(checkConnection, 10000);
