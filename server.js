require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const session = require('express-session');
const multer = require('multer');
const { Server } = require('socket.io');
const { OAuth2Client } = require('google-auth-library');

const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const QUICK = !GOOGLE_CLIENT_ID || process.env.ALLOW_QUICK_JOIN === 'true';
const gclient = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;

// ---------- tiny JSON "database" ----------
const DATA_DIR = path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const POSTS_FILE = path.join(DATA_DIR, 'posts.json');
const DMS_FILE = path.join(DATA_DIR, 'dms.json');
const load = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const save = (f, data) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(data, null, 2)); fs.renameSync(t, f); };
let users = load(USERS_FILE, []);
let posts = load(POSTS_FILE, []);
let dms = load(DMS_FILE, []);

// ---------- helpers ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NAME_RE = /^[A-Za-z0-9_.]{3,20}$/;
const hits = new Map();
const limiter = (max, windowMs) => (req, res, next) => {
  const key = req.ip + req.path, now = Date.now();
  const list = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (list.length >= max) return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
  list.push(now); hits.set(key, list); next();
};

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server);
const sessionMw = session({
  secret: SESSION_SECRET, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 30 * 24 * 3600 * 1000, secure: BASE_URL.startsWith('https') }
});
app.use(express.json({ limit: '10kb' }));
app.use(sessionMw);

// ---------- sign in ----------
app.get('/api/config', (req, res) => res.json({ googleClientId: GOOGLE_CLIENT_ID, quick: QUICK }));

app.post('/api/auth/google', limiter(30, 15 * 60 * 1000), async (req, res) => {
  if (!gclient) return res.status(400).json({ error: 'Google sign-in is not set up.' });
  try {
    const ticket = await gclient.verifyIdToken({ idToken: String(req.body.credential || ''), audience: GOOGLE_CLIENT_ID });
    const p = ticket.getPayload();
    if (!p.email || !p.email_verified) return res.status(401).json({ error: 'That Google account has no verified email.' });
    const email = p.email.toLowerCase();
    let u = users.find(x => x.email === email);
    if (!u) { u = { id: crypto.randomUUID(), email, name: p.name || '', createdAt: Date.now() }; users.push(u); }
    u.picture = p.picture || u.picture || '';
    save(USERS_FILE, users);
    req.session.userId = u.id;
    res.json({ ok: true });
  } catch (e) {
    // Log the verification reason for server-side debugging; never log the ID token.
    console.error('[Google sign-in] Token verification failed:', e && e.message ? e.message : e);
    res.status(401).json({ error: 'Google sign-in failed. Check the OAuth Client ID and authorized domain, then try again.' });
  }
});

app.post('/api/auth/quick', limiter(10, 15 * 60 * 1000), (req, res) => {
  if (!QUICK) return res.status(403).json({ error: 'Use Google to continue.' });
  const email = String(req.body.email || '').trim().toLowerCase();
  const name = String(req.body.name || '').trim().slice(0, 40);
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (users.some(x => x.email === email)) return res.status(409).json({ error: 'That email already joined. Open Nerizps Chat on the device you joined with.' });
  const u = { id: crypto.randomUUID(), email, name, quick: true, createdAt: Date.now() };
  users.push(u); save(USERS_FILE, users);
  req.session.userId = u.id;
  res.json({ ok: true });
});

const auth = (req, res, next) => {
  const u = users.find(x => x.id === req.session.userId);
  if (!u) return res.status(401).json({ error: 'Not logged in' });
  req.user = u; next();
};
const joined = (req, res, next) => auth(req, res, () =>
  req.user.username ? next() : res.status(403).json({ error: 'Choose a username first.', needsUsername: true }));

const publicUser = u => ({ username: u.username, bio: u.bio || '', avatar: u.avatar || u.picture || null });

app.get('/api/me', auth, (req, res) => res.json({ ...publicUser(req.user), name: req.user.name || '', needsUsername: !req.user.username }));

