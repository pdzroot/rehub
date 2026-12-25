# ReHub — Multi-Source Video Hub & Telegram Mini App

ReHub is a fast, lightweight video aggregator, REST API, and Telegram Mini App featuring:

- **YouTube-style Home Feed** with sticky 16:9 watch player & **Up Next** banner cards
- **Vertical Reels / Shorts Feed** with inline looping playback
- **Telegram Mini App Profile** showing Telegram Avatar, Name, `@username`, TG ID, and Watch History
- **Fresh Video Discovery** that rotates & shuffles latest videos on every reload
- **No-Admin-Key Setup** powered by a simple line-by-line GitHub file (`data/sources.txt`)
- **Telegram Bot Integration** with `/start`, `/videos`, `/open`, `Next / Prev` buttons, direct MP4 streaming, and `protect_content` (no forwarding/saving)

## Quick Setup

### 1. Add Sources
Edit `data/sources.txt` on GitHub and add one domain or URL per line:
```text
example.com
https://another-site.in
```

### 2. Environment Variables (Railway / Render)
| Variable | Description |
| --- | --- |
| `PORT` | Server port (default: `3000`) |
| `BOT_TOKEN` | Telegram bot token from `@BotFather` |
| `WEB_APP_URL` | Your deployed HTTPS URL (e.g. `https://your-domain.example.com`) |
| `REQUEST_TIMEOUT_MS` | Upstream fetch timeout in ms (default: `12000`) |

### 3. API Endpoints
- `GET /api/health` — Server & bot health status
- `GET /api/videos` — Fresh shuffled videos from all enabled sources
- `GET /api/search?q=<keyword>&country=<all|in|jp|us|uk>` — Ranked combined search
- `GET /api/play?url=<encodedUrl>` — Extract direct `.m3u8` / `.mp4` or embed URL
- `GET /api/sources` — List configured sources
- `GET /api/bot/status` — Check Telegram bot connection status

## Run Locally
```bash
npm install
npm start
```
