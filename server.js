// DaDadriver - zero-dependency Node.js server
// Storage: Turso (libSQL, free tier) via HTTP API when TURSO_* env vars are set,
// otherwise local SQLite file via node:sqlite (Node >= 22).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const TURSO_URL = (process.env.TURSO_DATABASE_URL || '').replace(/^libsql:\/\//, 'https://');
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN || '';

// ---------- storage layer ----------
let localDb = null;
if (!TURSO_URL) {
  const { DatabaseSync } = require('node:sqlite');
  localDb = new DatabaseSync(process.env.DB_PATH || path.join(__dirname, 'data.db'));
}

async function sql(query, args = []) {
  if (TURSO_URL) {
    const res = await fetch(`${TURSO_URL}/v2/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TURSO_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [
          { type: 'execute', stmt: { sql: query, args: args.map(a => a === null ? { type: 'null' } : typeof a === 'number' ? { type: 'integer', value: String(a) } : { type: 'text', value: String(a) }) } },
          { type: 'close' },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Turso HTTP ${res.status}`);
    const data = await res.json();
    const r = data.results[0];
    if (r.type === 'error') throw new Error(r.error.message);
    const cols = r.response.result.cols.map(c => c.name);
    return r.response.result.rows.map(row => Object.fromEntries(row.map((cell, i) => [cols[i], cell.value])));
  }
  const stmt = localDb.prepare(query);
  if (/^\s*(select|pragma)/i.test(query)) return stmt.all(...args);
  stmt.run(...args);
  return [];
}

