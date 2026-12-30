# Moto — Slop Studios

Zero-install 3D browser motorcycle racer featuring **Grand Prix Sprint** (10 circuits), **Deadline** (3 neon trail-elimination arenas, first to 15 kills), Solo vs Bots (difficulty 1–5), and **Online PvP** private rooms (2–4 players, including 1v1).

## Local Development

```bash
npm ci
npm run server   # starts static frontend + authoritative WebSocket backend on http://127.0.0.1:3010
```

Run tests & build static Cloudflare Pages bundle:

```bash
npm test
npm run build    # outputs dist/ (frontend + shared/ only, never server/)
```

## Production Hosting ($0 Free Stack)

- **Frontend (Cloudflare Pages):**
  - Branch: `main`
  - Build command: `npm run build`
  - Output directory: `dist`
  - Environment variable: `MOTO_BACKEND_URL=https://<your-render-service>.onrender.com`
  - Injects `dist/net-config.js` (`Cache-Control: no-store`) with `apiBase` & `wsUrl`.
- **Backend (Render Free Node WebSocket):**
  - Blueprint: [`render.yaml`](./render.yaml) (`plan: free`, `region: singapore`, Node `24`)
  - Health endpoint: `GET /api/health`
  - Zero runtime dependencies (uses built-in `node:http` + RFC 6455 `server/wsServer.js`).
  - Environment variables:
    - `ALLOWED_ORIGINS`: comma-separated allowed origins (e.g. `https://moto-clu.pages.dev,https://slop-studios.vercel.app`)
    - `MAX_ROOMS`: max concurrent rooms (default `40`)
    - `MAX_CONN_PER_IP`: max concurrent WebSockets per IP (default `12`)
    - `MAX_WS_MSG_PER_SEC`: per-socket message cap (default `60`)
    - `MAX_CREATES_PER_MIN`: room-creation cap per IP (default `10`)
    - `LOBBY_IDLE_MS`: idle room cleanup TTL in ms (default `900000` / 15 min)
  - Note: Render Free sleeps after 15 min idle. The client pings `/api/health` on entry and shows **Waking server…** with bounded retries and a working **Back to Solo** fallback.

## Audio & Assets

See [`public/assets/audio/ATTRIBUTIONS.md`](./public/assets/audio/ATTRIBUTIONS.md) for source URLs, authors, licenses, and edits for all real-world recorded audio stems, plus original 3D bike/artwork notes.
