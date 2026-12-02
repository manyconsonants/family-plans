import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_PATH } from './db.js';

const PORT = Number(process.env.PORT || 3000);
const SESSION_DAYS = 30;
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB || 200);
const ALLOWED_EMOJI = ['❤️', '😂', '😮', '👀', '🎉'];

const UPLOAD_DIR = path.join(DATA_PATH, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Anyone who knows this code can create an account. If FAMILY_CODE isn't set (or is blank),
// a random code is generated once, saved next to the database, and printed at startup.
// The code can never be empty: a blank env var or saved file counts as missing.
const MIN_FAMILY_CODE_LENGTH = 6;
const FAMILY_CODE_FROM_ENV = Boolean(process.env.FAMILY_CODE?.trim());
const FAMILY_CODE = (() => {
  const tooShort = (code, where) => {
    console.error(`${where} must be at least ${MIN_FAMILY_CODE_LENGTH} characters (it is ${code.length}). Choose a longer family code.`);
    process.exit(1);
  };
  if (FAMILY_CODE_FROM_ENV) {
    const code = process.env.FAMILY_CODE.trim();
    if (code.length < MIN_FAMILY_CODE_LENGTH) tooShort(code, 'FAMILY_CODE');
    return code;
  }
  const file = path.join(DATA_PATH, 'family-code.txt');
  let saved = '';
  try { saved = fs.readFileSync(file, 'utf8').trim(); } catch {}
  if (saved) {
    if (saved.length < MIN_FAMILY_CODE_LENGTH) tooShort(saved, `The family code in ${file}`);
    return saved;
  }
  // Missing or blank file: make a new code and write it atomically, so a crash mid-write
  // can never leave an empty file behind.
  const code = crypto.randomBytes(5).toString('hex');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, code);
  fs.renameSync(tmp, file);
  return code;
})();
const FAMILY_CODE_BUF = Buffer.from(FAMILY_CODE, 'utf8');

/** Constant-time family-code check. A missing or empty code never matches. */
const familyCodeMatches = candidate => {
  if (!candidate) return false;
  const buf = Buffer.from(candidate, 'utf8');
  // timingSafeEqual needs equal lengths; compare against itself on mismatch to keep timing flat.
  if (buf.length !== FAMILY_CODE_BUF.length) {
    crypto.timingSafeEqual(FAMILY_CODE_BUF, FAMILY_CODE_BUF);
    return false;
  }
  return crypto.timingSafeEqual(buf, FAMILY_CODE_BUF);
};

// Drop expired sessions now and once a day.
const purgeSessions = () => db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
purgeSessions();
setInterval(purgeSessions, 864e5).unref();

const app = express();
// Behind a reverse proxy / tunnel, set TRUST_PROXY to the number of proxies in front of this
// server (usually 1) so rate limits see real client IPs. See README.md before raising it.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
// Without trust proxy, every client behind a proxy shares the proxy's IP (and its rate limits).
let warnedProxy = false;
app.use((req, res, next) => {
  if (!warnedProxy && !app.get('trust proxy') && req.headers['x-forwarded-for']) {
    warnedProxy = true;
    console.warn('Requests are arriving through a proxy (X-Forwarded-For) but TRUST_PROXY is not set, so all clients share one IP for login rate limits. Set TRUST_PROXY=1 (see README.md).');
  }
  next();
});
app.use(express.json());
app.use(express.static(path.join(import.meta.dirname, 'public')));

/** Request fields as strings: anything else (numbers, arrays from repeated fields, objects) becomes ''. */
const str = v => (typeof v === 'string' ? v : '');

/**
 * Small in-memory limiter for failed attempts: once a key has `max` failures within
 * `windowMs` it is blocked until the window ends. Successful requests don't count.
 */
