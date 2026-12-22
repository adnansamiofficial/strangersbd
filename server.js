const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e5 });
const PORT = process.env.PORT || 3000;
let ADMIN = process.env.ADMIN_PASSWORD;
if (!ADMIN) { ADMIN = crypto.randomBytes(6).toString('hex'); console.log('ADMIN_PASSWORD not set. Temporary admin password:', ADMIN); }

// ---------- storage (simple JSON file) ----------
const DB_FILE = path.join(__dirname, 'data.json');
let db = { users: {}, appeals: [], dms: {} };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); } catch (e) {}
let saveTimer;
let pool = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 3 });
  pool.on('error', e => console.error('db pool error', e.message));
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const json = JSON.stringify(db);
    if (pool) pool.query("insert into kv (k, v) values ('db', $1) on conflict (k) do update set v = excluded.v", [json]).catch(e => console.error('db save failed', e.message));
    else fs.writeFile(DB_FILE, json, () => {});
  }, 500);
}
const pid = () => crypto.randomBytes(4).toString('hex');
const byPid = p => Object.values(db.users).find(u => u.pid === p);

// ---------- moderation ----------
const norm = s => s.toLowerCase().replace(/(.)\1+/g, '$1');
const EXACT = ['sex', 'bal', 'gud', 'magi', 'chod', 'xxx', 'nude', 'nudes', 'porn', 'fuck', 'cock', 'dick', 'slut', 'pussy', 'bitch', 'horny', 'বাল', 'গুদ', 'সেক্স', 'পর্ন', 'নুড'].map(norm);
const PART = ['khanki', 'chudi', 'chuda', 'bokachoda', 'magir', 'sexy', 'pornhub', 'boobs', 'whore', 'fucker', 'blowjob', 'sendnudes', 'চুদ', 'মাগি', 'মাগী', 'খানকি', 'খানকী', 'বোকাচোদা', 'হারামজাদ'].map(norm);
const PHRASE = ['kill you', 'mere felbo', 'mere felmu', 'মেরে ফেলব', 'মেরে ফেলমু', 'খুন করব', 'send nude', 'sex chat'];
function isBad(text) {
  const low = text.toLowerCase();
  if (PHRASE.some(p => low.includes(p))) return true;
  const tokens = low.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).map(norm);
  return tokens.some(t => EXACT.includes(t) || PART.some(p => t.includes(p)));
}
const SCAM = /otp|\bpin\b|bkash|nagad|rocket|পিন|ওটিপি|বিকাশ|নগদ|রকেট|\b01\d{9}\b|card number|কার্ড/i;

// ---------- users & bans ----------
const now = () => Date.now();
const banned = u => u.perm || u.banUntil > now();
function findBan(u, fp) {
  if (banned(u)) return u;
  for (const o of Object.values(db.users)) if (o !== u && fp && o.fps.includes(fp) && banned(o)) return o;
  return null;
}
function getUser(deviceId, fp) {
  let u = db.users[deviceId];
  if (u && u.name.startsWith('অচেনা-')) u.name = 'Stranger-' + u.name.split('-')[1];
  if (!u) {
    u = db.users[deviceId] = { pid: pid(), name: 'Stranger-' + Math.floor(1000 + Math.random() * 9000), fps: [], warnings: 0, bans: 0, banUntil: 0, perm: false, reports: 0, friends: [], created: now() };
  }
  if (fp && !u.fps.includes(fp)) u.fps.push(fp);
  save();
  return u;
}

// ---------- sockets ----------
const online = new Map(); // pid -> Set(sockets)
let queue = [];

