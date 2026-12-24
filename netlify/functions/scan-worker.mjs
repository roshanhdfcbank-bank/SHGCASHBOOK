import { netlifyJobs } from '../../agent/netlify.mjs';

export default async req => {
  const { id } = await req.json().catch(() => ({}));
  if (typeof id === 'string') await netlifyJobs(new URL(req.url).origin).run(id);
};

export const config = { path: '/api/scan-worker', background: true };
