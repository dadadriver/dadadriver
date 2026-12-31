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
  await sql(`CREATE TABLE IF NOT EXISTS ads (id TEXT PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  // Merchant hiring ads need no review: publish goes live immediately,
  // and any ads still pending from before are approved too.
  await sql(`UPDATE ads SET status='approved' WHERE status='pending'`);
  await sql(`CREATE TABLE IF NOT EXISTS city_managers (id TEXT PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  // One-time sample sync (versioned): insert new samples, refresh existing
  // sample rows (photos/coords), never duplicate, and don't resurrect samples
  // the admin later deletes. Bump SAMPLE_SEED_VERSION when samples change.
  const SAMPLE_SEED_VERSION = '4';
  const seeded = await sql(`SELECT value FROM settings WHERE key='sampleSeedVersion'`);
  if (!seeded.length || seeded[0].value !== SAMPLE_SEED_VERSION) {
    for (const d of SAMPLE_DRIVERS) {
      const rows = await sql(`SELECT data FROM drivers WHERE id=?`, [d.id]);
      if (!rows.length) {
        await sql(`INSERT INTO drivers (id,status,data,created_at) VALUES (?,?,?,?)`, [d.id, 'approved', JSON.stringify(d), Date.now()]);
      } else {
        try {
          const cur = JSON.parse(rows[0].data);
          // keep admin-set featured/pinned flags when refreshing samples
          if (cur.sample) await sql(`UPDATE drivers SET data=? WHERE id=?`, [JSON.stringify({ ...d, ...(cur.featured ? { featured: true } : {}), ...(cur.pinned ? { pinned: true } : {}) }), d.id]);
        } catch {}
      }
    }
    await sql(`INSERT INTO settings (key,value) VALUES ('sampleSeedVersion',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [SAMPLE_SEED_VERSION]);
    console.log('Synced sample drivers v' + SAMPLE_SEED_VERSION);
  }

  // One-time test-batch sync (versioned): insert the 100 test drivers,
  // refresh them if the batch version changes, never duplicate, and don't
  // resurrect ones the admin deleted. Bump TEST_SEED_VERSION to re-sync.
  const TEST_SEED_VERSION = '2';
  const testSeeded = await sql(`SELECT value FROM settings WHERE key='testSeedVersion'`);
  if (!testSeeded.length || testSeeded[0].value !== TEST_SEED_VERSION) {
    const base = Date.now();
    for (let i = 0; i < TEST_DRIVERS.length; i++) {
      const d = TEST_DRIVERS[i];
      const rows = await sql(`SELECT data FROM drivers WHERE id=?`, [d.id]);
      if (!rows.length) {
        await sql(`INSERT INTO drivers (id,status,data,created_at) VALUES (?,?,?,?)`, [d.id, 'approved', JSON.stringify(d), base - i * 1000]);
      } else {
        try {
          const cur = JSON.parse(rows[0].data);
          if (cur.testBatch) await sql(`UPDATE drivers SET data=? WHERE id=?`, [JSON.stringify({ ...d, ...(cur.featured ? { featured: true } : {}), ...(cur.pinned ? { pinned: true } : {}) }), d.id]);
        } catch {}
      }
    }
    await sql(`INSERT INTO settings (key,value) VALUES ('testSeedVersion',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [TEST_SEED_VERSION]);
    console.log('Synced test batch ' + TEST_BATCH_ID + ' v' + TEST_SEED_VERSION);
  }
}

// Sample drivers: placeholder names/photos (randomuser.me portraits + Wikimedia Commons everyday car photos matched by vehicle type), clearly labelled 示例.
const SAMPLE_DRIVERS = [
  {"id": "sample1", "sample": true, "name": "Ahmed (示例)", "nationality": "Pakistan", "age": 34, "drivingYears": 10, "country": "SA", "city": "Riyadh", "vehicleType": "sedan", "vehicleModel": "Toyota Camry 2025", "settlements": [{"type": "daily", "amount": 300}, {"type": "monthly", "amount": 6000}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "966500000000", "lat": 24.7136, "lng": 46.6753, "photo": "https://randomuser.me/api/portraits/men/11.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/87/Toyota_Camry_E_in_Emotional_Red_01.jpg/960px-Toyota_Camry_E_in_Emotional_Red_01.jpg"},
  {"id": "sample2", "sample": true, "name": "Mohammed (示例)", "nationality": "India", "age": 29, "drivingYears": 6, "country": "SA", "city": "Jeddah", "vehicleType": "suv", "vehicleModel": "Ford Explorer 2014", "settlements": [{"type": "weekly", "amount": 1800}], "availableFrom": "2026-12-29", "availableTo": "2027-02-28", "whatsapp": "966500000000", "lat": 21.4858, "lng": 39.1925, "photo": "https://randomuser.me/api/portraits/men/22.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f3/2011%E2%80%932016_Ford_Explorer_Rear.jpg/960px-2011%E2%80%932016_Ford_Explorer_Rear.jpg"},
  {"id": "sample3", "sample": true, "name": "Khalid (示例)", "nationality": "Saudi Arabia", "age": 41, "drivingYears": 18, "country": "SA", "city": "Makkah", "vehicleType": "van", "vehicleModel": "Mitsubishi Fuso Rosa 2019", "settlements": [{"type": "daily", "amount": 400}], "availableFrom": "2026-12-30", "availableTo": "", "whatsapp": "966500000000", "lat": 21.3891, "lng": 39.8579, "photo": "https://randomuser.me/api/portraits/men/32.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d3/Fuso_Rosa_in_Jizan.jpg/960px-Fuso_Rosa_in_Jizan.jpg"},
  {"id": "sample4", "sample": true, "name": "Imran (示例)", "nationality": "Pakistan", "age": 31, "drivingYears": 8, "country": "AE", "city": "Dubai", "vehicleType": "sedan", "vehicleModel": "Dodge Charger 2011", "settlements": [{"type": "daily", "amount": 250}, {"type": "weekly", "amount": 1500}, {"type": "monthly", "amount": 5000}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "971500000000", "lat": 25.2048, "lng": 55.2708, "photo": "https://randomuser.me/api/portraits/men/41.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/4/42/F_52562_2011_Dodge_Charger_SRT8_6.4_HEMI_%287378842850%29.jpg/960px-F_52562_2011_Dodge_Charger_SRT8_6.4_HEMI_%287378842850%29.jpg"},
  {"id": "sample5", "sample": true, "name": "Rajesh (示例)", "nationality": "India", "age": 38, "drivingYears": 12, "country": "AE", "city": "Sharjah", "vehicleType": "pickup", "vehicleModel": "Ford F-150 2012", "settlements": [{"type": "monthly", "amount": 5500}], "availableFrom": "2027-01-05", "availableTo": "2027-04-05", "whatsapp": "971500000000", "lat": 25.3463, "lng": 55.4209, "photo": "https://randomuser.me/api/portraits/men/45.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f2/D_98766_Ford_F150_SVT_Raptor_%287375973934%29.jpg/960px-D_98766_Ford_F150_SVT_Raptor_%287375973934%29.jpg"},
  {"id": "sample6", "sample": true, "name": "Yusuf (示例)", "nationality": "Egypt", "age": 27, "drivingYears": 5, "country": "SA", "city": "Riyadh", "vehicleType": "sedan", "vehicleModel": "Toyota Camry 2009", "settlements": [{"type": "daily", "amount": 200}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "966500000000", "lat": 24.7743, "lng": 46.7386, "photo": "https://randomuser.me/api/portraits/men/52.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fc/Camry_2009_1.jpg/960px-Camry_2009_1.jpg"},
  {"id": "sample7", "sample": true, "name": "Bilal (示例)", "nationality": "Bangladesh", "age": 33, "drivingYears": 9, "country": "SA", "city": "Dammam", "vehicleType": "pickup", "vehicleModel": "Toyota Hilux 2015", "settlements": [{"type": "daily", "amount": 320}, {"type": "weekly", "amount": 1900}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "966500000000", "lat": 26.4207, "lng": 50.0888, "photo": "https://randomuser.me/api/portraits/men/53.jpg", "vehiclePhoto": "https://upload.wikimedia.org/wikipedia/commons/3/31/Toyota_in_ABHA.jpg"},
  {"id": "sample8", "sample": true, "name": "Faisal (示例)", "nationality": "Yemen", "age": 36, "drivingYears": 14, "country": "SA", "city": "Madinah", "vehicleType": "sedan", "vehicleModel": "Nissan Sunny 2020", "settlements": [{"type": "weekly", "amount": 1400}, {"type": "monthly", "amount": 5200}], "availableFrom": "2027-01-01", "availableTo": "", "whatsapp": "966500000000", "lat": 24.5247, "lng": 39.5692, "photo": "https://randomuser.me/api/portraits/men/59.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8e/Nissan_Sunny%2C_Al-%27Ula_%282%29.jpg/960px-Nissan_Sunny%2C_Al-%27Ula_%282%29.jpg"},
  {"id": "sample9", "sample": true, "name": "Omar (示例)", "nationality": "Egypt", "age": 39, "drivingYears": 15, "country": "AE", "city": "Abu Dhabi", "vehicleType": "suv", "vehicleModel": "Land Rover LR4 2012", "settlements": [{"type": "daily", "amount": 350}, {"type": "monthly", "amount": 7000}], "availableFrom": "2026-12-29", "availableTo": "2027-03-31", "whatsapp": "971500000000", "lat": 24.4539, "lng": 54.3773, "photo": "https://randomuser.me/api/portraits/men/64.jpg", "vehiclePhoto": "https://upload.wikimedia.org/wikipedia/commons/a/a4/LR4_Pursuit_front_%287241352790%29.jpg"},
  {"id": "sample10", "sample": true, "name": "Hassan (示例)", "nationality": "Sudan", "age": 30, "drivingYears": 7, "country": "QA", "city": "Doha", "vehicleType": "sedan", "vehicleModel": "Nissan Altima 2013", "settlements": [{"type": "daily", "amount": 250}, {"type": "weekly", "amount": 1500}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "97450000000", "lat": 25.2854, "lng": 51.531, "photo": "https://randomuser.me/api/portraits/men/67.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/6/64/Doha%2C_coches_1.jpg/960px-Doha%2C_coches_1.jpg"},
  {"id": "sample11", "sample": true, "name": "Tariq (示例)", "nationality": "Pakistan", "age": 44, "drivingYears": 20, "country": "QA", "city": "Al Rayyan", "vehicleType": "suv", "vehicleModel": "Toyota Sequoia 2018", "settlements": [{"type": "monthly", "amount": 6000}], "availableFrom": "2027-01-03", "availableTo": "", "whatsapp": "97450000000", "lat": 25.2919, "lng": 51.4244, "photo": "https://randomuser.me/api/portraits/men/68.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/cd/Toyota_Sequoia_Limited_%28rear%29.jpg/960px-Toyota_Sequoia_Limited_%28rear%29.jpg"},
  {"id": "sample12", "sample": true, "name": "Ali (示例)", "nationality": "Kuwait", "age": 35, "drivingYears": 11, "country": "KW", "city": "Kuwait City", "vehicleType": "suv", "vehicleModel": "Toyota Land Cruiser 2021", "settlements": [{"type": "daily", "amount": 30}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "96550000000", "lat": 29.3759, "lng": 47.9774, "photo": "https://randomuser.me/api/portraits/men/75.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f7/Toyota_Land_Cruiser_in_Mongolia.jpg/960px-Toyota_Land_Cruiser_in_Mongolia.jpg"},
  {"id": "sample13", "sample": true, "name": "Salman (示例)", "nationality": "India", "age": 28, "drivingYears": 6, "country": "KW", "city": "Hawalli", "vehicleType": "sedan", "vehicleModel": "Mazda 626 2002", "settlements": [{"type": "weekly", "amount": 120}, {"type": "monthly", "amount": 420}], "availableFrom": "2026-12-30", "availableTo": "", "whatsapp": "96550000000", "lat": 29.3327, "lng": 48.0286, "photo": "https://randomuser.me/api/portraits/men/76.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c9/Mazda_car_number_plate.jpg/960px-Mazda_car_number_plate.jpg"},
  {"id": "sample14", "sample": true, "name": "Nasser (示例)", "nationality": "Bahrain", "age": 32, "drivingYears": 9, "country": "BH", "city": "Manama", "vehicleType": "suv", "vehicleModel": "Toyota Land Cruiser 2024", "settlements": [{"type": "daily", "amount": 20}, {"type": "monthly", "amount": 450}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "97330000000", "lat": 26.2285, "lng": 50.586, "photo": "https://randomuser.me/api/portraits/men/85.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/d/de/Toyota_Land_Cruiser_J71_Bahrain_2024.jpg/960px-Toyota_Land_Cruiser_J71_Bahrain_2024.jpg"},
  {"id": "sample15", "sample": true, "name": "Adel (示例)", "nationality": "Egypt", "age": 37, "drivingYears": 13, "country": "BH", "city": "Riffa", "vehicleType": "pickup", "vehicleModel": "Isuzu D-Max 2020", "settlements": [{"type": "weekly", "amount": 130}], "availableFrom": "2027-01-02", "availableTo": "2027-02-28", "whatsapp": "97330000000", "lat": 26.1299, "lng": 50.555, "photo": "https://randomuser.me/api/portraits/men/86.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/4/47/2020_Isuzu_D-Max_LS-U_front.jpg/960px-2020_Isuzu_D-Max_LS-U_front.jpg"},
  {"id": "sample16", "sample": true, "name": "Majid (示例)", "nationality": "Oman", "age": 40, "drivingYears": 17, "country": "OM", "city": "Muscat", "vehicleType": "suv", "vehicleModel": "Toyota Land Cruiser 2016", "settlements": [{"type": "daily", "amount": 30}, {"type": "weekly", "amount": 180}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "96890000000", "lat": 23.588, "lng": 58.3829, "photo": "https://randomuser.me/api/portraits/men/91.jpg", "vehiclePhoto": "https://upload.wikimedia.org/wikipedia/commons/9/9a/MRU_4_wheel_drive_vehicle.JPG"},
  {"id": "sample17", "sample": true, "name": "Salim (示例)", "nationality": "Oman", "age": 34, "drivingYears": 10, "country": "OM", "city": "Salalah", "vehicleType": "pickup", "vehicleModel": "Toyota Hilux 2015", "settlements": [{"type": "monthly", "amount": 650}], "availableFrom": "2027-01-01", "availableTo": "", "whatsapp": "96890000000", "lat": 17.0151, "lng": 54.0924, "photo": "https://randomuser.me/api/portraits/men/92.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/37/Sinaw_%288%29.jpg/960px-Sinaw_%288%29.jpg"},
  {"id": "sample18", "sample": true, "name": "Mahmoud (示例)", "nationality": "Egypt", "age": 29, "drivingYears": 7, "country": "EG", "city": "Cairo", "vehicleType": "sedan", "vehicleModel": "Toyota Belta 2022", "settlements": [{"type": "daily", "amount": 800}, {"type": "weekly", "amount": 4800}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "201000000000", "lat": 30.0444, "lng": 31.2357, "photo": "https://randomuser.me/api/portraits/men/97.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/af/2022_Toyota_Belta_Smart_%28Egypt%29_front_view_01.png/960px-2022_Toyota_Belta_Smart_%28Egypt%29_front_view_01.png"},
  {"id": "sample19", "sample": true, "name": "Karim (示例)", "nationality": "Egypt", "age": 42, "drivingYears": 19, "country": "EG", "city": "Alexandria", "vehicleType": "pickup", "vehicleModel": "Isuzu D-Max 2021", "settlements": [{"type": "weekly", "amount": 4500}, {"type": "monthly", "amount": 16000}], "availableFrom": "2026-12-30", "availableTo": "", "whatsapp": "201000000000", "lat": 31.2001, "lng": 29.9187, "photo": "https://randomuser.me/api/portraits/men/18.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e4/2021_Isuzu_D-Max_1.jpg/960px-2021_Isuzu_D-Max_1.jpg"},
  {"id": "sample20", "sample": true, "name": "Ahmad (示例)", "nationality": "Jordan", "age": 31, "drivingYears": 8, "country": "JO", "city": "Amman", "vehicleType": "sedan", "vehicleModel": "Kia Cerato 2021", "settlements": [{"type": "daily", "amount": 30}, {"type": "weekly", "amount": 180}], "availableFrom": "2026-12-29", "availableTo": "", "whatsapp": "962700000000", "lat": 31.9454, "lng": 35.9284, "photo": "https://randomuser.me/api/portraits/men/29.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/30/Moscow%2C_Kia_Cerato_grey%2C_Aug_2025_01.jpg/960px-Moscow%2C_Kia_Cerato_grey%2C_Aug_2025_01.jpg"},
  {"id": "sample21", "sample": true, "name": "Rami (示例)", "nationality": "Jordan", "age": 38, "drivingYears": 14, "country": "JO", "city": "Aqaba", "vehicleType": "pickup", "vehicleModel": "Toyota Hilux 1995", "settlements": [{"type": "monthly", "amount": 750}], "availableFrom": "2027-01-04", "availableTo": "2027-04-30", "whatsapp": "962700000000", "lat": 29.5267, "lng": 35.0078, "photo": "https://randomuser.me/api/portraits/men/15.jpg", "vehiclePhoto": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/33/Toyota_pickup_truck.jpg/960px-Toyota_pickup_truck.jpg"},
];

// Test batch: first 100 company drivers (by sheet order) for internal testing.
// Privacy: real phone numbers are NOT stored here; WhatsApp points to the
// business number. Marked testBatch so admin can delete/replace in one go.
// Tuple: [name, age(0=unknown), nationality(''=unknown), city, lat, lng]
const TEST_BATCH_ID = 'company100-v2';
const TEST_DRIVERS = [["Ahmed Ali Yaslam",25,"","Najran",17.4933,44.1277],["Mohammed Ali Abdurabu",31,"","Wadi ad Dwasir",20.46,44.787],["Ihsan Ullah",37,"","Riyadh",24.7136,46.6753],["Asad Ullah Aziz",25,"","Riyadh",24.7048,46.6834],["TILA KHAN",27,"","Riyadh",24.7151,46.6584],["AHMED MOHAMMED FATTUH",41,"","Riyadh",24.7262,46.6918],["Aourang Aourang",34,"","Riyadh",24.69,46.6711],["GALAL ALI MOHAMMED KOAMEL",44,"","Riyadh",24.7362,46.6609],["Anshad Ibrahim Thambalakkodan",35,"Saudi Arabia","Riyadh",24.706,46.7037],["SHERIF ELSAYED",44,"Saudi Arabia","Riyadh",24.699,46.6471],["IHSAN KHAN HAMAYUN",24,"","Riyadh",24.7455,46.6869],["MD MANJU HAWLADER",34,"","Riyadh",24.6803,46.689],["AHMED SALAH ELFAKI",29,"","Riyadh",24.7297,46.6409],["WALID ZAFAR IQBAL",33,"","Riyadh",24.7255,46.7133],["OSMAN MUSA ABDELRAHIM",32,"","Riyadh",24.6776,46.6545],["Sultan Zamin",48,"","Riyadh",24.7559,46.666],["HASSAN FALYAT AHMED ZABLAH",31,"","Baish",17.37,42.58],["Muhammad Hamid Zulfiqar",33,"","Bisha",20.0129,42.6053],["MOHAMED GABER KAMAEL",34,"","Bisha",20.0041,42.6134],["HAYAT ALI UMAR KARAM",32,"","Riyadh",24.6878,46.712],["OSMAN ABAAS AHMED YOUSIF",25,"","Muhayil",18.544,42.05],["HAZIM MOHAMED AHMED ADAM",31,"","Riyadh",24.7076,46.6292],["Muzammil Husain",22,"","Riyadh",24.7503,46.7062],["Abid Hussain",30,"","Riyadh",24.6642,46.6773],["YUNES ABDULGHAFOR AHZAEA FRISI-AL",44,"","Samtah",16.594,42.945],["AMMAR HASSAN MAHMOUD SALIM",31,"Saudi Arabia","Samtah",16.5852,42.9531],["MUHAMMAD TAYYAB HABIB",24,"","Baish",17.3612,42.5881],["HAMEED ULLAH SAID KHAN",26,"Saudi Arabia","Riyadh",24.7497,46.6394],["Mohsin Ali",25,"","Riyadh",24.7112,46.7276],["HUSSAIN AD MD",37,"Saudi Arabia","Baish",17.3715,42.5631],["ABDELLATIF SAMIR",21,"","Riyadh",24.6792,46.6341],["Imran Khan Rahman",49,"Saudi Arabia","Muhayil",18.5352,42.0581],["Munir elrayah quma",37,"","Riyadh",24.7681,46.6826],["Shams Al din Shardi",25,"","Riyadh",24.6674,46.7074],["Muhammad Shah Saidawar Shah",26,"","Riyadh",24.7262,46.6192],["Osama Mustafa",32,"","Riyadh",24.7428,46.7263],["SAUD ABDELAZIZ",19,"","Riyadh",24.6564,46.6571],["ALI ABDULLAH",42,"","Riyadh",24.7691,46.6496],["TAIFUL HASAN",33,"","Riyadh",24.6895,46.7328],["RAJU MAJIBAR MST JAHA",32,"","Riyadh",24.6921,46.6156],["Mubashar Ali",27,"","Riyadh",24.7708,46.7054],["HOSSAM FAIZ ALGYLI ALI",38,"","Sabya",17.15,42.625],["Qismat Khan Nazak",34,"","Najran",17.4845,44.1358],["MUHAMMAD HAMMAD",27,"","Hafar Batin",28.432,45.96],["GHYAS AMEEN MUHAMMAD",23,"","Madinah",24.5247,39.5692],["JISAN AHMED",32,"","Madinah",24.5159,39.5773],["ELARABY ELARABY IBRAHIM ELFAR",45,"","Najran",17.4948,44.1108],["HIRON OZI ULLAH",40,"","Buraidah",26.3592,43.9818],["ZAKY KOTBY",0,"","Madinah",24.5262,39.5523],["Muhammad Rana Akram",28,"","Riyadh",24.65,46.6921],["MUSTAFA RADWAN",22,"","Riyadh",24.7497,46.6191],["Muhammad Fahad Muhammad",26,"","Riyadh",24.7251,46.7422],["NAEEM KHAN",31,"","Riyadh",24.6591,46.6331],["Ibrar Wadan Gul",35,"","Riyadh",24.7833,46.6695],["MUHANNAD ABDULLAH MOHAMMED",27,"","Riyadh",24.6654,46.7274],["James Caguioa Caronan",51,"","Riyadh",24.7139,46.6033],["AMEEN SADEQ AHMED ALAMRI",35,"","Riyadh",24.7626,46.7294],["SYED UBAIDULLAH MIAN SYED AKBAR JAN",25,"","Riyadh",24.6399,46.6685],["ABDUL QAYUM MUHAMMAD ISRAR",35,"","Riyadh",24.7733,46.63],["MUHAMMAD IMRAN MUHAMMAD YOUSAF",24,"","Riyadh",24.7,46.75],["MUHAMMED MURSALEEN",23,"","Riyadh",24.6727,46.6103],["ZAKIR HUSSAIN QASIM JAN",42,"","Riyadh",24.7886,46.6958],["Omer Mahdi Omer",24,"","Madinah",24.5373,39.5857],["Abuzar Ghaffare Muhhamad",23,"","Madinah",24.5011,39.565],["M Sabir",36,"","Madinah",24.5473,39.5548],["ABDUL REHMAN MALIK",45,"","Madinah",24.5171,39.5976],["SAID ABDELMAABOUD MOHAMMED",42,"","Najran",17.5059,44.1442],["Mohammed Eidhah Munassir",32,"","Najran",17.4697,44.1235],["Shahbaz Suleman Malik",27,"","Madinah",24.5101,39.541],["Mukarram Ali",32,"","Riyadh",24.6436,46.7112],["RAJA MUHAMMAD ZAIN",24,"Saudi Arabia","Riyadh",24.7413,46.6007],["Mustafa Elnour Bushra",32,"","Riyadh",24.744,46.7499],["Umar Saeed Cheema",26,"","Riyadh",24.64,46.6405],["Yousuf Amin Awad",29,"","Riyadh",24.7922,46.651],["SAIDUL ISLAM SAYIM",23,"","Madinah",24.5566,39.5808],["Ali Saleh Musleh Taleb",28,"","Riyadh",24.6716,46.747],["IKBAL AHAMAD",36,"","Arar",30.975,41.038],["DILA MIAH",56,"","Riyadh",24.696,46.5932],["Saif Ullah",30,"","Ar Rass",25.869,43.513],["Mohammad Nazim Uddin",32,"","Al Hafuf",25.383,49.586],["TAREK TAHIR",33,"","Yanbu",24.0232,38.19],["Ahmed Abdalla",31,"","Madinah",24.4914,39.5829],["Abdellah Ahmed Mohammed",38,"","Taif",21.2703,40.4158],["ABDULHAMID MOHAMMED",29,"","Taif",21.2615,40.4239],["ABDULRAHMAN MOHAMMED OTHMAN",26,"","Taif",21.2718,40.3989],["NUR MOSTAFA",34,"","Madinah",24.5408,39.5348],["ABDULLAH SAIF ABDULJALIL SAEED",33,"","Taif",21.2829,40.4323],["TALHA KHAN",35,"","Madinah",24.5366,39.6072],["Salama Hazaea Yahya",25,"","Al Hafuf",25.3742,49.5941],["ASWAD SHAHEER ZULFIQAR ALI",28,"","Madinah",24.4887,39.5484],["USAMA SHOUKAT",27,"","Ar Rass",25.8602,43.5211],["KHALIQ BASHIR BASHIR AHMAD",38,"","Madinah",24.567,39.5599],["Syed Kashif Ali",51,"","Khobar",26.2172,50.1971],["Farhan Ali Ilyas",23,"","Umluj",25.02,37.27],["Shahanas Abdulkarim",33,"","Hail",27.5114,41.7208],["Ghulam Haider",31,"","Riyadh",24.7828,46.7244],["MD Musa",27,"","Riyadh",24.6286,46.6859],["Hassam Ali Abdulsattar",30,"","Riyadh",24.7697,46.6094],["Rushtam Ali Shafaqat Ali",29,"Saudi Arabia","Sabya",17.1412,42.6331],["KAZAM RAZA SALEEMI CHAUDHRY ASGHAR",36,"","Khamis Mushait",18.306,42.729]].map((t, i) => ({
  id: 'test100-' + (i + 1), testBatch: TEST_BATCH_ID,
  name: t[0], ...(t[1] ? { age: t[1] } : {}), nationality: t[2],
  country: 'SA', city: t[3], vehicleType: 'sedan', vehicleModel: 'Toyota Yaris',
  settlements: [],
  whatsapp: '966535001789', photo: '', vehiclePhoto: '/yaris.jpg', lat: t[4], lng: t[5],
}));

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

// ---------- city contact passwords ----------
// Admin can set one contact password per country+city. Drivers in a locked
// city have their WhatsApp number withheld from public APIs; it is only
// returned by POST /api/contact after server-side password/token check.
async function getCityPasswords(){
  try{const v=JSON.parse(await getSetting('cityPasswords','{}'));return (v&&typeof v==='object'&&!Array.isArray(v))?v:{}}catch{return{}}
}
async function saveCityPasswords(v){
  await sql(`INSERT INTO settings (key,value) VALUES ('cityPasswords',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,[JSON.stringify(v)]);
}
const cityKey=(country,city)=>String(country||'').toUpperCase()+'|'+String(city||'').trim();
function hashCityPassword(pw){
  const salt=crypto.randomBytes(16).toString('hex');
  const hash=crypto.scryptSync(String(pw),salt,64).toString('hex');
  return {salt,hash};
}
function verifyCityPassword(pw,rec){
  if(!rec||!rec.salt||!rec.hash)return false;
  const hash=crypto.scryptSync(String(pw??''),rec.salt,64);
  const exp=Buffer.from(rec.hash,'hex');
  return hash.length===exp.length&&crypto.timingSafeEqual(hash,exp);
}
// Remember-me token: HMAC keyed by the password hash, so changing/clearing
// the city password automatically invalidates tokens issued before.
function issueCityToken(key,rec,mid=''){
  const payload=Buffer.from(JSON.stringify({k:key,mid,exp:Date.now()+12*3600000})).toString('base64url');
  const sig=crypto.createHmac('sha256',rec.hash).update(payload).digest('base64url');
  return payload+'.'+sig;
}
function verifyCityToken(token,key,rec){
  if(!token||!rec||!rec.hash)return false;
  const [payload,sig]=String(token).split('.');
  if(!payload||!sig)return false;
  const expSig=crypto.createHmac('sha256',rec.hash).update(payload).digest('base64url');
  const a=Buffer.from(sig),b=Buffer.from(expSig);
  if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return false;
  try{const p=JSON.parse(Buffer.from(payload,'base64url').toString());return p.k===key&&(!p.mid||p.mid===(rec.id||''))&&Number(p.exp)>Date.now()}catch{return false}
}
function publicDriver(d,locks){
  const out={...d};
  if(locks[cityKey(out.country,out.city)]){delete out.whatsapp;out.contactLocked=true}
  return out;
}
async function approvedCityManagers(){
  try{const rows=await sql(`SELECT id,data FROM city_managers WHERE status='approved' ORDER BY created_at ASC LIMIT 500`);
  return rows.map(r=>{try{return{id:r.id,...JSON.parse(r.data)}}catch{return null}}).filter(Boolean)}catch{return[]}
}
async function cityAdminEnabled(){return (await getSetting('cityAdminEnabled','0'))==='1'}
async function cityLocks(){
  if(!(await cityAdminEnabled()))return {};
  const locks={...(await getCityPasswords())};
  for(const m of await approvedCityManagers())locks[cityKey(m.country,m.city)]={salt:m.salt,hash:m.hash,id:m.id};
  return locks;
}
const contactAttempts=new Map();
function contactRateLimited(req,key){
  const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  const id=ip+'|'+key,now=Date.now();
  const arr=(contactAttempts.get(id)||[]).filter(t=>now-t<600000);
  arr.push(now);contactAttempts.set(id,arr);
  if(contactAttempts.size>5000)contactAttempts.clear();
  return arr.length>20;
}

// ---------- home ad slot (every 10 driver cards) ----------
const DEFAULT_AD = { enabled: true, title: '', text: '', image: '', link: 'https://wa.me/966535001789' };
function cleanAd(b) {
  b = b || {};
  let image = typeof b.image === 'string' ? b.image.trim() : '';
  if (!(image.startsWith('data:image/') && image.length < 900000) && !/^https:\/\/[^\s]+$/i.test(image)) image = '';
  let link = typeof b.link === 'string' ? b.link.trim().slice(0, 500) : '';
  if (!/^https:\/\/[^\s]+$/i.test(link)) link = DEFAULT_AD.link;
  return {
    enabled: b.enabled !== false,
    title: String(b.title ?? '').trim().slice(0, 80),
    text: String(b.text ?? '').trim().slice(0, 200),
    image, link,
  };
}
async function getAdConfig() {
  try { return cleanAd(JSON.parse(await getSetting('adConfig', ''))); }
  catch { return { ...DEFAULT_AD }; }
}

// ---------- merchant ads (no review, live on publish, rotated in ad slots) ----------
function cleanWaLink(v) {
  const raw = String(v ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return '';
  return 'https://wa.me/' + digits;
}
function validateMerchantAd(b) {
  const photo = cleanPhoto(b.photo);
  const description = String(b.description ?? '').trim().slice(0, 200);
  const link = cleanWaLink(b.whatsapp ?? b.link);
  if (!photo || !description || !link) return null;
  return { id: crypto.randomUUID(), photo, description, link, enabled: true };
}
async function publicMerchantAds() {
  // Home ad-slot rotation (1 ad every 10 drivers): merchant hiring ads and
  // job ads (kind='job', e.g. imported ArabDriverJobs listings) together,
  // newest published first. A job's publish time is its postedDate; a
  // merchant ad's is when it was posted here.
  const rows = await sql(`SELECT data,created_at FROM ads WHERE status='approved' ORDER BY created_at DESC LIMIT 500`);
  const pubTime = d => (d.kind === 'job' && d.postedDate ? Date.parse(d.postedDate) || 0 : 0) || d.createdAt || 0;
  return rows.map(r => { const d = JSON.parse(r.data); d.createdAt = Number(r.created_at) || null; return d; })
    .filter(d => d.enabled !== false)
    .sort((a, b) => pubTime(b) - pubTime(a) || (b.createdAt || 0) - (a.createdAt || 0))
    // ad-slot cards stay compact; full text remains on the Find-a-job page
    .map(d => d.kind === 'job' ? { ...d, description: String(d.description || '').slice(0, 200) } : d);
}

// ---------- job ads (招聘需求, e.g. imported from ArabDriverJobs) ----------
// Stored in the same ads table; data JSON carries the extended fields:
// kind='job', title/company/city/country/salary/postedDate/source/sourceUrl,
// link (wa.me / mailto: / https detail link), photo optional, description.
function cleanJobLink(v) {
  const raw = String(v ?? '').trim().slice(0, 600);
  const wa = raw.match(/wa\.me\/(\d{8,15})/i);
  if (wa) return 'https://wa.me/' + wa[1];
  const mail = raw.match(/^(?:mailto:)?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})$/);
  if (mail) return 'mailto:' + mail[1];
  if (/^https:\/\/[^\s]+$/i.test(raw)) return raw;
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 8 && digits.length <= 15 && /^[+\d][\d\s()-]*$/.test(raw)) return 'https://wa.me/' + digits;
  return '';
}
function validateJobAd(b) {
  b = b || {};
  const title = clean(b.title, 200);
  const sourceUrl = clean(b.sourceUrl, 600);
  const country = clean(b.country, 4).toUpperCase();
  const link = cleanJobLink(b.link ?? b.whatsapp ?? b.email);
  if (!title || !/^https:\/\/[^\s]+$/i.test(sourceUrl) || !link) return null;
  if (country && !/^[A-Z]{2}$/.test(country)) return null;
  let photo = cleanPhoto(b.photo);
  if (!photo && /^https:\/\/[^\s]+$/i.test(String(b.photo || '').trim())) photo = String(b.photo).trim().slice(0, 600);
  return {
    // deterministic id from the source URL: re-importing never duplicates
    id: 'job-' + crypto.createHash('sha256').update(sourceUrl).digest('hex').slice(0, 32),
    kind: 'job',
    title,
    company: clean(b.company, 120),
    city: clean(b.city, 80),
    country,
    salary: clean(b.salary, 120),
    postedDate: clean(b.postedDate, 40),
    source: clean(b.source, 60) || 'ArabDriverJobs',
    sourceUrl,
    link,
    contactType: link.startsWith('mailto:') ? 'email' : (link.includes('wa.me/') ? 'whatsapp' : 'link'),
    description: clean(b.description, 600),
    photo,
    enabled: true,
  };
}
async function publicJobs(url) {
  const { limit, offset } = pageParams(url, 50, 500);
  const where = [`status='approved'`, `COALESCE(json_extract(data,'$.enabled'),1)<>0`];
  const args = [];
  const country = (url.searchParams.get('country') || '').toUpperCase();
  const city = clean(url.searchParams.get('city') || '', 80);
  // Job ads must match the country/city filter; legacy merchant ads (no
  // kind) are hiring posts too and stay visible under any filter.
  if (/^[A-Z]{2}$/.test(country)) {
    where.push(`(COALESCE(json_extract(data,'$.kind'),'')<>'job' OR json_extract(data,'$.country')=?)`);
    args.push(country);
  }
  if (city) {
    where.push(`(COALESCE(json_extract(data,'$.kind'),'')<>'job' OR json_extract(data,'$.city')=?)`);
    args.push(city);
  }
  const whereSql = ' WHERE ' + where.join(' AND ');
  const countRows = await sql(`SELECT COUNT(*) AS c FROM ads${whereSql}`, args);
  const total = Number(countRows[0]?.c || 0);
  const rows = await sql(
    `SELECT data,created_at FROM ads${whereSql} ORDER BY COALESCE(NULLIF(json_extract(data,'$.postedDate'),''), date(created_at/1000,'unixepoch')) DESC, created_at DESC LIMIT ? OFFSET ?`,
    [...args, limit, offset]);
  const jobs = rows.map(r => { const d = JSON.parse(r.data); d.createdAt = Number(r.created_at) || null; return d; });
  return { jobs, total, limit, offset, hasMore: offset + jobs.length < total };
}

// ---------- visit counting + admin stats ----------
const BOT_UA = /bot|crawler|spider|slurp|bingpreview|facebookexternalhit|whatsapp|telegram|twitterbot|linkedinbot|headless|curl|wget|python|go-http|uptime|monitor|pingdom|lighthouse|pagespeed|preview/i;
function riyadhDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
function riyadhDayStartMs(now = new Date()) {
  const [y, m, d] = riyadhDate(now).split('-').map(Number);
  return Date.UTC(y, m - 1, d) - 3 * 3600 * 1000; // Asia/Riyadh = UTC+3, no DST
}
async function countVisit(req) {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || BOT_UA.test(ua)) return;
  const dayKey = 'visits:' + riyadhDate();
  for (const key of ['visitsTotal', dayKey]) {
    await sql(`INSERT INTO settings (key,value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1`, [key]);
  }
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
    vehicleType: ['sedan','suv','van','truck','nocar'].includes(clean(b.vehicleType, 20)) ? clean(b.vehicleType, 20) : 'sedan',
    vehicleModel: clean(b.vehicleType, 20) === 'nocar' ? '' : clean(b.vehicleModel, 80),
    settlements: Array.isArray(b.settlements) ? b.settlements.filter(s => ['daily', 'weekly', 'monthly'].includes(s.type) && Number(s.amount) > 0).map(s => ({ type: s.type, amount: Math.round(Number(s.amount)) })) : [],
    whatsapp: clean(b.whatsapp, 20).replace(/[^\d]/g, ''),
    photo: cleanPhoto(b.photo), vehiclePhoto: clean(b.vehicleType, 20) === 'nocar' ? '' : (cleanPhoto(b.vehiclePhoto) || '/yaris.jpg'),
    // optional map location the driver chose to share; rounded to ~11m for privacy
    ...((Number.isFinite(Number(b.lat)) && Number.isFinite(Number(b.lng)) &&
        Math.abs(Number(b.lat)) <= 90 && Math.abs(Number(b.lng)) <= 180 &&
        !(Number(b.lat) === 0 && Number(b.lng) === 0))
      ? { lat: Math.round(Number(b.lat) * 10000) / 10000, lng: Math.round(Number(b.lng) * 10000) / 10000 }
      : {}),
  };
  if (!d.name || !d.country || !d.city || d.whatsapp.length < 8) return null;
  // Drivers with a real photo (personal or vehicle, not the default Yaris) are featured first.
  if (d.photo || (d.vehiclePhoto && d.vehiclePhoto !== '/yaris.jpg')) d.featured = true;
  return d;
}


// ---------- admin bulk import ----------
const DEFAULT_VEHICLE_PHOTO = '/yaris.jpg';
// Saudi city coordinates (city centre) for imported drivers; keys are
// normalised (lowercase) English/Chinese names and common aliases.
const IMPORT_CITY_COORDS = {
  'riyadh':['Riyadh',24.7136,46.6753],'利雅得':['Riyadh',24.7136,46.6753],
  'jeddah':['Jeddah',21.4858,39.1925],'吉达':['Jeddah',21.4858,39.1925],
  'makkah':['Makkah',21.3891,39.8579],'mecca':['Makkah',21.3891,39.8579],'麦加':['Makkah',21.3891,39.8579],
  'madinah':['Madinah',24.5247,39.5692],'medina':['Madinah',24.5247,39.5692],'麦地那':['Madinah',24.5247,39.5692],
  'dammam':['Dammam',26.4207,50.0888],'达曼':['Dammam',26.4207,50.0888],
  'khobar':['Khobar',26.2172,50.1971],'al khobar':['Khobar',26.2172,50.1971],'胡拜尔':['Khobar',26.2172,50.1971],
  'dhahran':['Dhahran',26.2361,50.0393],'宰赫兰':['Dhahran',26.2361,50.0393],
  'jubail':['Jubail',27.0046,49.6460],'al jubail':['Jubail',27.0046,49.6460],'朱拜勒':['Jubail',27.0046,49.6460],
  'tabuk':['Tabuk',28.3838,36.5550],'塔布克':['Tabuk',28.3838,36.5550],
  'abha':['Abha',18.2164,42.5053],'艾卜哈':['Abha',18.2164,42.5053],
  'khamis mushait':['Khamis Mushait',18.3060,42.7290],'khamis mushayt':['Khamis Mushait',18.3060,42.7290],'海米斯':['Khamis Mushait',18.3060,42.7290],
  'buraidah':['Buraidah',26.3592,43.9818],'buraydah':['Buraidah',26.3592,43.9818],'布赖代':['Buraidah',26.3592,43.9818],
  'hail':['Hail',27.5114,41.7208],'哈伊勒':['Hail',27.5114,41.7208],
  'taif':['Taif',21.2703,40.4158],'al taif':['Taif',21.2703,40.4158],'塔伊夫':['Taif',21.2703,40.4158],
  'yanbu':['Yanbu',24.0232,38.1900],'延布':['Yanbu',24.0232,38.1900],
  'najran':['Najran',17.4933,44.1277],'奈季兰':['Najran',17.4933,44.1277],
  'jazan':['Jazan',16.8892,42.5511],'jizan':['Jazan',16.8892,42.5511],'吉赞':['Jazan',16.8892,42.5511],
  'baish':['Baish',17.37,42.58],'拜什':['Baish',17.37,42.58],
  'bisha':['Bisha',20.0129,42.6053],'比沙':['Bisha',20.0129,42.6053],
  'muhayil':['Muhayil',18.544,42.05],'穆海伊勒':['Muhayil',18.544,42.05],
  'samtah':['Samtah',16.594,42.945],'萨姆塔':['Samtah',16.594,42.945],
  'sabya':['Sabya',17.15,42.625],'萨比耶':['Sabya',17.15,42.625],
  'ar rass':['Ar Rass',25.869,43.513],'拉斯':['Ar Rass',25.869,43.513],
  'al hafuf':['Al Hafuf',25.383,49.586],'hofuf':['Al Hafuf',25.383,49.586],'al ahsa':['Al Hafuf',25.383,49.586],'胡富夫':['Al Hafuf',25.383,49.586],
  'wadi ad dwasir':['Wadi ad Dwasir',20.460,44.787],'wadi ad-dawasir':['Wadi ad Dwasir',20.460,44.787],'瓦迪达瓦西尔':['Wadi ad Dwasir',20.460,44.787],
  'hafar batin':['Hafar Batin',28.432,45.960],'hafr al batin':['Hafar Batin',28.432,45.960],'哈费尔巴廷':['Hafar Batin',28.432,45.960],
  'arar':['Arar',30.975,41.038],'阿尔阿尔':['Arar',30.975,41.038],
  'umluj':['Umluj',25.02,37.27],'乌姆卢杰':['Umluj',25.02,37.27],
  'sakaka':['Sakaka',29.9697,40.2064],'塞卡卡':['Sakaka',29.9697,40.2064],
  'unaizah':['Unaizah',26.0844,43.9936],'欧奈宰':['Unaizah',26.0844,43.9936],
  'al qunfudhah':['Al Qunfudhah',19.1263,41.0788],'昆费宰':['Al Qunfudhah',19.1263,41.0788],
  'dawadmi':['Dawadmi',24.5074,44.3903],'ad dawadmi':['Dawadmi',24.5074,44.3903],
  'al kharj':['Al Kharj',24.1556,47.3122],'kharj':['Al Kharj',24.1556,47.3122],
  'qatif':['Qatif',26.5192,49.9783],'al qatif':['Qatif',26.5192,49.9783],
  'ras tanura':['Ras Tanura',26.6445,50.1608],
  'al majmaah':['Al Majmaah',25.9044,45.3437],
  'shaqra':['Shaqra',25.2470,45.2516],
  'zulfi':['Zulfi',26.3022,44.8135],'al zulfi':['Zulfi',26.3022,44.8135],
  'afif':['Afif',23.9108,42.9208],
  'turaif':['Turaif',31.6707,38.6526],
  'rafha':['Rafha',29.6270,43.4897],
  'al qurayyat':['Al Qurayyat',31.3318,37.3428],'qurayyat':['Al Qurayyat',31.3318,37.3428],
  'duba':['Duba',27.3497,35.6907],
  'al wajh':['Al Wajh',26.2347,36.4512],
  'al ula':['Al Ula',26.6084,37.9239],
  'mahd adh dhahab':['Mahd adh Dhahab',23.5058,40.8664],
  'al lith':['Al Lith',20.1496,40.2678],
  'rabigh':['Rabigh',22.7986,39.0331],
  'khulais':['Khulais',22.1608,39.3194],
  'bahrah':['Bahrah',21.4025,39.4453],
  'asfan':['Asfan',21.9200,39.3300],
  'ad diriyah':['Ad Diriyah',24.7333,46.5750],'diriyah':['Ad Diriyah',24.7333,46.5750],
  'al muzahmiyya':['Al Muzahmiyya',24.5167,46.2667],
  'rumah':['Rumah',25.5700,47.1500],
  'thadiq':['Thadiq',25.2978,45.8600],
  'al aflaj':['Al Aflaj',22.2900,46.7100],'layla':['Al Aflaj',22.2900,46.7100],
  'sarat abidah':['Sarat Abidah',18.0000,42.8167],
  'al namas':['Al Namas',19.1100,42.1300],'namas':['Al Namas',19.1100,42.1300],
  'tanomah':['Tanomah',18.9300,42.1600],
  'rijal alma':['Rijal Alma',18.2100,42.2400],
  'al majardah':['Al Majardah',19.5200,41.9000],
  'barik':['Barik',18.9200,41.9200],
  'darb':['Darb',17.7500,42.2500],'ad darb':['Darb',17.7500,42.2500],
  'abu arish':['Abu Arish',16.9700,42.8300],
  'sarat':['Sarat Abidah',18.0000,42.8167],
  'al dawadmi':['Dawadmi',24.5074,44.3903],
  'al bukayriyah':['Al Bukayriyah',26.1400,43.6500],
  'al badai':['Al Badai',25.9700,43.7900],
  'al mithnab':['Al Mithnab',25.8700,44.2200],
  'uyun al jawa':['Uyun al Jawa',26.5100,43.6300],
  'al ghat':['Al Ghat',26.0200,44.9600],
  'huraymila':['Huraymila',25.1300,46.1300],
};
const IMPORT_NATIONALITIES = {
  'sau':'Saudi Arabia','saudi':'Saudi Arabia','saudi arabia':'Saudi Arabia','沙特':'Saudi Arabia','沙特阿拉伯':'Saudi Arabia',
  'pak':'Pakistan','pakistan':'Pakistan','巴基斯坦':'Pakistan',
  'ind':'India','india':'India','印度':'India',
  'bgd':'Bangladesh','bangladesh':'Bangladesh','孟加拉':'Bangladesh','孟加拉国':'Bangladesh',
  'egy':'Egypt','egypt':'Egypt','埃及':'Egypt',
  'yem':'Yemen','yemen':'Yemen','也门':'Yemen',
  'sdn':'Sudan','sudan':'Sudan','苏丹':'Sudan',
  'phl':'Philippines','philippines':'Philippines','菲律宾':'Philippines',
  'idn':'Indonesia','indonesia':'Indonesia','印尼':'Indonesia','印度尼西亚':'Indonesia',
  'npl':'Nepal','nepal':'Nepal','尼泊尔':'Nepal',
  'lka':'Sri Lanka','sri lanka':'Sri Lanka','斯里兰卡':'Sri Lanka',
  'chn':'China','china':'China','中国':'China',
  'jor':'Jordan','jordan':'Jordan','约旦':'Jordan',
  'are':'UAE','uae':'UAE','阿联酋':'UAE',
  'kwt':'Kuwait','kuwait':'Kuwait','科威特':'Kuwait',
  'bhr':'Bahrain','bahrain':'Bahrain','巴林':'Bahrain',
  'omn':'Oman','oman':'Oman','阿曼':'Oman',
  'qat':'Qatar','qatar':'Qatar','卡塔尔':'Qatar',
};
function importVehicle(raw) {
  const v = clean(raw, 80);
  const s = v.toLowerCase();
  let type = 'sedan';
  if (/无车|没车|no car|without car|بدون سيارة|بغیر گاڑی/.test(s)) type = 'nocar';
  else if (/suv|越野|吉普|jeep|land cruiser|prado|fortuner|patrol|explorer|sequoia/.test(s)) type = 'suv';
  else if (/面包|中巴|van|minibus|hiace|urvan|starex|rosa|巴士|大巴|bus|coach/.test(s)) type = 'van';
  else if (/货车|卡车|truck|lorry|皮卡|pickup|pick-up|hilux|d-?max|f-?150/.test(s)) type = 'truck';
  else type = 'sedan'; // 轿车 / sedan / car / model names / blank
  // keep a real model name if given; plain type words get no model
  const isTypeWord = /^(轿车|小车|sedan|car|suv|越野车?|面包车|中巴|van|皮卡|pickup|货车|卡车|truck|巴士|大巴|bus|无车|没车|no car|without car|بدون سيارة|بغیر گاڑی)$/i.test(v);
  return { vehicleType: type, vehicleModel: type === 'nocar' ? '' : (isTypeWord || !v ? (type === 'sedan' ? 'Toyota Yaris' : '') : v) };
}
function importPhone(raw) {
  let d = String(raw ?? '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  d = d.replace(/\D/g, '');
  if (d.startsWith('966')) return d;
  if (d.startsWith('0')) return '966' + d.slice(1);      // 05xxxxxxxx -> 9665xxxxxxxx
  if (/^5\d{8}$/.test(d)) return '966' + d;              // 5xxxxxxxx
  return d; // other country codes kept as-is
}
function importDriver(row) {
  let name = clean(row.name, 60).replace(/^[A-Z][A-Z ]{0,11}-\s*/, '').trim();
  const whatsapp = importPhone(row.phone ?? row.whatsapp);
  const cityRaw = clean(row.city, 60);
  if (!name || whatsapp.length < 8 || !cityRaw) return null;
  const hit = IMPORT_CITY_COORDS[cityRaw.toLowerCase()] || IMPORT_CITY_COORDS[cityRaw];
  const ageNum = parseInt(row.age);
  const natRaw = clean(row.nationality, 60);
  const { vehicleType, vehicleModel } = importVehicle(row.vehicleType ?? row.vehicle);
  return {
    id: crypto.randomUUID(),
    name,
    nationality: IMPORT_NATIONALITIES[natRaw.toLowerCase()] || IMPORT_NATIONALITIES[natRaw] || natRaw,
    ...(ageNum >= 16 && ageNum <= 80 ? { age: ageNum } : {}),
    country: 'SA',
    city: hit ? hit[0] : cityRaw,
    vehicleType, vehicleModel,
    settlements: [],
    whatsapp, photo: '', vehiclePhoto: vehicleType === 'nocar' ? '' : DEFAULT_VEHICLE_PHOTO,
    ...(hit ? { lat: hit[1], lng: hit[2] } : {}),
    imported: true,
  };
}


// ---------- paginated driver queries ----------
const PAGE_VEHICLES = ['sedan','suv','van','truck','nocar'];
const PAGE_SETTLEMENTS = ['daily','weekly','monthly'];
function pageParams(url, defLimit, maxLimit) {
  let limit = parseInt(url.searchParams.get('limit'));
  if (!Number.isFinite(limit) || limit < 1) limit = defLimit;
  limit = Math.min(limit, maxLimit);
  let offset = parseInt(url.searchParams.get('offset'));
  if (!Number.isFinite(offset) || offset < 0) offset = 0;
  return { limit, offset };
}
// Build WHERE over the JSON blob using json_extract (works on local SQLite
// and Turso/libSQL) so filtering/paging happens in the DB, not by loading
// every driver (13k+) into memory.
function driverWhere(url, { admin = false } = {}) {
  const where = [], args = [];
  const sp = url.searchParams;
  if (admin) {
    const status = sp.get('status');
    if (status === 'pending' || status === 'approved') { where.push('status=?'); args.push(status); }
    const source = sp.get('source');
    if (source === 'imported') where.push(`COALESCE(json_extract(data,'$.imported'),0)=1`);
    else if (source === 'sample') where.push(`COALESCE(json_extract(data,'$.sample'),0)=1`);
    else if (source === 'test') where.push(`json_extract(data,'$.testBatch') IS NOT NULL`);
    else if (source === 'self') where.push(`COALESCE(json_extract(data,'$.sample'),0)=0 AND COALESCE(json_extract(data,'$.imported'),0)=0 AND json_extract(data,'$.testBatch') IS NULL`);
  } else {
    where.push(`status='approved'`);
  }
  // Public list may also filter by flag: the home page fetches the
  // featured pool for the every-9-cards showcase slot.
  const flag = sp.get('flag');
  if (flag === 'featured' || flag === 'pinned') where.push(`COALESCE(json_extract(data,'$.${flag}'),0)=1`);
  const country = (sp.get('country') || '').toUpperCase();
  if (/^[A-Z]{2}$/.test(country)) { where.push(`json_extract(data,'$.country')=?`); args.push(country); }
  const city = clean(sp.get('city') || '', 60);
  if (city) { where.push(`json_extract(data,'$.city')=?`); args.push(city); }
  const vehicleType = sp.get('vehicleType') || sp.get('vehicle') || '';
  if (PAGE_VEHICLES.includes(vehicleType)) {
    const legacy = { truck: 'pickup', van: 'bus' }[vehicleType];
    if (legacy) { where.push(`json_extract(data,'$.vehicleType') IN (?,?)`); args.push(vehicleType, legacy); }
    else { where.push(`json_extract(data,'$.vehicleType')=?`); args.push(vehicleType); }
  }
  const settlement = sp.get('settlement') || sp.get('settle') || '';
  if (PAGE_SETTLEMENTS.includes(settlement)) {
    where.push(`EXISTS (SELECT 1 FROM json_each(json_extract(data,'$.settlements')) WHERE json_extract(value,'$.type')=?)`);
    args.push(settlement);
  }
  const minYears = parseInt(sp.get('minYears') ?? sp.get('years'));
  if (Number.isFinite(minYears) && minYears > 0) {
    where.push(`COALESCE(CAST(json_extract(data,'$.drivingYears') AS INTEGER),0)>=?`);
    args.push(Math.min(minYears, 60));
  }
  if (sp.get('coords') === '1') {
    where.push(`json_extract(data,'$.lat') IS NOT NULL AND json_extract(data,'$.lng') IS NOT NULL`);
  }
  const q = clean(sp.get('q') || '', 80).toLowerCase();
  if (q) {
    const like = '%' + q.replace(/[%_\\]/g, '\\$&') + '%';
    const fields = admin
      ? ['$.name', '$.city', '$.vehicleModel', '$.nationality', '$.whatsapp']
      : ['$.name', '$.city', '$.vehicleModel', '$.nationality'];
    where.push('(' + fields.map(f => `LOWER(COALESCE(json_extract(data,'${f}'),'')) LIKE ? ESCAPE '\\'`).join(' OR ') + ')');
    for (let i = 0; i < fields.length; i++) args.push(like);
  }
  return { whereSql: where.length ? ' WHERE ' + where.join(' AND ') : '', args };
}
const DRIVER_ORDER = `ORDER BY COALESCE(json_extract(data,'$.pinned'),0) DESC, created_at DESC`;


// Localized SEO landing pages: /zh /en /ar /ur serve the SPA with
// language-specific title/meta/OG + canonical, so Google can show e.g.
// an Arabic snippet for Arabic searches (hreflang points here).
const LOCALE_PAGES = {
  zh: { dir: 'ltr', ogLocale: 'zh_CN',
    title: 'DaDadriver (DaDa Driver) | 中东带车司机·短期用车 Driver with Car in Saudi Arabia',
    description: 'DaDadriver (DaDa Driver / dada driver) 中东带车司机免费平台：沙特利雅得、吉达等地短期用车，司机免费发布，WhatsApp 直接联系、不显示号码。' },
  en: { dir: 'ltr', ogLocale: 'en_US',
    title: 'Driver with Car in Saudi Arabia | DaDadriver (DaDa Driver)',
    description: 'DaDadriver (DaDa Driver / dada driver) — find a driver with car in Saudi Arabia (Riyadh, Jeddah, Makkah, Madinah, Dammam), UAE, Qatar, Kuwait, Bahrain, Oman, Egypt and Jordan. Free to post, chat on WhatsApp, phone number never shown.' },
  ar: { dir: 'rtl', ogLocale: 'ar_SA',
    title: 'سائق مع سيارة في السعودية | DaDadriver',
    description: 'DaDadriver (DaDa Driver) منصة مجانية للعثور على سائق مع سيارة في السعودية: الرياض، جدة، مكة، المدينة المنورة، الدمام، وفي الإمارات وقطر والكويت والبحرين وعمان ومصر والأردن. النشر مجاني والتواصل عبر واتساب دون إظهار الرقم.' },
  ur: { dir: 'rtl', ogLocale: 'ur_PK',
    title: 'سعودی عرب میں گاڑی کے ساتھ ڈرائیور | DaDadriver',
    description: 'DaDadriver (DaDa Driver) سعودی عرب میں گاڑی کے ساتھ ڈرائیور تلاش کرنے کا مفت پلیٹ فارم: ریاض، جدہ، مکہ، مدینہ، دمام، نیز متحدہ عرب امارات، قطر، کویت، بحرین، عمان، مصر اور اردن۔ اشتہار مفت، رابطہ واٹس ایپ پر، نمبر ظاہر نہیں ہوتا۔' },
};
function escAttr(v) { return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
function localizedIndex(lang) {
  const L = LOCALE_PAGES[lang];
  let html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
  const url = 'https://dadadriver.onrender.com/' + lang;
  html = html.replace(/<html lang="[^"]*" dir="[^"]*">/, `<html lang="${lang}" dir="${L.dir}">`);
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escAttr(L.title)}</title>`);
  html = html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escAttr(L.description)}">`);
  html = html.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${url}">`);
  html = html.replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${escAttr(L.title)}">`);
  html = html.replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escAttr(L.description)}">`);
  html = html.replace(/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${url}">`);
  html = html.replace(/<meta property="og:locale" content="[^"]*">/, `<meta property="og:locale" content="${L.ogLocale}">`);
  html = html.replace(/<meta name="twitter:title" content="[^"]*">/, `<meta name="twitter:title" content="${escAttr(L.title)}">`);
  html = html.replace(/<meta name="twitter:description" content="[^"]*">/, `<meta name="twitter:description" content="${escAttr(L.description)}">`);
  return html;
}

// ---------- server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    const localeMatch = p.match(/^\/(zh|en|ar|ur)\/?$/);
    if ((p === '/' || p === '/index.html' || localeMatch) && req.method === 'GET') {
      try { await countVisit(req); } catch (e) { console.error('visit count failed', e); }
    }
    if (localeMatch && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      return res.end(localizedIndex(localeMatch[1]));
    }
    // SEO: robots.txt + sitemap.xml + favicon
    if (p === '/robots.txt' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
      return res.end('User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: https://dadadriver.onrender.com/sitemap.xml\n');
    }
    if (p === '/sitemap.xml' && req.method === 'GET') {
      const lastmod = new Date().toISOString().slice(0, 10);
      const urls = ['/', '/zh', '/en', '/ar', '/ur'];
      const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' +
        urls.map(u => '  <url><loc>https://dadadriver.onrender.com' + u.replace(/&/g, '&amp;') + '</loc><lastmod>' + lastmod + '</lastmod><changefreq>daily</changefreq><priority>' + (u === '/' ? '1.0' : '0.8') + '</priority>' +
          ['zh', 'en', 'ar', 'ur'].map(l => '<xhtml:link rel="alternate" hreflang="' + l + '" href="https://dadadriver.onrender.com/' + l + '"/>').join('') +
          '<xhtml:link rel="alternate" hreflang="x-default" href="https://dadadriver.onrender.com/"/></url>').join('\n') +
        '\n</urlset>\n';
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      return res.end(xml);
    }
    if (p === '/favicon.ico' && req.method === 'GET') {
      const ico = path.join(__dirname, 'public', 'favicon.svg');
      if (fs.existsSync(ico)) {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=604800' });
        return fs.createReadStream(ico).pipe(res);
      }
    }
    if (p === '/api/ad' && req.method === 'GET') {
      return sendJson(res, 200, { ad: await getAdConfig(), ads: await publicMerchantAds() });
    }
    if (p === '/api/jobs' && req.method === 'GET') {
      return sendJson(res, 200, await publicJobs(url));
    }
    if (p === '/api/ads' && req.method === 'POST') {
      const ad = validateMerchantAd(await readBody(req));
      if (!ad) return sendJson(res, 400, { error: 'photo, description and WhatsApp required' });
      await sql(`INSERT INTO ads (id,status,data,created_at) VALUES (?,?,?,?)`, [ad.id, 'approved', JSON.stringify(ad), Date.now()]);
      return sendJson(res, 201, { ok: true, status: 'approved', id: ad.id });
    }

    if (p === '/api/config' && req.method === 'GET') return sendJson(res,200,{cityAdminEnabled:await cityAdminEnabled()});
    if (p === '/api/city-admin/apply' && req.method === 'POST') {
      if(!(await cityAdminEnabled()))return sendJson(res,403,{error:'city admin disabled'});
      const b=await readBody(req);
      const name=clean(b.name,60), whatsapp=clean(b.whatsapp,20).replace(/[^\d]/g,'');
      const country=clean(b.country,4).toUpperCase(), city=clean(b.city,60), pw=String(b.password??'');
      if(!name||whatsapp.length<8||!/^[A-Z]{2}$/.test(country)||!city||pw.length<4||pw.length>64)
        return sendJson(res,400,{error:'name, WhatsApp, country, city and password (4-64) required'});
      const data={name,whatsapp,country,city,...hashCityPassword(pw)};
      await sql(`INSERT INTO city_managers (id,status,data,created_at) VALUES (?,?,?,?)`,[crypto.randomUUID(),'pending',JSON.stringify(data),Date.now()]);
      return sendJson(res,201,{ok:true,status:'pending'});
    }
    if (p === '/api/city-admin/login' && req.method === 'POST') {
      if(!(await cityAdminEnabled()))return sendJson(res,403,{error:'city admin disabled'});
      const b=await readBody(req);
      if(contactRateLimited(req,'city-admin-login'))return sendJson(res,429,{error:'too many attempts'});
      const hits=[];
      for(const m of await approvedCityManagers())
        if(verifyCityPassword(b.password,m))hits.push({country:m.country,city:m.city,name:m.name,token:issueCityToken(cityKey(m.country,m.city),m,m.id)});
      if(!hits.length)return sendJson(res,401,{error:'wrong password'});
      return sendJson(res,200,{ok:true,cities:hits});
    }
    if (p === '/api/contact' && req.method === 'POST') {
      const b = await readBody(req);
      const id = clean(b.driverId, 100);
      const rows = await sql(`SELECT data FROM drivers WHERE id=? AND status='approved'`, [id]);
      if (!rows.length) return sendJson(res, 404, { error: 'not found' });
      const d = JSON.parse(rows[0].data);
      const key = cityKey(d.country, d.city);
      if(!(await cityAdminEnabled()))return sendJson(res,200,{ok:true,whatsapp:d.whatsapp||''});
      const managers=(await approvedCityManagers()).filter(m=>cityKey(m.country,m.city)===key);
      const legacy=(await getCityPasswords())[key];
      if (!managers.length && !legacy) return sendJson(res, 200, { ok: true, whatsapp: d.whatsapp || '' });
      const tokens=Array.isArray(b.tokens)?b.tokens:[b.token].filter(Boolean);
      for(const m of managers)if(tokens.some(tok=>verifyCityToken(tok,key,m)))return sendJson(res,200,{ok:true,whatsapp:d.whatsapp||''});
      if(legacy&&tokens.some(tok=>verifyCityToken(tok,key,legacy)))return sendJson(res,200,{ok:true,whatsapp:d.whatsapp||''});
      if (contactRateLimited(req, key)) return sendJson(res, 429, { error: 'too many attempts' });
      for(const m of managers)if(verifyCityPassword(b.password,m))return sendJson(res,200,{ok:true,whatsapp:d.whatsapp||'',token:issueCityToken(key,m,m.id)});
      if(legacy&&verifyCityPassword(b.password,legacy))return sendJson(res,200,{ok:true,whatsapp:d.whatsapp||'',token:issueCityToken(key,legacy)});
      return sendJson(res, 401, { error: 'wrong password', contactLocked: true });
    }
    if (p === '/api/drivers' && req.method === 'GET') {
      // Paginated + filtered. No params -> first 50 approved, pinned >
      // featured > newest. ?coords=1&limit=500 feeds the map.
      const { limit, offset } = pageParams(url, 50, 500);
      const { whereSql, args } = driverWhere(url);
      const countRows = await sql(`SELECT COUNT(*) AS c FROM drivers${whereSql}`, args);
      const total = Number(countRows[0]?.c || 0);
      const rows = await sql(`SELECT data,created_at FROM drivers${whereSql} ${DRIVER_ORDER} LIMIT ? OFFSET ?`, [...args, limit, offset]);
      const locks = await cityLocks();
      const drivers = rows.map(r => { const d = JSON.parse(r.data); if (!d.vehiclePhoto && d.vehicleType !== 'nocar') d.vehiclePhoto = DEFAULT_VEHICLE_PHOTO; d.createdAt = Number(r.created_at) || null; return publicDriver(d, locks); });
      return sendJson(res, 200, { drivers, total, limit, offset, hasMore: offset + drivers.length < total });
    }
    if (p.startsWith('/api/drivers/') && req.method === 'GET') {
      // Single approved driver by id, for share links /?driver=<id>
      const id = decodeURIComponent(p.slice('/api/drivers/'.length));
      if (!id || id.includes('/')) return sendJson(res, 404, { error: 'not found' });
      const rows = await sql(`SELECT data,created_at FROM drivers WHERE id=? AND status='approved'`, [id]);
      if (!rows.length) return sendJson(res, 404, { error: 'not found' });
      const d = JSON.parse(rows[0].data);
      if (!d.vehiclePhoto && d.vehicleType !== 'nocar') d.vehiclePhoto = DEFAULT_VEHICLE_PHOTO;
      d.createdAt = Number(rows[0].created_at) || null;
      return sendJson(res, 200, { driver: publicDriver(d, await cityLocks()) });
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
        // Paginated (default first 100) + q/status search so the admin
        // panel stays usable with 10k+ drivers.
        const { limit, offset } = pageParams(url, 100, 500);
        const { whereSql, args } = driverWhere(url, { admin: true });
        const countRows = await sql(`SELECT COUNT(*) AS c FROM drivers${whereSql}`, args);
        const total = Number(countRows[0]?.c || 0);
        const pendingRows = await sql(`SELECT COUNT(*) AS c FROM drivers WHERE status='pending'`);
        const rows = await sql(`SELECT id,status,data,created_at FROM drivers${whereSql} ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, ${DRIVER_ORDER.slice(9)} LIMIT ? OFFSET ?`, [...args, limit, offset]);
        return sendJson(res, 200, {
          drivers: rows.map(r => ({ ...JSON.parse(r.data), status: r.status, createdAt: Number(r.created_at) || null })),
          total, limit, offset, hasMore: offset + rows.length < total,
          pendingCount: Number(pendingRows[0]?.c || 0),
          autoApprove: (await getSetting('autoApprove', '0')) === '1',
        });
      }

      if (p === '/api/admin/city-managers' && req.method === 'GET') {
        const rows=await sql(`SELECT id,status,data,created_at FROM city_managers ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 500`);
        return sendJson(res,200,{enabled:await cityAdminEnabled(),managers:rows.map(r=>{let d={};try{d=JSON.parse(r.data)}catch{};return{id:r.id,status:r.status,name:d.name||'',whatsapp:d.whatsapp||'',country:d.country||'',city:d.city||'',createdAt:Number(r.created_at)||null}})});
      }
      if (p === '/api/admin/city-admin-toggle' && req.method==='POST') {
        const b=await readBody(req);
        await sql(`INSERT INTO settings (key,value) VALUES ('cityAdminEnabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,[b.enabled?'1':'0']);
        return sendJson(res,200,{ok:true,enabled:!!b.enabled});
      }
      const cm=p.match(/^\/api\/admin\/city-managers\/(approve|reject|delete)\/(.+)$/);
      if (cm && req.method==='POST') {
        const id=decodeURIComponent(cm[2]);
        if(cm[1]==='delete')await sql(`DELETE FROM city_managers WHERE id=?`,[id]);
        else await sql(`UPDATE city_managers SET status=? WHERE id=?`,[cm[1]==='approve'?'approved':'rejected',id]);
        return sendJson(res,200,{ok:true});
      }
      if (p === '/api/admin/city-passwords' && req.method === 'GET') {
        const locks = await getCityPasswords();
        return sendJson(res, 200, { cities: Object.keys(locks).sort().map(k => { const i=k.indexOf('|'); return { country:k.slice(0,i), city:k.slice(i+1) }; }) });
      }
      if (p === '/api/admin/city-passwords' && req.method === 'POST') {
        const b = await readBody(req);
        const country = clean(b.country, 4).toUpperCase();
        const city = clean(b.city, 60);
        if (!/^[A-Z]{2}$/.test(country) || !city) return sendJson(res, 400, { error: 'country and city required' });
        const locks = await getCityPasswords();
        const key = cityKey(country, city);
        const pw = String(b.password ?? '');
        if (!pw) delete locks[key];
        else {
          if (pw.length < 4 || pw.length > 64) return sendJson(res, 400, { error: 'password must be 4-64 characters' });
          locks[key] = hashCityPassword(pw);
        }
        await saveCityPasswords(locks);
        return sendJson(res, 200, { ok: true, country, city, locked: !!locks[key] });
      }
      if (p === '/api/admin/stats' && req.method === 'GET') {
        const today = riyadhDate();
        const dayStart = riyadhDayStartMs();
        const rows = await sql(`SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN created_at>=? THEN 1 ELSE 0 END) AS todayNew,
          SUM(CASE WHEN COALESCE(json_extract(data,'$.sample'),0)=1 THEN 1 ELSE 0 END) AS sample,
          SUM(CASE WHEN COALESCE(json_extract(data,'$.imported'),0)=1 THEN 1 ELSE 0 END) AS imported,
          SUM(CASE WHEN json_extract(data,'$.testBatch') IS NOT NULL THEN 1 ELSE 0 END) AS testBatch,
          SUM(CASE WHEN COALESCE(json_extract(data,'$.sample'),0)=0 AND COALESCE(json_extract(data,'$.imported'),0)=0 AND json_extract(data,'$.testBatch') IS NULL THEN 1 ELSE 0 END) AS selfPublished,
          SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN status='approved' THEN 1 ELSE 0 END) AS approved
          FROM drivers`, [dayStart]);
        const r = rows[0] || {};
        const num = v => Number(v || 0);
        return sendJson(res, 200, {
          visits: {
            total: num(await getSetting('visitsTotal', '0')),
            today: num(await getSetting('visits:' + today, '0')),
            date: today,
          },
          drivers: {
            total: num(r.total), todayNew: num(r.todayNew),
            selfPublished: num(r.selfPublished), imported: num(r.imported),
            sample: num(r.sample), testBatch: num(r.testBatch),
            pending: num(r.pending), approved: num(r.approved),
          },
        });
      }
      if (p === '/api/admin/export.csv' && req.method === 'GET') {
        const rows = await sql(`SELECT id,status,data,created_at FROM drivers ORDER BY created_at DESC`);
        const countryNames = { SA: '沙特', AE: '阿联酋', QA: '卡塔尔', KW: '科威特', BH: '巴林', OM: '阿曼', EG: '埃及', JO: '约旦' };
        const vehicleNames = { sedan: '轿车', suv: 'SUV', van: 'Van', truck: '货车', nocar: '无车', pickup: '货车', bus: 'Van' };
        const settleNames = { daily: '日结', weekly: '周结', monthly: '月结' };
        const csvCell = v => {
          let s = String(v ?? '');
          if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
          return '"' + s.replace(/"/g, '""') + '"';
        };
        const header = ['名字', '国籍', '年龄', '驾龄(年)', '国家', '城市', '车型', '车辆型号', '期望结算', '日结金额', '周结金额', '月结金额', 'WhatsApp', '纬度', '经度', '特别推荐', '置顶', '状态', '发布时间'];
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
            d.whatsapp || '', d.lat ?? '', d.lng ?? '',
            d.featured ? '是' : '否', d.pinned ? '是' : '否',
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

      if (p === '/api/admin/import-drivers' && req.method === 'POST') {
        const b = await readBody(req);
        const rowsIn = Array.isArray(b.rows) ? b.rows : null;
        if (!rowsIn) return sendJson(res, 400, { error: 'rows array required' });
        if (rowsIn.length > 5000) return sendJson(res, 400, { error: 'too many rows, max 5000 per request' });
        const existing = await sql(`SELECT data FROM drivers`);
        const seen = new Set();
        for (const r of existing) {
          try { const d = JSON.parse(r.data); seen.add(String(d.name || '').trim().toLowerCase() + '|' + String(d.whatsapp || '').replace(/\D/g, '')); } catch {}
        }
        let imported = 0, duplicates = 0, invalid = 0, noCoords = 0;
        const toInsert = [];
        const base = Date.now();
        rowsIn.forEach((row, i) => {
          const d = importDriver(row || {});
          if (!d) { invalid++; return; }
          const key = d.name.trim().toLowerCase() + '|' + d.whatsapp;
          if (seen.has(key)) { duplicates++; return; }
          seen.add(key);
          if (typeof d.lat !== 'number') noCoords++;
          toInsert.push([d.id, 'approved', JSON.stringify(d), base - i]);
          imported++;
        });
        // multi-row inserts in chunks (one statement per chunk)
        for (let i = 0; i < toInsert.length; i += 200) {
          const chunk = toInsert.slice(i, i + 200);
          const placeholders = chunk.map(() => '(?,?,?,?)').join(',');
          await sql(`INSERT INTO drivers (id,status,data,created_at) VALUES ${placeholders}`, chunk.flat());
        }
        return sendJson(res, 200, { ok: true, total: rowsIn.length, imported, skipped: duplicates + invalid, duplicates, invalid, noCoords });
      }
      if (p === '/api/admin/ad' && req.method === 'GET') {
        return sendJson(res, 200, { ad: await getAdConfig() });
      }
      if (p === '/api/admin/ad' && req.method === 'POST') {
        const ad = cleanAd(await readBody(req));
        await sql(`INSERT INTO settings (key,value) VALUES ('adConfig',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [JSON.stringify(ad)]);
        return sendJson(res, 200, { ok: true, ad });
      }
      if (p === '/api/admin/import-jobs' && req.method === 'POST') {
        // Bulk-import job ads (approved immediately). Id is a hash of
        // sourceUrl, so re-importing the same listing counts as duplicate.
        const b = await readBody(req);
        const rowsIn = Array.isArray(b.rows) ? b.rows : null;
        if (!rowsIn) return sendJson(res, 400, { error: 'rows array required' });
        if (rowsIn.length > 1000) return sendJson(res, 400, { error: 'too many rows, max 1000 per request' });
        const existing = await sql(`SELECT id FROM ads`);
        const seen = new Set(existing.map(r => r.id));
        let imported = 0, duplicates = 0, invalid = 0;
        const toInsert = [];
        const base = Date.now();
        rowsIn.forEach((row, i) => {
          const d = validateJobAd(row || {});
          if (!d) { invalid++; return; }
          if (seen.has(d.id)) { duplicates++; return; }
          seen.add(d.id);
          toInsert.push([d.id, 'approved', JSON.stringify(d), base - i]);
          imported++;
        });
        for (let i = 0; i < toInsert.length; i += 200) {
          const chunk = toInsert.slice(i, i + 200);
          const placeholders = chunk.map(() => '(?,?,?,?)').join(',');
          await sql(`INSERT INTO ads (id,status,data,created_at) VALUES ${placeholders}`, chunk.flat());
        }
        return sendJson(res, 200, { ok: true, total: rowsIn.length, imported, duplicates, invalid });
      }
      if (p === '/api/admin/ads' && req.method === 'GET') {
        const { limit: adsLimit, offset: adsOffset } = pageParams(url, 500, 1000);
        const rows = await sql(`SELECT id,status,data,created_at FROM ads ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, created_at DESC LIMIT ? OFFSET ?`, [adsLimit, adsOffset]);
        return sendJson(res, 200, { ads: rows.map(r => ({ ...JSON.parse(r.data), status: r.status, createdAt: Number(r.created_at) || null })) });
      }
      const am = p.match(/^\/api\/admin\/ads\/(approve|delete|toggle)\/(.+)$/);
      if (am && req.method === 'POST') {
        const id = decodeURIComponent(am[2]);
        if (am[1] === 'approve') await sql(`UPDATE ads SET status='approved' WHERE id=?`, [id]);
        else if (am[1] === 'delete') await sql(`DELETE FROM ads WHERE id=?`, [id]);
        else {
          const b = await readBody(req);
          const rows = await sql(`SELECT data FROM ads WHERE id=?`, [id]);
          if (!rows.length) return sendJson(res, 404, { error: 'ad not found' });
          const d = JSON.parse(rows[0].data);
          d.enabled = b.enabled !== false;
          await sql(`UPDATE ads SET data=? WHERE id=?`, [JSON.stringify(d), id]);
          return sendJson(res, 200, { ok: true, enabled: d.enabled });
        }
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/admin/settings' && req.method === 'POST') {
        const b = await readBody(req);
        await sql(`INSERT INTO settings (key,value) VALUES ('autoApprove',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [b.autoApprove ? '1' : '0']);
        return sendJson(res, 200, { ok: true, autoApprove: !!b.autoApprove });
      }
      const fm = p.match(/^\/api\/admin\/flags\/(.+)$/);
      if (fm && req.method === 'POST') {
        const id = decodeURIComponent(fm[1]);
        const b = await readBody(req);
        const rows = await sql(`SELECT data FROM drivers WHERE id=?`, [id]);
        if (!rows.length) return sendJson(res, 404, { error: 'driver not found' });
        let d;
        try { d = JSON.parse(rows[0].data); } catch { return sendJson(res, 500, { error: 'bad driver data' }); }
        if ('featured' in b) { if (b.featured) d.featured = true; else delete d.featured; }
        if ('pinned' in b) { if (b.pinned) d.pinned = true; else delete d.pinned; }
        await sql(`UPDATE drivers SET data=? WHERE id=?`, [JSON.stringify(d), id]);
        return sendJson(res, 200, { ok: true, featured: !!d.featured, pinned: !!d.pinned });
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
