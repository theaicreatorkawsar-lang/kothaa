// Kothaa - anonymous stranger chat server (Express + Socket.io)
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
try { fs.readFileSync('.env', 'utf8').split('\n').forEach(l => { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2]; }); } catch {}
const express = require('express'), { Server } = require('socket.io');
const PORT = process.env.PORT || 3000, ADMIN_PATH = process.env.ADMIN_PATH || '/admin';
const PASS = process.env.ADMIN_PASSWORD, SECRET = process.env.SECRET || crypto.randomBytes(32).toString('hex');
if (!PASS) { console.error('ADMIN_PASSWORD is required (see .env.example)'); process.exit(1); }

const app = express(); app.set('trust proxy', 1);
require('./dujon')(app); // দুজন — প্রাইভেট চ্যাট /dujon পথে
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 4e3 });

// ---------- persistence (reports, bans, stats) ----------
const DBF = path.join(__dirname, 'data.json');
let db = { reports: [], bans: {}, buckets: {}, nid: 1000, warns: 0 };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DBF, 'utf8'))); } catch {}
const B5 = 300000;
function save() {
  const old = Date.now() - 31 * 864e5;
  for (const k in db.buckets) if (k * B5 < old) delete db.buckets[k];
  db.reports = db.reports.filter(r => r.ts > old);
  fs.writeFile(DBF, JSON.stringify(db), () => {});
}
setInterval(save, 30000);
['SIGINT', 'SIGTERM'].forEach(s => process.on(s, () => { try { fs.writeFileSync(DBF, JSON.stringify(db)); } catch {} process.exit(0); }));
function bump(gender) { const k = Math.floor(Date.now() / B5); const b = db.buckets[k] || (db.buckets[k] = [0, 0, 0]); b[0]++; if (gender === 'girl') b[1]++; else if (gender === 'boy') b[2]++; }

// ---------- matching ----------
const users = new Map(), queues = {}, blocks = new Map();
const G = ['boy', 'girl'], REASONS = ['Spam / ads', 'Bot / AI', 'Harassment', 'Underage'];
const isBanned = (cid, ip) => !!db.bans[cid] || (process.env.BAN_BY_IP === '1' && !!db.bans['ip:' + ip]);
const blocked = (a, b) => (blocks.get(a) && blocks.get(a).has(b)) || (blocks.get(b) && blocks.get(b).has(a));
function leaveQueue(u) { for (const k in queues) queues[k] = queues[k].filter(x => x !== u); }
function unpair(u, notify) { const p = u.partner; if (!p) return; p.partner = null; u.partner = null; if (notify) p.s.emit('partner_left'); }
function enqueue(u) {
  const q = queues[u.want + '>' + u.me] || [];
  const i = q.findIndex(c => c.s.connected && !c.partner && c.cid !== u.cid && !blocked(c.cid, u.cid));
  if (i >= 0) {
    const [c] = q.splice(i, 1); queues[u.want + '>' + u.me] = q;
    u.partner = c; c.partner = u; u.hist = c.hist = [];
    u.s.emit('matched'); c.s.emit('matched'); return;
  }
  (queues[u.me + '>' + u.want] = queues[u.me + '>' + u.want] || []).push(u);
}
function ban(cid, ip, note) {
  db.bans[cid] = { ts: Date.now(), note };
  if (process.env.BAN_BY_IP === '1' && ip) db.bans['ip:' + ip] = { ts: Date.now(), note };
  for (const u of users.values()) if (u.cid === cid) { unpair(u, true); leaveQueue(u); u.s.emit('banned'); u.s.disconnect(true); }
}

io.on('connection', s => {
  const cid = String((s.handshake.auth || {}).cid || '');
  const ip = s.handshake.headers['cf-connecting-ip'] || s.handshake.address;
  if (!/^[\w-]{8,64}$/.test(cid)) return s.disconnect(true);
  if (isBanned(cid, ip)) { s.emit('banned'); return s.disconnect(true); }
  const u = { s, cid, ip, me: null, want: null, partner: null, hist: [], last: 0, rep: [] };
  users.set(s.id, u); io.emit('online', users.size);

  s.on('find', d => {
    if (!d || !G.includes(d.me) || !G.includes(d.want)) return;
    unpair(u, true); leaveQueue(u); u.me = d.me; u.want = d.want; enqueue(u);
  });
  s.on('msg', t => {
    if (typeof t !== 'string' || !u.partner) return;
    const now = Date.now(); if (now - u.last < 350) return; u.last = now;
    t = t.trim().slice(0, 500); if (!t) return;
    u.partner.s.emit('msg', t); u.hist.push({ from: u.me, t, ts: now }); if (u.hist.length > 30) u.hist.shift(); bump(u.me);
  });
  s.on('typing', () => { if (u.partner) u.partner.s.emit('typing'); });
  s.on('next', () => { unpair(u, true); leaveQueue(u); });
  s.on('leave', () => { unpair(u, true); leaveQueue(u); });
  s.on('block', () => {
    const p = u.partner; if (!p) return;
    (blocks.get(u.cid) || blocks.set(u.cid, new Set()).get(u.cid)).add(p.cid); unpair(u, true);
  });
  s.on('report', i => {
    const p = u.partner, reason = REASONS[i]; if (!p || !reason) return;
    const now = Date.now(); u.rep = u.rep.filter(x => now - x < 36e5); if (u.rep.length >= 5) return; u.rep.push(now);
    db.reports.unshift({ id: 'R-' + db.nid++, reason, ts: now, reporter: u.cid, reported: p.cid, reportedIp: p.ip, gender: p.me, chat: u.hist.slice(-15), status: 'open' });
    (blocks.get(u.cid) || blocks.set(u.cid, new Set()).get(u.cid)).add(p.cid); unpair(u, true);
    const n = new Set(db.reports.filter(r => r.reported === p.cid && r.status === 'open').map(r => r.reporter));
    if (n.size >= 3) ban(p.cid, p.ip, 'auto: 3 reporters');
  });
  s.on('disconnect', () => { unpair(u, true); leaveQueue(u); users.delete(s.id); io.emit('online', users.size); });
});