function emitBan(sock, rec) {
  sock.emit('banned', { perm: rec.perm, until: rec.banUntil, appealed: db.appeals.some(a => a.pid === rec.pid && a.status === 'open') });
}
function leave(sock) {
  queue = queue.filter(q => q.sock !== sock);
  const p = sock.data.partner;
  if (p) { p.data.partner = null; p.data.game = null; p.emit('partner_left'); }
  sock.data.partner = null; sock.data.game = null;
}
function guard(sock) {
  const u = sock.data.user;
  if (!u) return false;
  const rec = findBan(u, sock.data.fp);
  if (rec) { leave(sock); emitBan(sock, rec); return false; }
  return true;
}
function violate(sock) {
  const u = sock.data.user;
  if (u.bans >= 1) u.perm = true;
  else { u.warnings++; if (u.warnings >= 5) { u.banUntil = now() + 3600e3; u.bans++; u.warnings = 0; } }
  save();
  if (banned(u)) { leave(sock); emitBan(sock, u); }
  else sock.emit('warning', { n: u.warnings, max: 5 });
}
function pair(a, b, common) {
  leave(a); leave(b);
  a.data.partner = b; b.data.partner = a;
  a.data.added = b.data.added = false; a.data.reported = b.data.reported = false;
  a.emit('matched', { common }); b.emit('matched', { common });
}
const compat = (a, b) => (a.pref !== 'bd' || b.region === 'BD') && (b.pref !== 'bd' || a.region === 'BD');
function find(sock, interests, pref) {
  leave(sock);
  const me = { sock, interests, pref, region: sock.data.region, since: now() };
  const minN = interests.length ? 1 : 0;
  let best = null, bestN = -1;
  for (const q of queue) {
    if (q.sock.data.user === sock.data.user || q.sock === sock.data.last || !compat(me, q)) continue;
    const n = q.interests.filter(i => interests.includes(i)).length;
    if (n >= minN && n > bestN) { best = q; bestN = n; }
  }
  if (best) {
    queue = queue.filter(q => q !== best);
    pair(sock, best.sock, best.interests.filter(i => interests.includes(i)));
  } else { queue.push(me); sock.emit('searching'); }
}
setInterval(() => { // after 6s waiting, match with anyone compatible
  const old = queue.filter(q => now() - q.since > 6000);
  for (const a of old) {
    if (!queue.includes(a)) continue;
    const b = old.find(x => x !== a && queue.includes(x) && x.sock.data.user !== a.sock.data.user && compat(a, x));
    if (!b) continue;
    queue = queue.filter(q => q !== a && q !== b);
    pair(a.sock, b.sock, []);
  }
}, 2000);
setInterval(() => io.emit('online', io.engine.clientsCount), 5000);

// optional Cloudflare Turnstile bot check
const TS_SITE = process.env.TURNSTILE_SITE_KEY, TS_SECRET = process.env.TURNSTILE_SECRET;
async function verified(sock, token) {
  if (!TS_SECRET) return true;
  if ((sock.data.verifiedUntil || 0) > now()) return true;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: new URLSearchParams({ secret: TS_SECRET, response: String(token || '') }) });
    const j = await r.json();
    if (j.success) { sock.data.verifiedUntil = now() + 30 * 60e3; return true; }
  } catch (e) {}
  return false;
}

const WYR = [['Sleep all day', 'Stay awake all day'], ['Biryani forever', 'Pizza forever'], ['Travel to the past', 'Travel to the future'], ['A week without your phone', 'A week without internet'], ['Always tell the truth', 'Always joke around'], ['Be able to fly', 'Be invisible'], ['Tea', 'Coffee'], ['Rain', 'Cold winter'], ['Movie theater alone', 'Home with friends'], ['Play cricket', 'Play football']];
const TRUTH = ['What is the funniest thing that ever happened to you?', 'Which subject did you like most in school?', 'What is your favorite song?', 'When did you last laugh until you cried?', 'What is your weirdest habit?', 'Which food could you never give up?'];
const DARE = ['Write a line from your favorite movie', 'Introduce yourself in one funny line', 'Name five fruits in 10 seconds', 'Tell a joke', 'Describe the last photo you took (no need to send it)'];
const pick = a => a[Math.floor(Math.random() * a.length)];
function newCard(sock) {
  const g = sock.data.game; if (!g) return;
  g.picks = {};
  if (g.type === 'wyr') g.card = { options: pick(WYR) };
  else { const t = Math.random() < 0.5 ? 'Truth' : 'Dare'; g.card = { kind: t, text: pick(t === 'Truth' ? TRUTH : DARE) }; }
  const p = sock.data.partner;
  [sock, p].forEach(s => s.emit('game_card', { type: g.type, card: g.card }));
}