app.post('/api/username', auth, (req, res) => {
  const name = String(req.body.username || '').trim();
  if (req.user.username) return res.status(400).json({ error: 'You already have a username.' });
  if (!NAME_RE.test(name)) return res.status(400).json({ error: 'Use 3–20 letters, numbers, dots or underscores.' });
  if (users.some(u => u.username && u.username.toLowerCase() === name.toLowerCase())) return res.status(409).json({ error: 'That name’s taken. Try another.' });
  req.user.username = name; save(USERS_FILE, users);
  res.json(publicUser(req.user));
});

app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

// ---------- uploads ----------
const EXT = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const uploader = (allowed, maxMB) => multer({
  storage: multer.diskStorage({ destination: UPLOAD_DIR, filename: (req, f, cb) => cb(null, crypto.randomBytes(16).toString('hex') + EXT[f.mimetype]) }),
  limits: { fileSize: maxMB * 1024 * 1024, files: 1 },
  fileFilter: (req, f, cb) => (allowed.test(f.mimetype) && EXT[f.mimetype]) ? cb(null, true) : cb(new Error('Unsupported file. Use MP4, WebM, JPG, PNG, WebP or GIF.'))
});
const run = mw => (req, res, next) => mw(req, res, err => err ? res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is too large.' : err.message }) : next());
const postUpload = run(uploader(/^(video|image)\//, 60).single('media'));
const avatarUpload = run(uploader(/^image\//, 3).single('avatar'));
const removeFile = url => { if (url && url.startsWith('/uploads/')) fs.unlink(path.join(UPLOAD_DIR, path.basename(url)), () => {}); };
const byName = n => users.find(u => u.username && u.username.toLowerCase() === String(n).toLowerCase());
const shapePost = (p, me) => {
  const a = users.find(u => u.id === p.userId);
  return { id: p.id, author: a ? publicUser(a) : { username: 'deleted', bio: '', avatar: null }, caption: p.caption, media: p.media,
    time: p.time, likes: p.likes.length, liked: p.likes.includes(me.id), comments: p.comments.length, mine: p.userId === me.id };
};
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', setHeaders: r => r.set('X-Content-Type-Options', 'nosniff') }));

// ---------- profiles ----------
app.put('/api/profile', joined, avatarUpload, (req, res) => {
  if (typeof req.body.bio === 'string') req.user.bio = req.body.bio.trim().slice(0, 160);
  if (req.file) { removeFile(req.user.avatar); req.user.avatar = '/uploads/' + req.file.filename; }
  save(USERS_FILE, users); res.json(publicUser(req.user));
});
app.get('/api/users', joined, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.json([]);
  res.json(users.filter(u => u.username && u.id !== req.user.id && u.username.toLowerCase().includes(q)).slice(0, 10).map(publicUser));
});
app.get('/api/users/:username', joined, (req, res) => {
  const u = byName(req.params.username);
  if (!u) return res.status(404).json({ error: 'No one with that name.' });
  res.json({ user: publicUser(u), me: u.id === req.user.id,
    posts: posts.filter(p => p.userId === u.id).sort((a, b) => b.time - a.time).map(p => shapePost(p, req.user)) });
});

// ---------- posts ----------
app.post('/api/posts', joined, limiter(15, 10 * 60 * 1000), postUpload, (req, res) => {
  const caption = String(req.body.caption || '').trim().slice(0, 300);
  if (!req.file && !caption) return res.status(400).json({ error: 'Add a video, a photo, or a caption.' });
  const post = { id: crypto.randomUUID(), userId: req.user.id, caption, time: Date.now(), likes: [], comments: [],
    media: req.file ? { type: req.file.mimetype.startsWith('video') ? 'video' : 'image', url: '/uploads/' + req.file.filename } : null };
  posts.push(post); save(POSTS_FILE, posts); res.json(shapePost(post, req.user));
});
app.get('/api/feed', joined, (req, res) => {
  const before = Number(req.query.before) || Infinity;
  res.json(posts.filter(p => p.time < before).sort((a, b) => b.time - a.time).slice(0, 10).map(p => shapePost(p, req.user)));
});
app.delete('/api/posts/:id', joined, (req, res) => {
  const i = posts.findIndex(p => p.id === req.params.id && p.userId === req.user.id);
  if (i === -1) return res.status(404).json({ error: 'Post not found.' });
  removeFile(posts[i].media && posts[i].media.url); posts.splice(i, 1); save(POSTS_FILE, posts); res.json({ ok: true });
});
app.post('/api/posts/:id/like', joined, (req, res) => {
  const p = posts.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Post not found.' });
  const i = p.likes.indexOf(req.user.id);
  if (i === -1) p.likes.push(req.user.id); else p.likes.splice(i, 1);
  save(POSTS_FILE, posts); res.json({ liked: i === -1, likes: p.likes.length });
});
const shapeComment = c => ({ id: c.id, text: c.text, time: c.time, author: publicUser(users.find(u => u.id === c.userId) || { username: 'deleted' }) });
app.get('/api/posts/:id/comments', joined, (req, res) => {
  const p = posts.find(x => x.id === req.params.id);
  p ? res.json(p.comments.map(shapeComment)) : res.status(404).json({ error: 'Post not found.' });
});
app.post('/api/posts/:id/comments', joined, limiter(30, 10 * 60 * 1000), (req, res) => {
  const p = posts.find(x => x.id === req.params.id);
  const text = String(req.body.text || '').trim().slice(0, 300);
  if (!p) return res.status(404).json({ error: 'Post not found.' });
  if (!text) return res.status(400).json({ error: 'Write a comment first.' });
  const c = { id: crypto.randomUUID(), userId: req.user.id, text, time: Date.now() };
  p.comments.push(c); save(POSTS_FILE, posts); res.json({ ...shapeComment(c), count: p.comments.length });
});

// ---------- direct messages ----------
app.get('/api/conversations', joined, (req, res) => {
  const map = new Map();
  for (const m of dms) { if (m.from !== req.user.id && m.to !== req.user.id) continue; map.set(m.from === req.user.id ? m.to : m.from, m); }
  res.json([...map.entries()].map(([id, m]) => { const u = users.find(x => x.id === id); return u && u.username && { user: publicUser(u), last: m.text, time: m.time, mine: m.from === req.user.id }; })
    .filter(Boolean).sort((a, b) => b.time - a.time));
});
app.get('/api/dm/:username', joined, (req, res) => {
  const u = byName(req.params.username);
  if (!u || u.id === req.user.id) return res.status(404).json({ error: 'No one with that name.' });
  res.json({ user: publicUser(u), messages: dms.filter(m => (m.from === req.user.id && m.to === u.id) || (m.from === u.id && m.to === req.user.id))
    .slice(-200).map(m => ({ id: m.id, text: m.text, time: m.time, mine: m.from === req.user.id })) });
});

app.use(express.static(path.join(__dirname, 'public')));

io.engine.use(sessionMw);
io.use((socket, next) => {
  const sess = socket.request.session;
  const u = users.find(x => sess && x.id === sess.userId);
  if (!u || !u.username) return next(new Error('unauthorized'));
  socket.user = u; next();
});
io.on('connection', socket => {
  socket.join('u:' + socket.user.id);
  socket.on('dm', data => {
    const to = byName(data && data.to);
    const text = String((data && data.text) || '').trim().slice(0, 1000);
    if (!to || to.id === socket.user.id || !text) return;
    const now = Date.now();
    if (socket.last && now - socket.last < 250) return;
    socket.last = now;
    const m = { id: crypto.randomUUID(), from: socket.user.id, to: to.id, text, time: now };
    dms.push(m); if (dms.length > 20000) dms = dms.slice(-20000); save(DMS_FILE, dms);
    io.to('u:' + to.id).to('u:' + socket.user.id).emit('dm', { id: m.id, from: socket.user.username, to: to.username, text, time: now });
  });
});

server.listen(PORT, () => {
  console.log(`Nerizps Chat running at ${BASE_URL}`);
  console.log(GOOGLE_CLIENT_ID ? 'Google sign-in: ON' : 'Google sign-in: OFF (quick join: email + name, unverified, for testing)');
});
