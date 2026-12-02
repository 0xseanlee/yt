# DWN — Private Video Downloader

Black-and-white static GitHub Pages front end with Google Sign-In and an external Raspberry Pi API.

## Status

**Not deployed end-to-end.** Frontend and Python gateway are committed, but Google OAuth Client ID, authenticated HTTPS reverse proxy/tunnel and runtime API settings are not configured. Google sign-in, downloads and authorization still require setup and testing.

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

- `POST /auth/google` body `{credential}` -> `{token,email,role,status}` or 401. Verify token server-side, admin address is configured privately on the Pi as `DWN_ADMIN_EMAIL`.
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

The gateway imports the existing Pi downloader engine; it has not yet been deployed or verified on the Pi. A public hostname typically needs a tunnel or reverse proxy; don't port-forward the unauthenticated legacy server. Cloudflare Tunnel may be useful for API access, but large video delivery may be subject to provider terms, bandwidth and size restrictions. Use a suitable external delivery method if necessary.

## Persistent API service and port discovery

The Raspberry Pi API is intended to run under `systemd --user` at boot. Idle API work is minimal; yt-dlp/ffmpeg run only for jobs. Downloaded files still expire after 300 seconds.

The server binds to localhost (`DWN_HOST=127.0.0.1`) and uses `DWN_PORT=0`, so Python asks the OS to atomically choose a free ephemeral port. It writes the selected port to `~/.local/share/dwn/api.port`. A reverse proxy or tunnel needs to discover that port at startup; **a randomly changing port is not compatible with a static upstream configuration**. Prefer a stable Unix-domain socket or fixed localhost port if the tunnel has no discovery mechanism. Port randomization is not authentication and does not prevent unwanted connections on its own.

Before enabling the service, set the local environment file `~/.local/share/dwn/api.env` with the OAuth client ID, admin email and public HTTPS API address; never commit these account settings. Install using `pi/setup.sh`, then enable after configuration:
```sh
systemctl --user enable --now dwn-api.service
systemctl --user status dwn-api.service
cat ~/.local/share/dwn/api.port
```

## Video and audio-only options

The user-facing download page offers two modes. Video includes MP4, MKV, WebM and a resolution limit. Audio-only includes MP3, M4A, Opus, FLAC, WAV; these are extracted from the audio track of a normal YouTube video, not limited to music-only links. The backend downloader uses the `ba/b` selection for audio jobs. Converting lossy source audio to FLAC or WAV does not improve the original quality.