function dmKey(a, b) { return [a, b].sort().join(':'); }

io.on('connection', sock => {
  sock.data = { user: null, partner: null, last: 0 };
  sock.emit('online', io.engine.clientsCount);
  const ok = () => !!sock.data.user && guard(sock);
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

  sock.on('hello', d => {
    const dev = str(d && d.deviceId, 80), fp = str(d && d.fp, 80);
    if (!dev) return;
    const u = getUser(dev, fp);
    sock.data.user = u; sock.data.fp = fp;
    sock.data.region = str(d && d.tz, 40) === 'Asia/Dhaka' ? 'BD' : 'WORLD';
    sock.emit('online', io.engine.clientsCount);
    if (!online.has(u.pid)) online.set(u.pid, new Set());
    online.get(u.pid).add(sock);
    const rec = findBan(u, fp);
    if (rec) return emitBan(sock, rec);
    sock.emit('ready', { name: u.name, friends: friendList(u) });
  });

  function friendList(u) {
    return u.friends.map(p => byPid(p)).filter(Boolean).map(f => ({ pid: f.pid, name: f.name, online: online.has(f.pid) && online.get(f.pid).size > 0 }));
  }

  sock.on('find', async d => {
    if (!ok()) return;
    if (!(await verified(sock, d && d.token))) return sock.emit('verify_failed');
    if (!ok()) return;
    const interests = Array.isArray(d && d.interests) ? d.interests.slice(0, 8).map(x => str(x, 20)) : [];
    sock.data.last = sock.data.partner || sock.data.last;
    find(sock, interests, d && d.pref === 'bd' ? 'bd' : 'all');
  });
  sock.on('stop', () => leave(sock));

  sock.on('msg', text => {
    if (!ok()) return;
    const t0 = now(); if (t0 - (sock.data.lastMsg || 0) < 350) return; sock.data.lastMsg = t0;
    const w = sock.data.win = (sock.data.win || []).filter(x => t0 - x < 60000); if (w.length >= 40) return; w.push(t0);
    const p = sock.data.partner; text = str(text, 500).trim();
    if (!p || !text) return;
    if (isBad(text)) return violate(sock);
    p.emit('msg', text);
    if (SCAM.test(text)) { const n = 'Warning: never share OTP, PIN, card or bKash/Nagad details with anyone.'; sock.emit('notice', n); p.emit('notice', n); }
  });
  sock.on('typing', v => { const p = sock.data.partner; if (p) p.emit('typing', !!v); });

  sock.on('add', () => {
    if (!ok()) return;
    const p = sock.data.partner; if (!p) return;
    sock.data.added = true;
    if (p.data.added) {
      const a = sock.data.user, b = p.data.user;
      if (!a.friends.includes(b.pid)) a.friends.push(b.pid);
      if (!b.friends.includes(a.pid)) b.friends.push(a.pid);
      save();
      sock.emit('friend_added', { name: b.name, friends: friendList(a) });
      p.emit('friend_added', { name: a.name, friends: friendList(b) });
    } else { p.emit('add_request'); sock.emit('add_pending'); }
  });
  sock.on('add_decline', () => { const p = sock.data.partner; if (!p) return; p.data.added = false; sock.data.added = false; p.emit('add_declined'); });

  sock.on('report', () => {
    if (!ok()) return;
    const p = sock.data.partner; if (!p || sock.data.reported) return;
    sock.data.reported = true;
    const pu = p.data.user; pu.reports++; save();
    if (pu.reports % 3 === 0) violate(p);
    sock.emit('notice', 'Report sent. Thank you.');
  });

  // games
  sock.on('game_start', t => { if (!ok()) return; const p = sock.data.partner; if (!p || !['wyr', 'tod'].includes(t)) return; p.emit('game_invite', t); });
  sock.on('game_accept', t => {
    const p = sock.data.partner; if (!p || !['wyr', 'tod'].includes(t)) return;
    const g = { type: t, picks: {} }; sock.data.game = g; p.data.game = g; newCard(sock);
  });
  sock.on('game_next', () => newCard(sock));
  sock.on('game_pick', i => {
    const g = sock.data.game, p = sock.data.partner; if (!g || !p || g.type !== 'wyr' || ![0, 1].includes(i)) return;
    g.picks[sock.id] = i;
    if (g.picks[p.id] !== undefined) {
      sock.emit('game_reveal', { me: g.picks[sock.id], them: g.picks[p.id] });
      p.emit('game_reveal', { me: g.picks[p.id], them: g.picks[sock.id] });
    }
  });

  // friends direct chat
  sock.on('dm', d => {
    if (!ok()) return;
    const u = sock.data.user, to = byPid(str(d && d.to, 20)), text = str(d && d.text, 500).trim();
    if (!to || !text || !u.friends.includes(to.pid) || !to.friends.includes(u.pid)) return;
    if (isBad(text)) return violate(sock);
    const k = dmKey(u.pid, to.pid);
    (db.dms[k] = db.dms[k] || []).push({ from: u.pid, text, t: now() });
    if (db.dms[k].length > 50) db.dms[k].shift();
    save();
    (online.get(to.pid) || []).forEach(s => s.emit('dm', { from: u.pid, text }));
  });
  sock.on('dm_history', p => {
    if (!ok()) return;
    const u = sock.data.user, to = byPid(str(p, 20));
    if (!to || !u.friends.includes(to.pid)) return;
    sock.emit('dm_history', { pid: to.pid, list: (db.dms[dmKey(u.pid, to.pid)] || []).map(m => ({ mine: m.from === u.pid, text: m.text })) });
  });

  sock.on('appeal', text => {
    const u = sock.data.user; if (!u) return;
    const rec = findBan(u, sock.data.fp); if (!rec) return;
    text = str(text, 600).trim(); if (!text) return;
    if (db.appeals.some(a => a.pid === rec.pid && a.status === 'open')) return emitBan(sock, rec);
    db.appeals.push({ id: pid(), pid: rec.pid, name: rec.name, text, time: now(), status: 'open' });
    save(); emitBan(sock, rec);
  });

  sock.on('disconnect', () => {
    leave(sock);
    const u = sock.data.user;
    if (u && online.has(u.pid)) { online.get(u.pid).delete(sock); }
  });
});

