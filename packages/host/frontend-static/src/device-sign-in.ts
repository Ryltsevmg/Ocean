/** Self-contained device sign-in document for the unauthenticated Host index. */
import { createHash } from 'node:crypto'
import { DEVICE_PROTOCOL_HEADER, DEVICE_PROTOCOL_VERSION } from '@ocean/ocean-client-connection/protocol'

const copy = {
  en: {
    title: 'Sign in to Ocean',
    install: 'Add Ocean to your home screen',
    ios: 'On iPhone or iPad, sign in with Safari. Tap Share, then Add to Home Screen.',
    android: 'On Android, sign in with Chrome and choose Install from its menu.',
    scan: 'Scan the Ocean QR code on your computer with your phone’s camera, or paste a link or token below.',
    token: 'Device token or pairing link',
    submit: 'Sign in',
    pairing: 'Pairing this device…',
    failed: 'Could not sign in. Scan a new QR code or check your device token.',
    foreign: 'This pairing link belongs to another Ocean Host.',
  },
  ru: {
    title: 'Вход в Ocean',
    install: 'Как добавить Ocean на главный экран',
    ios: 'На iPhone или iPad войдите через Safari. Нажмите «Поделиться» → «На экран Домой».',
    android: 'На Android войдите через Chrome и выберите «Установить» в меню браузера.',
    scan: 'Отсканируйте QR-код Ocean камерой телефона или войдите вручную.',
    token: 'Ссылка для входа или токен устройства',
    submit: 'Войти',
    pairing: 'Подключаем устройство…',
    failed: 'Не удалось войти. Получите новый QR-код или проверьте токен.',
    foreign: 'Эта ссылка для входа относится к другому компьютеру.',
  },
  zh: {
    title: '登录 Ocean',
    install: '将 Ocean 添加到主屏幕',
    ios: '在 iPhone 或 iPad 上用 Safari 登录，轻点“分享”，然后选择“添加到主屏幕”。',
    android: '在 Android 上用 Chrome 登录，然后在浏览器菜单中选择“安装”。',
    scan: '用手机相机扫描电脑上的 Ocean 二维码，或在下方粘贴链接或令牌。',
    token: '设备令牌或配对链接',
    submit: '登录',
    pairing: '正在配对此设备…',
    failed: '无法登录。请扫描新的二维码或检查设备令牌。',
    foreign: '此配对链接属于另一个 Ocean 主机。',
  },
} as const

