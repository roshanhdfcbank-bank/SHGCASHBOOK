import { netlifyJobs } from '../../agent/netlify.mjs';

export default req => netlifyJobs(new URL(req.url).origin).handle(req);

export const config = {
  path: '/api/scan',
  rateLimit: { windowSize: 60, windowLimit: 60, aggregateBy: ['ip', 'domain'] }
};
