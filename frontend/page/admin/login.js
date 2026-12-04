// Already logged in? Skip straight to the dashboard.

if (getToken()) {
  window.location.href = './dashboard.html';
}

document.getElementById('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();

  const username = document.getElementById('username').value.trim();
  const password = document.getElementById('password').value;
  const errorBox = document.getElementById('loginError');
  errorBox.classList.add('d-none');

  try {
    const response = await fetch(`${API_BASE_URL}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });

    const data = await readApiJson(response);

    if (!response.ok) {
      throw new Error(data.message || SERVER_UNAVAILABLE);
    }

    setToken(data.token);
    window.location.href = './dashboard.html';
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.classList.remove('d-none');
  }
});
