# DWN — Private Video Downloader

Black-and-white static GitHub Pages front end with Google Sign-In and an external Raspberry Pi API.

## Status

**Front-end scaffold only. Not yet usable for sign-in/download.** Google OAuth Client ID and a secure HTTPS API are not configured.

## Layout

- `/`: Google sign-in, approved users only, minimal video download UI
- `/admin/`: Google sign-in, admin-only approval UI
- `config.js`: public OAuth Client ID and API URL only
- Raspberry Pi runs yt-dlp, ffmpeg, authorization, temporary file delivery; never put credentials on GitHub Pages.

## Google Cloud setup

1. Create an OAuth 2.0 Web application client and configure Google Identity Services.
2. Add the exact published GitHub Pages origin to **Authorized JavaScript origins**, e.g. `https://0xseanlee.github.io`.
3. Put the **web Client ID** into `config.js`. This ID is public; never add a client secret.
4. Implement the HTTPS API described below on the Pi. The server must verify Google ID tokens (signature, issuer, audience, expiry), require `email_verified`, and use the stable `sub` claim as primary user identity.
5. Set `API_BASE` to an HTTPS origin that routes securely to the Pi. LAN-only 192.168.x.x endpoints won't work for public internet users or from HTTPS GitHub Pages.

## API contract (not yet implemented)

All authenticated calls must check the server-side session; never trust browser-side `isAdmin` or a hard-coded Gmail list.

- `POST /auth/google` body `{credential}` -> `{token,email,role,status}` or 401. Verify token server-side, admin address is configured server-side as `sean0970802201@gmail.com`.
- `GET /me` -> `{email,role,status}`.
- `GET /admin/users` -> `[{sub,email,status}]`, admin only.
- `POST /admin/users/:sub` body `{status:"approved"|"denied"}`, admin only.
- `POST /download` body `{url,format,quality}` -> `{id}`, approved only.
- `GET /jobs/:id` -> `{phase,percent,speed,eta,ready,name,ttl}`, requester/admin only.
- `POST /jobs/:id/file-ticket` -> `{url}`, requester/admin only. Ticket should be short-lived and unguessable.
- `GET /files/:id?ticket=...` -> bytes, with Range support and a five-minute TTL after completion.

All API calls must enforce allowed origins and rate limits; file access must remain authorized after the URL is shared. Use short-lived sessions and safe download filenames.

**Important:** GitHub Pages is static. Paths and controls are not permission enforcement. Authorization must be enforced at the Pi API.

## Pi and connectivity

Existing local Pi downloader is not automatically integrated with this scaffold. A public hostname typically needs a tunnel or reverse proxy; don't port-forward the unauthenticated legacy server. Cloudflare Tunnel may be useful for API access, but large video delivery may be subject to provider terms, bandwidth and size restrictions. Use a suitable external delivery method if necessary.