function failureLimiter(max, windowMs) {
  const fails = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of fails) if (v.reset <= now) fails.delete(k); }, windowMs).unref();
  return {
    blocked: (...keys) => keys.some(k => { const e = fails.get(k); return e && e.reset > Date.now() && e.count >= max; }),
    reset: (...keys) => keys.forEach(k => fails.delete(k)),
    fail: (...keys) => keys.forEach(k => {
      const now = Date.now();
      let e = fails.get(k);
      if (!e || e.reset <= now) { e = { count: 0, reset: now + windowMs }; fails.set(k, e); }
      e.count++;
    }),
  };
}
// Per IP for wrong family codes, and per username+IP for logins, so nobody can lock another
// person out by guessing their password from somewhere else.
const authLimit = failureLimiter(20, 15 * 60 * 1000);
// Per IP across all usernames, against password spraying. Higher, because a whole family
// behind one proxy IP shares it.
const loginIpLimit = failureLimiter(100, 15 * 60 * 1000);
const tooMany = res => res.status(429).json({ error: 'Too many attempts. Please wait 15 minutes and try again.' });

// ---------- auth helpers ----------

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

function parseCookies(header = '') {
  return Object.fromEntries(
    header.split(';').map(p => p.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => {
      const raw = v.join('=');
      try { return [k, decodeURIComponent(raw)]; } catch { return [k, raw]; }
    })
  );
}

// The session cookie gets the Secure flag when the request came in over HTTPS (behind a proxy
// that needs TRUST_PROXY), and always when HTTPS_ONLY=1 or NODE_ENV=production.
const HTTPS_ONLY = ['1', 'true'].includes(String(process.env.HTTPS_ONLY).toLowerCase())
  || process.env.NODE_ENV === 'production';
const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');

function setSessionCookie(req, res, value, maxAgeSeconds) {
  const secure = HTTPS_ONLY || req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`);
}

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 864e5;
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), userId, expires);
  setSessionCookie(res.req, res, token, SESSION_DAYS * 86400);
}

// Sessions slide: once a day at most, a session in use is pushed back out to SESSION_DAYS,
// so only sessions left unused for SESSION_DAYS expire.
app.use((req, res, next) => {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) {
    const now = Date.now();
    const tokenHash = hashToken(token);
    const row = db.prepare(`
      SELECT u.id, u.username, u.display_name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash, now);
    if (row) {
      const { expires_at: expiresAt, ...user } = row;
      req.user = user;
      req.sessionTokenHash = tokenHash;
      if (expiresAt - now < (SESSION_DAYS - 1) * 864e5) {
        db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(now + SESSION_DAYS * 864e5, tokenHash);
        setSessionCookie(req, res, token, SESSION_DAYS * 86400);
      }
    }
  }
  next();
});

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in' });
  next();
}

const publicUser = u => ({ id: u.id, username: u.username, displayName: u.display_name });

// ---------- uploads ----------

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => {
      // Only keep a plain extension; anything odd (quotes, spaces, colons...) is dropped.
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, crypto.randomBytes(16).toString('hex') + (/^\.[a-z0-9]{1,10}$/.test(ext) ? ext : ''));
    },
  }),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 10 },
});

function saveAttachments(files, { planId = null, commentId = null }) {
  const stmt = db.prepare('INSERT INTO attachments (plan_id, comment_id, stored_name, original_name, mime, size) VALUES (?, ?, ?, ?, ?, ?)');
  for (const f of files || []) {
    // multer decodes filenames as latin1; re-decode so accented / non-latin names survive
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    stmt.run(planId, commentId, f.filename, name, f.mimetype, f.size);
  }
}

function removeFiles(rows) {
  for (const r of rows) fs.rm(path.join(UPLOAD_DIR, r.stored_name), { force: true }, () => {});
}

