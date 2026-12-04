// The API's address, in one place for every page that calls it (D10).
// Live (and in the production stack on your computer, https://localhost:8443) the site and the API
// share one origin: the gateway sends /api/* to the API, so a relative path is enough and no CORS
// is involved. A plain local static server (npx serve, Live Server: http://localhost:<port>) has no
// gateway, so there the pages call the dev API (`npm run dev` in backend/) directly.
const API_BASE_URL =
  location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'http://localhost:3000/api'
    : '/api';

// Reads an API answer. One that isn't JSON (the gateway's empty 502 while a deploy replaces the API)
// becomes {}, so the page shows its own message instead of "Unexpected end of JSON input".
const readApiJson = (response) => response.json().catch(() => ({}));
const SERVER_UNAVAILABLE = 'The server did not answer. Please try again in a moment.';
