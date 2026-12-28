# ReHub — Multi-Source Video Hub & Telegram Mini App

ReHub is a fast, lightweight video aggregator, REST API, and Telegram Mini App featuring:

- **YouTube-style Home Feed** with sticky 16:9 watch player & **Up Next** banner cards
- **Telegram Mini App Profile** showing Telegram Avatar, Name, `@username`, TG ID, and Watch History
- **Fresh Video Discovery** that rotates & shuffles latest videos on every reload
- **No-Admin-Key Setup** powered by a simple line-by-line GitHub file (`data/sources.txt`)
- **Telegram Bot** that sends videos straight into the chat (`/videos`, search, Next / Prev), free to forward and save. Videos over 50 MB go out in a lower quality (needs `ffmpeg`; `railpack.json` installs it on Railway); long ones that still don't fit are skipped.

## Quick Setup

### 1. Add Sources
Set `SOURCES_KEY`, open `/encrypt` on your deployed app, and paste the code it gives you as its own line in `data/sources.txt`:
```text
enc:...
```
Keep `SOURCES_KEY` unchanged: codes made with one key can't be read with another.

### 2. Environment Variables (Railway / Render)
| Variable | Description |
| --- | --- |
| `PORT` | Server port (default: `3000`) |
| `SOURCES_KEY` | Secret that encrypts the source links |
| `BOT_TOKEN` | Telegram bot token from `@BotFather` |
| `APP_URL` | Address the bot's **Open** menu button uses (default: `https://husantub.up.railway.app`) |
| `CHANNEL_LINK` | Channel users must join before the bot and mini app work, e.g. `https://t.me/yourchannel`. Make the bot an admin there. Empty = open to all |
| `CHANNEL_ID` | Only for private channels (invite link): the channel's `-100...` id |
| `REQUEST_TIMEOUT_MS` | Upstream fetch timeout in ms (default: `12000`) |

The bot's menu button says **Open** and opens the app. To change its text or link, use `@BotFather`: `/mybots` → your bot → **Bot Settings** → **Menu Button**. The bot keeps what you set there.

### 3. API Endpoints
- `GET /api/health` — Server & bot health status
- `GET /api/videos?page=<n>` — Latest videos from all enabled sources (page starts at 0, which is shuffled)
- `GET /api/search?q=<keyword>&page=<n>` — Search all sources, newest first
- `GET /api/play?url=<code>` (video addresses are sent as `enc:` codes) — Extract direct `.m3u8` / `.mp4` or embed URL
- `GET /api/sources` — Number of configured sources
- `GET /api/download?url=<encodedUrl>` — Download a video as MP4
- `GET /api/bot/status` — Check Telegram bot connection status

## Deploy
Docker, Railway, Render, Vercel, Netlify and Cloudflare: see [DEPLOY.md](DEPLOY.md).

## Run Locally
```bash
npm install
npm start
```