// The MIME type comes from the uploader's browser, so only media types are ever shown inline.
// Everything else (HTML, SVG, scripts, documents...) is served as a download.
const isInlineSafe = mime => /^(image\/(png|jpe?g|gif|webp|avif|heic|heif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+)$/i.test(mime);

app.get('/uploads/:name', requireAuth, (req, res) => {
  const att = db.prepare('SELECT * FROM attachments WHERE stored_name = ?').get(req.params.name);
  if (!att) return res.sendStatus(404);
  const inline = isInlineSafe(att.mime) && !req.query.download;
  res.set({
    'Content-Type': inline ? att.mime : 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
  });
  if (!inline) res.set('Content-Disposition', contentDisposition(att.original_name));
  res.sendFile(path.join(UPLOAD_DIR, att.stored_name));
});

function contentDisposition(name) {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// ---------- data helpers ----------

const attachmentDto = a => ({ id: a.id, url: `/uploads/${a.stored_name}`, name: a.original_name, mime: a.mime, size: a.size });

function attachmentsFor(column, ids) {
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT * FROM attachments WHERE ${column} IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r[column])) map.set(r[column], []);
    map.get(r[column]).push(attachmentDto(r));
  }
  return map;
}

/** Returns Map<targetId, { score, up, down, emoji: {e: count}, mine: [kinds], voters: {up:[names], down:[names]} }> */
function reactionsFor(type, ids, userId) {
  const map = new Map(ids.map(id => [id, { score: 0, up: 0, down: 0, emoji: {}, mine: [], voters: { up: [], down: [] } }]));
  if (!ids.length) return map;
  const rows = db.prepare(`
    SELECT r.target_id, r.kind, r.user_id, u.display_name FROM reactions r JOIN users u ON u.id = r.user_id
    WHERE r.target_type = ? AND r.target_id IN (${ids.map(() => '?').join(',')})`).all(type, ...ids);
  for (const r of rows) {
    const s = map.get(r.target_id);
    if (r.kind === 'up' || r.kind === 'down') {
      s[r.kind]++;
      s.voters[r.kind].push(r.display_name);
    } else {
      s.emoji[r.kind] = (s.emoji[r.kind] || 0) + 1;
    }
    if (r.user_id === userId) s.mine.push(r.kind);
  }
  for (const s of map.values()) s.score = s.up - s.down;
  return map;
}

// ---------- auth routes ----------

app.post('/api/register', (req, res) => {
  const ipKey = `register:${req.ip}`;
  if (authLimit.blocked(ipKey)) return tooMany(res);
  const b = req.body || {};
  const [username, displayName, password, familyCode] = [b.username, b.displayName, b.password, b.familyCode].map(str);
  if (!familyCodeMatches(familyCode)) { authLimit.fail(ipKey); return res.status(403).json({ error: 'That family code is not right' }); }
  if (!/^[a-zA-Z0-9_.-]{2,30}$/.test(username)) return res.status(400).json({ error: 'Username: 2-30 letters, numbers, _ . -' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) return res.status(409).json({ error: 'That username is taken' });
  const { lastInsertRowid } = db.prepare('INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, ?)')
    .run(username, displayName.trim() || username, hashPassword(password));
  startSession(res, Number(lastInsertRowid));
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid)));
});

app.post('/api/login', (req, res) => {
  const username = str(req.body?.username);
  const password = str(req.body?.password);
  const ipKey = `login-ip:${req.ip}`;
  const userKey = `login-user:${username.toLowerCase()}:${req.ip}`;
  if (loginIpLimit.blocked(ipKey) || authLimit.blocked(userKey)) return tooMany(res);
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !verifyPassword(password, user.password_hash)) {
    loginIpLimit.fail(ipKey);
    authLimit.fail(userKey);
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  // Only the username+IP count is cleared: clearing the IP count would let any member
  // reset the spraying limit just by logging in themselves.
  authLimit.reset(userKey);
  startSession(res, user.id);
  res.json(publicUser(user));
});

app.post('/api/logout', (req, res) => {
  if (req.sessionTokenHash) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
  setSessionCookie(req, res, '', 0);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not logged in' });
  res.json(publicUser(req.user));
});

// ---------- plans ----------