const style = `
:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif }
body { margin: 0; min-height: 100svh; display: grid; place-items: center }
main { width: min(24rem, 100% - 3rem); padding: 2rem 0; overflow-wrap: anywhere }
h1 { margin: 0; font-size: 1.625rem; font-weight: 500; letter-spacing: -.025em }
p { margin: .75rem 0 1.5rem; color: light-dark(#535963, #bec4cf) }
label, details { font-size: .9rem }
summary { margin-top: 1rem; padding: .75rem 0; cursor: pointer }
details p { margin: 0 0 .75rem }
@media (display-mode: standalone) { details { display: none } }
input, button { box-sizing: border-box; width: 100%; min-height: 46px; border-radius: 10px; padding: .625rem .875rem; font: inherit }
input { margin: .375rem 0 1rem; border: 1px solid light-dark(#898e98, #848b96); background: Canvas; color: CanvasText }
button { border: none; background: light-dark(#165fc5, #9dc5ff); color: light-dark(white, #11294b); cursor: pointer; font-weight: 500 }
button:disabled { opacity: .6; cursor: wait }
:focus-visible { outline: 2px solid Highlight; outline-offset: 3px }
[role="alert"] { color: light-dark(#ac2424, #ffabab); margin-bottom: 0 }
`
const script = `
const form = document.querySelector('form');
const input = document.querySelector('input');
const submit = document.querySelector('button');
const status = document.querySelector('[role="status"]');
const failure = document.querySelector('[data-failed]');
const foreign = document.querySelector('[data-foreign]');
const grant = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.[A-Za-z0-9_-]{43}$/i;
const page = new URL('./', location.href);
const send = (path, bearer) => fetch(path, {
  method: 'POST',
  credentials: 'same-origin',
  redirect: 'error',
  headers: { Authorization: 'Bearer ' + bearer, '${DEVICE_PROTOCOL_HEADER}': '${DEVICE_PROTOCOL_VERSION}' },
});
// The grant of a pairing link, undefined for any other text, and null when the link names another Host.
const grantIn = text => {
  const value = text.trim();
  let url;
  try { url = new URL(value.startsWith('#') ? page.href + value : value); } catch { return undefined; }
  const app = url.protocol === 'ocean:' && url.hostname === 'pair';
  const secret = app ? url.hash.slice(1) : url.hash.slice('#pair='.length);
  if (!grant.test(secret)) return undefined;
  try {
    const host = new URL(app ? url.searchParams.get('host') ?? '' : url.href.slice(0, url.href.length - url.hash.length));
    const path = host.pathname.endsWith('/') ? host.pathname : host.pathname + '/';
    return host.origin === page.origin && path === page.pathname ? secret : null;
  } catch {
    return undefined;
  }
};
const attempt = async (path, bearer) => {
  submit.disabled = true;
  form.hidden = path === './connect/pair';
  status.hidden = !form.hidden;
  failure.hidden = true;
  foreign.hidden = true;
  try {
    const paired = path === './connect/pair' ? await send(path, bearer) : undefined;
    if (paired !== undefined && paired.status !== 200) throw new Error('pairing refused');
    const token = paired === undefined ? bearer : (await paired.json()).token;
    if ((await send('./connect', token)).status !== 204) throw new Error('sign-in refused');
    location.replace('./');
  } catch {
    status.hidden = true;
    failure.hidden = false;
    submit.disabled = false;
    form.hidden = false;
  }
};
form.addEventListener('submit', event => {
  event.preventDefault();
  if (submit.disabled) return;
  const text = input.value.trim();
  input.value = '';
  const link = grantIn(text);
  if (link === null) {
    failure.hidden = true;
    foreign.hidden = false;
  } else void attempt(link === undefined ? './connect' : './connect/pair', link ?? text);
});
// A pairing URL carries its grant in the fragment; drop it before anything else reads the address bar.
const fromBar = location.hash.startsWith('#pair=') ? grantIn(location.hash) : undefined;
history.replaceState(null, '', location.pathname + location.search);
if (fromBar) void attempt('./connect/pair', fromBar);
else submit.disabled = false;
`
const integrity = createHash('sha256').update(script).digest('base64')
const styleIntegrity = createHash('sha256').update(style).digest('base64')

/**
 * Render a localized sign-in challenge without Host or credential data. Scanned links pair without opening the keyboard.
 * @param request - Anonymous browser document request.
 * @returns A non-cacheable challenge document.
 */
export function deviceSignIn(request: Request): Response {
  const language = request.headers.get('accept-language')?.trim().toLowerCase().split(/[-,;]/u)[0]
  const lang = language === 'zh' || language === 'ru' ? language : 'en'
  const labels = copy[lang]
  return new Response(request.method === 'HEAD' ? null : `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${labels.title}</title>
<link rel="manifest" href="./manifest.webmanifest">
<link rel="apple-touch-icon" href="./apple-touch-icon.png">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Ocean">
<style>${style}</style></head>
<body><main><h1>${labels.title}</h1>
<p role="status" hidden>${labels.pairing}</p>
<form><p>${labels.scan}</p><label for="device-token">${labels.token}</label>
<input id="device-token" type="password" autocomplete="off" required maxlength="512">
<button type="submit" disabled>${labels.submit}</button>
<p role="alert" data-failed hidden>${labels.failed}</p>
<p role="alert" data-foreign hidden>${labels.foreign}</p>
<details><summary>${labels.install}</summary><p>${labels.ios}</p><p>${labels.android}</p></details>
</form></main><script>${script}</script></body>
</html>`, {
    status: 401,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'sha256-${integrity}'; style-src 'sha256-${styleIntegrity}'; manifest-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
      'referrer-policy': 'no-referrer',
    },
  })
}
