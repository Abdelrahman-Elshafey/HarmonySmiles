# HarmonySmiles: frontend

The public site and the admin dashboard of the HarmonySmiles dental clinic (Switzerland). Plain HTML, CSS and JavaScript with Bootstrap 5 and Font Awesome from CDNs: no build step and no `package.json`.

## Layout

```
frontend/
├── index.html              # Home page
├── page/
│   ├── config.js           # API_BASE_URL, the one place the API's address is set
│   ├── bookappointment.*   # Booking form (calls the public API)
│   ├── countryCodes.js     # Country dialing codes for the phone field
│   ├── *.html              # Marketing pages: services, about us, contact, before & after, 404
│   └── admin/              # Admin login, dashboard, patients, patient profile
│       ├── admin-api.js    # Token storage and the fetch wrapper for /api/admin
│       └── admin-common.js # Session guard, escaping, formatting and error helpers shared by the pages
├── style/                  # One stylesheet per page, plus style.css (shared) and admin.css
└── assets/img/             # Images
```

Each admin page loads, in order: `../config.js`, `admin-api.js`, `admin-common.js` (not on the login page), then its own script.

## Running it

Serve the folder with any static server, for example `npx serve frontend`, and open `index.html`. Booking and the admin pages need the API (`backend/`, see the root [CLAUDE.md](../CLAUDE.md)). Point `API_BASE_URL` in `page/config.js` at it, e.g. `http://localhost:3000/api` locally; the API's `CORS_ORIGINS` must allow the site's origin in production.

The form checks in the browser are only for a better experience. The API checks every rule itself.