app.get('/api/plans', requireAuth, (req, res) => {
  const status = ['open', 'closed'].includes(req.query.status) ? req.query.status : null;
  const plans = db.prepare(`
    SELECT p.*, u.display_name AS author,
      (SELECT COUNT(*) FROM comments c WHERE c.plan_id = p.id) AS comment_count,
      (SELECT MAX(created_at) FROM comments c WHERE c.plan_id = p.id) AS last_comment_at
    FROM plans p JOIN users u ON u.id = p.user_id
    ${status ? 'WHERE p.status = ?' : ''}
    ORDER BY COALESCE((SELECT MAX(created_at) FROM comments c WHERE c.plan_id = p.id), p.created_at) DESC, p.id DESC
  `).all(...(status ? [status] : []));
  const ids = plans.map(p => p.id);
  const atts = attachmentsFor('plan_id', ids);
  const reacts = reactionsFor('plan', ids, req.user.id);
  res.json(plans.map(p => ({
    id: p.id, title: p.title, description: p.description, status: p.status,
    author: p.author, authorId: p.user_id, createdAt: p.created_at,
    commentCount: p.comment_count, lastActivity: p.last_comment_at || p.created_at,
    attachments: atts.get(p.id) || [], reactions: reacts.get(p.id),
  })));
});

app.post('/api/plans', requireAuth, upload.array('files', 10), (req, res) => {
  const title = str(req.body.title).trim();
  if (!title) { removeFiles((req.files || []).map(f => ({ stored_name: f.filename }))); return res.status(400).json({ error: 'A plan needs a title' }); }
  const { lastInsertRowid } = db.prepare('INSERT INTO plans (user_id, title, description) VALUES (?, ?, ?)')
    .run(req.user.id, title, str(req.body.description).trim());
  saveAttachments(req.files, { planId: Number(lastInsertRowid) });
  res.json({ id: Number(lastInsertRowid) });
});

app.get('/api/plans/:id', requireAuth, (req, res) => {
  const p = db.prepare('SELECT p.*, u.display_name AS author FROM plans p JOIN users u ON u.id = p.user_id WHERE p.id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Plan not found' });
  const comments = db.prepare(`
    SELECT c.*, u.display_name AS author FROM comments c JOIN users u ON u.id = c.user_id
    WHERE c.plan_id = ? ORDER BY c.created_at, c.id`).all(p.id);
  const cids = comments.map(c => c.id);
  const cAtts = attachmentsFor('comment_id', cids);
  const cReacts = reactionsFor('comment', cids, req.user.id);
  res.json({
    id: p.id, title: p.title, description: p.description, status: p.status,
    author: p.author, authorId: p.user_id, createdAt: p.created_at,
    attachments: attachmentsFor('plan_id', [p.id]).get(p.id) || [],
    reactions: reactionsFor('plan', [p.id], req.user.id).get(p.id),
    comments: comments.map(c => ({
      id: c.id, body: c.body, author: c.author, authorId: c.user_id, createdAt: c.created_at,
      attachments: cAtts.get(c.id) || [], reactions: cReacts.get(c.id),
    })),
  });
});

