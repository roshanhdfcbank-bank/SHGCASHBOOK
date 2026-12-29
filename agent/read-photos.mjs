import { GoogleGenAI, ThinkingLevel, MediaResolution } from '@google/genai';
import { z } from 'zod';
import { Reading, MemberList } from './schema.mjs';
import { SYSTEM, MEMBERS_SYSTEM, firstMessage, recheckMessage } from './prompt.mjs';
import ScanPlace from '../public/scan-place.js';
import { shrink } from './fit-photos.mjs';

/** First reading plus one second look when the sums on the page do not agree. */
const MAX_READS = 2;
/**
 * Netlify's gateway refuses large requests ("input_tokens_exceeded"): on the Free plan 790,000 characters went
 * through and 1,240,000 did not. So photos go in groups of two, and all photos of a group stay below this size.
 */
const MAX_CHARS = 700000;
const GROUP = 2;
const jsonSchema = type => { const { $schema, ...rest } = z.toJSONSchema(type); return rest; };
/** What can be read: whole records, or only a list of members. */
const KINDS = {
  records: { type: Reading, schema: jsonSchema(Reading), system: SYSTEM, what: 'entries', check: ScanPlace.findProblems },
  members: { type: MemberList, schema: jsonSchema(MemberList), system: MEMBERS_SYSTEM, what: 'members', check: checkMembers }
};

function checkMembers(r) {
  const sum = Math.round(r.members.reduce((a, m) => a + (m.opening || 0), 0) * 100) / 100;
  return r.written_total !== null && sum !== r.written_total
    ? [`The opening loans add up to ${sum}, but the total on the page is ${r.written_total}.`] : [];
}

/**
 * Where photos are read, in this order. With GOOGLE_FREE_KEY, a key of a Google project without billing, Google's
 * free daily allowance is used up first: the better model, then the lighter one, which has a larger allowance. The
 * site's usual way (Netlify's gateway or GEMINI_API_KEY) comes last, and takes the second look at what the lighter
 * model read when the sums do not agree.
 */
export function routes(env = process.env) {
  const model = env.SCAN_MODEL || 'gemini-3.8-flash';
  const usual = { client: new GoogleGenAI({}), model };
  if (!env.GOOGLE_FREE_KEY) return [usual];
  const client = new GoogleGenAI({ apiKey: env.GOOGLE_FREE_KEY, httpOptions: { baseUrl: 'https://generativelanguage.googleapis.com' } });
  return [{ client, model, free: true }, { client, model: env.SCAN_LIGHT_MODEL || 'gemini-3.5-flash-lite', free: true, light: true }, usual];
}

/** An error whose message can be shown to the user. */
export class ScanError extends Error {}

/**
 * Reads photos of handwritten or printed records into a Reading, with Google Gemini. On Netlify the key and the
 * address come from Netlify's AI Gateway by themselves; elsewhere set GEMINI_API_KEY.
 */
export async function readPhotos({ images, context, kind = 'records' }, { client, ways = client ? [{ client }] : routes(), onStep = async () => {} } = {}) {
  const groups = [];
  for (let i = 0; i < images.length; i += GROUP) groups.push(images.slice(i, i + GROUP));
  const parts = await Promise.all(groups.map(async group => {
    for (let limit = MAX_CHARS; ; limit /= 2) {
      try {
        return await readGroup(group.map(im => shrink(im, limit / group.length)), context, KINDS[kind], ways, onStep);
      } catch (e) {
        if (!e.tooLarge) throw e;
        if (limit < MAX_CHARS / 4) throw new ScanError('These photos are too large to be read. Please take them again, one page in each photo.');
      }
    }
  }));
  return kind === 'members' ? joinMembers(parts) : join(parts);
}

function joinMembers(parts) {
  const reading = { shg_name: '', members: [], written_total: null };
  parts.forEach(({ reading: r }) => {
    reading.shg_name = reading.shg_name || r.shg_name;
    const before = reading.members.slice();
    r.members.forEach(m => {
      const same = before.find(x => ScanPlace.nameKey(x.name) === ScanPlace.nameKey(m.name));
      if (!same) reading.members.push(m);
      else if (same.opening === null) same.opening = m.opening;
    });
  });
  return {
    reading, problems: parts.flatMap(p => p.problems),
    tokens: { in: parts.reduce((a, p) => a + p.tokens.in, 0), out: parts.reduce((a, p) => a + p.tokens.out, 0) }
  };
}

/** One reading out of the readings of several groups of pages. */
function join(parts) {
  if (parts.length === 1) return parts[0];
  const reading = { shg_name: '', members: [], months: [], not_placed: [] };
  for (const { reading: r } of parts) {
    reading.shg_name = reading.shg_name || r.shg_name;
    r.members.forEach(m => { if (!reading.members.some(x => x.name === m.name)) reading.members.push(m); });
    r.months.forEach(m => {
      const same = reading.months.find(x => x.ym === m.ym);
      if (!same) { reading.months.push(m); return; }
      for (const list of ['member_openings', 'savings', 'repayments', 'loans', 'entries']) {
        // The same payment can be on two pages, such as a loan ledger and the cash book
        const seen = new Set(same[list].map(x => key(x)));
        same[list].push(...m[list].filter(x => !seen.has(key(x))));
      }
      m.figures.forEach(f => { if (!same.figures.some(x => x.figure === f.figure && x.amount === f.amount)) same.figures.push(f); });
    });
    reading.not_placed.push(...r.not_placed);
  }
  return {
    reading, problems: ScanPlace.findProblems(reading),
    tokens: { in: parts.reduce((a, p) => a + p.tokens.in, 0), out: parts.reduce((a, p) => a + p.tokens.out, 0) }
  };
}
const key = ({ unsure, mode, ...x }) => JSON.stringify(x);

