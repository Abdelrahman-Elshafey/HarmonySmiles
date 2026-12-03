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

Serve the folder with any static server, for example `npx serve frontend -l 5500`, and open `http://localhost:5500`. Booking and the admin pages need the dev API (`npm run dev` in `backend/`, see the root [CLAUDE.md](../CLAUDE.md)): on `http://localhost` pages, `page/config.js` points them at `http://localhost:3000/api`, which allows any origin locally.

Live, the site and the API share one origin (`/api`), and the gateway (`../docker/gateway/Caddyfile`) serves this folder as it is, with a Content-Security-Policy. A new script, stylesheet, font or frame from another site is blocked until its host is added there; prefer putting the file in this folder. The same stack runs locally at https://localhost:8443 ([docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md) §7).

The form checks in the browser are only for a better experience. The API checks every rule itself.
