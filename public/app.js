const app = document.getElementById('app');
let me = null;
let config = { emoji: [], maxFileMb: 200 };
// Bumped on every navigation; async views check it after each await so a slow,
// outdated load never draws over the page the user has since moved to.
let renderGen = 0;
// Object URLs for file-picker previews, released when they're no longer shown.
const previewUrls = new Set();
const releasePreviews = () => { previewUrls.forEach(u => URL.revokeObjectURL(u)); previewUrls.clear(); };

// Navigation memory for the card <-> plan transition.
let lastRoute = '';     // route drawn last ('list', 'plan:<id>', 'new')
let listScroll = 0;     // where the list was scrolled when a plan was opened
let justDecided = false; // the next plan draw should stamp the Decided badge

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- utils ----------

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Escape, then turn URLs into links and keep line breaks.
const richText = s => esc(s)
  .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
  .replace(/\n/g, '<br>');

function timeAgo(sqlDate) {
  const d = new Date(sqlDate.replace(' ', 'T') + 'Z');
  const s = (Date.now() - d) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return d.toLocaleDateString();
}

const fmtSize = b => b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.ceil(b / 1e3)} KB`;
const initials = name => name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
// Each person's own fridge-magnet colour (every pair passes 4.5:1 for the initials).
const MAGNETS = [
  ['#c62f26', '#ffffff'], ['#1d5fd0', '#ffffff'], ['#f5b700', '#17202a'], ['#13804a', '#ffffff'],
  ['#7a3fc4', '#ffffff'], ['#b9500c', '#ffffff'], ['#0b7480', '#ffffff'], ['#6d4c41', '#ffffff'],
];
function magnetColor(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 9973;
  return MAGNETS[h % MAGNETS.length];
}

// Drawn icons, one stroke weight. (The 🏡 in the name is the brand and stays.)
const ICONS = {
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  comment: '<path d="M5 5h14v10H10l-5 4z"/>',
  clip: '<path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  undo: '<path d="M9 6L4 11l5 5"/><path d="M4 11h11a5 5 0 0 1 0 10h-3"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  file: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  audio: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  up: '<path d="M12 6l7.5 11h-15z" fill="currentColor" stroke="none"/>',
  down: '<path d="M12 18l7.5-11h-15z" fill="currentColor" stroke="none"/>',
};
const icon = name => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

// On-page message instead of alert(): some embedded browsers silently suppress dialogs.
function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

// Two-click confirmation instead of confirm(), which some browsers suppress (it returns false
// without showing anything). First click arms the button; a second click within 4s goes ahead.
function confirmed(btn, prompt) {
  if (btn.dataset.armed) return true;
  const original = btn.innerHTML;
  // Keep the button's width so the swap doesn't shift the layout.
  btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.title = 'Click again to delete';
  btn.dataset.armed = '1';
  btn.textContent = prompt;
  btn.classList.add('armed');
  setTimeout(() => {
    if (!btn.isConnected) return;
    delete btn.dataset.armed;
    btn.innerHTML = original;
    btn.classList.remove('armed');
    btn.style.minWidth = '';
    btn.removeAttribute('title');
  }, 4000);
  return false;
}

// A person's magnet. 'clip' is the big one that holds a plan's note on the fridge.
const avatar = (name, kind = '') => {
  const [bg, fg] = magnetColor(name);
  return `<span class="magnet ${kind}" style="background:${bg};color:${fg}" aria-hidden="true">${esc(initials(name))}</span>`;
};
const statusBadge = status => status === 'closed'
  ? `<span class="badge done">${icon('check')}Decided</span>`
  : '<span class="badge">Open</span>';

async function api(path, opts = {}) {
  const init = { ...opts };
  if (opts.json) {
    init.method = init.method || 'POST';
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/me' && path !== '/api/login') { me = null; render(); }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// Swap the page, morphing the shared plan card when the browser supports View Transitions.
// Resolves once the new page is in the DOM (with a transition, the browser runs `draw` a frame later).
// If the browser stalls the transition (e.g. a tab that isn't being painted), switch instantly after 1s.
function swap(draw, morph) {
  if (!morph || !document.startViewTransition || reduceMotion() || document.hidden) { draw(); return Promise.resolve(); }
  let ran = false;
  const once = () => { if (!ran) { ran = true; draw(); } };
  const t = document.startViewTransition(once);
  t.ready.catch(() => {}); t.finished.catch(() => {}); // a skipped transition rejects these; that's expected
  const stalled = new Promise(r => setTimeout(r, 1000));
  return Promise.race([t.updateCallbackDone.catch(() => {}), stalled]).then(() => {
    if (!ran) { t.skipTransition(); once(); }
  });
}

// Names the elements that morph between a plan's card and its page.
function markMorph(root) {
  if (!root) return;
  root.style.viewTransitionName = 'plan-card';
  const title = root.querySelector('h1, h2');
  if (title) title.style.viewTransitionName = 'plan-title';
  // The whole photo strip moves as one piece (keeps its rounded top corners), and the
  // author's magnet moves as its own piece so it stays on top of the photo.
  const media = root.querySelector('.note-media') || root.querySelector('.media-item');
  if (media) media.style.viewTransitionName = 'plan-media';
  const magnet = root.querySelector('.magnet.clip');
  if (magnet) magnet.style.viewTransitionName = 'plan-magnet';
}

// ---------- shared components ----------

function mediaHtml(atts, { compact = false, who = '' } = {}) {
  if (!atts?.length) return '';
  const visual = atts.filter(a => a.mime.startsWith('image/') || a.mime.startsWith('video/'));
  const audio = atts.filter(a => a.mime.startsWith('audio/'));
  const other = atts.filter(a => !visual.includes(a) && !audio.includes(a));
  const shown = compact ? visual.slice(0, 3) : visual;
  const alt = who ? `Photo shared by ${who}` : 'Shared photo';
  return `
    ${shown.length ? `<div class="media-grid ${compact ? 'compact' : ''} n${Math.min(shown.length, 3)}">
      ${shown.map(a => a.mime.startsWith('image/')
        ? `<a href="${esc(a.url)}" target="_blank" class="media-item"><img src="${esc(a.url)}" alt="${esc(alt)}" loading="lazy"></a>`
        : `<div class="media-item"><video src="${esc(a.url)}" ${compact ? 'muted preload="metadata"' : 'controls preload="metadata"'}></video></div>`
      ).join('')}
      ${compact && visual.length > 3 ? `<span class="more-media">+${visual.length - 3}</span>` : ''}
    </div>` : ''}
    ${audio.length && !compact ? `<ul class="audio-list">${audio.map(a =>
      `<li><span class="audio-name">${icon('audio')}${esc(a.name)}</span>
        <audio controls preload="metadata" src="${esc(a.url)}" aria-label="${esc(a.name)}"></audio></li>`).join('')}</ul>` : ''}
    ${other.length && !compact ? `<ul class="files">${other.map(a =>
      `<li><a href="${esc(a.url)}?download=1">${icon('clip')}${esc(a.name)}</a> <span class="muted">${fmtSize(a.size)}</span></li>`).join('')}</ul>` : ''}
    ${audio.length && compact ? `<div class="muted small file-count">${icon('audio')}${audio.length} audio clip${audio.length > 1 ? 's' : ''}</div>` : ''}
    ${other.length && compact ? `<div class="muted small file-count">${icon('clip')}${other.length} file${other.length > 1 ? 's' : ''}</div>` : ''}
  `;
}

// A plan's photos and videos run edge to edge across the top of its note; files sit below the text.
const isVisual = a => a.mime.startsWith('image/') || a.mime.startsWith('video/');
const noteMedia = (atts, opts) => {
  const visual = (atts || []).filter(isVisual);
  return visual.length ? `<div class="note-media">${mediaHtml(visual, opts)}</div>` : '';
};
const fileList = atts => mediaHtml((atts || []).filter(a => !isVisual(a)));
const fileCount = atts => mediaHtml((atts || []).filter(a => !isVisual(a)), { compact: true });

const EMOJI_NAMES = { '❤️': 'Love', '😂': 'Funny', '😮': 'Wow', '👀': 'Watching', '🎉': 'Celebrate' };

function reactionBar(type, id, r) {
  const mine = new Set(r.mine);
  const title = kind => r.voters[kind].length ? esc(r.voters[kind].join(', ')) : '';
  return `
    <div class="reactions" data-type="${type}" data-id="${id}">
      <div class="vote">
        <button class="vote-btn up ${mine.has('up') ? 'active' : ''}" data-kind="up" title="${title('up')}" aria-label="Upvote" aria-pressed="${mine.has('up')}">${icon('up')}</button>
        <span class="score ${r.score > 0 ? 'pos' : r.score < 0 ? 'neg' : ''}" title="${r.up} up · ${r.down} down" data-score="${r.score}">${r.score}</span>
        <button class="vote-btn down ${mine.has('down') ? 'active' : ''}" data-kind="down" title="${title('down')}" aria-label="Downvote" aria-pressed="${mine.has('down')}">${icon('down')}</button>
      </div>
      <div class="emoji-row">
        ${config.emoji.map(e => {
          const n = r.emoji[e] || 0;
          return `<button class="emoji ${mine.has(e) ? 'active' : ''} ${n ? '' : 'empty'}" data-kind="${e}" aria-pressed="${mine.has(e)}" aria-label="${EMOJI_NAMES[e] || e}${n ? `, ${n}` : ''}">${e}${n ? ` <span>${n}</span>` : ''}</button>`;
        }).join('')}
      </div>
    </div>`;
}

// Delegate reaction clicks anywhere on the page.
document.addEventListener('click', async e => {
  const btn = e.target.closest('.reactions button');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const bar = btn.closest('.reactions');
  const { type, id } = bar.dataset;
  const kind = btn.dataset.kind;
  const before = Number(bar.querySelector('.score').dataset.score);
  try {
    const r = await api('/api/react', { json: { targetType: type, targetId: Number(id), kind } });
    const holder = bar.parentElement;
    bar.outerHTML = reactionBar(type, id, r);
    const fresh = holder?.querySelector(`.reactions[data-type="${type}"][data-id="${id}"]`);
    if (!fresh) return;
    // The new score rolls in from the direction it moved; a newly picked emoji pops.
    if (r.score !== before) fresh.querySelector('.score').classList.add(r.score > before ? 'roll-up' : 'roll-down');
    if (r.mine.includes(kind) && kind !== 'up' && kind !== 'down') {
      fresh.querySelector(`.emoji[data-kind="${kind}"]`)?.classList.add('pop');
    }
  } catch (err) { if (me) toast(err.message); }
});

// File picker with previews; returns an object holding the selected files.
function filePicker(container) {
  const state = { files: [] };
  container.innerHTML = `
    <button type="button" class="btn ghost small file-label">${icon('camera')}Add photos, videos or files</button>
    <input type="file" multiple hidden>
    <div class="previews"></div>
    <p class="sr-only" role="status" aria-live="polite"></p>`;
  // A real button opens the (never-focused) hidden input, so keyboard and switch users can attach files.
  const input = container.querySelector('input');
  const addBtn = container.querySelector('.file-label');
  const previews = container.querySelector('.previews');
  const status = container.querySelector('[role="status"]');
  addBtn.addEventListener('click', () => input.click());
  const announce = (prefix = '') => {
    const n = state.files.length;
    status.textContent = `${prefix}${n === 0 ? 'No files' : n === 1 ? '1 file' : `${n} files`} attached.`;
  };
  const draw = () => {
    previews.innerHTML = state.files.map((f, i) => {
      if (f._url === undefined) {
        f._url = (f.type.startsWith('image/') || f.type.startsWith('video/')) ? URL.createObjectURL(f) : '';
        if (f._url) previewUrls.add(f._url);
      }
      const url = f._url;
      const thumb = f.type.startsWith('image/') ? `<img src="${url}" alt="">`
        : f.type.startsWith('video/') ? `<video src="${url}" muted></video>`
        : `<span class="file-icon">${icon('file')}</span>`;
      return `<div class="preview">${thumb}<span class="pname">${esc(f.name)}</span><button type="button" data-i="${i}" aria-label="Remove ${esc(f.name)}">${icon('close')}</button></div>`;
    }).join('');
  };
  input.addEventListener('change', () => {
    for (const f of input.files) {
      if (f.size > config.maxFileMb * 1024 * 1024) { toast(`${f.name} is too big (max ${config.maxFileMb} MB)`); continue; }
      if (state.files.length < 10) state.files.push(f);
    }
    input.value = '';
    draw();
    announce();
  });
  previews.addEventListener('click', e => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const i = Number(b.dataset.i);
    const [removed] = state.files.splice(i, 1);
    forget([removed]);
    draw();
    announce(`Removed ${removed.name}. `);
    // Keep keyboard focus nearby instead of losing it when the previews re-render.
    const left = previews.querySelectorAll('button[data-i]');
    (left[Math.min(i, left.length - 1)] || addBtn).focus();
  });
  const forget = files => files.forEach(f => { if (f._url) { URL.revokeObjectURL(f._url); previewUrls.delete(f._url); } });
  state.reset = () => { forget(state.files); state.files = []; draw(); status.textContent = ''; };
  return state;
}

// ---------- views ----------

function viewLogin() {
  let mode = 'login';
  const draw = () => {
    app.innerHTML = `
      <div class="auth-card">
        <span class="magnet pin" style="background:var(--shell)" aria-hidden="true"></span>
        <h1>🏡 Family Plans</h1>
        <p class="muted">Plan holidays, dinners and everything in between — together.</p>
        <div class="tabs">
          <button class="${mode === 'login' ? 'active' : ''}" data-mode="login">Log in</button>
          <button class="${mode === 'register' ? 'active' : ''}" data-mode="register">Join the family</button>
        </div>
        <form id="auth-form">
          ${mode === 'register' ? `<label>Your name<input name="displayName" placeholder="e.g. Grandma Rose" required></label>` : ''}
          <label>Username<input name="username" autocomplete="username" required></label>
          <label>Password<input name="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" required></label>
          ${mode === 'register' ? `<label>Family code<input name="familyCode" placeholder="Ask whoever set this up" required></label>` : ''}
          <p class="error" id="auth-error" role="alert"></p>
          <button class="btn primary wide">${mode === 'login' ? 'Log in' : 'Create account'}</button>
        </form>
      </div>`;
    app.querySelectorAll('.tabs button').forEach(b => b.onclick = () => { mode = b.dataset.mode; draw(); });
    app.querySelector('#auth-form').onsubmit = async e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      try {
        me = await api(mode === 'login' ? '/api/login' : '/api/register', { json: data });
        render(); // stays on whatever page the link pointed to
      } catch (err) { app.querySelector('#auth-error').textContent = err.message; }
    };
  };
  draw();
}

async function viewPlans(gen, { morphId = null, restoreScroll = false } = {}) {
  const filter = new URLSearchParams(location.hash.split('?')[1]).get('status') || 'open';
  const plans = await api(`/api/plans?status=${filter}`);
  if (gen !== renderGen) return;
  // The plan page we're leaving is the "before" picture of the morph.
  if (morphId) markMorph(app.querySelector('.plan-detail'));
  await swap(() => {
    app.innerHTML = `
      <section class="home-hero">
        <div class="page-head">
          <div>
            <h1>Hi <span class="nowrap">${esc(me.displayName.split(' ')[0])} 👋</span></h1>
            <p>Here's what the family is planning.</p>
          </div>
          <a href="#/new" class="btn primary">${icon('plus')}New plan</a>
        </div>
        <nav class="filters" aria-label="Filter plans">
          ${['open', 'closed', 'all'].map(s => `<a href="#/?status=${s}" class="chip ${filter === s ? 'active' : ''}"${filter === s ? ' aria-current="page"' : ''}>${s === 'open' ? 'Open' : s === 'closed' ? 'Decided' : 'All'}</a>`).join('')}
        </nav>
      </section>
      <div id="plan-list">${plans.length ? plans.map(p => `
        <article class="card plan-card has-magnet ${p.status === 'closed' ? 'is-decided' : ''}" data-href="#/plan/${p.id}" data-id="${p.id}">
          ${avatar(p.author, 'clip')}
          ${noteMedia(p.attachments, { compact: true, who: p.author })}
          <div class="card-head">
            <div class="meta"><strong>${esc(p.author)}</strong> <span class="muted">· ${timeAgo(p.createdAt)}</span></div>
            ${statusBadge(p.status)}
          </div>
          <h2><a href="#/plan/${p.id}">${esc(p.title)}</a></h2>
          ${p.description ? `<p class="excerpt">${esc(p.description.length > 220 ? p.description.slice(0, 220) + '…' : p.description)}</p>` : ''}
          ${fileCount(p.attachments)}
          <div class="card-foot">
            ${reactionBar('plan', p.id, p.reactions)}
            <a href="#/plan/${p.id}" class="comments-link">${icon('comment')}${p.commentCount} comment${p.commentCount === 1 ? '' : 's'}</a>
          </div>
        </article>`).join('')
      : `<div class="empty"><p>No ${filter === 'all' ? '' : filter === 'open' ? 'open ' : 'decided '}plans yet.</p>${filter !== 'closed' ? `<a href="#/new" class="btn primary">${icon('plus')}Start the first one</a>` : ''}</div>`}
      </div>`;
    if (morphId) markMorph(app.querySelector(`.plan-card[data-id="${morphId}"]`));
    window.scrollTo(0, restoreScroll ? listScroll : 0);
  }, morphId);
  if (gen !== renderGen) return;

  // Clear the morph names once the transition has used them, so later swaps start clean.
  requestAnimationFrame(() => setTimeout(() => app.querySelectorAll('[style*="view-transition-name"]').forEach(el => el.style.viewTransitionName = ''), 600));

  app.querySelector('#plan-list').onclick = e => {
    if (e.target.closest('a, button')) return;
    const card = e.target.closest('.plan-card');
    if (card) location.hash = card.dataset.href;
  };
}

function viewNewPlan() {
  app.innerHTML = `
    <a href="#/" class="back">${icon('back')}All plans</a>
    <div class="card">
      <h1>Start a new plan</h1>
      <form id="plan-form">
        <label>What are we planning?<input name="title" maxlength="140" placeholder="e.g. Summer holiday 2027 — where to?" required></label>
        <label>Details<textarea name="description" rows="6" placeholder="Share the idea, options, dates, budget, links…"></textarea></label>
        <div id="picker"></div>
        <p class="error" id="plan-error" role="alert"></p>
        <div class="actions">
          <a href="#/" class="btn ghost">Cancel</a>
          <button class="btn primary">Post plan</button>
        </div>
      </form>
    </div>`;
  window.scrollTo(0, 0);
  const picker = filePicker(app.querySelector('#picker'));
  app.querySelector('#plan-form').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button.primary');
    const fd = new FormData(e.target);
    picker.files.forEach(f => fd.append('files', f));
    btn.disabled = true; btn.textContent = 'Posting…';
    try {
      const { id } = await api('/api/plans', { method: 'POST', body: fd });
      location.hash = `#/plan/${id}`;
    } catch (err) {
      if (!me) return; // session expired: the login screen is already showing
      app.querySelector('#plan-error').textContent = err.message;
      btn.disabled = false; btn.textContent = 'Post plan';
    }
  };
}

