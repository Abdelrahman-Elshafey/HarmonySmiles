const API_BASE_URL = 'https://harmonysmiles.onrender.com/api';
const TOKEN_KEY = 'hs_admin_token';

// The token's own expiry (`exp`, seconds since 1970), read without verifying the signature: only the
// API can verify it. Enough to drop an expired token, so it can't bounce the admin between the
// login page and the dashboard (B20).
function isTokenExpired(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now();
  } catch {
    return true; // unreadable: treat as expired
  }
}

function getToken() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token && isTokenExpired(token)) {
    clearToken();
    return null;
  }
  return token;
}

function setToken(token) {
  localStorage.setItem(TOKEN_KEY, token);
}

function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

// Fetch wrapper for /admin/* endpoints: attaches the bearer token, redirects
// to login on an expired/invalid session, and throws the API's own message.
async function adminFetch(path, options = {}) {
  const token = getToken();

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  if (response.status === 401) {
    clearToken();
    window.location.href = './login.html';
    throw new Error('Session expired');
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.message || 'Request failed');
  }

  return data;
}
