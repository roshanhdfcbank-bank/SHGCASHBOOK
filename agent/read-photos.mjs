import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { Reading } from './schema.mjs';
import { SYSTEM, firstMessage, recheckMessage } from './prompt.mjs';
import { findProblems } from './checks.mjs';

/** First reading plus up to two second looks. */
const MAX_READS = 3;

/** An error whose message can be shown to the user. */
export class ScanError extends Error {}

/**
 * Reads photos into a Reading. After each read the sums are checked against the totals on the page;
 * if they do not agree, Claude is told where and looks again.
 */
export async function readPhotos({ images, sheets = [], context }, { client = new Anthropic(), onStep = async () => {} } = {}) {
  const messages = [{
    role: 'user',
    content: [
      ...images.flatMap((im, i) => [
        { type: 'text', text: `Photo ${i + 1}:` },
        { type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } }
      ]),
      ...sheets.map(sh => ({ type: 'text', text: `Excel file "${sh.name}":\n${sh.text}` })),
      { type: 'text', text: firstMessage(context, images.length, sheets.length) }
    ]
  }];

  let best = null;
  const tokens = { in: 0, out: 0 };
  for (let read = 1; read <= MAX_READS; read++) {
    await onStep(read === 1 ? 'Reading your records' : 'Totals did not agree. Looking at them again');
    let result;
    try {
      result = await ask(client, messages, tokens);
    } catch (e) {
      if (best) break; // keep the reading we already have
      throw e;
    }
    const problems = findProblems(result.reading);
    if (!best || problems.length <= best.problems.length) best = { reading: result.reading, problems };
    if (!problems.length) break;
    messages.push(
      { role: 'assistant', content: result.content },
      { role: 'user', content: recheckMessage(problems) }
    );
  }
  return { ...best, tokens };
}

async function ask(client, messages, tokens) {
  const params = {
    model: process.env.SCAN_MODEL || 'claude-opus-5-6',
    max_tokens: 64000,
    system: SYSTEM,
    cache_control: { type: 'ephemeral' },
    output_config: { effort: process.env.SCAN_EFFORT || 'medium', format: zodOutputFormat(Reading) },
    messages
  };
  // Lets another Claude model finish if this one declines. A gateway may not pass the beta header on.
  const direct = !process.env.ANTHROPIC_BASE_URL;

  for (let attempt = 1; ; attempt++) {
    let msg;
    try {
      const stream = direct
        ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
        : client.messages.stream(params);
      msg = await stream.finalMessage();
    } catch (e) {
      throw explain(e);
    }
    const u = msg.usage || {};
    tokens.in += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    tokens.out += u.output_tokens || 0;
    if (msg.stop_reason === 'end_turn') {
      const last = msg.content.filter(b => b.type === 'text').pop();
      const parsed = Reading.safeParse(tryJson(last?.text));
      if (parsed.success) return { reading: parsed.data, content: msg.content };
    }
    if (msg.stop_reason === 'refusal') throw new ScanError('The agent could not work with these photos. Please try other photos.');
    if (msg.stop_reason === 'max_tokens') throw new ScanError('There is too much on these photos for one go. Please send fewer pages.');
    if (attempt === 2) throw new ScanError('The photos could not be read. Please try again.');
  }
}

function tryJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

function explain(e) {
  console.error('Claude request failed:', e);
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new ScanError('Photo reading is not set up correctly: the Claude API key was not accepted. Please tell the person who runs this site.');
  }
  if (e instanceof Anthropic.RateLimitError) return new ScanError('Too many photos are being read right now. Please try again in a few minutes.');
  if (e instanceof Anthropic.BadRequestError) return new ScanError('Claude did not accept these photos. Please take them again, or tell the person who runs this site.');
  if (e instanceof Anthropic.APIError) return new ScanError('Claude could not be reached. Please try again in a few minutes.');
  return new ScanError('Photo reading failed. Please try again.');
}