async function viewPlan(id, gen = renderGen, { morph = false, keepScroll = false } = {}) {
  let p;
  try { p = await api(`/api/plans/${id}`); }
  catch (err) {
    if (!me || gen !== renderGen) return; // logged out, or the user has moved on
    app.innerHTML = `<a href="#/" class="back">${icon('back')}All plans</a><div class="empty">${esc(err.message)}</div>`;
    return;
  }
  if (gen !== renderGen) return;
  releasePreviews();
  const isOwner = p.authorId === me.id;
  const scrollBefore = scrollY;
  // The tapped card on the list is the "before" picture of the morph.
  if (morph) markMorph(app.querySelector(`.plan-card[data-id="${p.id}"]`));
  await swap(() => {
    app.innerHTML = `
      <a href="#/" class="back">${icon('back')}All plans</a>
      <article class="card plan-detail has-magnet">
        ${avatar(p.author, 'clip')}
        ${noteMedia(p.attachments, { who: p.author })}
        <div class="card-head">
          <div class="meta"><strong>${esc(p.author)}</strong> <span class="muted">· ${timeAgo(p.createdAt)}</span></div>
          ${statusBadge(p.status)}
        </div>
        <h1>${esc(p.title)}</h1>
        ${p.description ? `<div class="body">${richText(p.description)}</div>` : ''}
        ${fileList(p.attachments)}
        <div class="card-foot">
          ${reactionBar('plan', p.id, p.reactions)}
          ${isOwner ? `<div class="owner-actions">
            <button class="btn ghost small" id="toggle-status">${p.status === 'open' ? `${icon('check')}Mark as decided` : `${icon('undo')}Reopen`}</button>
            <button class="btn ghost small danger" id="delete-plan">Delete</button>
          </div>` : ''}
        </div>
      </article>

      <h2 class="section-title">${p.comments.length} comment${p.comments.length === 1 ? '' : 's'}</h2>
      <div class="comments">
        ${p.comments.map(c => `
          <div class="comment" id="c${c.id}">
            ${avatar(c.author)}
            <div class="comment-main">
              <div class="meta"><strong>${esc(c.author)}</strong> <span class="muted">· ${timeAgo(c.createdAt)}</span>
                ${c.authorId === me.id ? `<button class="link-btn delete-comment" data-id="${c.id}">delete</button>` : ''}</div>
              ${c.body ? `<div class="body">${richText(c.body)}</div>` : ''}
              ${mediaHtml(c.attachments, { who: c.author })}
              ${reactionBar('comment', c.id, c.reactions)}
            </div>
          </div>`).join('')}
      </div>

      <form id="comment-form" class="card comment-form">
        ${avatar(me.displayName)}
        <div class="comment-main">
          <label class="sr-only" for="comment-body">Your comment</label>
          <textarea id="comment-body" name="body" rows="3" placeholder="${p.status === 'closed' ? 'This plan is decided, but you can still chime in…' : 'Add your thoughts, ideas or votes…'}"></textarea>
          <div id="cpicker"></div>
          <p class="error" id="comment-error" role="alert"></p>
          <div class="actions"><button class="btn primary">Comment</button></div>
        </div>
      </form>`;
    if (morph) markMorph(app.querySelector('.plan-detail'));
    window.scrollTo(0, keepScroll ? scrollBefore : 0);
  }, morph);
  if (gen !== renderGen) return;

  requestAnimationFrame(() => setTimeout(() => app.querySelectorAll('[style*="view-transition-name"]').forEach(el => el.style.viewTransitionName = ''), 600));

  // Delight: the creator just marked this plan Decided, so the badge stamps on, once.
  if (justDecided && p.status === 'closed') {
    app.querySelector('.plan-detail .badge.done')?.classList.add('stamp');
    app.querySelector('.plan-detail')?.classList.add('just-decided');
  }
  justDecided = false;

  const picker = filePicker(app.querySelector('#cpicker'));
  app.querySelector('#comment-form').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button.primary');
    const fd = new FormData(e.target);
    picker.files.forEach(f => fd.append('files', f));
    btn.disabled = true; btn.textContent = 'Posting…';
    try {
      const { id: cid } = await api(`/api/plans/${p.id}/comments`, { method: 'POST', body: fd });
      await viewPlan(p.id, gen, { keepScroll: true });
      const fresh = document.getElementById(`c${cid}`);
      fresh?.classList.add('arrived');
      fresh?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
    } catch (err) {
      if (!me || gen !== renderGen) return;
      app.querySelector('#comment-error').textContent = err.message;
      btn.disabled = false; btn.textContent = 'Comment';
    }
  };

  // Runs an action and reports failures instead of failing silently.
  const act = fn => async e => {
    try { await fn(e.currentTarget); }
    catch (err) { if (me) toast(err.message); }
  };

  app.querySelectorAll('.delete-comment').forEach(b => b.onclick = act(async btn => {
    if (!confirmed(btn, 'sure?')) return;
    await api(`/api/comments/${b.dataset.id}`, { method: 'DELETE' });
    await viewPlan(p.id, gen, { keepScroll: true });
  }));

  if (isOwner) {
    app.querySelector('#toggle-status').onclick = act(async () => {
      const next = p.status === 'open' ? 'closed' : 'open';
      await api(`/api/plans/${p.id}`, { method: 'PATCH', json: { status: next } });
      justDecided = next === 'closed';
      await viewPlan(p.id, gen, { keepScroll: true });
    });
    app.querySelector('#delete-plan').onclick = act(async btn => {
      if (!confirmed(btn, 'Sure?')) return;
      await api(`/api/plans/${p.id}`, { method: 'DELETE' });
      location.hash = '#/';
    });
  }
}

