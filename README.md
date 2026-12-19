# Ledig badstue

Unofficial overview of free shared-sauna slots at Oslo Badstuforening. Static, no build step or dependencies.

Run locally: `python3 -m http.server 5173 --bind 127.0.0.1 -d public`

Pushing to `main` deploys to https://badstu.haukland.online (Cloudflare Workers static assets) through GitHub Actions. It needs the repository secret `CLOUDFLARE_API_TOKEN`. To deploy by hand: `npx wrangler@4.40.0 deploy`

- `public/availability.js` reads public data from Periode (the booking system) and applies its booking rules
- `public/app.js` / `public/style.css` are the interface

Periode has no documented API; this uses the same anonymous reads as its booking page, so it may break if they change it.
