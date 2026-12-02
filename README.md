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
| `TRUST_PROXY` | off              | Set to `1` when running behind a proxy/tunnel so login rate limits see real IPs |

After 20 failed logins or wrong family codes in 15 minutes (per IP, and per username for logins), further attempts are blocked until the 15 minutes are up.
Uploaded photos, videos and audio show in the page; every other file type is only offered as a download.

Back up the `data/` folder to keep everything (database + uploads).

## Code layout

- `server.js` — Express API, login sessions, uploads
- `db.js` — SQLite schema
- `public/` — the web app (plain HTML/CSS/JS, no build step)
