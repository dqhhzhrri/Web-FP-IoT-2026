const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = 3000;
const MAX_HISTORY = 50;
const MAX_SESSIONS = 100;

// Field sensor yang sah dari perangkat. Field lain yang ikut dikirim diabaikan.
const SENSOR_FIELDS = {
  mq2_asap_ppm: 'mq2_asap_ppm',
  mq3_alkohol_mgl: 'mq3_alkohol_mgl',
  mq135_voc_ppm: 'mq135_voc_ppm',
  mq7_co_ppm: 'mq7_co_ppm',
  mq9_hidrokarbon_ppm: 'mq9_hidrokarbon_ppm',
  mq4_metana_ppm: 'mq4_metana_ppm'
};

const KV_REST_API_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const KV_REST_API_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const STORE_KEYS = {
  latest: 'cabin-nose:latest',
  history: 'cabin-nose:history',
  sessions: 'cabin-nose:sessions'
};

function hasPersistentStorage() {
  return Boolean(KV_REST_API_URL && KV_REST_API_TOKEN);
}

app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Sajikan file frontend dari folder 'public' secara otomatis di http://localhost:3000
app.use(express.static(path.join(__dirname, 'public')));

let latestReading = null;
const readingHistory = [];
const savedSessions = [];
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

async function mergePersistedSessions() {
  if (!store) {
    return;
  }

  try {
    const persisted = parseStoredSessions(await store.get(STORE_KEYS.sessions));
    if (!persisted.length) {
      return;
    }

    const byId = new Map();
    for (const session of [...persisted, ...savedSessions]) {
      byId.set(session.id, session);
    }

    const merged = Array.from(byId.values())
      .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))
      .slice(0, MAX_SESSIONS);

    savedSessions.length = 0;
    savedSessions.push(...merged);
  } catch (error) {
    console.error('Gagal memuat sesi dari KV, lanjut memakai data lokal saja:', error.message);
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

async function persistSessions() {
  if (!store) {
    return;
  }

  try {
    await store.set(STORE_KEYS.sessions, savedSessions);
  } catch (error) {
    console.error('Gagal menyimpan sesi ke KV:', error.message);
  }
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
    && record.sensors
    && Object.keys(record.sensors).length > 0
  );
}

function normalizeSensorPayload(rawSensors) {
  if (!rawSensors || typeof rawSensors !== 'object') {
    return null;
  }

  const sensors = {};
  for (const [field, storedName] of Object.entries(SENSOR_FIELDS)) {
    const value = toNumber(rawSensors[field]);
    if (value === null) {
      return null;
    }
    sensors[storedName] = value;
  }

  return sensors;
}

function normalizeReadingItem(item) {
  if (!item || typeof item !== 'object') {
    return null;
  }

  const timestamp = typeof item.timestamp === 'string' && item.timestamp.trim()
    ? item.timestamp.trim()
    : new Date().toISOString();
  const device = typeof item.device === 'string' && item.device.trim()
    ? item.device.trim()
    : 'CABIN_NOSE_01';
  const sensors = normalizeSensorPayload(item.sensors || item);

  if (!sensors) {
    return null;
  }

  return { timestamp, device, sensors };
}

function parseStoredSessions(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(session =>
    session
    && typeof session.id === 'string'
    && typeof session.name === 'string'
    && Array.isArray(session.readings)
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

function toClientSession(session) {
  return {
    id: session.id,
    name: session.name,
    device: session.device,
    source: session.source || 'recorded',
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    durationSec: session.durationSec,
    sampleCount: session.readings.length,
    readings: session.readings.map(toClientReading)
  };
}

// 1. POST: Terima data asli dari ESP32-C3/Arduino.
app.post('/api/cabin-nose', async (req, res) => {
  const body = req.body || {};
  const device = typeof body.device === 'string' ? body.device.trim() : '';

  if (!device) {
    return res.status(400).json({ error: 'Payload JSON tidak lengkap: device wajib diisi' });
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
    sensors
  };

  latestReading = record;
  readingHistory.push(record);
  if (readingHistory.length > MAX_HISTORY) {
    readingHistory.shift();
  }

  console.log(`[${record.timestamp}] Data masuk dari ${device}`);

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

// 4. Sesi Perekaman & Import History
app.get('/api/cabin-nose/sessions', async (req, res) => {
  await mergePersistedSessions();
  res.json(savedSessions.map(toClientSession));
});

app.get('/api/cabin-nose/sessions/:id', async (req, res) => {
  await mergePersistedSessions();
  const session = savedSessions.find(item => item.id === req.params.id);
  if (!session) {
    return res.status(404).json({ error: 'Sesi tidak ditemukan' });
  }
  res.json(toClientSession(session));
});

app.post('/api/cabin-nose/sessions', async (req, res) => {
  await mergePersistedSessions();
  const body = req.body || {};
  const rawReadings = Array.isArray(body.readings) ? body.readings : [];
  const readings = rawReadings.map(normalizeReadingItem).filter(Boolean);

  if (readings.length === 0) {
    return res.status(400).json({ error: 'Sesi harus memiliki minimal 1 data pembacaan sensor yang valid' });
  }

  const startedAt = typeof body.startedAt === 'string' && body.startedAt.trim()
    ? body.startedAt.trim()
    : readings[0].timestamp;
  const endedAt = typeof body.endedAt === 'string' && body.endedAt.trim()
    ? body.endedAt.trim()
    : readings[readings.length - 1].timestamp;
  const parsedDuration = toNumber(body.durationSec);
  const fallbackDuration = Math.max(
    0,
    Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000) || 0
  );

  const session = {
    id: typeof body.id === 'string' && body.id.trim()
      ? body.id.trim()
      : `ses_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: typeof body.name === 'string' && body.name.trim()
      ? body.name.trim()
      : `Sesi ${new Date(startedAt).toLocaleString('id-ID')}`,
    device: typeof body.device === 'string' && body.device.trim()
      ? body.device.trim()
      : readings[readings.length - 1].device,
    source: body.source === 'imported' ? 'imported' : 'recorded',
    startedAt,
    endedAt,
    durationSec: parsedDuration !== null && parsedDuration >= 0 ? Math.round(parsedDuration) : fallbackDuration,
    readings
  };

  const existingIndex = savedSessions.findIndex(item => item.id === session.id);
  if (existingIndex >= 0) {
    savedSessions[existingIndex] = session;
  } else {
    savedSessions.unshift(session);
    if (savedSessions.length > MAX_SESSIONS) {
      savedSessions.length = MAX_SESSIONS;
    }
  }

  await persistSessions();

  res.status(201).json({
    message: 'Sesi berhasil disimpan',
    data: toClientSession(session)
  });
});

app.delete('/api/cabin-nose/sessions/:id', async (req, res) => {
  await mergePersistedSessions();
  const index = savedSessions.findIndex(item => item.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: 'Sesi tidak ditemukan' });
  }

  savedSessions.splice(index, 1);
  await persistSessions();
  res.json({ message: 'Sesi berhasil dihapus' });
});

// 5. DELETE: Reset data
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
