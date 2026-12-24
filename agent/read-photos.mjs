import { GoogleGenAI, ThinkingLevel, MediaResolution } from '@google/genai';
import { z } from 'zod';
import { Reading } from './schema.mjs';
import { SYSTEM, firstMessage, recheckMessage } from './prompt.mjs';
import ScanPlace from '../public/scan-place.js';

/** First reading plus one second look when the sums on the page do not agree. */
const MAX_READS = 2;
const SCHEMA = z.toJSONSchema(Reading);
delete SCHEMA.$schema;

/** An error whose message can be shown to the user. */
export class ScanError extends Error {}

/**
 * Reads photos of handwritten or printed records into a Reading, with Google Gemini. On Netlify the key and the
 * address come from Netlify's AI Gateway by themselves; elsewhere set GEMINI_API_KEY.
 */
export async function readPhotos({ images, context }, { client = new GoogleGenAI({}), onStep = async () => {} } = {}) {
  const contents = [{
    role: 'user',
    parts: [
      ...images.flatMap((im, i) => [{ text: `Photo ${i + 1}:` }, { inlineData: { mimeType: im.type, data: im.data } }]),
      { text: firstMessage(context, images.length) }
    ]
  }];
  let best = null;
  const tokens = { in: 0, out: 0 };
  for (let read = 1; read <= MAX_READS; read++) {
    await onStep(read === 1 ? 'Reading the handwriting' : 'The totals did not agree. Looking at the page again');
    let result;
    try {
      result = await ask(client, contents, tokens);
    } catch (e) {
      if (best) break; // keep the reading we already have
      throw e;
    }
    const problems = ScanPlace.findProblems(result.reading);
    if (!best || problems.length <= best.problems.length) best = { reading: result.reading, problems };
    if (!problems.length) break;
    contents.push(result.content, { role: 'user', parts: [{ text: recheckMessage(problems) }] });
  }
  return { ...best, tokens };
}

async function ask(client, contents, tokens) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await client.models.generateContent({
        model: process.env.SCAN_MODEL || 'gemini-3.8-flash',
        contents,
        config: {
          systemInstruction: SYSTEM,
          responseMimeType: 'application/json',
          responseJsonSchema: SCHEMA,
          maxOutputTokens: 40000,
          mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM }
        }
      });
    } catch (e) {
      const busy = e.status === 429 || e.status >= 500;
      if (busy && attempt < 3) { await new Promise(ok => setTimeout(ok, attempt * 4000)); continue; }
      throw explain(e);
    }
    const u = res.usageMetadata || {};
    tokens.in += u.promptTokenCount || 0;
    tokens.out += (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
    const answer = res.candidates?.[0];
    if (answer?.finishReason === 'MAX_TOKENS') throw new ScanError('There is too much on these photos for one go. Please send fewer pages.');
    const text = (answer?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('');
    const parsed = Reading.safeParse(tryJson(text));
    if (parsed.success) return { reading: parsed.data, content: answer.content };
    console.error('Unusable answer:', answer?.finishReason, res.promptFeedback?.blockReason, parsed.error.issues.slice(0, 3));
    if (attempt >= 2) throw new ScanError('The photos could not be read. Please take them again in good light and try once more.');
  }
}

function tryJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

function explain(e) {
  console.error('Reading request failed:', e.status, e.message);
  if (e.status === 429) return new ScanError('Too many photos are being read right now. Please try again in a few minutes.');
  if ([401, 402, 403].includes(e.status)) return new ScanError('Handwriting reading is switched off or its monthly credits are used up. Please tell the person who runs this site.');
  return new ScanError('Handwriting could not be read just now. Please try again in a few minutes.');
}
