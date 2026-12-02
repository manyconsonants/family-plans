const app = document.getElementById('app');
let me = null;
let config = { emoji: [], maxFileMb: 200 };
// Bumped on every navigation; async views check it after each await so a slow,
// outdated load never draws over the page the user has since moved to.
let renderGen = 0;
// Object URLs for file-picker previews, released when they're no longer shown.
const previewUrls = new Set();
const releasePreviews = () => { previewUrls.forEach(u => URL.revokeObjectURL(u)); previewUrls.clear(); };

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
function avatarColor(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 50%)`;
}
// On-page message instead of alert(): some embedded browsers silently suppress dialogs.
function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

// Two-click confirmation instead of confirm(), which some browsers suppress (it returns false
// without showing anything). First click arms the button; a second click within 4s goes ahead.
function confirmed(btn, prompt) {
  if (btn.dataset.armed) return true;
  const original = btn.textContent;
  // Keep the button's width so the swap doesn't shift the layout.
  btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.title = 'Click again to delete';
  btn.dataset.armed = '1';
  btn.textContent = prompt;
  btn.classList.add('armed');
  setTimeout(() => {
    if (!btn.isConnected) return;
    delete btn.dataset.armed;
    btn.textContent = original;
    btn.classList.remove('armed');
    btn.style.minWidth = '';
    btn.removeAttribute('title');
  }, 4000);
  return false;
}

const avatar = name => `<span class="avatar" style="background:${avatarColor(name)}">${esc(initials(name))}</span>`;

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

// ---------- shared components ----------

function mediaHtml(atts, { compact = false } = {}) {
  if (!atts?.length) return '';
  const visual = atts.filter(a => a.mime.startsWith('image/') || a.mime.startsWith('video/'));
  const other = atts.filter(a => !visual.includes(a));
  const shown = compact ? visual.slice(0, 3) : visual;
  return `
    ${shown.length ? `<div class="media-grid ${compact ? 'compact' : ''} n${Math.min(shown.length, 3)}">
      ${shown.map(a => a.mime.startsWith('image/')
        ? `<a href="${esc(a.url)}" target="_blank" class="media-item"><img src="${esc(a.url)}" alt="${esc(a.name)}" loading="lazy"></a>`
        : `<div class="media-item"><video src="${esc(a.url)}" ${compact ? 'muted preload="metadata"' : 'controls preload="metadata"'}></video></div>`
      ).join('')}
      ${compact && visual.length > 3 ? `<span class="more-media">+${visual.length - 3}</span>` : ''}
    </div>` : ''}
    ${other.length && !compact ? `<ul class="files">${other.map(a =>
      `<li><a href="${esc(a.url)}?download=1">📎 ${esc(a.name)}</a> <span class="muted">${fmtSize(a.size)}</span></li>`).join('')}</ul>` : ''}
    ${other.length && compact ? `<div class="muted small">📎 ${other.length} file${other.length > 1 ? 's' : ''}</div>` : ''}
  `;
}

function reactionBar(type, id, r) {
  const mine = new Set(r.mine);
  const title = kind => r.voters[kind].length ? esc(r.voters[kind].join(', ')) : '';
  return `
    <div class="reactions" data-type="${type}" data-id="${id}">
      <div class="vote">
        <button class="vote-btn up ${mine.has('up') ? 'active' : ''}" data-kind="up" title="${title('up')}" aria-label="Upvote">▲</button>
        <span class="score ${r.score > 0 ? 'pos' : r.score < 0 ? 'neg' : ''}" title="${r.up} up · ${r.down} down">${r.score}</span>
        <button class="vote-btn down ${mine.has('down') ? 'active' : ''}" data-kind="down" title="${title('down')}" aria-label="Downvote">▼</button>
      </div>
      <div class="emoji-row">
        ${config.emoji.map(e => {
          const n = r.emoji[e] || 0;
          return `<button class="emoji ${mine.has(e) ? 'active' : ''} ${n ? '' : 'empty'}" data-kind="${e}">${e}${n ? ` <span>${n}</span>` : ''}</button>`;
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
  try {
    const r = await api('/api/react', { json: { targetType: bar.dataset.type, targetId: Number(bar.dataset.id), kind: btn.dataset.kind } });
    bar.outerHTML = reactionBar(bar.dataset.type, bar.dataset.id, r);
  } catch (err) { if (me) toast(err.message); }
});

// File picker with previews; returns an object holding the selected files.
function filePicker(container) {
  const state = { files: [] };
  container.innerHTML = `
    <label class="btn ghost small file-label">📷 Add photos, videos or files
      <input type="file" multiple hidden>
    </label>
    <div class="previews"></div>`;
  const input = container.querySelector('input');
  const previews = container.querySelector('.previews');
  const draw = () => {
    previews.innerHTML = state.files.map((f, i) => {
      if (f._url === undefined) {
        f._url = (f.type.startsWith('image/') || f.type.startsWith('video/')) ? URL.createObjectURL(f) : '';
        if (f._url) previewUrls.add(f._url);
      }
      const url = f._url;
      const thumb = f.type.startsWith('image/') ? `<img src="${url}">`
        : f.type.startsWith('video/') ? `<video src="${url}" muted></video>`
        : `<span class="file-icon">📎</span>`;
      return `<div class="preview">${thumb}<span class="pname">${esc(f.name)}</span><button type="button" data-i="${i}" aria-label="Remove">×</button></div>`;
    }).join('');
  };
  input.addEventListener('change', () => {
    for (const f of input.files) {
      if (f.size > config.maxFileMb * 1024 * 1024) { toast(`${f.name} is too big (max ${config.maxFileMb} MB)`); continue; }
      if (state.files.length < 10) state.files.push(f);
    }
    input.value = '';
    draw();
  });
  previews.addEventListener('click', e => {
    const b = e.target.closest('button[data-i]');
    if (b) { forget(state.files.splice(Number(b.dataset.i), 1)); draw(); }
  });
  const forget = files => files.forEach(f => { if (f._url) { URL.revokeObjectURL(f._url); previewUrls.delete(f._url); } });
  state.reset = () => { forget(state.files); state.files = []; draw(); };
  return state;
}

// ---------- views ----------

function viewLogin() {
  let mode = 'login';
  const draw = () => {
    app.innerHTML = `
      <div class="auth-card">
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
          <p class="error" id="auth-error"></p>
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

async function viewPlans(gen) {
  const filter = new URLSearchParams(location.hash.split('?')[1]).get('status') || 'open';
  app.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Hi ${esc(me.displayName.split(' ')[0])} 👋</h1>
        <p class="muted">Here's what the family is planning.</p>
      </div>
      <a href="#/new" class="btn primary">+ New plan</a>
    </div>
    <div class="filters">
      ${['open', 'closed', 'all'].map(s => `<a href="#/?status=${s}" class="chip ${filter === s ? 'active' : ''}">${s === 'open' ? 'Open' : s === 'closed' ? 'Decided' : 'All'}</a>`).join('')}
    </div>
    <div id="plan-list"><p class="muted">Loading…</p></div>`;
  const plans = await api(`/api/plans?status=${filter}`);
  if (gen !== renderGen) return;
  const list = app.querySelector('#plan-list');
  if (!plans.length) {
    list.innerHTML = `<div class="empty"><p>No ${filter === 'all' ? '' : filter === 'open' ? 'open ' : 'decided '}plans yet.</p>${filter !== 'closed' ? '<a href="#/new" class="btn primary">Start the first one</a>' : ''}</div>`;
    return;
  }
  list.innerHTML = plans.map(p => `
    <article class="card plan-card" data-href="#/plan/${p.id}">
      <div class="card-head">
        ${avatar(p.author)}
        <div class="meta"><strong>${esc(p.author)}</strong> <span class="muted">· ${timeAgo(p.createdAt)}</span></div>
        ${p.status === 'closed' ? '<span class="badge done">Decided</span>' : '<span class="badge">Open</span>'}
      </div>
      <h2><a href="#/plan/${p.id}">${esc(p.title)}</a></h2>
      ${p.description ? `<p class="excerpt">${esc(p.description.length > 220 ? p.description.slice(0, 220) + '…' : p.description)}</p>` : ''}
      ${mediaHtml(p.attachments, { compact: true })}
      <div class="card-foot">
        ${reactionBar('plan', p.id, p.reactions)}
        <a href="#/plan/${p.id}" class="muted comments-link">💬 ${p.commentCount} comment${p.commentCount === 1 ? '' : 's'}</a>
      </div>
    </article>`).join('');
  list.onclick = e => {
    if (e.target.closest('a, button')) return;
    const card = e.target.closest('.plan-card');
    if (card) location.hash = card.dataset.href;
  };
}

function viewNewPlan() {
  app.innerHTML = `
    <a href="#/" class="back">← All plans</a>
    <div class="card">
      <h1>Start a new plan</h1>
      <form id="plan-form">
        <label>What are we planning?<input name="title" maxlength="140" placeholder="e.g. Summer holiday 2027 — where to?" required></label>
        <label>Details<textarea name="description" rows="6" placeholder="Share the idea, options, dates, budget, links…"></textarea></label>
        <div id="picker"></div>
        <p class="error" id="plan-error"></p>
        <div class="actions">
          <a href="#/" class="btn ghost">Cancel</a>
          <button class="btn primary">Post plan</button>
        </div>
      </form>
    </div>`;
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

async function viewPlan(id, gen = renderGen) {
  let p;
  try { p = await api(`/api/plans/${id}`); }
  catch (err) {
    if (!me || gen !== renderGen) return; // logged out, or the user has moved on
    app.innerHTML = `<a href="#/" class="back">← All plans</a><div class="empty">${esc(err.message)}</div>`;
    return;
  }
  if (gen !== renderGen) return;
  releasePreviews();
  const isOwner = p.authorId === me.id;
  app.innerHTML = `
    <a href="#/" class="back">← All plans</a>
    <article class="card plan-detail">
      <div class="card-head">
        ${avatar(p.author)}
        <div class="meta"><strong>${esc(p.author)}</strong> <span class="muted">· ${timeAgo(p.createdAt)}</span></div>
        ${p.status === 'closed' ? '<span class="badge done">Decided</span>' : '<span class="badge">Open</span>'}
      </div>
      <h1>${esc(p.title)}</h1>
      ${p.description ? `<div class="body">${richText(p.description)}</div>` : ''}
      ${mediaHtml(p.attachments)}
      <div class="card-foot">
        ${reactionBar('plan', p.id, p.reactions)}
        ${isOwner ? `<div class="owner-actions">
          <button class="btn ghost small" id="toggle-status">${p.status === 'open' ? '✅ Mark as decided' : '↩️ Reopen'}</button>
          <button class="btn ghost small danger" id="delete-plan">Delete</button>
        </div>` : ''}
      </div>
    </article>

    <h3 class="section-title">${p.comments.length} comment${p.comments.length === 1 ? '' : 's'}</h3>
    <div class="comments">
      ${p.comments.map(c => `
        <div class="comment" id="c${c.id}">
          ${avatar(c.author)}
          <div class="comment-main">
            <div class="meta"><strong>${esc(c.author)}</strong> <span class="muted">· ${timeAgo(c.createdAt)}</span>
              ${c.authorId === me.id ? `<button class="link-btn delete-comment" data-id="${c.id}">delete</button>` : ''}</div>
            ${c.body ? `<div class="body">${richText(c.body)}</div>` : ''}
            ${mediaHtml(c.attachments)}
            ${reactionBar('comment', c.id, c.reactions)}
          </div>
        </div>`).join('')}
    </div>

    <form id="comment-form" class="card comment-form">
      ${avatar(me.displayName)}
      <div class="comment-main">
        <textarea name="body" rows="3" placeholder="${p.status === 'closed' ? 'This plan is decided, but you can still chime in…' : 'Add your thoughts, ideas or votes…'}"></textarea>
        <div id="cpicker"></div>
        <p class="error" id="comment-error"></p>
        <div class="actions"><button class="btn primary">Comment</button></div>
      </div>
    </form>`;

  const picker = filePicker(app.querySelector('#cpicker'));
  app.querySelector('#comment-form').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button.primary');
    const fd = new FormData(e.target);
    picker.files.forEach(f => fd.append('files', f));
    btn.disabled = true; btn.textContent = 'Posting…';
    try {
      const { id: cid } = await api(`/api/plans/${p.id}/comments`, { method: 'POST', body: fd });
      await viewPlan(p.id, gen);
      document.getElementById(`c${cid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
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
    await viewPlan(p.id, gen);
  }));

  if (isOwner) {
    app.querySelector('#toggle-status').onclick = act(async () => {
      await api(`/api/plans/${p.id}`, { method: 'PATCH', json: { status: p.status === 'open' ? 'closed' : 'open' } });
      await viewPlan(p.id, gen);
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
    return viewLogin();
  }
  topbar.hidden = false;
  document.getElementById('whoami').innerHTML = `${avatar(me.displayName)} ${esc(me.displayName)}`;
  const hash = location.hash.split('?')[0];
  window.scrollTo(0, 0);
  try {
    let m;
    if (hash === '#/new') viewNewPlan();
    else if ((m = hash.match(/^#\/plan\/(\d+)$/))) await viewPlan(m[1], gen);
    else await viewPlans(gen);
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