// ---------- admin API ----------
const hash = x => crypto.createHash('sha256').update(String(x)).digest();
const sign = e => crypto.createHmac('sha256', SECRET).update(String(e)).digest('hex');
const tries = new Map();
app.use(express.json({ limit: '2kb' }));
app.use((q, r, n) => { r.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' }); n(); });
app.post('/api/admin/login', (q, r) => {
  const t = tries.get(q.ip) || { n: 0, at: Date.now() }; if (Date.now() - t.at > 6e5) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 10) return r.status(429).json({ error: 'Too many attempts' });
  tries.set(q.ip, t);
  if (!crypto.timingSafeEqual(hash((q.body || {}).password || ''), hash(PASS))) { t.n++; return r.status(401).json({ error: 'Wrong password' }); }
  const exp = Date.now() + 12 * 36e5; r.json({ token: exp + '.' + sign(exp) });
});
const auth = (q, r, n) => {
  const [e, sg] = (q.get('Authorization') || '').replace('Bearer ', '').split('.');
  if (!e || !sg || +e < Date.now() || sg.length !== 64 || !crypto.timingSafeEqual(Buffer.from(sg), Buffer.from(sign(e)))) return r.status(401).json({ error: 'Unauthorized' });
  n();
};
const RG = { '1h': { n: 12, span: 3e5, hrs: 1 }, '24h': { n: 12, span: 72e5, hrs: 24 }, '7d': { n: 7, span: 864e5, hrs: 168 }, '30d': { n: 10, span: 2592e5, hrs: 720 } };
app.get('/api/admin/stats', auth, (q, r) => {
  const R = RG[q.query.range] || RG['24h'], g = q.query.gender, now = Date.now(), series = [];
  const idx = g === 'girl' ? 1 : g === 'boy' ? 2 : 0;
  for (let i = R.n - 1; i >= 0; i--) series.push({ ts: now - i * R.span, v: 0 });
  const start = now - R.n * R.span;
  for (const k in db.buckets) { const t = k * B5; if (t < start || t > now) continue; const j = Math.min(R.n - 1, Math.floor((t - start) / R.span)); series[j].v += db.buckets[k][idx]; }
  let girls = 0, boys = 0; for (const u of users.values()) { if (u.me === 'girl') girls++; else if (u.me === 'boy') boys++; }
  const qs = k => (queues[k] || []).length, qg = qs('girl>boy') + qs('girl>girl'), qb = qs('boy>girl') + qs('boy>boy');
  let paired = 0; for (const u of users.values()) if (u.partner) paired++;
  const sc = idx ? (g === 'girl' ? girls : boys) : users.size;
  r.json({ online: sc, girls, boys, total: users.size, chats: paired / 2, queue: g === 'girl' ? qg : g === 'boy' ? qb : qg + qb, queueGirl: qg, queueBoy: qb,
    series, messages: series.reduce((a, b) => a + b.v, 0), hrs: R.hrs, bans: Object.keys(db.bans).filter(k => !k.startsWith('ip:')).length, warns: db.warns });
});
app.get('/api/admin/reports', auth, (q, r) => {
  const { reason, q: s, sort, range } = q.query, lim = Date.now() - (RG[range] || RG['24h']).hrs * 36e5;
  let l = db.reports.filter(x => x.status === 'open' && x.ts >= lim && (!reason || reason === 'all' || x.reason === reason) && (!s || x.id.toLowerCase().includes(String(s).toLowerCase())));
  l.sort((a, b) => sort === 'old' ? a.ts - b.ts : b.ts - a.ts);
  r.json({ total: db.reports.filter(x => x.status === 'open').length, list: l.slice(0, 200).map(x => ({ id: x.id, reason: x.reason, ts: x.ts, gender: x.gender, chat: x.chat })) });
});
app.post('/api/admin/reports/:id/action', auth, (q, r) => {
  const x = db.reports.find(v => v.id === q.params.id), a = (q.body || {}).action;
  if (!x || !['dismiss', 'warn', 'ban'].includes(a)) return r.status(400).json({ error: 'Bad request' });
  x.status = a;
  if (a === 'warn') { db.warns++; for (const u of users.values()) if (u.cid === x.reported) u.s.emit('warn'); }
  if (a === 'ban') ban(x.reported, x.reportedIp, x.id);
  save(); r.json({ ok: true });
});
app.get('/api/admin/bans', auth, (q, r) => r.json(Object.entries(db.bans).filter(([k]) => !k.startsWith('ip:')).map(([k, v]) => ({ key: k, ts: v.ts, note: v.note }))));
app.post('/api/admin/unban', auth, (q, r) => { const k = (q.body || {}).key; delete db.bans[k]; save(); r.json({ ok: true }); });

app.get(ADMIN_PATH, (q, r) => { r.set('X-Robots-Tag', 'noindex'); r.sendFile(path.join(__dirname, 'private/admin.html')); });
app.get('/health', (q, r) => r.send('ok'));
app.use(express.static(path.join(__dirname, 'public')));
server.listen(PORT, () => console.log('Kothaa running on :' + PORT + ' | admin at ' + ADMIN_PATH));
