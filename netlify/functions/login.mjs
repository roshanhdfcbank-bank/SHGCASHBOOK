import { netlifyAccounts } from '../../agent/netlify.mjs';

export default req => netlifyAccounts().login(req);

// Several members may share one mobile network address, so this only stops mass guessing.
export const config = {
  path: '/api/login',
  rateLimit: { windowSize: 60, windowLimit: 20, aggregateBy: ['ip', 'domain'] }
};
