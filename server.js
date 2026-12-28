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
  // One-time sample sync (versioned): insert new samples, refresh existing
  // sample rows (photos/coords), never duplicate, and don't resurrect samples
  // the admin later deletes. Bump SAMPLE_SEED_VERSION when samples change.
  const SAMPLE_SEED_VERSION = '3';
  const seeded = await sql(`SELECT value FROM settings WHERE key='sampleSeedVersion'`);
  if (!seeded.length || seeded[0].value !== SAMPLE_SEED_VERSION) {
    for (const d of SAMPLE_DRIVERS) {
      const rows = await sql(`SELECT data FROM drivers WHERE id=?`, [d.id]);
      if (!rows.length) {
        await sql(`INSERT INTO drivers (id,status,data,created_at) VALUES (?,?,?,?)`, [d.id, 'approved', JSON.stringify(d), Date.now()]);
      } else {
        try {
          const cur = JSON.parse(rows[0].data);
          if (cur.sample) await sql(`UPDATE drivers SET data=? WHERE id=?`, [JSON.stringify(d), d.id]);
        } catch {}
      }
    }
    await sql(`INSERT INTO settings (key,value) VALUES ('sampleSeedVersion',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [SAMPLE_SEED_VERSION]);
    console.log('Synced sample drivers v' + SAMPLE_SEED_VERSION);
  }
}

// Sample drivers: placeholder names/photos (randomuser.me portraits + Wikimedia Commons everyday car photos matched by vehicle type), clearly labelled 示例.
const SAMPLE_DRIVERS = [
  {"id": "sample1", "sample": true, "name": "Ahmed (示例)", "nationality": "Pakistan", "age": 34, "drivingYears": 10, "country": "SA", "city": "Riyadh", "vehicleType": "sedan", "vehicleModel": "Toyota Camry 2022", "settlements": [{"type": "daily", "amount": 300}, {"type": "monthly", "amount": 6000}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "966500000000", "lat": 24.7136, "lng": 46.6753, "photo": "https://randomuser.me/api/portraits/men/11.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a3/2021_Toyota_Camry_Excel_VVT-i_HEV_-_2487cc_2.5_%28215PS%29_Petrol_Hybrid_-_Platinum_White_Pearl_-_07-2024%2C_Front.jpg/960px-2021_Toyota_Camry_Excel_VVT-i_HEV_-_2487cc_2.5_%28215PS%29_Petrol_Hybrid_-_Platinum_White_Pearl_-_07-2024%2C_Front.jpg"},
  {"id": "sample2", "sample": true, "name": "Mohammed (示例)", "nationality": "India", "age": 29, "drivingYears": 6, "country": "SA", "city": "Jeddah", "vehicleType": "suv", "vehicleModel": "Toyota Fortuner 2021", "settlements": [{"type": "weekly", "amount": 1800}], "availableFrom": "2026-12-29", "availableTo": "2027-02-28", "whatsapp": "966500000000", "lat": 21.4858, "lng": 39.1925, "photo": "https://randomuser.me/api/portraits/men/22.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/37/Toyota_Fortuner%2C_Cape_Town_%28P1060077%29.jpg/960px-Toyota_Fortuner%2C_Cape_Town_%28P1060077%29.jpg"},
  {"id": "sample3", "sample": true, "name": "Khalid (示例)", "nationality": "Saudi Arabia", "age": 41, "drivingYears": 18, "country": "SA", "city": "Makkah", "vehicleType": "van", "vehicleModel": "Nissan Urvan 2023", "settlements": [{"type": "daily", "amount": 400}], "availableFrom": "2026-12-30", "availableTo": "", "whatsapp": "966500000000", "lat": 21.3891, "lng": 39.8579, "photo": "https://randomuser.me/api/portraits/men/32.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e8/Nissan_Urvan_2.5_Premium_2023.jpg/960px-Nissan_Urvan_2.5_Premium_2023.jpg"},
  {"id": "sample4", "sample": true, "name": "Imran (示例)", "nationality": "Pakistan", "age": 31, "drivingYears": 8, "country": "AE", "city": "Dubai", "vehicleType": "sedan", "vehicleModel": "Nissan Sunny 2023", "settlements": [{"type": "daily", "amount": 250}, {"type": "weekly", "amount": 1500}, {"type": "monthly", "amount": 5000}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "971500000000", "lat": 25.2048, "lng": 55.2708, "photo": "https://randomuser.me/api/portraits/men/41.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d5/NISSAN_SUNNY_%28N17%29_China.jpg/960px-NISSAN_SUNNY_%28N17%29_China.jpg"},
  {"id": "sample5", "sample": true, "name": "Rajesh (示例)", "nationality": "India", "age": 38, "drivingYears": 12, "country": "AE", "city": "Sharjah", "vehicleType": "pickup", "vehicleModel": "Toyota Hilux 2022", "settlements": [{"type": "monthly", "amount": 5500}], "availableFrom": "2027-01-05", "availableTo": "2027-04-05", "whatsapp": "971500000000", "lat": 25.3463, "lng": 55.4209, "photo": "https://randomuser.me/api/portraits/men/45.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/ea/Moscow%2C_Toyota_Hilux_white%2C_Sept_2025_02.jpg/960px-Moscow%2C_Toyota_Hilux_white%2C_Sept_2025_02.jpg"},
  {"id": "sample6", "sample": true, "name": "Yusuf (示例)", "nationality": "Egypt", "age": 27, "drivingYears": 5, "country": "SA", "city": "Riyadh", "vehicleType": "sedan", "vehicleModel": "Hyundai Accent 2021", "settlements": [{"type": "daily", "amount": 200}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "966500000000", "lat": 24.7743, "lng": 46.7386, "photo": "https://randomuser.me/api/portraits/men/52.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/4/40/Hyundai_Accent_1.6_HC_Forge_Gray_%281%29.jpg/960px-Hyundai_Accent_1.6_HC_Forge_Gray_%281%29.jpg"},
  {"id": "sample7", "sample": true, "name": "Bilal (示例)", "nationality": "Bangladesh", "age": 33, "drivingYears": 9, "country": "SA", "city": "Dammam", "vehicleType": "pickup", "vehicleModel": "Toyota Hilux 2021", "settlements": [{"type": "daily", "amount": 320}, {"type": "weekly", "amount": 1900}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "966500000000", "lat": 26.4207, "lng": 50.0888, "photo": "https://randomuser.me/api/portraits/men/53.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/88/Moscow%2C_Toyota_Hilux_blue%2C_Sept_2025_01.jpg/960px-Moscow%2C_Toyota_Hilux_blue%2C_Sept_2025_01.jpg"},
  {"id": "sample8", "sample": true, "name": "Faisal (示例)", "nationality": "Yemen", "age": 36, "drivingYears": 14, "country": "SA", "city": "Madinah", "vehicleType": "sedan", "vehicleModel": "Hyundai Elantra 2022", "settlements": [{"type": "weekly", "amount": 1400}, {"type": "monthly", "amount": 5200}], "availableFrom": "2027-01-01", "availableTo": "", "whatsapp": "966500000000", "lat": 24.5247, "lng": 39.5692, "photo": "https://randomuser.me/api/portraits/men/59.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6d/2017_Hyundai_Elantra%2C_Windsor%2C_Ontario%2C_2025-07-01.jpg/960px-2017_Hyundai_Elantra%2C_Windsor%2C_Ontario%2C_2025-07-01.jpg"},
  {"id": "sample9", "sample": true, "name": "Omar (示例)", "nationality": "Egypt", "age": 39, "drivingYears": 15, "country": "AE", "city": "Abu Dhabi", "vehicleType": "suv", "vehicleModel": "Toyota Prado 2020", "settlements": [{"type": "daily", "amount": 350}, {"type": "monthly", "amount": 7000}], "availableFrom": "2026-12-29", "availableTo": "2027-03-31", "whatsapp": "971500000000", "lat": 24.4539, "lng": 54.3773, "photo": "https://randomuser.me/api/portraits/men/64.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d4/TOYOTA_LAND_CRUISER_PRADO_%28J150%29_China.jpg/960px-TOYOTA_LAND_CRUISER_PRADO_%28J150%29_China.jpg"},
  {"id": "sample10", "sample": true, "name": "Hassan (示例)", "nationality": "Sudan", "age": 30, "drivingYears": 7, "country": "QA", "city": "Doha", "vehicleType": "sedan", "vehicleModel": "Toyota Corolla 2022", "settlements": [{"type": "daily", "amount": 250}, {"type": "weekly", "amount": 1500}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "97450000000", "lat": 25.2854, "lng": 51.531, "photo": "https://randomuser.me/api/portraits/men/67.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/7/76/Toyota_Corolla_%28E180%29_sedan_facelift_1X7A0306.jpg/960px-Toyota_Corolla_%28E180%29_sedan_facelift_1X7A0306.jpg"},
  {"id": "sample11", "sample": true, "name": "Tariq (示例)", "nationality": "Pakistan", "age": 44, "drivingYears": 20, "country": "QA", "city": "Al Rayyan", "vehicleType": "van", "vehicleModel": "Nissan Urvan 2019", "settlements": [{"type": "monthly", "amount": 6000}], "availableFrom": "2027-01-03", "availableTo": "", "whatsapp": "97450000000", "lat": 25.2919, "lng": 51.4244, "photo": "https://randomuser.me/api/portraits/men/68.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/2/2f/Nissan_Urvan_2.5_15-Seater_2022_%28pre-second_facelift%29.jpg/960px-Nissan_Urvan_2.5_15-Seater_2022_%28pre-second_facelift%29.jpg"},
  {"id": "sample12", "sample": true, "name": "Ali (示例)", "nationality": "Kuwait", "age": 35, "drivingYears": 11, "country": "KW", "city": "Kuwait City", "vehicleType": "suv", "vehicleModel": "Toyota Land Cruiser 2021", "settlements": [{"type": "daily", "amount": 30}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "96550000000", "lat": 29.3759, "lng": 47.9774, "photo": "https://randomuser.me/api/portraits/men/75.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f7/Toyota_Land_Cruiser_in_Mongolia.jpg/960px-Toyota_Land_Cruiser_in_Mongolia.jpg"},
  {"id": "sample13", "sample": true, "name": "Salman (示例)", "nationality": "India", "age": 28, "drivingYears": 6, "country": "KW", "city": "Hawalli", "vehicleType": "sedan", "vehicleModel": "Toyota Camry 2018", "settlements": [{"type": "weekly", "amount": 120}, {"type": "monthly", "amount": 420}], "availableFrom": "2026-12-30", "availableTo": "", "whatsapp": "96550000000", "lat": 29.3327, "lng": 48.0286, "photo": "https://randomuser.me/api/portraits/men/76.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/6/62/2018_Toyota_Camry_2.jpg/960px-2018_Toyota_Camry_2.jpg"},
  {"id": "sample14", "sample": true, "name": "Nasser (示例)", "nationality": "Bahrain", "age": 32, "drivingYears": 9, "country": "BH", "city": "Manama", "vehicleType": "sedan", "vehicleModel": "Nissan Sunny 2022", "settlements": [{"type": "daily", "amount": 20}, {"type": "monthly", "amount": 450}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "97330000000", "lat": 26.2285, "lng": 50.586, "photo": "https://randomuser.me/api/portraits/men/85.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/31/NISSAN_SUNNY_%28N17%29_China_%282%29.jpg/960px-NISSAN_SUNNY_%28N17%29_China_%282%29.jpg"},
  {"id": "sample15", "sample": true, "name": "Adel (示例)", "nationality": "Egypt", "age": 37, "drivingYears": 13, "country": "BH", "city": "Riffa", "vehicleType": "pickup", "vehicleModel": "Isuzu D-Max 2020", "settlements": [{"type": "weekly", "amount": 130}], "availableFrom": "2027-01-02", "availableTo": "2027-02-28", "whatsapp": "97330000000", "lat": 26.1299, "lng": 50.555, "photo": "https://randomuser.me/api/portraits/men/86.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/4/47/2020_Isuzu_D-Max_LS-U_front.jpg/960px-2020_Isuzu_D-Max_LS-U_front.jpg"},
  {"id": "sample16", "sample": true, "name": "Majid (示例)", "nationality": "Oman", "age": 40, "drivingYears": 17, "country": "OM", "city": "Muscat", "vehicleType": "suv", "vehicleModel": "Toyota Prado 2021", "settlements": [{"type": "daily", "amount": 30}, {"type": "weekly", "amount": 180}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "96890000000", "lat": 23.588, "lng": 58.3829, "photo": "https://randomuser.me/api/portraits/men/91.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/2/28/TOYOTA_LAND_CRUISER_PRADO_%28J150%29_China_%282%29.jpg/960px-TOYOTA_LAND_CRUISER_PRADO_%28J150%29_China_%282%29.jpg"},
  {"id": "sample17", "sample": true, "name": "Salim (示例)", "nationality": "Oman", "age": 34, "drivingYears": 10, "country": "OM", "city": "Salalah", "vehicleType": "van", "vehicleModel": "Hyundai H1 2021", "settlements": [{"type": "monthly", "amount": 650}], "availableFrom": "2027-01-01", "availableTo": "", "whatsapp": "96890000000", "lat": 17.0151, "lng": 54.0924, "photo": "https://randomuser.me/api/portraits/men/92.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3d/2018_Hyundai_Starex_Facelift_%281%29.jpg/960px-2018_Hyundai_Starex_Facelift_%281%29.jpg"},
  {"id": "sample18", "sample": true, "name": "Mahmoud (示例)", "nationality": "Egypt", "age": 29, "drivingYears": 7, "country": "EG", "city": "Cairo", "vehicleType": "sedan", "vehicleModel": "Hyundai Verna 2020", "settlements": [{"type": "daily", "amount": 800}, {"type": "weekly", "amount": 4800}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "201000000000", "lat": 30.0444, "lng": 31.2357, "photo": "https://randomuser.me/api/portraits/men/97.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/9/9c/Hyundai_Accent_1.6_HC_Forge_Gray_%283%29.jpg/960px-Hyundai_Accent_1.6_HC_Forge_Gray_%283%29.jpg"},
  {"id": "sample19", "sample": true, "name": "Karim (示例)", "nationality": "Egypt", "age": 42, "drivingYears": 19, "country": "EG", "city": "Alexandria", "vehicleType": "pickup", "vehicleModel": "Isuzu D-Max 2020", "settlements": [{"type": "weekly", "amount": 4500}, {"type": "monthly", "amount": 16000}], "availableFrom": "2026-12-30", "availableTo": "", "whatsapp": "201000000000", "lat": 31.2001, "lng": 29.9187, "photo": "https://randomuser.me/api/portraits/men/18.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/7/7e/ISUZU_D-MAX_%28THIRD_GENERATION%29_China.jpg/960px-ISUZU_D-MAX_%28THIRD_GENERATION%29_China.jpg"},
  {"id": "sample20", "sample": true, "name": "Ahmad (示例)", "nationality": "Jordan", "age": 31, "drivingYears": 8, "country": "JO", "city": "Amman", "vehicleType": "sedan", "vehicleModel": "Kia Cerato 2021", "settlements": [{"type": "daily", "amount": 30}, {"type": "weekly", "amount": 180}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "962700000000", "lat": 31.9454, "lng": 35.9284, "photo": "https://randomuser.me/api/portraits/men/29.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/30/Moscow%2C_Kia_Cerato_grey%2C_Aug_2025_01.jpg/960px-Moscow%2C_Kia_Cerato_grey%2C_Aug_2025_01.jpg"},
  {"id": "sample21", "sample": true, "name": "Rami (示例)", "nationality": "Jordan", "age": 38, "drivingYears": 14, "country": "JO", "city": "Aqaba", "vehicleType": "van", "vehicleModel": "Hyundai H1 2020", "settlements": [{"type": "monthly", "amount": 750}], "availableFrom": "2027-01-04", "availableTo": "2027-04-30", "whatsapp": "962700000000", "lat": 29.5267, "lng": 35.0078, "photo": "https://randomuser.me/api/portraits/men/15.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3b/Hyundai_Starex._Bogobod_str%2C_Tashkent.jpg/960px-Hyundai_Starex._Bogobod_str%2C_Tashkent.jpg"},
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
