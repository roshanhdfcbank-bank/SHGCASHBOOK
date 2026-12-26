// The Android app's screens live at a fixed address inside the phone, and the web app can also be served by
// GitHub Pages. The browser rules need this site to say that they may call. Logins are still required.
const APPS = ['https://appassets.androidplatform.net', 'https://roshanhdfcbank-bank.github.io'];

export const reply = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** Answers the browser's permission question for our own apps and passes everything else to `answer`. */
export async function withAndroid(req, answer) {
  const res = req.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await answer(req);
  const origin = req.headers.get('origin');
  if (APPS.includes(origin)) {
    res.headers.set('access-control-allow-origin', origin);
    res.headers.set('vary', 'origin');
    res.headers.set('access-control-allow-methods', 'GET, POST, PUT, DELETE');
    res.headers.set('access-control-allow-headers', 'content-type, authorization');
    res.headers.set('access-control-max-age', '86400');
  }
  return res;
}