app.patch('/api/plans/:id', requireAuth, (req, res) => {
  const p = db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Plan not found' });
  if (p.user_id !== req.user.id) return res.status(403).json({ error: 'Only the person who created this plan can change it' });
  const { status, title, description } = req.body || {};
  if (status !== undefined && !['open', 'closed'].includes(status)) return res.status(400).json({ error: 'Bad status' });
  if ((title !== undefined && typeof title !== 'string') || (description !== undefined && typeof description !== 'string')) {
    return res.status(400).json({ error: 'Title and description must be text' });
  }
  db.prepare(`UPDATE plans SET status = ?, title = ?, description = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(status ?? p.status, title?.trim() || p.title, description?.trim() ?? p.description, p.id);
  res.json({ ok: true });
});

app.delete('/api/plans/:id', requireAuth, (req, res) => {
  const p = db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Plan not found' });
  if (p.user_id !== req.user.id) return res.status(403).json({ error: 'Only the person who created this plan can delete it' });
  const files = db.prepare(`SELECT stored_name FROM attachments WHERE plan_id = ? OR comment_id IN (SELECT id FROM comments WHERE plan_id = ?)`).all(p.id, p.id);
  db.prepare(`DELETE FROM reactions WHERE (target_type = 'plan' AND target_id = ?) OR (target_type = 'comment' AND target_id IN (SELECT id FROM comments WHERE plan_id = ?))`).run(p.id, p.id);
  db.prepare('DELETE FROM plans WHERE id = ?').run(p.id);
  removeFiles(files);
  res.json({ ok: true });
});

// ---------- comments ----------

app.post('/api/plans/:id/comments', requireAuth, upload.array('files', 10), (req, res) => {
  const p = db.prepare('SELECT id FROM plans WHERE id = ?').get(req.params.id);
  const body = str(req.body.body).trim();
  const cleanup = () => removeFiles((req.files || []).map(f => ({ stored_name: f.filename })));
  if (!p) { cleanup(); return res.status(404).json({ error: 'Plan not found' }); }
  if (!body && !(req.files || []).length) { cleanup(); return res.status(400).json({ error: 'Write something or attach a file' }); }
  const { lastInsertRowid } = db.prepare('INSERT INTO comments (plan_id, user_id, body) VALUES (?, ?, ?)').run(p.id, req.user.id, body);
  saveAttachments(req.files, { commentId: Number(lastInsertRowid) });
  res.json({ id: Number(lastInsertRowid) });
});

app.delete('/api/comments/:id', requireAuth, (req, res) => {
  const c = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Comment not found' });
  if (c.user_id !== req.user.id) return res.status(403).json({ error: 'You can only delete your own comments' });
  const files = db.prepare('SELECT stored_name FROM attachments WHERE comment_id = ?').all(c.id);
  db.prepare(`DELETE FROM reactions WHERE target_type = 'comment' AND target_id = ?`).run(c.id);
  db.prepare('DELETE FROM comments WHERE id = ?').run(c.id);
  removeFiles(files);
  res.json({ ok: true });
});

// ---------- reactions ----------

app.post('/api/react', requireAuth, (req, res) => {
  const { targetType, kind } = req.body || {};
  const targetId = Number(req.body?.targetId);
  if (!['plan', 'comment'].includes(targetType)) return res.status(400).json({ error: 'Bad target' });
  if (!['up', 'down', ...ALLOWED_EMOJI].includes(kind)) return res.status(400).json({ error: 'Bad reaction' });
  const table = targetType === 'plan' ? 'plans' : 'comments';
  if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(targetId)) return res.status(404).json({ error: 'Not found' });

  const key = [targetType, targetId, req.user.id];
  const existing = db.prepare('SELECT 1 FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ? AND kind = ?').get(...key, kind);
  if (existing) {
    db.prepare('DELETE FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ? AND kind = ?').run(...key, kind);
  } else {
    if (kind === 'up' || kind === 'down') {
      db.prepare(`DELETE FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ? AND kind IN ('up', 'down')`).run(...key);
    }
    db.prepare('INSERT INTO reactions (target_type, target_id, user_id, kind) VALUES (?, ?, ?, ?)').run(...key, kind);
  }
  res.json(reactionsFor(targetType, [targetId], req.user.id).get(targetId));
});

app.get('/api/config', (_req, res) => res.json({ emoji: ALLOWED_EMOJI, maxFileMb: MAX_FILE_MB }));

// ---------- errors ----------

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? `Files must be under ${MAX_FILE_MB} MB` : err.message;
    return res.status(400).json({ error: msg });
  }
  // Client mistakes from body-parser etc. (bad JSON, body too large) keep their 4xx status.
  const status = err.status || err.statusCode;
  if (status >= 400 && status < 500) {
    return res.status(status).json({ error: status === 413 ? 'That request is too large' : 'Bad request' });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

app.listen(PORT, () => {
  console.log(`Family Plans running at http://localhost:${PORT}`);
  if (!FAMILY_CODE_FROM_ENV) console.log(`Sign-up family code is "${FAMILY_CODE}" (set FAMILY_CODE to change it)`);
});
