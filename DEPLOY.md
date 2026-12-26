# Deploy kaise karein

Har jagah `SOURCES_KEY` chahiye, aur wahi purani value, warna `data/sources.txt` padhi nahi jayegi.

| Kahan | Website | Telegram bot |
| --- | --- | --- |
| Railway, Render, Fly.io, Koyeb, apna VPS (Docker) | Haan | Haan |
| Vercel, Netlify, Cloudflare Workers | Haan | Nahi |

Bot ko hamesha chalta hua server aur `ffmpeg` chahiye, jo serverless hosting mein nahi milta.
Ek `BOT_TOKEN` sirf ek hi jagah chalayein.

**Pehle padhein:** yeh adult content wali app hai. Kai hosting companies ki policy isse mana karti hai aur account band ho sakta hai. Deploy se pehle unki "Acceptable Use Policy" dekh lein.

## Apna server (VPS) ya koi bhi Docker host

```bash
cp .env.example .env   # SOURCES_KEY aur BOT_TOKEN bharein
docker compose up -d
```
App `http://SERVER-IP:8080` par chalegi. Fly.io aur Koyeb bhi isi `Dockerfile` se banate hain (port 8080).

## Railway
GitHub repo connect karein aur variables daalein. Aur kuch nahi chahiye.

## Render
New > Blueprint > yeh repo chunein, phir `SOURCES_KEY` aur `BOT_TOKEN` daalein.
Free plan khali rehne par so jata hai, tab bot bhi ruk jata hai.

## Vercel
Vercel mein repo import karein, Environment Variables mein `SOURCES_KEY` daalein, Deploy dabayein.
CLI se: `npx vercel --prod`

## Netlify
"Import from Git" se repo chunein, Environment variables mein `SOURCES_KEY` daalein, Deploy karein.
CLI se: `npx netlify-cli deploy --prod`

## Cloudflare Workers
```bash
npm install
npx wrangler login
npx wrangler deploy
npx wrangler secret put SOURCES_KEY
```

## Serverless par farak
Download button file ko seedha video server se kholta hai, isliye browser use save karne ke bajaye play kar sakta hai. Tab video par long-press karke save karein.
