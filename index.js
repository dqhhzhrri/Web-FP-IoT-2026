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

// Alias nama key agar mendukung variasi format JSON dari ESP32-C3 / Arduino
const SENSOR_ALIASES = {
  mq2_asap_ppm: ['mq2_asap_ppm', 'mq2'],
  mq3_alkohol_mgl: ['mq3_alkohol_mgl', 'mq3'],
  mq135_voc_ppm: ['mq135_voc_ppm', 'mq135'],
  mq7_co_ppm: ['mq7_co_ppm', 'mq7'],
  mq9_hidrokarbon_ppm: ['mq9_hidrokarbon_ppm', 'mq9_hc_ppm', 'mq9'],
  mq4_metana_ppm: ['mq4_metana_ppm', 'mq4_ch4_ppm', 'mq4']
};

const ALLOWED_STATUSES = new Set(['AMAN', 'WASPADA', 'BAHAYA']);

// Ambang batas tiap sensor untuk menentukan status AMAN / WASPADA / BAHAYA.
// Format: [batas WASPADA, batas BAHAYA]
const STATUS_THRESHOLDS = {
  mq2_asap_ppm: [150, 300],
  mq3_alkohol_mgl: [0.12, 0.25],
  mq135_voc_ppm: [200, 400],
  mq7_co_ppm: [15, 35],
  mq9_hidrokarbon_ppm: [200, 300],
  mq4_metana_ppm: [200, 300]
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

function isValidReading(record) {
  return Boolean(
    record &&
    typeof record === 'object' &&
    typeof record.timestamp === 'string' &&
    record.sensors &&
    typeof record.sensors === 'object' &&
    typeof record.sensors.mq2_asap_ppm === 'number'
  );
}

async function mergePersistedReadings() {
  if (!store) {
    return;
  }

  try {
    if (!isValidReading(latestReading)) {
      const persistedLatest = await store.get(STORE_KEYS.latest);
      latestReading = isValidReading(persistedLatest) ? persistedLatest : null;
    }

    const persistedHistory = parseStoredArray(await store.get(STORE_KEYS.history));
    if (!persistedHistory) {
      return;
    }

    const byTimestamp = new Map();
    const recordId = record => record.id || `${record.device}:${record.timestamp}`;

    for (const record of [...readingHistory, ...persistedHistory]) {
      if (isValidReading(record)) {
        byTimestamp.set(recordId(record), record);
      }
    }

    const merged = Array.from(byTimestamp.values())
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
      .slice(-MAX_HISTORY);

    readingHistory.length = 0;
    readingHistory.push(...merged);
    if (!isValidReading(latestReading)) {
      latestReading = merged[merged.length - 1] || null;
    }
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

function extractSensorValue(rawObj, canonicalField) {
  const aliases = SENSOR_ALIASES[canonicalField] || [canonicalField];
  for (const key of aliases) {
    const val = toNumber(rawObj[key]);
    if (val !== null) {
      return val;
    }
  }
  return null;
}

function parseStoredArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(record => isValidReading(record));
}

function normalizeSensorPayload(rawSensors) {
  if (!rawSensors || typeof rawSensors !== 'object') {
    return null;
  }

  const sensors = {};
  for (const [field, storedName] of Object.entries(SENSOR_FIELDS)) {
    const value = extractSensorValue(rawSensors, field);
    if (value === null) {
      return null;
    }
    sensors[storedName] = value;
  }

  return sensors;
}

function deriveStatusFromSensors(sensors) {
  let status = 'AMAN';
  for (const [field, [warn, danger]] of Object.entries(STATUS_THRESHOLDS)) {
    const value = sensors[field];
    if (value === undefined || value === null) {
      continue;
    }
    if (value >= danger) {
      return 'BAHAYA';
    }
    if (value >= warn) {
      status = 'WASPADA';
    }
  }
  return status;
}

function resolveStatus(rawStatus, sensors) {
  const provided = typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : '';
  if (ALLOWED_STATUSES.has(provided)) {
    return provided;
  }
  return deriveStatusFromSensors(sensors);
}

function normalizeReadingItem(item) {
  if (!item || typeof item !== 'object') {
    return null;
  }

  const timestamp = typeof item.timestamp === 'string' && item.timestamp.trim()
    ? item.timestamp.trim()
    : new Date().toISOString();
  const rawDevice = item.device || item.deviceId;
  const device = typeof rawDevice === 'string' && rawDevice.trim()
    ? rawDevice.trim()
    : 'CABIN_NOSE_01';
  const sensors = normalizeSensorPayload(item.sensors || item);

  if (!sensors) {
    return null;
  }

  const status = resolveStatus(item.status, sensors);

  return { timestamp, device, status, sensors };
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
      if (!data || data.result === null || data.result === undefined) {
        return null;
      }
      if (typeof data.result === 'string') {
        try {
          const parsed = JSON.parse(data.result);
          return typeof parsed === 'string' ? JSON.parse(parsed) : parsed;
        } catch {
          return null;
        }
      }
      return data.result;
    },

    async set(key, value) {
      await request(`/set/${key}`, {
        method: 'POST',
        body: JSON.stringify(JSON.stringify(value))
      });
    }
  };
}

// DTO untuk client dengan perlindungan anti-crash jika data kosong/rusak.
function toClientReading(record) {
  if (!isValidReading(record)) {
    return null;
  }

  return {
    timestamp: record.timestamp,
    device: record.device || 'CABIN_NOSE_01',
    status: record.status || 'AMAN',
    sensors: {
      mq2_asap_ppm: Number(record.sensors.mq2_asap_ppm ?? 0),
      mq3_alkohol_mgl: Number(record.sensors.mq3_alkohol_mgl ?? 0),
      mq135_voc_ppm: Number(record.sensors.mq135_voc_ppm ?? 0),
      mq7_co_ppm: Number(record.sensors.mq7_co_ppm ?? 0),
      mq9_hidrokarbon_ppm: Number(record.sensors.mq9_hidrokarbon_ppm ?? 0),
      mq4_metana_ppm: Number(record.sensors.mq4_metana_ppm ?? 0)
    }
  };
}

function toClientSession(session) {
  const safeReadings = Array.isArray(session.readings)
    ? session.readings.map(toClientReading).filter(Boolean)
    : [];

  return {
    id: session.id,
    name: session.name,
    device: session.device,
    source: session.source || 'recorded',
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    durationSec: session.durationSec,
    sampleCount: safeReadings.length,
    readings: safeReadings
  };
}

// 1. POST: Terima data asli dari ESP32-C3/Arduino (mendukung format datar maupun bersarang).
app.post('/api/cabin-nose', async (req, res) => {
  const body = req.body || {};
  const rawDevice = body.device || body.deviceId;
  const device = typeof rawDevice === 'string' && rawDevice.trim()
    ? rawDevice.trim()
    : 'CABIN_NOSE_01';

  const sourcePayload = body.sensors && typeof body.sensors === 'object' ? body.sensors : body;
  const sensors = {};
  const missingFields = [];

  for (const [field, storedName] of Object.entries(SENSOR_FIELDS)) {
    const value = extractSensorValue(sourcePayload, field);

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

  const status = resolveStatus(body.status, sensors);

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

  const clientData = toClientReading(latestReading);
  if (!clientData) {
    return res.status(404).json({ message: 'Belum ada data dari alat E-Nose' });
  }

  res.json(clientData);
});

// 3. GET: Riwayat data untuk grafik trafik, sudah difilter per record.
app.get('/api/cabin-nose/history', async (req, res) => {
  await mergePersistedReadings();

  res.json(readingHistory.map(toClientReading).filter(Boolean));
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