async function readGroup(images, context, kind, ways, onStep) {
  const contents = [{
    role: 'user',
    parts: [
      ...images.flatMap((im, i) => [{ text: `Photo ${i + 1}:` }, { inlineData: { mimeType: im.type, data: im.data } }]),
      { text: firstMessage(context, images.length, kind.what) }
    ]
  }];
  let best = null;
  const tokens = { in: 0, out: 0 };
  for (let read = 1; read <= MAX_READS; read++) {
    await onStep(read === 1 ? 'Reading the handwriting' : 'The totals did not agree. Looking at the page again');
    let result;
    try {
      result = await askInTurn(read === 1 || ways.every(w => w.free) ? ways : ways.filter(w => !w.light), kind, contents, tokens, images.length);
    } catch (e) {
      if (best) break; // keep the reading we already have
      throw e;
    }
    const problems = kind.check(result.reading);
    if (!best || problems.length <= best.problems.length) best = { reading: result.reading, problems };
    if (!problems.length) break;
    contents.push(result.light ? { role: 'model', parts: [{ text: JSON.stringify(result.reading) }] } : result.content, { role: 'user', parts: [{ text: recheckMessage(problems) }] });
  }
  return { ...best, tokens };
}

/**
 * Tries one way after the other. The free ones have an allowance per minute and per day. When only the minute is full,
 * the lighter model, the last free one, is asked again after the pause Google names; photos are read in the background.
 */
async function askInTurn(ways, kind, contents, tokens, photos) {
  for (const way of ways.filter(w => w.free)) {
    for (let waits = 0; ; waits++) {
      try {
        return { ...await ask(way, kind, contents, tokens), light: way.light };
      } catch (e) {
        const pause = way.light && waits < 4 ? minuteFull(e) : 0;
        if (!pause) { console.warn('Free reading not possible, trying the next way:', way.model, e.message); break; }
        await new Promise(ok => setTimeout(ok, pause));
      }
    }
  }
  const usual = ways.find(w => !w.free);
  if (!usual || (usual.allow && !await usual.allow(photos))) {
    throw new ScanError(ways.length ? 'The free reading of this site is used up for today, or Google is busy. Please try again later. Excel files, the paper form and cash book PDFs can still be read.'
      : 'Handwriting reading is not set up on this site yet. Please tell the person who runs this site. Excel files, the paper form and cash book PDFs can be read.');
  }
  return ask(usual, kind, contents, tokens);
}

/** Milliseconds to wait when only the allowance of this minute is used up, else 0. */
export function minuteFull(e) {
  const text = String(e.detail || '');
  if (!/PerMinute/.test(text) || /PerDay/.test(text)) return 0;
  const s = Number((/retryDelay\W+([\d.]+)s/.exec(text) || [])[1]);
  return Math.min(Number.isFinite(s) ? s + 1 : 30, 65) * 1000;
}

async function ask({ client, model, free }, kind, contents, tokens) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await client.models.generateContent({
        model: model || 'gemini-3.8-flash',
        contents,
        config: {
          systemInstruction: kind.system,
          responseMimeType: 'application/json',
          responseJsonSchema: kind.schema,
          maxOutputTokens: 40000,
          mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM }
        }
      });
    } catch (e) {
      const busy = e.status === 429 || e.status >= 500;
      if (busy && !free && attempt < 3) { await new Promise(ok => setTimeout(ok, attempt * 4000)); continue; }
      throw Object.assign(explain(e), { detail: e.status === 429 ? e.message : '' });
    }
    const u = res.usageMetadata || {};
    tokens.in += u.promptTokenCount || 0;
    tokens.out += (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
    const answer = res.candidates?.[0];
    if (answer?.finishReason === 'MAX_TOKENS') throw new ScanError('There is too much on these photos for one go. Please send fewer pages.');
    const text = (answer?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('');
    const parsed = kind.type.safeParse(tryJson(text));
    if (parsed.success) return { reading: parsed.data, content: answer.content };
    console.error('Unusable answer:', answer?.finishReason, res.promptFeedback?.blockReason, parsed.error.issues.slice(0, 3));
    if (free || attempt >= 2) throw new ScanError('The photos could not be read. Please take them again in good light and try once more.');
  }
}

function tryJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

function explain(e) {
  if (e.status === 413 || (e.status === 400 && /input_tokens_exceeded|size exceeds/i.test(e.message))) {
    console.error('Request too large, trying smaller photos');
    return Object.assign(new ScanError('too large'), { tooLarge: true });
  }
  console.error('Reading request failed:', e.status, e.message);
  if (e.status === 400 && /API.key/i.test(e.message)) return new ScanError('The Google key of this site is not accepted. Please tell the person who runs this site.');
  if (e.status === 429 && /credit|billing|spend/i.test(e.message)) return new ScanError('The Google credit of this site is used up. Please tell the person who runs this site.');
  if (e.status === 429) return new ScanError('Too many photos are being read right now. Please try again in a few minutes.');
  if ([401, 402, 403].includes(e.status)) return new ScanError('Handwriting reading is switched off or its monthly credits are used up. Please tell the person who runs this site.');
  return new ScanError('Handwriting could not be read just now. Please try again in a few minutes.');
}
