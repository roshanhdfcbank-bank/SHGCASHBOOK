// The Android app's screens live at this fixed address inside the phone, so the browser rules
// need this site to say that it may call. Codes and logins are still required.
const ANDROID_APP = 'https://appassets.androidplatform.net';

export const reply = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** Answers the browser's permission question for the Android app and passes everything else to `answer`. */
export async function withAndroid(req, answer) {
  const res = req.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await answer(req);
  if (req.headers.get('origin') === ANDROID_APP) {
    res.headers.set('access-control-allow-origin', ANDROID_APP);
    res.headers.set('access-control-allow-methods', 'GET, POST, PUT, DELETE');
    res.headers.set('access-control-allow-headers', 'content-type, x-scan-code, authorization');
    res.headers.set('access-control-max-age', '86400');
  }
  return res;
}