async function initDb() {
  await sql(`CREATE TABLE IF NOT EXISTS drivers (id TEXT PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  await sql(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const rows = await sql(`SELECT COUNT(*) AS n FROM drivers`);
  if (Number(rows[0].n) === 0) {
    for (const d of SAMPLE_DRIVERS) {
      await sql(`INSERT INTO drivers (id,status,data,created_at) VALUES (?,?,?,?)`, [d.id, 'approved', JSON.stringify(d), Date.now()]);
    }
    console.log('Seeded sample drivers');
  }
  // backfill map coordinates for sample drivers seeded before map feature
  for (const d of SAMPLE_DRIVERS) {
    const rows = await sql(`SELECT data FROM drivers WHERE id=?`, [d.id]);
    if (!rows.length) continue;
    try {
      const cur = JSON.parse(rows[0].data);
      if (typeof cur.lat !== 'number' || typeof cur.lng !== 'number') {
        cur.lat = d.lat; cur.lng = d.lng;
        await sql(`UPDATE drivers SET data=? WHERE id=?`, [JSON.stringify(cur), d.id]);
      }
    } catch {}
  }
}

const SAMPLE_DRIVERS = [
  { id: 'sample1', sample: true, name: 'Ahmed (示例)', nationality: 'Pakistan', age: 34, drivingYears: 10, country: 'SA', city: 'Riyadh', vehicleType: 'sedan', vehicleModel: 'Toyota Camry 2022', settlements: [{ type: 'daily', amount: 300 }, { type: 'monthly', amount: 6000 }], availableFrom: '2026-12-29', availableTo: '', whatsapp: '966500000000', lat: 24.7136, lng: 46.6753, photo: '', vehiclePhoto: '' },
  { id: 'sample2', sample: true, name: 'Mohammed (示例)', nationality: 'India', age: 29, drivingYears: 6, country: 'SA', city: 'Jeddah', vehicleType: 'suv', vehicleModel: 'Toyota Fortuner 2021', settlements: [{ type: 'weekly', amount: 1800 }], availableFrom: '2026-12-29', availableTo: '2027-02-28', whatsapp: '966500000000', lat: 21.4858, lng: 39.1925, photo: '', vehiclePhoto: '' },
  { id: 'sample3', sample: true, name: 'Khalid (示例)', nationality: 'Saudi Arabia', age: 41, drivingYears: 18, country: 'SA', city: 'Makkah', vehicleType: 'van', vehicleModel: 'Toyota Hiace 2020', settlements: [{ type: 'daily', amount: 400 }], availableFrom: '2026-12-30', availableTo: '', whatsapp: '966500000000', lat: 21.3891, lng: 39.8579, photo: '', vehiclePhoto: '' },
  { id: 'sample4', sample: true, name: 'Imran (示例)', nationality: 'Pakistan', age: 31, drivingYears: 8, country: 'AE', city: 'Dubai', vehicleType: 'sedan', vehicleModel: 'Nissan Sunny 2023', settlements: [{ type: 'daily', amount: 250 }, { type: 'weekly', amount: 1500 }, { type: 'monthly', amount: 5000 }], availableFrom: '2026-12-29', availableTo: '', whatsapp: '971500000000', lat: 25.2048, lng: 55.2708, photo: '', vehiclePhoto: '' },
  { id: 'sample5', sample: true, name: 'Rajesh (示例)', nationality: 'India', age: 38, drivingYears: 12, country: 'AE', city: 'Sharjah', vehicleType: 'pickup', vehicleModel: 'Toyota Hilux 2022', settlements: [{ type: 'monthly', amount: 5500 }], availableFrom: '2027-01-05', availableTo: '2027-04-05', whatsapp: '971500000000', lat: 25.3463, lng: 55.4209, photo: '', vehiclePhoto: '' },
  { id: 'sample6', sample: true, name: 'Yusuf (示例)', nationality: 'Egypt', age: 27, drivingYears: 5, country: 'SA', city: 'Riyadh', vehicleType: 'sedan', vehicleModel: 'Hyundai Accent 2021', settlements: [{ type: 'daily', amount: 200 }], availableFrom: '2026-12-29', availableTo: '', whatsapp: '966500000000', lat: 24.7743, lng: 46.7386, photo: '', vehiclePhoto: '' },
];

// ---------- helpers ----------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 4 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const given = req.headers['x-admin-password'] || '';
  const a = Buffer.from(given), b = Buffer.from(ADMIN_PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function getSetting(key, fallback) {
  const rows = await sql(`SELECT value FROM settings WHERE key=?`, [key]);
  return rows.length ? rows[0].value : fallback;
}
const clean = (v, max = 120) => String(v ?? '').trim().slice(0, max);
const cleanPhoto = v => (typeof v === 'string' && v.startsWith('data:image/') && v.length < 900000) ? v : '';

function validateDriver(b) {
  const d = {
    id: crypto.randomUUID(),
    name: clean(b.name, 60), nationality: clean(b.nationality, 60),
    age: Math.min(80, Math.max(16, parseInt(b.age) || 0)),
    drivingYears: Math.min(60, Math.max(0, parseInt(b.drivingYears) || 0)),
    country: clean(b.country, 4), city: clean(b.city, 60),
    vehicleType: clean(b.vehicleType, 20), vehicleModel: clean(b.vehicleModel, 80),
    settlements: Array.isArray(b.settlements) ? b.settlements.filter(s => ['daily', 'weekly', 'monthly'].includes(s.type) && Number(s.amount) > 0).map(s => ({ type: s.type, amount: Math.round(Number(s.amount)) })) : [],
    availableFrom: clean(b.availableFrom, 10), availableTo: clean(b.availableTo, 10),
    whatsapp: clean(b.whatsapp, 20).replace(/[^\d]/g, ''),
    photo: cleanPhoto(b.photo), vehiclePhoto: cleanPhoto(b.vehiclePhoto),
    // optional map location the driver chose to share; rounded to ~11m for privacy
    ...((Number.isFinite(Number(b.lat)) && Number.isFinite(Number(b.lng)) &&
        Math.abs(Number(b.lat)) <= 90 && Math.abs(Number(b.lng)) <= 180 &&
        !(Number(b.lat) === 0 && Number(b.lng) === 0))
      ? { lat: Math.round(Number(b.lat) * 10000) / 10000, lng: Math.round(Number(b.lng) * 10000) / 10000 }
      : {}),
  };
  if (!d.name || !d.country || !d.city || d.whatsapp.length < 8) return null;
  return d;
}

// ---------- server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/drivers' && req.method === 'GET') {
      const rows = await sql(`SELECT data FROM drivers WHERE status='approved' ORDER BY created_at DESC`);
      return sendJson(res, 200, { drivers: rows.map(r => JSON.parse(r.data)) });
    }
    if (p === '/api/drivers' && req.method === 'POST') {
      const d = validateDriver(await readBody(req));
      if (!d) return sendJson(res, 400, { error: 'missing required fields' });
      const auto = (await getSetting('autoApprove', '0')) === '1';
      await sql(`INSERT INTO drivers (id,status,data,created_at) VALUES (?,?,?,?)`, [d.id, auto ? 'approved' : 'pending', JSON.stringify(d), Date.now()]);
      return sendJson(res, 201, { ok: true, status: auto ? 'approved' : 'pending' });
    }
    if (p.startsWith('/api/admin/')) {
      if (!ADMIN_PASSWORD) return sendJson(res, 503, { error: 'ADMIN_PASSWORD not set on server' });
      if (!isAdmin(req)) return sendJson(res, 401, { error: 'wrong password' });
      if (p === '/api/admin/drivers' && req.method === 'GET') {
        const rows = await sql(`SELECT id,status,data,created_at FROM drivers ORDER BY created_at DESC`);
        return sendJson(res, 200, { drivers: rows.map(r => ({ ...JSON.parse(r.data), status: r.status })), autoApprove: (await getSetting('autoApprove', '0')) === '1' });
      }
      if (p === '/api/admin/export.csv' && req.method === 'GET') {
        const rows = await sql(`SELECT id,status,data,created_at FROM drivers ORDER BY created_at DESC`);
        const countryNames = { SA: '沙特', AE: '阿联酋', QA: '卡塔尔', KW: '科威特', BH: '巴林', OM: '阿曼', EG: '埃及', JO: '约旦' };
        const vehicleNames = { sedan: '轿车', suv: 'SUV', van: '面包车', pickup: '皮卡', truck: '货车', bus: '巴士' };
        const settleNames = { daily: '日结', weekly: '周结', monthly: '月结' };
        const csvCell = v => {
          let s = String(v ?? '');
          if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
          return '"' + s.replace(/"/g, '""') + '"';
        };
        const header = ['名字', '国籍', '年龄', '驾龄(年)', '国家', '城市', '车型', '车辆型号', '期望结算', '日结金额', '周结金额', '月结金额', '可工作开始日期', '可工作结束日期', 'WhatsApp', '纬度', '经度', '状态', '发布时间'];
        const lines = [header.map(csvCell).join(',')];
        for (const r of rows) {
          let d = {};
          try { d = JSON.parse(r.data); } catch {}
          const settlements = Array.isArray(d.settlements) ? d.settlements : [];
          const amt = type => { const s = settlements.find(x => x.type === type); return s ? s.amount : ''; };
          const settleText = settlements.map(s => `${settleNames[s.type] || s.type} ${s.amount}`).join('；');
          const created = Number(r.created_at);
          const createdText = created > 0 ? new Date(created).toISOString().replace('T', ' ').slice(0, 19) : '';
          lines.push([
            d.name || '', d.nationality || '', d.age ?? '', d.drivingYears ?? '',
            countryNames[d.country] ? `${countryNames[d.country]} (${d.country})` : (d.country || ''),
            d.city || '', vehicleNames[d.vehicleType] || d.vehicleType || '', d.vehicleModel || '',
            settleText, amt('daily'), amt('weekly'), amt('monthly'),
            d.availableFrom || '', d.availableTo || '长期', d.whatsapp || '', d.lat ?? '', d.lng ?? '',
            r.status === 'pending' ? '待审核' : '已上架', createdText,
          ].map(csvCell).join(','));
        }
        const date = new Date().toISOString().slice(0, 10);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="dadadriver-drivers-${date}.csv"`,
          'Cache-Control': 'no-store',
        });
        return res.end('\uFEFF' + lines.join('\r\n') + '\r\n');
      }
      if (p === '/api/admin/settings' && req.method === 'POST') {
        const b = await readBody(req);
        await sql(`INSERT INTO settings (key,value) VALUES ('autoApprove',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [b.autoApprove ? '1' : '0']);
        return sendJson(res, 200, { ok: true, autoApprove: !!b.autoApprove });
      }
      const m = p.match(/^\/api\/admin\/(approve|delete)\/(.+)$/);
      if (m && req.method === 'POST') {
        if (m[1] === 'approve') await sql(`UPDATE drivers SET status='approved' WHERE id=?`, [decodeURIComponent(m[2])]);
        else await sql(`DELETE FROM drivers WHERE id=?`, [decodeURIComponent(m[2])]);
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/admin/approve-all' && req.method === 'POST') {
        await sql(`UPDATE drivers SET status='approved' WHERE status='pending'`);
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: 'not found' });
    }
    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });

    // static files (SPA fallback to index.html)
    let file = path.join(__dirname, 'public', p === '/' ? 'index.html' : p);
    if (!file.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(__dirname, 'public', 'index.html');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: 'server error' });
  }
});

initDb().then(() => server.listen(PORT, () => console.log(`DaDadriver listening on http://localhost:${PORT} (storage: ${TURSO_URL ? 'Turso' : 'local SQLite'})`)))
  .catch(e => { console.error('DB init failed', e); process.exit(1); });
