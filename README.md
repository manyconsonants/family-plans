# Family Plans

A small private forum for the family to plan things together — holidays, dinners, anything.

- Each family member has their own login.
- The home page lists **open** plans (filter to **Decided** or **All**), most recently active first.
- Anyone can start a plan with a title, description and photos / videos / files (up to 10 per post).
- Everyone can comment, with their own photos / videos / files.
- Plans and comments can be **upvoted / downvoted** (hover the arrows to see who voted) and get emoji reactions.
- Whoever created a plan can mark it **Decided**, reopen it, or delete it. People can delete their own comments.

## Running it

Needs Node.js 22.13+ (uses the built-in `node:sqlite`).

```powershell
npm install
```

```powershell
npm start
```

Open http://localhost:3000. New members choose **Join the family** and enter the family code.
On first start the server makes up a random family code, prints it, and saves it in `data/family-code.txt`.
To choose your own instead: `$env:FAMILY_CODE = "pick-a-secret"; npm start` (at least 6 characters; the server refuses to start with a shorter one).
A blank `FAMILY_CODE` or an empty `family-code.txt` counts as unset, so a fresh random code is made.

| Setting       | Default          | What it does                                                       |
|---------------|------------------|--------------------------------------------------------------------|
| `FAMILY_CODE` | random, printed  | Code needed to create an account (min. 6 characters)               |
| `PORT`        | `3000`           | Port to listen on                                                  |
| `MAX_FILE_MB` | `200`            | Max size per uploaded file                                         |
| `DATA_DIR`    | `data` next to the code | Where the database and uploaded files are kept              |
| `TRUST_PROXY` | off              | Number of proxies/tunnels in front of the server, so rate limits see real IPs and HTTPS is detected (see below) |
| `HTTPS_ONLY`  | off              | Set to `1` to always mark the login cookie `Secure` (also on when `NODE_ENV=production`) |

Wrong passwords are limited to 20 per username from one IP, and 100 in total from one IP, in 15 minutes; wrong family codes to 20 per IP. Past that, attempts from that IP are refused until the 15 minutes are up. A correct login clears that username's count, and failed attempts from someone else's IP never lock you out.

`TRUST_PROXY` tells the server how many proxies sit between it and the internet, so it can read each visitor's real IP from the `X-Forwarded-For` header (Express counts that many hops back from the connection) and whether they used HTTPS. Use `1` for one tunnel or reverse proxy (for example cloudflared, ngrok, Caddy or nginx on the same machine), `2` if that proxy is itself behind another one such as a CDN, and leave it unset when people connect directly. Never set it higher than the real number of proxies: visitors could then fake their IP and get round the limits. If it is unset while requests come through a proxy, the server prints a warning once, and everyone behind that proxy shares one set of limits.

Uploaded photos, videos and audio show in the page; every other file type is only offered as a download.

Back up the `data/` folder to keep everything (database + uploads).

Logins last 30 days from the last visit (using the site keeps you logged in).

## Running it online

The app itself only speaks plain HTTP, so on the internet it must sit behind something that
serves **HTTPS** (the hosting service's proxy, Caddy, nginx, a Cloudflare tunnel…). Without
HTTPS, passwords, the family code and login cookies travel in the clear.

- Serve the site only over `https://` and have the proxy redirect `http://` to it.
- Set `TRUST_PROXY=1` so the app sees the real client IP and knows the request was HTTPS.
- Set `HTTPS_ONLY=1` (or `NODE_ENV=production`) so the login cookie is always marked `Secure`
  and the browser never sends it over plain HTTP. Leave it off for local `http://localhost` use,
  or logging in there will not stick.
- Set your own `FAMILY_CODE`, and point `DATA_DIR` at storage that survives restarts and is backed up.

## Code layout

- `server.js` — Express API, login sessions, uploads
- `db.js` — SQLite schema
- `public/` — the web app (plain HTML/CSS/JS, no build step)
