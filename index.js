const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = 3000;
const MAX_HISTORY = 50;

// Field sensor yang sah dari perangkat. Field lain yang ikut dikirim diabaikan.
const SENSOR_FIELDS = {
  mq2_asap_ppm: 'mq2_asap_ppm',
  mq3_alkohol_mgl: 'mq3_alkohol_mgl',
  mq135_voc_ppm: 'mq135_voc_ppm',
  mq7_co_ppm: 'mq7_co_ppm',
  mq9_hidrokarbon_ppm: 'mq9_hidrokarbon_ppm',
  mq4_metana_ppm: 'mq4_metana_ppm'
};

const ALLOWED_STATUSES = new Set(['AMAN', 'WASPADA', 'BAHAYA']);

const KV_REST_API_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const KV_REST_API_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const STORE_KEYS = {
  latest: 'cabin-nose:latest',
  history: 'cabin-nose:history'
};

function hasPersistentStorage() {
  return Boolean(KV_REST_API_URL && KV_REST_API_TOKEN);
}

app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '5kb' }));

// Sajikan file frontend dari folder 'public' secara otomatis di http://localhost:3000
app.use(express.static(path.join(__dirname, 'public')));

let latestReading = null;
const readingHistory = [];
const store = createStore();

async function mergePersistedReadings() {
  if (!store) {
    return;
  }

  try {
    if (!latestReading) {
      latestReading = await store.get(STORE_KEYS.latest);
    }

    const persistedHistory = parseStoredArray(await store.get(STORE_KEYS.history));
    if (!persistedHistory) {
      return;
    }

    const byTimestamp = new Map();
    const recordId = record => record.id || `${record.device}:${record.timestamp}`;

    for (const record of [...readingHistory, ...persistedHistory]) {
      byTimestamp.set(recordId(record), record);
    }

    const merged = Array.from(byTimestamp.values())
      .filter(record => record && record.timestamp)
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
      .slice(-MAX_HISTORY);

    readingHistory.length = 0;
    readingHistory.push(...merged);
    latestReading = latestReading || merged[merged.length - 1];
  } catch (error) {
    console.error('Gagal memuat data dari KV, lanjut memakai data lokal saja:', error.message);
  }
}

async function persistReadings() {
  if (!store) {
    return;
  }

  try {
    await Promise.all([
      store.set(STORE_KEYS.latest, latestReading),
      store.set(STORE_KEYS.history, readingHistory)
    ]);
  } catch (error) {
    console.error('Gagal menyimpan data ke KV:', error.message);
  }
}

function toClientReading(record) {
  return {
    timestamp: record.timestamp,
    device: record.device,
    status: record.status,
    sensors: {
      mq2_asap_ppm: record.sensors.mq2_asap_ppm,
      mq3_alkohol_mgl: record.sensors.mq3_alkohol_mgl,
      mq135_voc_ppm: record.sensors.mq135_voc_ppm,
      mq7_co_ppm: record.sensors.mq7_co_ppm,
      mq9_hidrokarbon_ppm: record.sensors.mq9_hidrokarbon_ppm,
      mq4_metana_ppm: record.sensors.mq4_metana_ppm
    }
  };
}
function roundTo(value, decimals = 1) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function makeDemoReading(index, total) {
  const phase = index / Math.max(total - 1, 1);
  const wave = Math.sin(phase * Math.PI * 6);
  const drift = Math.sin(phase * Math.PI * 2.2);
  const burst = Math.exp(-Math.pow((phase - 0.62) / 0.16, 2));
  const noise = () => (Math.random() - 0.5) * 10;

  const mq2_asap_ppm = roundTo(32 + wave * 10 + drift * 8 + 245 * burst + noise(), 1);
  const mq7_co_ppm = roundTo(6 + wave * 2.5 + drift * 2 + 34 * burst + noise() * 0.6, 1);
  const mq135_voc_ppm = roundTo(75 + wave * 18 + drift * 12 + 330 * burst + noise() * 1.5, 1);
  const mq9_hidrokarbon_ppm = roundTo(95 + wave * 20 + drift * 14 + 205 * burst + noise() * 1.2, 1);
  const mq4_metana_ppm = roundTo(68 + wave * 14 + drift * 10 + 235 * burst + noise() * 1.2, 1);
  const mq3_alkohol_mgl = roundTo(0.028 + wave * 0.012 + drift * 0.008 + 0.21 * burst + Math.random() * 0.008, 3);

  const dangerValues = {
    mq2_asap_ppm,
    mq3_alkohol_mgl,
    mq135_voc_ppm,
    mq7_co_ppm,
    mq9_hidrokarbon_ppm,
    mq4_metana_ppm
  };
  const thresholds = {
    mq2_asap_ppm: [150, 300],
    mq3_alkohol_mgl: [0.12, 0.25],
    mq135_voc_ppm: [200, 400],
    mq7_co_ppm: [15, 35],
    mq9_hidrokarbon_ppm: [200, 300],
    mq4_metana_ppm: [200, 300]
  };

  let status = 'AMAN';
  for (const [key, value] of Object.entries(dangerValues)) {
    const [warn, danger] = thresholds[key];
    if (value >= danger) {
      status = 'BAHAYA';
      break;
    }
    if (value >= warn) {
      status = 'WASPADA';
    }
  }

  return {
    timestamp: new Date(Date.now() - (total - index - 1) * 2000).toISOString(),
    device: 'CABIN_NOSE_DEMO',
    status,
    sensors: dangerValues
  };
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseStoredArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(record =>
    record
    && typeof record.timestamp === 'string'
    && typeof record.device === 'string'
    && record.status
    && record.sensors
    && Object.keys(record.sensors).length > 0
  );
}

