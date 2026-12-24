import { netlifyAccounts } from '../../agent/netlify.mjs';

export default req => netlifyAccounts().books(req);

export const config = {
  path: '/api/books',
  rateLimit: { windowSize: 60, windowLimit: 120, aggregateBy: ['ip', 'domain'] }
};