// ---------- router ----------

async function render() {
  const gen = ++renderGen;
  releasePreviews();
  const topbar = document.getElementById('topbar');
  if (!me) {
    topbar.hidden = true;
    lastRoute = '';
    return viewLogin();
  }
  topbar.hidden = false;
  document.getElementById('whoami').innerHTML = `${avatar(me.displayName)} <span class="who-name">${esc(me.displayName)}</span>`;
  const hash = location.hash.split('?')[0];
  const planMatch = hash.match(/^#\/plan\/(\d+)$/);
  const route = hash === '#/new' ? 'new' : planMatch ? `plan:${planMatch[1]}` : 'list';
  const from = lastRoute;
  if (from === 'list') listScroll = scrollY;
  lastRoute = route;
  try {
    if (route === 'new') viewNewPlan();
    else if (planMatch) await viewPlan(planMatch[1], gen, { morph: from === 'list' });
    else {
      const back = from.startsWith('plan:') ? from.slice(5) : null;
      await viewPlans(gen, { morphId: back, restoreScroll: !!back });
    }
  } catch (err) {
    if (me && gen === renderGen) app.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

document.getElementById('logout').onclick = async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  me = null;
  location.hash = '#/';
  render();
};

window.addEventListener('hashchange', render);

(async () => {
  config = await api('/api/config').catch(() => config);
  me = await api('/api/me').catch(() => null);
  render();
})();
