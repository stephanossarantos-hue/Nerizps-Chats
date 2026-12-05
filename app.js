var $ = function (id) { return document.getElementById(id); };
var me = null, socket = null, cfg = {}, V = { t: 'feed' }, badge = false, openDm = null, onDm = null, busy = false;
var ORDER = { feed: 0, chats: 1, dm: 1, me: 2, prof: 2, edit: 2, new: 3 };

/* ---------- live theme ---------- */
var THEMES = ['live', ['#3446f0', '#17b583'], ['#ff5e62', '#ff9966'], ['#8e44ff', '#ff4fa3'], ['#10b981', '#3b82f6']];
var ti = 0, mode = 'auto', hue = 220, still = matchMedia('(prefers-reduced-motion: reduce)').matches;
function sv(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
function ld(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function setColors(a, b) { var r = document.documentElement.style; r.setProperty('--a1', a); r.setProperty('--a2', b); }
function applyTheme() {
  var t = THEMES[ti];
  if (t !== 'live') setColors(t[0], t[1]);
  if (mode === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', mode);
  $('md').textContent = mode === 'dark' ? '☀' : '☾';
}
setInterval(function () { if (THEMES[ti] === 'live' && !still) { hue = (hue + 1) % 360; setColors('hsl(' + hue + ',78%,58%)', 'hsl(' + ((hue + 70) % 360) + ',72%,52%)'); } }, 120);
ti = +ld('ti') || 0; mode = ld('mode') || 'auto'; applyTheme();
$('th').onclick = function () { ti = (ti + 1) % THEMES.length; sv('ti', ti); applyTheme(); };
$('md').onclick = function () {
  var dark = document.documentElement.getAttribute('data-theme') === 'dark' || (mode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  mode = dark ? 'light' : 'dark'; sv('mode', mode); applyTheme();
};

/* ---------- helpers ---------- */
function el(t, p, k) {
  var e = document.createElement(t);
  for (var a in (p || {})) { if (a === 'class') e.className = p[a]; else if (a.slice(0, 2) === 'on') e[a] = p[a]; else e.setAttribute(a, p[a]); }
  [].concat(k == null ? [] : k).forEach(function (c) { if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c)); });
  return e;
}
function api(path, opts) {
  opts = opts || {};
  var isForm = opts.body instanceof FormData;
  return fetch(path, { method: opts.method, headers: opts.body && !isForm ? { 'Content-Type': 'application/json' } : {}, body: opts.body && !isForm ? JSON.stringify(opts.body) : opts.body })
    .then(function (r) {
      if (r.status === 401) { location.reload(); throw new Error('Not logged in'); }
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'Something went wrong.'); return d; });
    });
}
function ago(t) { var s = (Date.now() - t) / 1000; return s < 60 ? 'now' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'; }
function av(u, s) {
  s = s || 40;
  var st = 'width:' + s + 'px;height:' + s + 'px;font-size:' + s * 0.42 + 'px';
  var f = el('span', { class: 'av', style: st }, (u.username || '?')[0].toUpperCase());
  if (!u.avatar) return f;
  var i = el('img', { class: 'av', src: u.avatar, alt: '', style: st, referrerpolicy: 'no-referrer' });
  i.onerror = function () { i.replaceWith(f); };
  return i;
}
function typing() { var a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && $('v').contains(a); }
function empty(text) { return el('div', { class: 'card pad mu' }, text); }

/* ---------- navigation with blur slide ---------- */
function renderNav() {
  var n = $('nav'); n.replaceChildren();
  function b(t, l, on) { return el('button', { class: on ? 'on' : '', onclick: function () { go(t); } }, l); }
  var chat = b('chats', 'Chats', V.t === 'chats' || V.t === 'dm'); if (badge) chat.append(el('i', { class: 'dot' }));
  n.append(b('feed', 'Home', V.t === 'feed'), el('button', { class: 'plus', 'aria-label': 'New post', onclick: function () { go('new'); } }, '+'), chat,
    b('me', 'Me', V.t === 'me' || V.t === 'edit' || (V.t === 'prof' && V.id === me.username)));
}
function go(t, id) {
  if (busy) return;
  var from = ORDER[V.t], to = ORDER[t];
  var dir = t === 'new' ? 'up' : (to >= from ? 'left' : 'right');
  V = { t: t, id: id };
  if (t === 'chats' || t === 'dm') badge = false;
  transition(dir);
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
async function transition(dir) {
  busy = true; var v = $('v');
  v.className = 'out-' + dir; renderNav();
  await sleep(still ? 0 : 150);
  await render(true);
  v.className = 'in-' + dir; window.scrollTo(0, 0);
  setTimeout(function () { v.className = ''; busy = false; }, still ? 0 : 380);
}
async function render(quiet) {
  openDm = null; onDm = null; renderNav();
  var node;
  try {
    var t = V.t;
    node = t === 'new' ? viewNew() : t === 'chats' ? await viewChats() : t === 'dm' ? await viewDm(V.id) :
      t === 'me' ? await viewProfile(me.username) : t === 'prof' ? await viewProfile(V.id) : t === 'edit' ? viewEdit() : await viewFeed();
  } catch (x) { node = el('div', { class: 'card pad' }, [el('h1', {}, 'Something went wrong'), el('p', { class: 'mu' }, x.message), el('button', { onclick: function () { go('feed'); } }, 'Back home')]); }
  $('v').replaceChildren(node);
}

/* ---------- posts ---------- */
function postCard(p, onDel) {
  var like = el('button', { class: 'g' });
  function setLike() { like.textContent = (p.liked ? '♥ ' : '♡ ') + p.likes; like.className = 'g' + (p.liked ? ' liked' : ''); }
  setLike();
  like.onclick = function () { api('/api/posts/' + p.id + '/like', { method: 'POST' }).then(function (d) { p.liked = d.liked; p.likes = d.likes; setLike(); if (d.liked) { like.classList.add('pop'); setTimeout(function () { like.classList.remove('pop'); }, 400); } }); };
  var cBtn = el('button', { class: 'g' }, 'Comments ' + p.comments), cBox = el('div', { class: 'cm' }), loaded = false;
  cBox.hidden = true;
  cBtn.onclick = async function () {
    cBox.hidden = !cBox.hidden; if (loaded || cBox.hidden) return; loaded = true;
    var list = el('div'), input = el('input', { placeholder: 'Add a comment', maxlength: 300, 'aria-label': 'Comment' });
    function add(c) { list.append(el('p', {}, [el('b', {}, c.author.username + ' '), c.text])); }
    (await api('/api/posts/' + p.id + '/comments')).forEach(add);
    cBox.append(list, el('form', { class: 'row', onsubmit: async function (e) {
      e.preventDefault(); if (!input.value.trim()) return;
      var c = await api('/api/posts/' + p.id + '/comments', { method: 'POST', body: { text: input.value } });
      add(c); p.comments = c.count; cBtn.textContent = 'Comments ' + c.count; input.value = '';
    } }, [input, el('button', { type: 'submit' }, 'Post')]));
  };
  var media = p.media && (p.media.type === 'video' ? el('video', { src: p.media.url, controls: '', playsinline: '', preload: 'metadata' }) : el('img', { class: 'm', src: p.media.url, alt: '' }));
  var del = p.mine && el('button', { class: 'g sp', onclick: async function () { if (!confirm('Delete this post?')) return; await api('/api/posts/' + p.id, { method: 'DELETE' }); onDel(); } }, 'Delete');
  return el('article', { class: 'card' }, [
    el('div', { class: 'row pad' }, [av(p.author), el('span', { class: 'who', onclick: function () { go('prof', p.author.username); } }, p.author.username), el('span', { class: 'mu sp' }, ago(p.time))]),
    media, p.caption && el('div', { class: 'cap' }, p.caption), el('div', { class: 'acts' }, [like, cBtn, del]), cBox]);
}
async function viewFeed() {
  var box = el('div'), more = el('button', { class: 'g full' }, 'Load more'), before = '';
  more.hidden = true;
  async function load() {
    var list = await api('/api/feed' + (before ? '?before=' + before : ''));
    list.forEach(function (p) { var c = postCard(p, function () { c.remove(); }); box.append(c); });
    if (list.length) before = list[list.length - 1].time;
    more.hidden = list.length < 10;
    if (!box.children.length) box.append(el('div', { class: 'card pad' }, [el('h1', {}, 'Nothing here yet'), el('p', { class: 'mu' }, 'Tap + to share the first video.')]));
  }
  more.onclick = load; await load();
  return el('div', {}, [box, more]);
}
function viewNew() {
  var file = el('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime,image/*', id: 'pf', style: 'display:none' });
  var cap = el('textarea', { class: 'cap2', maxlength: 300, rows: 3, placeholder: 'Write a caption…', 'aria-label': 'Caption' }), err = el('p', { class: 'err' });
  var drop = el('label', { for: 'pf', class: 'drop' }, [el('b', {}, '+'), el('strong', {}, 'Choose a video or photo'), el('span', { class: 'mu' }, 'Up to 60 MB')]);
  file.onchange = function () {
    var f = file.files[0]; if (!f) return; var u = URL.createObjectURL(f);
    drop.replaceChildren(f.type.indexOf('video') === 0 ? el('video', { src: u, muted: '', playsinline: '', controls: '' }) : el('img', { src: u, alt: '' }), el('span', { class: 'mu' }, 'Tap to change'));
  };
  var btn = el('button', { class: 'full', type: 'submit' }, 'Share post');
  return el('form', { class: 'card pad', onsubmit: function (e) {
    e.preventDefault(); err.textContent = '';
    if (!file.files[0] && !cap.value.trim()) { err.textContent = 'Choose a video or photo, or write a caption.'; return; }
    var fd = new FormData(); if (file.files[0]) fd.append('media', file.files[0]); fd.append('caption', cap.value);
    btn.disabled = true;
    var x = new XMLHttpRequest(); x.open('POST', '/api/posts');
    x.upload.onprogress = function (ev) { if (ev.lengthComputable) btn.textContent = 'Uploading ' + Math.round(ev.loaded / ev.total * 100) + '%'; };
    x.onload = function () {
      var d = {}; try { d = JSON.parse(x.responseText); } catch (e2) {}
      if (x.status >= 200 && x.status < 300) return go('feed');
      err.textContent = d.error || 'Upload failed.'; btn.disabled = false; btn.textContent = 'Share post';
    };
    x.onerror = function () { err.textContent = 'Upload failed. Check your connection.'; btn.disabled = false; btn.textContent = 'Share post'; };
    x.send(fd);
  } }, [el('h1', {}, 'New post'), file, drop, el('div', { style: 'height:12px' }), cap, btn, err]);
}

/* ---------- profiles ---------- */
async function viewProfile(name) {
  var d = await api('/api/users/' + encodeURIComponent(name)), u = d.user, list = el('div');
  var actions = d.me
    ? el('div', { class: 'row', style: 'margin-top:10px' }, [el('button', { onclick: function () { go('edit'); } }, 'Edit profile'), el('button', { class: 'g', onclick: async function () { await fetch('/api/logout', { method: 'POST' }); location.reload(); } }, 'Log out')])
    : el('div', { class: 'row', style: 'margin-top:10px' }, el('button', { onclick: function () { go('dm', u.username); } }, 'Message'));
  d.posts.forEach(function (p) { var c = postCard(p, function () { c.remove(); }); list.append(c); });
  if (!d.posts.length) list.append(empty(d.me ? 'No posts yet. Tap + to share your first video.' : u.username + ' hasn’t posted yet.'));
  return el('div', {}, [el('div', { class: 'card pad' }, el('div', { class: 'row', style: 'gap:16px' }, [av(u, 76), el('div', {}, [el('h1', {}, u.username), el('p', { class: 'mu', style: 'margin:2px 0 0' }, u.bio || (d.me ? 'Add a bio in Edit profile.' : '')), actions])])), list]);
}
function viewEdit() {
  var err = el('p', { class: 'err' }), bio = el('textarea', { class: 'cap2', maxlength: 160, rows: 3, 'aria-label': 'Bio' });
  var file = el('input', { type: 'file', id: 'av', accept: 'image/*' }); bio.value = me.bio || '';
  return el('form', { class: 'card pad', onsubmit: async function (e) {
    e.preventDefault(); err.textContent = '';
    var fd = new FormData(); fd.append('bio', bio.value); if (file.files[0]) fd.append('avatar', file.files[0]);
    try { me = Object.assign(me, await api('/api/profile', { method: 'PUT', body: fd })); go('me'); } catch (x) { err.textContent = x.message; }
  } }, [el('h1', {}, 'Edit profile'), el('label', { class: 'l', for: 'av' }, 'Profile photo'), file, el('label', { class: 'l' }, 'Bio'), bio, el('button', { class: 'full', type: 'submit' }, 'Save changes'), err]);
}

/* ---------- chats ---------- */
async function viewChats() {
  var q0 = '', box = el('div'), list = el('div', { class: 'card' }), res = el('div', { class: 'card' });
  var s = el('input', { placeholder: 'Search friends by name', 'aria-label': 'Search friends', style: 'margin-bottom:14px;background:var(--panel)' }), t;
  function item(u, sub, time) { return el('div', { class: 'item', onclick: function () { go('dm', u.username); } }, [av(u, 46), el('div', { class: 't' }, [el('b', {}, u.username), el('span', { class: 'mu' }, sub)]), time && el('span', { class: 'mu' }, time)]); }
  res.hidden = true;
  s.oninput = function () {
    clearTimeout(t);
    t = setTimeout(async function () {
      var q = s.value.trim();
      if (!q) { res.hidden = true; list.hidden = false; return; }
      var found = await api('/api/users?q=' + encodeURIComponent(q));
      res.replaceChildren.apply(res, found.length ? found.map(function (u) { return item(u, u.bio || 'Tap to chat'); }) : [el('div', { class: 'pad mu' }, 'No one with that name yet.')]);
      res.hidden = false; list.hidden = true;
    }, 220);
  };
  var convs = await api('/api/conversations');
  convs.forEach(function (c) { list.append(item(c.user, (c.mine ? 'You: ' : '') + c.last, ago(c.time))); });
  if (!convs.length) list.append(el('div', { class: 'pad mu' }, 'No chats yet. Search a friend’s name above and say hi.'));
  box.append(s, res, list); return box;
}
async function viewDm(name) {
  var d = await api('/api/dm/' + encodeURIComponent(name)), log = el('div', { class: 'log' });
  function add(text, mine, anim) { var b = el('div', { class: 'b ' + (mine ? 'me' : 'them') + (anim ? ' new' : '') }, text); log.append(b); log.scrollTop = log.scrollHeight; }
  d.messages.forEach(function (m) { add(m.text, m.mine); });
  var input = el('input', { placeholder: 'Message', maxlength: 1000, autocomplete: 'off', 'aria-label': 'Message' });
  openDm = d.user.username;
  onDm = function (m) { if (m.from === openDm || m.to === openDm) add(m.text, m.from === me.username, true); };
  setTimeout(function () { log.scrollTop = log.scrollHeight; }, 0);
  return el('div', { class: 'card' }, [
    el('div', { class: 'row pad' }, [el('button', { class: 'g', onclick: function () { go('chats'); } }, '‹ Back'), av(d.user, 36), el('span', { class: 'who', onclick: function () { go('prof', d.user.username); } }, d.user.username)]),
    log, el('form', { class: 'row pad', onsubmit: function (e) { e.preventDefault(); var t = input.value.trim(); if (!t) return; socket.emit('dm', { to: openDm, text: t }); input.value = ''; } },
      [input, el('button', { type: 'submit' }, 'Send')])]);
}

/* ---------- sign in (Google-style sheet) ---------- */
function sheet(children) { var bg = el('div', { class: 'sheetbg' }, el('div', { class: 'sheet' }, children)); document.body.append(bg); return bg; }
function header(text) { return el('div', { class: 'hd' }, [el('span', { class: 'brand-mark sheet-mark' }, 'N'), el('span', { class: 'sheet-title' }, text)]); }

function signInSheet() {
  var err = el('p', { class: 'err' });
  var kids = [header(cfg.googleClientId ? 'Continue to Nerizps Chat with Google' : 'Join Nerizps Chat')];
  var f = el('div', { class: 'f' });
  if (cfg.googleClientId) {
    var g = el('div', { class: 'gbtn', 'aria-label': 'Sign in with Google' });
    f.append(g);
    var s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.onload = function () {
      try {
        if (!window.google || !google.accounts || !google.accounts.id) {
          err.textContent = 'Google sign-in loaded incorrectly. Refresh the page and try again.';
          return;
        }
        google.accounts.id.initialize({
          client_id: cfg.googleClientId,
          callback: function (r) {
            if (!r || !r.credential) {
              err.textContent = 'Google did not return a sign-in credential. Please try again.';
              return;
            }
            err.textContent = 'Signing in with Google…';
            api('/api/auth/google', { method: 'POST', body: { credential: r.credential } })
              .then(function () { location.reload(); })
              .catch(function (e) { err.textContent = e.message; });
          }
        });
        google.accounts.id.renderButton(g, {
          theme: 'filled_black',
          size: 'large',
          shape: 'pill',
          text: 'continue_with',
          width: Math.min(360, Math.max(220, f.clientWidth))
        });
      } catch (e) {
        console.error('Google sign-in initialization failed:', e);
        err.textContent = 'Could not display Google sign-in. Check the Client ID and authorized domain.';
      }
    };
    s.onerror = function () {
      console.error('Google Identity Services script failed to load.');
      err.textContent = 'Google sign-in could not load. Check your connection or browser content blockers.';
    };
    document.head.append(s);
  } else {
    f.append(el('p', { class: 'mu', style: 'text-align:center;margin:12px 0' },
      'Google sign-in is not configured. Add GOOGLE_CLIENT_ID to your server environment and restart Nerizps Chat.'));
  }
  if (cfg.quick) {
    var email = el('input', { type: 'email', placeholder: 'Your email', autocomplete: 'email', 'aria-label': 'Email' });
    var name = el('input', { placeholder: 'Your name', autocomplete: 'name', maxlength: 40, 'aria-label': 'Name' });
    var go1 = el('button', { class: 'full' }, 'Join');
    go1.onclick = function () {
      err.textContent = ''; go1.disabled = true;
      api('/api/auth/quick', { method: 'POST', body: { email: email.value, name: name.value } }).then(function () { location.reload(); }).catch(function (e) { err.textContent = e.message; go1.disabled = false; });
    };
    if (cfg.googleClientId) f.append(el('p', { class: 'mu', style: 'text-align:center;margin:16px 0 0' }, 'or join with just your email (not verified)'));
    f.append(email, name, go1);
  }
  f.append(err); kids.push(f); sheet(kids);
}

function usernameSheet() {
  return new Promise(function (done) {
    var u = el('input', { placeholder: 'Choose your username', maxlength: 20, autocapitalize: 'none', 'aria-label': 'Username' }), err = el('p', { class: 'err' }), go2 = el('button', { class: 'full' }, 'Continue');
    var who = { username: me.name || me.username || '?', avatar: me.avatar };
    var bg = sheet([header('Continue to Nerizps Chat'),
      el('div', { class: 'acc' }, [av(who, 56), el('div', {}, [el('div', {}, me.name || 'Welcome'), el('small', {}, 'Pick a name friends can search for.')])]),
      el('div', { class: 'f' }, [u, err, go2])]);
    go2.onclick = function () {
      err.textContent = ''; go2.disabled = true;
      api('/api/username', { method: 'POST', body: { username: u.value } }).then(function (r) { me = Object.assign(me, r); bg.remove(); done(); }).catch(function (e) { err.textContent = e.message; go2.disabled = false; });
    };
  });
}

/* ---------- start ---------- */
async function start() {
  cfg = await (await fetch('/api/config')).json();
  var r = await fetch('/api/me');
  if (!r.ok) return signInSheet();
  me = await r.json();
  if (me.needsUsername) await usernameSheet();
  socket = io();
  socket.on('connect_error', function () { location.reload(); });
  socket.on('dm', function (m) {
    if (onDm) onDm(m);
    if (m.from !== me.username && m.from !== openDm) { badge = true; renderNav(); }
  });
  render(); $('v').className = 'in-up'; setTimeout(function () { $('v').className = ''; }, 420);
}
start();