function createStore() {
  if (!hasPersistentStorage()) {
    return null;
  }

  const baseUrl = KV_REST_API_URL.replace(/\/$/, '');

  async function request(pathname, options = {}) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${KV_REST_API_TOKEN}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`KV request failed (${response.status}): ${text}`);
    }

    return response.json();
  }

  return {
    async get(key) {
      const data = await request(`/get/${key}`, { cache: 'no-store' });
      return data && typeof data.result === 'string' ? JSON.parse(data.result) : null;
    },

    async set(key, value) {
      await request(`/set/${key}`, {
        method: 'POST',
        body: JSON.stringify(JSON.stringify(value))
      });
    }
  };
}

// DTO untuk client. Hanya meneruskan data yang memang dipakai di frontend.
// Field internal seperti id dan properti lain dari payload perangkat tidak dibocorkan.
function toClientReading(record) {
  return {
    timestamp: record.timestamp,
    device: record.device,
    status: record.status,
    sensors: {
      mq2_asap_ppm: record.sensors.mq2_asap_ppm,
      mq3_alkohol_mgl: record.sensors.mq3_alkohol_mgl,
      mq135_voc_ppm: record.sensors.mq135_voc_ppm,
      mq7_co_ppm: record.sensors.mq7_co_ppm,
      mq9_hidrokarbon_ppm: record.sensors.mq9_hidrokarbon_ppm,
      mq4_metana_ppm: record.sensors.mq4_metana_ppm
    }
  };
}

// 1. POST: Terima data asli dari ESP32-C3/Arduino. Tidak dibuat dummy di server.
app.post('/api/cabin-nose', async (req, res) => {
  const body = req.body || {};
  const device = typeof body.device === 'string' ? body.device.trim() : '';
  const status = typeof body.status === 'string' ? body.status.trim().toUpperCase() : '';

  if (!device) {
    return res.status(400).json({ error: 'Payload JSON tidak lengkap: device wajib diisi' });
  }

  if (!ALLOWED_STATUSES.has(status)) {
    return res.status(400).json({ error: 'Payload JSON tidak lengkap: status harus AMAN, WASPADA, atau BAHAYA' });
  }

  const sensors = {};
  const missingFields = [];

  for (const [field, storedName] of Object.entries(SENSOR_FIELDS)) {
    const value = toNumber(body[field]);

    if (value === null) {
      missingFields.push(field);
      continue;
    }

    sensors[storedName] = value;
  }

  if (missingFields.length > 0) {
    return res.status(400).json({
      error: 'Payload JSON tidak lengkap',
      missingFields
    });
  }

  const record = {
    id: Date.now(),
    timestamp: new Date().toISOString(),
    device,
    status,
    sensors
  };

  latestReading = record;
  readingHistory.push(record);
  if (readingHistory.length > MAX_HISTORY) {
    readingHistory.shift();
  }

  console.log(`[${record.timestamp}] Data masuk dari ${device} | Status: ${status}`);

  await persistReadings();

  res.status(201).json({
    message: 'Data berhasil diterima',
    data: toClientReading(record)
  });
});

// 2. GET: Data terbaru untuk frontend, sudah difilter.
app.get('/api/cabin-nose/latest', async (req, res) => {
  await mergePersistedReadings();

  if (!latestReading) {
    return res.status(404).json({ message: 'Belum ada data dari alat E-Nose' });
  }

  res.json(toClientReading(latestReading));
});

// 3. GET: Riwayat data untuk grafik trafik, sudah difilter per record.
app.get('/api/cabin-nose/history', async (req, res) => {
  await mergePersistedReadings();

  res.json(readingHistory.map(toClientReading));
});

// Endpoint bantu untuk melihat visual dashboard dengan data dummy 50 sampel.
// Menghapus data yang ada lalu mengisi riwayat penuh supaya grafik langsung terlihat.
app.post('/api/cabin-nose/demo', async (req, res) => {
  latestReading = null;
  readingHistory.length = 0;

  const total = 50;
  for (let index = 0; index < total; index += 1) {
    const record = makeDemoReading(index, total);
    readingHistory.push(record);
    latestReading = record;
  }

  await persistReadings();
  console.log(`[DEMO] ${readingHistory.length} sampel dummy dimuat ke dashboard`);

  res.status(201).json({
    message: 'Data dummy berhasil dimuat',
    count: readingHistory.length,
    data: toClientReading(latestReading)
  });
});

// 4. DELETE: Reset data
app.delete('/api/cabin-nose/reset', async (req, res) => {
  latestReading = null;
  readingHistory.length = 0;
  await persistReadings();
  res.json({ message: 'Seluruh data berhasil dihapus/direset' });
});

module.exports = app;

// Jangan jalankan listener saat dipakai sebagai Vercel serverless function.
if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CABIN-NOSE Fullstack berjalan di http://localhost:${PORT}`);
  });
}