setInterval(() => io.emit('online', io.engine.clientsCount), 5000);

// ---------- admin ----------
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/config', (req, res) => res.json({ turnstile: TS_SITE && TS_SECRET ? TS_SITE : null }));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
const auth = (req, res, next) => (req.get('x-admin') === ADMIN ? next() : res.status(401).json({ error: 'wrong password' }));
app.get('/api/admin/data', auth, (req, res) => {
  const bannedUsers = Object.values(db.users).filter(banned).map(u => ({ pid: u.pid, name: u.name, perm: u.perm, until: u.banUntil, reports: u.reports }));
  res.json({ appeals: db.appeals.filter(a => a.status === 'open'), bannedUsers, totalUsers: Object.keys(db.users).length, onlineNow: online.size });
});
app.post('/api/admin/action', auth, (req, res) => {
  const { pid: p, action, appealId } = req.body || {};
  const u = byPid(p); if (!u) return res.status(404).json({ error: 'not found' });
  if (action === 'unban') { u.perm = false; u.banUntil = 0; u.warnings = 0; u.bans = 0; }
  else if (action === 'perm') { u.perm = true; }
  const a = db.appeals.find(x => x.id === appealId); if (a) a.status = action === 'unban' ? 'approved' : 'rejected';
  save(); res.json({ ok: true });
});

app.get('/healthz', (req, res) => res.send('ok'));

(async () => {
  if (pool) {
    try {
      await pool.query('create table if not exists kv (k text primary key, v jsonb not null)');
      const r = await pool.query("select v from kv where k = 'db'");
      if (r.rows[0]) db = Object.assign({ users: {}, appeals: [], dms: {} }, r.rows[0].v);
      console.log('Loaded data from Postgres. Users:', Object.keys(db.users).length);
    } catch (e) { console.error('Could not load from Postgres:', e.message); process.exit(1); }
  }
  server.listen(PORT, () => console.log('strangersbd running on http://localhost:' + PORT));
})();
