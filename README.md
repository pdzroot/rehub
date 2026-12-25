# Video Source Hub

A Node.js API with a simple web admin panel to add unlimited source website domains line-by-line.

## Add domains

Open the hosted site root (`/`) in a browser. Enter the `ADMIN_KEY` configured in your hosting environment and paste:

```text
shagn.com
example.com
example.in
example.net
```

Press **Add all websites**. It normalizes bare domains to HTTPS, skips duplicates, and shows invalid entries.

## Local run

1. Install Node.js 20+.
2. Copy `.env.example` to `.env` and set a strong `ADMIN_KEY`.
3. `npm install`
4. `npm start`
5. Visit `http://localhost:3000`

## API endpoints

- `GET /api/health`
- `GET /api/sources`
- `GET /api/search?q=Naruto`
- `GET /api/source/:id/inspect`
- `POST /api/admin/sources/bulk` (header `x-admin-key`, JSON body `{ "domains": "domain1.com\\ndomain2.net" }`)
- `PATCH /api/admin/sources/:id` (header `x-admin-key`, body `{ "enabled": false }`)
- `DELETE /api/admin/sources/:id` (header `x-admin-key`)

## Deploy

### Railway / Render / Vercel / Cloudflare

- **Railway or Render:** straightforward Node service deployment. Set `ADMIN_KEY`, `CORS_ORIGINS`, start command `npm start`.
- **Vercel:** can host Node serverless APIs, but this Express `listen()` app and local JSON storage should be adapted to Vercel functions plus external database.
- **Cloudflare Pages/Workers:** this Node/Express app cannot be deployed unchanged; rewrite for Workers runtime and use external storage (KV/D1).
- Add a persistent disk/volume on hosts that support it, or switch `data/sources.json` to PostgreSQL/SQLite hosted storage. Free hosting may sleep, limit requests, or reset local files on redeploy.

## What it does / does not do

It stores an unlimited list of domains and offers generic homepage link inspection and text matching. A domain alone does not reveal the site's internal anime search route, episode structure, video host, or media URL. For real anime/episode/video discovery, build a source-specific adapter per site and only access content with permission. It does not bypass logins, DRM, anti-bot systems, or access restrictions.
