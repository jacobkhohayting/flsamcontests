// The one Vercel Function of this site. Everything the pages need goes through /api/contest;
// the actual logic lives in the /server folder.

import { handleRequest } from '../server/http.js';

export default {
  fetch(request) {
    return handleRequest(request);
  },
};
