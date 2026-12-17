// Definisi Metadata 6 Sensor MQ (disesuaikan dengan urutan pin & RL_K pada firmware Cabin-Nose v4)
const SENSORS_META = [
  { key: 'mq2_asap_ppm',        code: 'MQ-2',   slot: 'S1 • ADS1 A0 (RL 10k)',  name: 'Asap, LPG & Propana',   unit: 'PPM',  max: 350,  warn: 150,  danger: 300,  dec: 1, color: '#f97316' },
  { key: 'mq3_alkohol_mgl',     code: 'MQ-3',   slot: 'S6 • ADS2 A1 (RL 10k)',  name: 'Uap Alkohol / Etanol',  unit: 'mg/L', max: 1.20, warn: 0.60, danger: 0.85, dec: 3, color: '#8b5cf6' },
  { key: 'mq135_voc_ppm',       code: 'MQ-135', slot: 'S3 • ADS1 A2 (RL 20k)',  name: 'VOC, Benzena & Amonia', unit: 'PPM',  max: 500,  warn: 200,  danger: 400,  dec: 3, color: '#06b6d4' },
  { key: 'mq7_co_ppm',          code: 'MQ-7',   slot: 'S5 • ADS2 A0 (RL 10k)',  name: 'Karbon Monoksida (CO)', unit: 'PPM',  max: 50,   warn: 15,   danger: 35,   dec: 1, color: '#ef4444' },
  { key: 'mq9_hidrokarbon_ppm', code: 'MQ-9',   slot: 'S2 • ADS1 A1 (RL 200k)', name: 'Gas Hidrokarbon',       unit: 'PPM',  max: 350,  warn: 200,  danger: 300,  dec: 1, color: '#eab308' },
  { key: 'mq4_metana_ppm',      code: 'MQ-4',   slot: 'S4 • ADS1 A3 (RL 10k)',  name: 'Gas Metana (CH4)',      unit: 'PPM',  max: 350,  warn: 200,  danger: 300,  dec: 1, color: '#10b981' }
];

// Nilai kalibrasi R0 (kOhm) untuk konversi Rs (kolom 10..15) ke PPM / mg/L
const R0_CALIBRATION = {
  mq2: 10.0,
  mq9: 9.0,
  mq135: 12.0,
  mq4: 11.0,
  mq7: 8.0,
  mq3: 15.0
};

// Durasi protokol pengujian per sesi (detik)
const PROTOCOL_DURATIONS = {
  baseline: 60,   // Fase 1: 1 menit (perintah 'b')
  paparan: 60,    // Fase 2: 1 menit (perintah 'p')
  recovery: 240   // Fase 3: 4 menit (perintah 'r', rentang 3–5 menit)
};

const SESSIONS_STORAGE_KEY = 'cabin_nose_sessions_v1';

let cachedHistory = [];
let latestReadingCache = null;
let savedSessions = [];
let selectedSessionId = null;

const liveSelection = { mode: 'all', keys: new Set() };
const sessionSelection = { mode: 'all', indices: new Set() };
const selectedSessionIds = new Set();

function isWithinLastMinutes(itemTimestamp, referenceMs, minutes) {
  if (!Number.isFinite(referenceMs)) return true;
  const ts = new Date(itemTimestamp).getTime();
  return Number.isFinite(ts) && ts >= referenceMs - minutes * 60 * 1000;
}

function getLatestTimestampMs(readings) {
  let maxMs = -Infinity;
  for (const item of readings) {
    const ts = new Date(item?.timestamp).getTime();
    if (Number.isFinite(ts) && ts > maxMs) maxMs = ts;
  }
  return Number.isFinite(maxMs) ? maxMs : Date.now();
}

function updatePresetButtons(prefix, activeMode, activeClass, inactiveClass) {
  ['all', '5m', '15m'].forEach(mode => {
    const btn = document.getElementById(`${prefix}-${mode}`);
    if (!btn) return;
    btn.className = mode === activeMode ? activeClass : inactiveClass;
  });
}

// State Web Serial untuk ESP32-C3 Super Mini
const usbSerial = {
  connected: false,
  port: null,
  reader: null,
  writer: null,
  keepReading: false,
  lastServerSyncMs: 0,
  lastReadingMs: 0,
  sensorNanWarning: false,
  espSesi: 0,
  pompaOn: false,
  phase: 'idle',
  phaseRemainingSec: 0
};

// State Sesi Perekaman (idle | recording | paused)
const activeSession = {
  state: 'idle',
  name: '',
  startedAt: null,
  segmentStartedMs: 0,
  elapsedMs: 0,
  timerId: null,
  readings: [],
  capturedKeys: new Set()
};

// Setup Chart.js dengan gaya smooth spline & tooltip terang
// Dibuat guarded agar dashboard tetap berjalan walau CDN Chart.js gagal dimuat.
const gasChartCanvas = document.getElementById('gasTrendChart');
let gasChart = null;

if (gasChartCanvas && typeof Chart !== 'undefined') {
  gasChart = new Chart(gasChartCanvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        { label: 'MQ-2 (Asap/LPG)',    data: [], borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.08)', tension: 0.42, borderWidth: 2.3, pointRadius: 0, pointHoverRadius: 5, yAxisID: 'y' },
        { label: 'MQ-7 (CO)',          data: [], borderColor: '#ef4444', backgroundColor: 'rgba(239, 68, 68, 0.08)',  tension: 0.42, borderWidth: 2.3, pointRadius: 0, pointHoverRadius: 5, yAxisID: 'y' },
        { label: 'MQ-135 (VOC, sumbu kanan)', data: [], borderColor: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.08)', tension: 0.42, borderWidth: 2.3, pointRadius: 0, pointHoverRadius: 5, yAxisID: 'y1' },
        { label: 'MQ-3 (Alc x100)',    data: [], borderColor: '#8b5cf6', backgroundColor: 'rgba(139, 92, 246, 0.08)', tension: 0.42, borderWidth: 1.8, pointRadius: 0, pointHoverRadius: 4, borderDash: [4, 4], yAxisID: 'y' },
        { label: 'MQ-9 (Hidrokarbon)', data: [], borderColor: '#3b82f6', backgroundColor: 'rgba(59, 130, 246, 0.08)', tension: 0.42, borderWidth: 1.8, pointRadius: 0, pointHoverRadius: 4, yAxisID: 'y' },
        { label: 'MQ-4 (Metana)',      data: [], borderColor: '#d406c3', backgroundColor: 'rgba(6, 182, 212, 0.08)',  tension: 0.42, borderWidth: 1.8, pointRadius: 0, pointHoverRadius: 4, yAxisID: 'y' }
      ]
    },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'bottom',
          labels: { usePointStyle: true, boxWidth: 7, padding: 16, font: { size: 11, family: 'Plus Jakarta Sans' }, color: '#475569' }
        },
        tooltip: {
          backgroundColor: '#ffffff',
          titleColor: '#0f172a',
          bodyColor: '#334155',
          borderColor: '#e2e8f0',
          borderWidth: 1,
          padding: 12,
          boxPadding: 5,
          usePointStyle: true,
          titleFont: { weight: 'bold', size: 12 },
          bodyFont: { family: 'JetBrains Mono', size: 11 },
          callbacks: {
            label: formatChartTooltip
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: '#94a3b8', font: { size: 11 }, maxTicksLimit: 8 }
        },
        y: {
          beginAtZero: false,
          grace: '12%',
          border: { display: false },
          grid: { color: '#f1f5f9' },
          ticks: { color: '#94a3b8', font: { size: 11 } },
          title: { display: true, text: 'PPM (5 sensor)', color: '#94a3b8', font: { size: 10 } }
        },
        y1: {
          beginAtZero: true,
          position: 'right',
          border: { display: false },
          grid: { drawOnChartArea: false },
          ticks: { color: '#10b981', font: { size: 11 } },
          title: { display: true, text: 'MQ-135 PPM', color: '#10b981', font: { size: 10 } }
        }
      }
    }
  });
}

let sessionDetailChart = null;

function getApiBase() {
  return window.location.origin;
}

function formatChartTooltip(ctx) {
  const label = ctx.dataset.label || '';
  const val = Number(ctx.parsed.y || 0);
  if (label.includes('MQ-135')) {
    return ` MQ-135 (VOC): ${val.toFixed(3)} PPM`;
  }
  if (label.includes('MQ-3')) {
    return ` MQ-3 (Alkohol): ${(val / 100).toFixed(3)} mg/L`;
  }
  return ` ${label}: ${val.toFixed(1)} PPM`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ==================== KONEKSI WEB SERIAL (CABIN-NOSE V4 / ESP32-C3) ====================
function hitungPPM(rsKOhm, r0KOhm, a, b) {
  if (!Number.isFinite(rsKOhm) || rsKOhm <= 0) return 0;
  const ratio = Math.max(0.0001, rsKOhm / r0KOhm);
  return a * Math.pow(ratio, b);
}

function updateUsbButtonUI() {
  const btn = document.getElementById('usbConnectBtn');
  const btnText = document.getElementById('usbBtnText');

  if (btn && btnText) {
    if (usbSerial.connected) {
      btn.className = 'hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold transition shrink-0';
      btnText.textContent = 'USB Terhubung (Putus)';
    } else {
      btn.className = 'hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold transition shrink-0';
      btnText.textContent = 'Hubungkan USB';
    }
  }
}

function setLiveConnectionBadge(mode) {
  const liveBadge = document.getElementById('liveBadge');
  const liveDot = document.getElementById('liveDot');
  const liveText = document.getElementById('liveText');
  if (!liveBadge || !liveDot || !liveText) return;

  if (mode === 'usb-ok') {
    liveBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 max-w-full';
    liveDot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0';
    liveText.textContent = `USB Cabin-Nose v4 Aktif${usbSerial.pompaOn ? ' • Pompa ON' : ''}`;
  } else if (mode === 'usb-nan') {
    liveBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 max-w-full';
    liveDot.className = 'w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0';
    liveText.textContent = 'USB Aktif (ADS Belum Kebaca - Cek 5V J1)';
  } else if (mode === 'server-ok') {
    liveBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 max-w-full';
    liveDot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0';
    liveText.textContent = 'Perangkat Terhubung';
  } else if (mode === 'ready') {
    liveBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 max-w-full';
    liveDot.className = 'w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0';
    liveText.textContent = 'Siap Menerima Data';
  } else {
    liveBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 max-w-full';
    liveDot.className = 'w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0';
    liveText.textContent = 'Koneksi Terputus';
  }
}

async function sendSerialCommand(cmd) {
  if (!usbSerial.connected || !usbSerial.writer) return false;
  try {
    const encoder = new TextEncoder();
    await usbSerial.writer.write(encoder.encode(String(cmd).trim() + '\n'));
    return true;
  } catch (err) {
    console.warn('Gagal mengirim perintah serial:', err.message);
    return false;
  }
}

function applyIncomingReading(readingObj) {
  const statusKey = resolveReadingStatus(readingObj);
  const normalized = {
    timestamp: readingObj.timestamp || new Date().toISOString(),
    device: readingObj.device || 'CABIN_NOSE_V4',
    status: statusKey,
    sesi: readingObj.sesi ?? usbSerial.espSesi,
    fase: readingObj.fase || usbSerial.phase,
    pompa: readingObj.pompa ?? (usbSerial.pompaOn ? 1 : 0),
    sensors: {
      mq2_asap_ppm: Number(readingObj.sensors.mq2_asap_ppm || 0),
      mq3_alkohol_mgl: Number(readingObj.sensors.mq3_alkohol_mgl || 0),
      mq135_voc_ppm: Number(readingObj.sensors.mq135_voc_ppm || 0),
      mq7_co_ppm: Number(readingObj.sensors.mq7_co_ppm || 0),
      mq9_hidrokarbon_ppm: Number(readingObj.sensors.mq9_hidrokarbon_ppm || 0),
      mq4_metana_ppm: Number(readingObj.sensors.mq4_metana_ppm || 0)
    }
  };

  cachedHistory.push(normalized);
  if (cachedHistory.length > 50) {
    cachedHistory = cachedHistory.slice(-50);
  }

  refreshChartFromHistory(cachedHistory);
  updateDashboardUI(normalized, cachedHistory);
  updateLogsAndActivities(cachedHistory);
  captureReadingsIntoSession([normalized]);

  // Sinkronkan ke API Vercel setiap 2 detik
  const now = Date.now();
  if (now - usbSerial.lastServerSyncMs >= 2000) {
    usbSerial.lastServerSyncMs = now;
    fetchWithTimeout(`${getApiBase()}/api/cabin-nose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device: normalized.device,
        status: normalized.status,
        sesi: normalized.sesi,
        fase: normalized.fase,
        pompa: normalized.pompa,
        ...normalized.sensors
      })
    }).catch(() => {});
  }
}

function handleSerialLine(rawLine) {
  const line = rawLine.trim();
  if (!line || line.startsWith('millis,')) return;

  // Tangani baris komentar (#) dari firmware Cabin-Nose v4
  if (line.startsWith('#')) {
    console.log('[ESP32]', line);
    if (line.includes('ADS tidak terdeteksi') || line.includes('ADS belum kebaca') || line.includes('ADS putus')) {
      usbSerial.sensorNanWarning = true;
      setLiveConnectionBadge('usb-nan');
    } else if (line.includes('tersambung')) {
      usbSerial.sensorNanWarning = false;
      setLiveConnectionBadge('usb-ok');
    } else if (line.includes('Pompa ON')) {
      usbSerial.pompaOn = true;
      if (!usbSerial.sensorNanWarning) setLiveConnectionBadge('usb-ok');
    } else if (line.includes('Pompa OFF')) {
      usbSerial.pompaOn = false;
      if (!usbSerial.sensorNanWarning) setLiveConnectionBadge('usb-ok');
    }
    return;
  }

  // Format CSV 16 kolom dari firmware Cabin-Nose v4:
  // 0:millis, 1:sesi, 2:fase, 3:pompa,
  // 4:mq2(V), 5:mq9(V), 6:mq135(V), 7:mq4(V), 8:mq7(V), 9:mq3(V),
  // 10:rs_mq2, 11:rs_mq9, 12:rs_mq135, 13:rs_mq4, 14:rs_mq7, 15:rs_mq3
  const cols = line.split(',');
  if (cols.length < 16) return;
  cols.length = 16;

  // Kolom live (4..9) nilainya harus berupa angka; baris header/nyasar dilewati.
  cols.forEach((c, i) => { cols[i] = c.trim(); });

  usbSerial.espSesi = Number(cols[1]) || 0;
  usbSerial.pompaOn = Number(cols[3]) === 1;

  const rsVals = cols.slice(10, 16).map(Number);

  // Fallback: sebagian firmware hanya mengirim tegangan (kolom 4..9) dan kolom
  // Rs kosong/NaN. Hitung Rs = RL * (Vcc - Vout) / Vout dengan Vcc 5V.
  if (rsVals.every(v => !Number.isFinite(v) || v <= 0)) {
    const RL_KOHM = [10, 200, 20, 10, 10, 10]; // mq2, mq9, mq135, mq4, mq7, mq3
    const volts = cols.slice(4, 10).map(Number);
    for (let i = 0; i < 6; i += 1) {
      const vout = volts[i];
      if (Number.isFinite(vout) && vout > 0 && vout < 5) {
        rsVals[i] = RL_KOHM[i] * (5 - vout) / vout;
      }
    }
  }

  // Jika seluruh 6 sensor NaN, berarti ADS1115 belum mendapat daya 5V
  if (rsVals.every(v => !Number.isFinite(v) || v <= 0)) {
    if (!usbSerial.sensorNanWarning) {
      usbSerial.sensorNanWarning = true;
      setLiveConnectionBadge('usb-nan');
    }
    return;
  }

  // Satu kanal NaN jangan sampai merusak konversi seluruh baris.
  for (let i = 0; i < rsVals.length; i += 1) {
    if (!Number.isFinite(rsVals[i]) || rsVals[i] <= 0) rsVals[i] = 0;
  }

  usbSerial.sensorNanWarning = false;
  setLiveConnectionBadge('usb-ok');

  const mq2_ppm   = hitungPPM(rsVals[0], R0_CALIBRATION.mq2,   574.25, -2.222);
  const mq9_ppm   = hitungPPM(rsVals[1], R0_CALIBRATION.mq9,   1000.0, -2.186);
  const mq135_ppm = hitungPPM(rsVals[2], R0_CALIBRATION.mq135, 116.60, -2.769);
  const mq4_ppm   = hitungPPM(rsVals[3], R0_CALIBRATION.mq4,   1012.7, -2.786);
  const mq7_ppm   = hitungPPM(rsVals[4], R0_CALIBRATION.mq7,   99.04,  -1.518);
  const mq3_mgl   = hitungPPM(rsVals[5], R0_CALIBRATION.mq3,   0.40,   -1.431);

  applyIncomingReading({
    timestamp: new Date().toISOString(),
    device: 'CABIN_NOSE_V4',
    sesi: usbSerial.espSesi,
    fase: usbSerial.phase !== 'idle' ? usbSerial.phase : (cols[2] || 'idle'),
    pompa: usbSerial.pompaOn ? 1 : 0,
    sensors: {
      mq2_asap_ppm: Number(mq2_ppm.toFixed(2)),
      mq3_alkohol_mgl: Number(mq3_mgl.toFixed(3)),
      mq135_voc_ppm: Number(mq135_ppm.toFixed(3)),
      mq7_co_ppm: Number(mq7_ppm.toFixed(2)),
      mq9_hidrokarbon_ppm: Number(mq9_ppm.toFixed(2)),
      mq4_metana_ppm: Number(mq4_ppm.toFixed(2))
    }
  });
  usbSerial.lastReadingMs = Date.now();
}

async function readSerialLoop() {
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (usbSerial.port && usbSerial.port.readable && usbSerial.keepReading) {
      usbSerial.reader = usbSerial.port.readable.getReader();
      try {
        while (true) {
          const { value, done } = await usbSerial.reader.read();
          if (done) break;
          if (value) {
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const line of lines) {
              handleSerialLine(line);
            }
          }
        }
      } finally {
        usbSerial.reader.releaseLock();
        usbSerial.reader = null;
      }
    }
  } catch (err) {
    if (usbSerial.keepReading) {
      console.warn('Koneksi USB terputus:', err.message);
    }
  } finally {
    await disconnectUSB(true);
  }
}

async function disconnectUSB(silent = false) {
  usbSerial.keepReading = false;
  usbSerial.connected = false;
  usbSerial.sensorNanWarning = false;

  try {
    if (usbSerial.reader) await usbSerial.reader.cancel();
  } catch (_) {}

  try {
    if (usbSerial.writer) {
      usbSerial.writer.releaseLock();
      usbSerial.writer = null;
    }
  } catch (_) {}

  try {
    if (usbSerial.port) {
      await usbSerial.port.close();
      usbSerial.port = null;
    }
  } catch (_) {}

  updateUsbButtonUI();
  if (!silent) {
    setLiveConnectionBadge('ready');
  }
}

async function connectUSB() {
  if (usbSerial.connected) {
    await disconnectUSB();
    return;
  }

  if (!('serial' in navigator)) {
    alert('Browser ini tidak mendukung Web Serial API. Gunakan Google Chrome atau Microsoft Edge di laptop.');
    return;
  }

  try {
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });

    // Aktifkan sinyal DTR wajib untuk ESP32-C3 Super Mini (Native USB CDC)
    try {
      await port.setSignals({ dataTerminalReady: true, requestToSend: false });
    } catch (_) {}

    usbSerial.port = port;
    usbSerial.connected = true;
    usbSerial.keepReading = true;
    usbSerial.writer = port.writable ? port.writable.getWriter() : null;

    updateUsbButtonUI();
    setLiveConnectionBadge('usb-ok');
    readSerialLoop();
    sendSerialCommand('help');
  } catch (err) {
    if (err.name !== 'NotFoundError') {
      alert('Gagal menghubungkan USB ESP32-C3: ' + err.message);
    }
  }
}

window.connectUSB = connectUSB;
window.connectUSBSerial = connectUSB;
window.hubungkanUSB = connectUSB;
window.disconnectUSB = disconnectUSB;
window.sendSerialCommand = sendSerialCommand;

// Petakan status kabin (AMAN / WASPADA / BAHAYA) ke warna & label tampilan.
const STATUS_META = {
  AMAN: {
    label: 'AMAN',
    valueClass: 'text-2xl font-extrabold text-emerald-600',
    pillClass: 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700',
    pillText: 'Udara kabin bersih',
    arrowClass: 'text-xs font-bold text-emerald-600',
    arrowText: '\u25CF OK',
    alert: false
  },
  WASPADA: {
    label: 'WASPADA',
    valueClass: 'text-2xl font-extrabold text-amber-600',
    pillClass: 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-50 text-amber-700',
    pillText: 'Kualitas udara menurun',
    arrowClass: 'text-xs font-bold text-amber-600',
    arrowText: '\u25B2 WARN',
    alert: true
  },
  BAHAYA: {
    label: 'BAHAYA',
    valueClass: 'text-2xl font-extrabold text-rose-600',
    pillClass: 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-50 text-rose-700',
    pillText: 'Gas berbahaya terdeteksi!',
    arrowClass: 'text-xs font-bold text-rose-600',
    arrowText: '\u25B2 ALERT',
    alert: true
  }
};

function resolveReadingStatus(reading) {
  const sensors = reading?.sensors || {};
  let status = 'AMAN';
  for (const meta of SENSORS_META) {
    const val = Number(sensors[meta.key] || 0);
    if (val >= meta.danger) {
      return 'BAHAYA';
    }
    if (val >= meta.warn) {
      status = 'WASPADA';
    }
  }
  // Status selalu dihitung ulang dari nilai sensor, bukan dari label bawaan
  // perangkat/bridge. Ini mencegah label BAHAYA/WASPADA "menempel" padahal gas
  // sudah turun, dan membuat ambang WASPADA/Bahaya di kartu sensor ikut konsisten.
  return status;
}

function formatDuration(totalSeconds) {
  const safeSec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = String(Math.floor(safeSec / 3600)).padStart(2, '0');
  const minutes = String(Math.floor((safeSec % 3600) / 60)).padStart(2, '0');
  const seconds = String(safeSec % 60).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

function formatDateTime(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString || '-';
  }
  return date.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function formatTimeOnly(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString || '-';
  }
  return date.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function makeReadingKey(reading) {
  return `${reading.timestamp}|${reading.device || 'CABIN_NOSE_V4'}`;
}

function getActiveSessionElapsedSeconds() {
  let totalMs = activeSession.elapsedMs;
  if (activeSession.state === 'recording' && activeSession.segmentStartedMs > 0) {
    totalMs += Date.now() - activeSession.segmentStartedMs;
  }
  return Math.floor(totalMs / 1000);
}

function loadLocalSessions() {
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveLocalSessions(sessions) {
  try {
    localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
  } catch (_) {}
}

function mergeSessionsLists(serverList, localList) {
  const byId = new Map();
  for (const session of [...localList, ...serverList]) {
    if (session && session.id && Array.isArray(session.readings)) {
      byId.set(session.id, session);
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0)
  );
}

function refreshChartFromHistory(historyList) {
  if (!gasChart) {
    const badge = document.getElementById('gasTrendSampleCount');
    if (badge) badge.textContent = 'Chart.js gagal dimuat';
    return;
  }

  // Buang record rusak agar satu data cacat tidak menghentikan seluruh update grafik.
  const valid = (Array.isArray(historyList) ? historyList : []).filter(
    d => d && d.sensors && Number.isFinite(new Date(d.timestamp).getTime())
  );
  const num = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };

  // Nilai saturasi diredam (max 5000) agar satu angka ekstrem tidak membuat
  // enam garis tampak rata di dasar sumbu Y.
  const clampValue = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, 5000);
  };

  gasChart.data.labels = valid.map(d =>
    new Date(d.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );
  gasChart.data.datasets[0].data = valid.map(d => clampValue(num(d.sensors.mq2_asap_ppm)));
  gasChart.data.datasets[1].data = valid.map(d => clampValue(num(d.sensors.mq7_co_ppm)));
  gasChart.data.datasets[2].data = valid.map(d => clampValue(num(d.sensors.mq135_voc_ppm)));
  gasChart.data.datasets[3].data = valid.map(d => clampValue(num(d.sensors.mq3_alkohol_mgl) * 100));
  gasChart.data.datasets[4].data = valid.map(d => clampValue(num(d.sensors.mq9_hidrokarbon_ppm)));
  gasChart.data.datasets[5].data = valid.map(d => clampValue(num(d.sensors.mq4_metana_ppm)));
  gasChart.update('none');

  const sampleBadge = document.getElementById('gasTrendSampleCount');
  if (sampleBadge) sampleBadge.textContent = `${valid.length} sampel terakhir`;
}

function renderSensorCards(sensorsData = {}) {
  const overviewEl = document.getElementById('sensorGridOverview');
  if (overviewEl) {
    overviewEl.innerHTML = SENSORS_META.map(m => {
      const val = Number(sensorsData[m.key] || 0);
      let dotClass = 'bg-emerald-500';
      let boxClass = 'bg-slate-50/80 border-slate-200/70';
      if (val >= m.danger) {
        dotClass = 'bg-rose-500';
        boxClass = 'bg-rose-50 border-rose-200';
      } else if (val >= m.warn) {
        dotClass = 'bg-amber-500';
        boxClass = 'bg-amber-50 border-amber-200';
      }
      return `
        <div class="rounded-xl px-2.5 py-2 border ${boxClass}">
          <div class="flex items-center justify-between gap-1">
            <span class="text-[10px] font-bold text-slate-500 mono">${m.code}</span>
            <span class="w-1.5 h-1.5 rounded-full ${dotClass}"></span>
          </div>
          <div class="mt-0.5 flex items-baseline gap-1">
            <span class="text-sm font-extrabold text-slate-900 mono">${val.toFixed(m.dec)}</span>
            <span class="text-[10px] text-slate-400">${m.unit}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  const fullEl = document.getElementById('sensorGridFull');
  if (!fullEl) return;

  const filterText = (document.getElementById('searchInput')?.value || '').toLowerCase();
  fullEl.innerHTML = SENSORS_META.filter(m =>
    m.code.toLowerCase().includes(filterText) || m.name.toLowerCase().includes(filterText)
  ).map(m => {
    const val = Number(sensorsData[m.key] || 0);
    const pct = Math.min(100, Math.max(0, (val / m.max) * 100));

    let badgeClass = 'bg-emerald-50 text-emerald-700';
    let badgeText = 'Aman';
    if (val >= m.danger) {
      badgeClass = 'bg-rose-50 text-rose-700';
      badgeText = 'Bahaya';
    } else if (val >= m.warn) {
      badgeClass = 'bg-amber-50 text-amber-700';
      badgeText = 'Waspada';
    }

    return `
      <div class="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-2xs hover:border-blue-300 transition">
        <div class="flex items-center justify-between">
          <span class="text-xs font-extrabold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 mono">${m.code}</span>
          <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${badgeClass}">${badgeText}</span>
        </div>
        <div class="mt-3">
          <div class="text-xs font-semibold text-slate-700">${m.name}</div>
          <div class="text-[11px] text-slate-400 mono mt-0.5">${m.slot}</div>
        </div>
        <div class="mt-4 flex items-baseline gap-1.5">
          <span class="text-2xl font-extrabold text-slate-900 mono">${val.toFixed(m.dec)}</span>
          <span class="text-xs font-semibold text-slate-400">${m.unit}</span>
        </div>
        <div class="w-full bg-slate-100 h-2 rounded-full mt-3 overflow-hidden">
          <div class="h-full rounded-full transition-all duration-500" style="width:${pct}%; background-color:${m.color}"></div>
        </div>
        <div class="flex justify-between text-[10px] text-slate-400 mt-1.5 mono">
          <span>Waspada: ${m.warn}</span>
          <span>Bahaya: ${m.danger} ${m.unit}</span>
        </div>
      </div>
    `;
  }).join('');
}

function filterSensors() {
  const latest = cachedHistory.length ? cachedHistory[cachedHistory.length - 1].sensors : {};
  renderSensorCards(latest);
}

// Transisi fase otomatis sesuai perintah firmware Cabin-Nose v4 ('on' + 'b' -> 'p' -> 'r' -> 'i' + 'off')
function advanceProtocolPhaseIfNeeded(elapsedSec) {
  if (activeSession.state !== 'recording') return;

  const tBase = PROTOCOL_DURATIONS.baseline;
  const tPaparan = tBase + PROTOCOL_DURATIONS.paparan;
  const tTotal = tPaparan + PROTOCOL_DURATIONS.recovery;

  if (elapsedSec < tBase) {
    usbSerial.phaseRemainingSec = tBase - elapsedSec;
    if (usbSerial.phase !== 'baseline') {
      usbSerial.phase = 'baseline';
      sendSerialCommand('on');
      sendSerialCommand('b');
    }
  } else if (elapsedSec < tPaparan) {
    usbSerial.phaseRemainingSec = tPaparan - elapsedSec;
    if (usbSerial.phase !== 'paparan') {
      usbSerial.phase = 'paparan';
      if (usbSerial.connected) sendSerialCommand('p');
    }
  } else if (elapsedSec < tTotal) {
    usbSerial.phaseRemainingSec = tTotal - elapsedSec;
    if (usbSerial.phase !== 'recovery') {
      usbSerial.phase = 'recovery';
      if (usbSerial.connected) sendSerialCommand('r');
    }
  } else if (usbSerial.phase !== 'selesai') {
    usbSerial.phase = 'selesai';
    usbSerial.phaseRemainingSec = 0;
    if (usbSerial.connected) {
      sendSerialCommand('i');
      sendSerialCommand('off');
    }
  }
}

function updateSessionUI() {
  const elapsedSec = getActiveSessionElapsedSeconds();
  advanceProtocolPhaseIfNeeded(elapsedSec);

  const formattedTime = formatDuration(elapsedSec);
  const sampleCount = activeSession.readings.length;

  const timerDisplay = document.getElementById('sessionTimerDisplay');
  const sampleDisplay = document.getElementById('sessionSampleCount');
  const stateBadge = document.getElementById('sessionStateBadge');
  const stateDot = document.getElementById('sessionStateDot');
  const stateText = document.getElementById('sessionStateText');
  const startBtn = document.getElementById('btnSessionStart');
  const startBtnText = document.getElementById('btnSessionStartText');
  const pauseBtn = document.getElementById('btnSessionPause');
  const stopBtn = document.getElementById('btnSessionStop');
  const nameInput = document.getElementById('sessionNameInput');

  const kpiState = document.getElementById('kpiSessionState');
  const kpiDuration = document.getElementById('kpiSessionDuration');
  const kpiPill = document.getElementById('kpiSessionPill');

  if (timerDisplay) timerDisplay.textContent = formattedTime;
  if (sampleDisplay) sampleDisplay.textContent = String(sampleCount);
  if (kpiDuration) kpiDuration.textContent = formattedTime;

  if (activeSession.state === 'recording') {
    const faseInfo = usbSerial.connected
      ? ` • ${usbSerial.phase.toUpperCase()} (${usbSerial.phaseRemainingSec}s)`
      : '';
    if (stateBadge) stateBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
    if (stateDot) stateDot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse';
    if (stateText) stateText.textContent = `Merekam Sesi${faseInfo}`;
    if (startBtn) startBtn.disabled = true;
    if (startBtnText) startBtnText.textContent = 'Start';
    if (pauseBtn) pauseBtn.disabled = false;
    if (stopBtn) stopBtn.disabled = false;
    if (nameInput) nameInput.disabled = false;

    if (kpiState) {
      kpiState.textContent = usbSerial.connected ? usbSerial.phase.toUpperCase() : 'MEREKAM';
      kpiState.className = 'text-2xl font-extrabold text-emerald-600';
    }
    if (kpiPill) {
      kpiPill.className = 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700';
      kpiPill.textContent = `${sampleCount} sampel terekam${faseInfo}`;
    }
  } else if (activeSession.state === 'paused') {
    if (stateBadge) stateBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200';
    if (stateDot) stateDot.className = 'w-1.5 h-1.5 rounded-full bg-amber-500';
    if (stateText) stateText.textContent = 'Dijeda';
    if (startBtn) startBtn.disabled = false;
    if (startBtnText) startBtnText.textContent = 'Lanjutkan';
    if (pauseBtn) pauseBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = false;
    if (nameInput) nameInput.disabled = false;

    if (kpiState) {
      kpiState.textContent = 'DIJEDA';
      kpiState.className = 'text-2xl font-extrabold text-amber-600';
    }
    if (kpiPill) {
      kpiPill.className = 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-50 text-amber-700';
      kpiPill.textContent = `${sampleCount} sampel sementara tersimpan`;
    }
  } else {
    if (stateBadge) stateBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600';
    if (stateDot) stateDot.className = 'w-1.5 h-1.5 rounded-full bg-slate-400';
    if (stateText) stateText.textContent = 'Belum Dimulai';
    if (startBtn) startBtn.disabled = false;
    if (startBtnText) startBtnText.textContent = 'Start';
    if (pauseBtn) pauseBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = true;
    if (nameInput) nameInput.disabled = false;

    if (kpiState) {
      kpiState.textContent = 'SIAP';
      kpiState.className = 'text-2xl font-extrabold text-slate-900';
    }
    if (kpiPill) {
      kpiPill.className = 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-600';
      kpiPill.textContent = `${savedSessions.length} sesi tersimpan di riwayat`;
    }
  }
}

function startSessionTimer() {
  if (activeSession.timerId) {
    clearInterval(activeSession.timerId);
  }
  activeSession.timerId = setInterval(updateSessionUI, 1000);
}

function stopSessionTimer() {
  if (activeSession.timerId) {
    clearInterval(activeSession.timerId);
    activeSession.timerId = null;
  }
}

function captureReadingsIntoSession(historyList) {
  if (activeSession.state !== 'recording' || !Array.isArray(historyList) || !historyList.length) {
    return;
  }

  let added = false;
  for (const item of historyList) {
    if (!item || !item.timestamp || !item.sensors) continue;
    const itemMs = new Date(item.timestamp).getTime();
    if (Number.isFinite(itemMs) && itemMs < activeSession.segmentStartedMs - 500) {
      continue;
    }
    const key = makeReadingKey(item);
    if (!activeSession.capturedKeys.has(key)) {
      activeSession.capturedKeys.add(key);
      activeSession.readings.push({
        timestamp: item.timestamp,
        device: item.device || 'CABIN_NOSE_V4',
        status: resolveReadingStatus(item),
        fase: item.fase || usbSerial.phase,
        sensors: { ...item.sensors }
      });
      added = true;
    }
  }

  if (added) {
    updateSessionUI();
  }
}

function startSession() {
  const nameInput = document.getElementById('sessionNameInput');
  if (activeSession.state === 'idle') {
    const now = new Date();
    activeSession.startedAt = now.toISOString();
    activeSession.elapsedMs = 0;
    activeSession.readings = [];
    activeSession.capturedKeys = new Set();
    activeSession.name = (nameInput?.value || '').trim();
    usbSerial.phase = 'idle';

    if (latestReadingCache) {
      const initialKey = makeReadingKey(latestReadingCache);
      activeSession.capturedKeys.add(initialKey);
      activeSession.readings.push({
        timestamp: latestReadingCache.timestamp,
        device: latestReadingCache.device || 'CABIN_NOSE_V4',
        status: resolveReadingStatus(latestReadingCache),
        fase: 'baseline',
        sensors: { ...latestReadingCache.sensors }
      });
    }
  } else if (activeSession.state === 'paused') {
    activeSession.name = (nameInput?.value || '').trim() || activeSession.name;
  } else {
    return;
  }

  activeSession.state = 'recording';
  activeSession.segmentStartedMs = Date.now();
  startSessionTimer();
  updateSessionUI();
}

function pauseSession() {
  if (activeSession.state !== 'recording') {
    return;
  }
  activeSession.elapsedMs += Date.now() - activeSession.segmentStartedMs;
  activeSession.segmentStartedMs = 0;
  activeSession.state = 'paused';
  stopSessionTimer();
  updateSessionUI();
}

async function persistSessionRecord(sessionPayload) {
  const base = getApiBase();
  let storedSession = {
    ...sessionPayload,
    sampleCount: sessionPayload.readings.length
  };

  try {
    const res = await fetch(`${base}/api/cabin-nose/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionPayload)
    });
    if (res.ok) {
      const body = await res.json();
      if (body && body.data) {
        storedSession = body.data;
      }
    }
  } catch (err) {
    console.warn('Server sesi tidak terjangkau, menyimpan ke penyimpanan lokal browser:', err.message);
  }

  savedSessions = mergeSessionsLists([storedSession], savedSessions);
  saveLocalSessions(savedSessions);
  renderSessionsTable();
  return storedSession;
}

async function stopSession() {
  if (activeSession.state === 'idle') {
    return;
  }

  if (activeSession.state === 'recording') {
    activeSession.elapsedMs += Date.now() - activeSession.segmentStartedMs;
  }
  stopSessionTimer();

  if (usbSerial.connected) {
    usbSerial.phase = 'idle';
    usbSerial.phaseRemainingSec = 0;
    sendSerialCommand('i');
    sendSerialCommand('off');
  }

  const nameInput = document.getElementById('sessionNameInput');
  const customName = (nameInput?.value || activeSession.name || '').trim();
  const readingsToSave = [...activeSession.readings];
  const startedAt = activeSession.startedAt || new Date().toISOString();
  const endedAt = new Date().toISOString();
  const durationSec = Math.max(0, Math.round(activeSession.elapsedMs / 1000));

  activeSession.state = 'idle';
  activeSession.name = '';
  activeSession.startedAt = null;
  activeSession.segmentStartedMs = 0;
  activeSession.elapsedMs = 0;
  activeSession.readings = [];
  activeSession.capturedKeys = new Set();
  if (nameInput) nameInput.value = '';

  if (readingsToSave.length === 0) {
    updateSessionUI();
    alert('Sesi dihentikan, tetapi belum ada data sensor yang masuk selama sesi berlangsung.');
    return;
  }

  const defaultName = `Sesi ${savedSessions.length + 1} (${formatDateTime(startedAt)})`;
  const sessionPayload = {
    id: `ses_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: customName || defaultName,
    device: readingsToSave[readingsToSave.length - 1].device || 'CABIN_NOSE_V4',
    source: 'recorded',
    startedAt,
    endedAt,
    durationSec,
    readings: readingsToSave
  };

  const saved = await persistSessionRecord(sessionPayload);
  updateSessionUI();
  switchTab('logs');
  viewSessionDetail(saved.id);
}

function updateDashboardUI(latest, history) {
  if (!latest || !latest.sensors) return;

  // Semua nilai dinormalisasi ke angka agar satu field kosong tidak melempar
  // TypeError yang menghentikan seluruh render (termasuk grafik).
  const num = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  const s = {
    mq2_asap_ppm: num(latest.sensors.mq2_asap_ppm),
    mq3_alkohol_mgl: num(latest.sensors.mq3_alkohol_mgl),
    mq135_voc_ppm: num(latest.sensors.mq135_voc_ppm),
    mq7_co_ppm: num(latest.sensors.mq7_co_ppm),
    mq9_hidrokarbon_ppm: num(latest.sensors.mq9_hidrokarbon_ppm),
    mq4_metana_ppm: num(latest.sensors.mq4_metana_ppm)
  };
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };

  latestReadingCache = { ...latest, sensors: s };
  const syncTime = new Date(latest.timestamp);
  setText('lastSyncClock', Number.isNaN(syncTime.getTime())
    ? '--:--:--'
    : syncTime.toLocaleTimeString('id-ID'));

  setText('subCO', s.mq7_co_ppm.toFixed(1));
  setText('subVOC', s.mq135_voc_ppm.toFixed(3));
  setText('vocLiveValue', `VOC: ${s.mq135_voc_ppm.toFixed(3)} PPM`);

  const statusEl = document.getElementById('kpiStatusValue');
  const pillEl = document.getElementById('kpiStatusPill');
  const arrowEl = document.getElementById('kpiStatusArrow');
  const alertDot = document.getElementById('alertIndicator');
  const statusKey = resolveReadingStatus({ sensors: s, status: latest.status });
  const statusMeta = STATUS_META[statusKey];

  if (statusEl) {
    statusEl.textContent = statusMeta.label;
    statusEl.className = statusMeta.valueClass;
  }
  if (pillEl) {
    pillEl.className = statusMeta.pillClass;
    pillEl.textContent = statusMeta.pillText;
  }
  if (arrowEl) {
    arrowEl.className = statusMeta.arrowClass;
    arrowEl.textContent = statusMeta.arrowText;
  }
  if (alertDot) {
    alertDot.classList.toggle('hidden', !statusMeta.alert);
  }

  setText('kpiActiveCount', '6');
  setText('kpiActivePct', '100%');
  const healthBadge = document.getElementById('kpiSensorHealthBadge');
  if (healthBadge) {
    healthBadge.className = 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700';
    healthBadge.textContent = 'Semua Sensor Aktif';
  }

  const dominant = SENSORS_META.reduce((best, meta) => {
    const val = s[meta.key] || 0;
    const ratio = val / meta.danger;
    return ratio > best.ratio ? { meta, val, ratio } : best;
  }, { meta: SENSORS_META[0], val: s[SENSORS_META[0].key] || 0, ratio: -1 });

  setText('kpiPeakVal', dominant.val.toFixed(dominant.meta.dec));
  setText('kpiPeakUnit', dominant.meta.unit);
  setText('kpiPeakSensor', `Dominan: ${dominant.meta.code} (${dominant.meta.name})`);
  setText('subAlc', s.mq3_alkohol_mgl.toFixed(3));
  setText('subCH4', s.mq4_metana_ppm.toFixed(1));

  const safeHistory = Array.isArray(history) ? history : [];
  setText('kpiPacketCount', String(safeHistory.length));
  setText('subLPG', s.mq2_asap_ppm.toFixed(1));
  setText('subHC', s.mq9_hidrokarbon_ppm.toFixed(1));
  setText('subSessionSamples', String(safeHistory.length));
  setText('subSessionSource', statusMeta.label);

  renderSensorCards(s);
}

function getValidLiveReadings(historyList) {
  return (Array.isArray(historyList) ? historyList : []).filter(item => item && item.sensors);
}

function recomputeLiveSelection(historyList) {
  const valid = getValidLiveReadings(historyList);
  const validKeys = new Set(valid.map(makeReadingKey));

  if (liveSelection.mode === 'all') {
    liveSelection.keys = validKeys;
    return valid;
  }

  if (liveSelection.mode === '5m' || liveSelection.mode === '15m') {
    const minutes = liveSelection.mode === '5m' ? 5 : 15;
    const refMs = getLatestTimestampMs(valid);
    liveSelection.keys = new Set(
      valid
        .filter(item => isWithinLastMinutes(item.timestamp, refMs, minutes))
        .map(makeReadingKey)
    );
    return valid;
  }

  liveSelection.keys = new Set(
    Array.from(liveSelection.keys).filter(key => validKeys.has(key))
  );
  return valid;
}

function syncLiveSelectionUI(totalCount) {
  const selectedCount = liveSelection.keys.size;
  const selectAllEl = document.getElementById('liveSelectAll');
  if (selectAllEl) {
    selectAllEl.checked = totalCount > 0 && selectedCount === totalCount;
    selectAllEl.indeterminate = selectedCount > 0 && selectedCount < totalCount;
  }

  const exportBtn = document.getElementById('btnExportLiveCSV');
  if (exportBtn) {
    exportBtn.textContent = `Export CSV (${selectedCount})`;
    exportBtn.disabled = selectedCount === 0;
  }

  updatePresetButtons(
    'livePreset',
    liveSelection.mode,
    'px-2 py-1 rounded-md bg-white text-slate-900 shadow-2xs transition',
    'px-2 py-1 rounded-md text-slate-600 hover:text-slate-900 transition'
  );
}

function selectLivePreset(mode) {
  liveSelection.mode = mode;
  updateLogsAndActivities(cachedHistory);
}

function toggleSelectAllLive(checked) {
  const valid = getValidLiveReadings(cachedHistory);
  if (checked) {
    liveSelection.mode = 'all';
    liveSelection.keys = new Set(valid.map(makeReadingKey));
  } else {
    liveSelection.mode = 'custom';
    liveSelection.keys = new Set();
  }
  document.querySelectorAll('#logsTableBody input[data-live-key]').forEach(cb => {
    cb.checked = checked;
  });
  syncLiveSelectionUI(valid.length);
}

function toggleLiveRowSelection(key, checked) {
  liveSelection.mode = 'custom';
  if (checked) liveSelection.keys.add(key);
  else liveSelection.keys.delete(key);
  syncLiveSelectionUI(getValidLiveReadings(cachedHistory).length);
}

function updateLogsAndActivities(history) {
  const reversed = getValidLiveReadings(history).slice().reverse();
  const actEl = document.getElementById('recentActivityList');
  const logsEl = document.getElementById('logsTableBody');

  recomputeLiveSelection(history);

  if (reversed.length === 0) {
    if (actEl) {
      actEl.innerHTML = `
        <div class="text-center py-10 text-xs text-slate-400">
          Belum ada aktivitas sensor yang tercatat.
        </div>
      `;
    }
    if (logsEl) {
      logsEl.innerHTML = `
        <tr><td colspan="10" class="py-8 text-center text-slate-400">Belum ada data log.</td></tr>
      `;
    }
    syncLiveSelectionUI(0);
    return;
  }

  if (actEl) {
    actEl.innerHTML = reversed.slice(0, 6).map(item => {
      if (!item || !item.sensors) return '';
      const statusKey = resolveReadingStatus(item);
      let dotColor = 'bg-emerald-500';
      let title = `Pembacaan Normal (${escapeHtml(item.device)})`;
      if (statusKey === 'BAHAYA') {
        dotColor = 'bg-rose-500';
        title = 'Peringatan Bahaya: Gas Tinggi!';
      } else if (statusKey === 'WASPADA') {
        dotColor = 'bg-amber-500';
        title = 'Waspada: Udara Kabin Menurun';
      }
      const timeStr = formatTimeOnly(item.timestamp);
      const summaryCo = Number(item.sensors.mq7_co_ppm || 0);
      const summaryVoc = Number(item.sensors.mq135_voc_ppm || 0);
      const summary = `CO: ${summaryCo.toFixed(1)} ppm • VOC: ${summaryVoc.toFixed(3)} ppm`;

      return `
        <div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 last:border-0">
          <div class="flex items-start gap-3 min-w-0">
            <span class="w-2.5 h-2.5 rounded-full ${dotColor} mt-1.5 shrink-0"></span>
            <div class="min-w-0">
              <p class="text-xs font-bold text-slate-800 truncate">${title}</p>
              <p class="text-[11px] text-slate-400 truncate mt-0.5 mono">${summary}</p>
            </div>
          </div>
          <span class="text-[11px] text-slate-400 mono shrink-0">${timeStr}</span>
        </div>
      `;
    }).join('');
  }

  if (logsEl) {
    logsEl.innerHTML = reversed.map(item => {
      const key = makeReadingKey(item);
      const checkedAttr = liveSelection.keys.has(key) ? 'checked' : '';
      const statusKey = resolveReadingStatus(item);
      const badge = statusKey === 'BAHAYA'
        ? 'bg-rose-50 text-rose-700'
        : statusKey === 'WASPADA'
        ? 'bg-amber-50 text-amber-700'
        : 'bg-emerald-50 text-emerald-700';

      return `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-4">
            <input
              type="checkbox"
              data-live-key="${escapeHtml(key)}"
              ${checkedAttr}
              onchange="toggleLiveRowSelection(this.dataset.liveKey, this.checked)"
              aria-label="Pilih baris ${escapeHtml(formatTimeOnly(item.timestamp))}"
              class="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
            />
          </td>
          <td class="py-2.5 px-4 text-slate-500 whitespace-nowrap">${formatTimeOnly(item.timestamp)}</td>
          <td class="py-2.5 px-4 text-slate-700 whitespace-nowrap">${escapeHtml(item.device)}</td>
          <td class="py-2.5 px-4"><span class="px-2 py-0.5 rounded font-bold text-[11px] ${badge}">${statusKey}</span></td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq2_asap_ppm || 0).toFixed(1)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq3_alkohol_mgl || 0).toFixed(3)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq135_voc_ppm || 0).toFixed(3)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq7_co_ppm || 0).toFixed(1)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq9_hidrokarbon_ppm || 0).toFixed(1)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq4_metana_ppm || 0).toFixed(1)}</td>
        </tr>
      `;
    }).join('');
  }

  syncLiveSelectionUI(reversed.length);
}

// ==================== RIWAYAT SESI & DETAIL ====================
async function fetchSessions() {
  const base = getApiBase();
  const localList = loadLocalSessions();
  try {
    const res = await fetch(`${base}/api/cabin-nose/sessions`);
    if (res.ok) {
      const serverList = await res.json();
      savedSessions = mergeSessionsLists(serverList, localList);
      saveLocalSessions(savedSessions);
    } else {
      savedSessions = localList;
    }
  } catch (_) {
    savedSessions = localList;
  }

  renderSessionsTable();
  updateSessionUI();
}

function syncSessionsListSelectionUI() {
  const validIds = new Set(savedSessions.map(s => s.id));
  for (const id of Array.from(selectedSessionIds)) {
    if (!validIds.has(id)) selectedSessionIds.delete(id);
  }

  const total = savedSessions.length;
  const count = selectedSessionIds.size;

  const selectAllEl = document.getElementById('sessionsListSelectAll');
  if (selectAllEl) {
    selectAllEl.checked = total > 0 && count === total;
    selectAllEl.indeterminate = count > 0 && count < total;
  }

  const batchBtn = document.getElementById('btnExportSessionsBatch');
  if (batchBtn) {
    batchBtn.textContent = `Export CSV (${count})`;
    batchBtn.disabled = count === 0;
  }
}

function toggleSelectAllSessionsList(checked) {
  selectedSessionIds.clear();
  if (checked) {
    savedSessions.forEach(s => selectedSessionIds.add(s.id));
  }
  document.querySelectorAll('#sessionsTableBody input[data-session-id]').forEach(cb => {
    cb.checked = checked;
  });
  syncSessionsListSelectionUI();
}

function toggleSessionListSelection(sessionId, checked) {
  if (checked) selectedSessionIds.add(sessionId);
  else selectedSessionIds.delete(sessionId);
  syncSessionsListSelectionUI();
}

function renderSessionsTable() {
  const tbody = document.getElementById('sessionsTableBody');
  if (!tbody) return;

  if (!savedSessions.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="py-8 text-center text-slate-400">Belum ada sesi tersimpan. Mulai sesi atau upload file CSV/JSON.</td></tr>';
    syncSessionsListSelectionUI();
    return;
  }

  tbody.innerHTML = savedSessions.map(session => {
    const isSelected = session.id === selectedSessionId;
    const isChecked = selectedSessionIds.has(session.id) ? 'checked' : '';
    const sourceBadge = session.source === 'imported'
      ? '<span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-50 text-indigo-700">Import</span>'
      : '<span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700">Rekaman</span>';

    return `
      <tr class="${isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50'} transition">
        <td class="py-3 px-4">
          <input
            type="checkbox"
            data-session-id="${escapeHtml(session.id)}"
            ${isChecked}
            onchange="toggleSessionListSelection(this.dataset.sessionId, this.checked)"
            aria-label="Pilih sesi ${escapeHtml(session.name)}"
            class="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
          />
        </td>
        <td class="py-3 px-4 font-semibold text-slate-800 whitespace-nowrap">${escapeHtml(session.name)}</td>
        <td class="py-3 px-4 whitespace-nowrap">${sourceBadge}</td>
        <td class="py-3 px-4 mono text-slate-600 whitespace-nowrap">${escapeHtml(session.device || 'CABIN_NOSE_V4')}</td>
        <td class="py-3 px-4 mono text-slate-500 whitespace-nowrap">${escapeHtml(formatDateTime(session.startedAt))}</td>
        <td class="py-3 px-4 mono text-slate-600 whitespace-nowrap">${formatDuration(session.durationSec)}</td>
        <td class="py-3 px-4 mono font-semibold text-slate-700 whitespace-nowrap">${session.readings.length} sampel</td>
        <td class="py-3 px-4 whitespace-nowrap text-right">
          <div class="inline-flex items-center gap-1.5">
            <button type="button" onclick="viewSessionDetail('${escapeHtml(session.id)}')" class="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold text-[11px] transition">Detail</button>
            <button type="button" onclick="deleteSession('${escapeHtml(session.id)}')" class="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 font-semibold text-[11px] transition">Hapus</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  syncSessionsListSelectionUI();
}

function getValidSessionReadings(session) {
  return (Array.isArray(session?.readings) ? session.readings : []).filter(item => item && item.sensors);
}

function recomputeSessionSelection(readings) {
  if (sessionSelection.mode === 'all') {
    sessionSelection.indices = new Set(readings.map((_, idx) => idx));
    return;
  }

  if (sessionSelection.mode === '5m' || sessionSelection.mode === '15m') {
    const minutes = sessionSelection.mode === '5m' ? 5 : 15;
    const refMs = getLatestTimestampMs(readings);
    sessionSelection.indices = new Set(
      readings
        .map((item, idx) => (isWithinLastMinutes(item.timestamp, refMs, minutes) ? idx : -1))
        .filter(idx => idx >= 0)
    );
    return;
  }

  sessionSelection.indices = new Set(
    Array.from(sessionSelection.indices).filter(idx => idx >= 0 && idx < readings.length)
  );
}

function syncSessionSelectionUI(totalCount) {
  const selectedCount = sessionSelection.indices.size;
  const selectAllEl = document.getElementById('sessionSelectAll');
  if (selectAllEl) {
    selectAllEl.checked = totalCount > 0 && selectedCount === totalCount;
    selectAllEl.indeterminate = selectedCount > 0 && selectedCount < totalCount;
  }

  const exportBtn = document.getElementById('btnExportSelectedSession');
  if (exportBtn) {
    exportBtn.textContent = `Export CSV (${selectedCount})`;
    exportBtn.disabled = selectedCount === 0;
  }

  updatePresetButtons(
    'sessionPreset',
    sessionSelection.mode,
    'px-2 py-1 rounded-md bg-blue-600 text-white transition',
    'px-2 py-1 rounded-md text-slate-600 hover:bg-slate-100 transition'
  );
}

function selectSessionPreset(mode) {
  const session = savedSessions.find(item => item.id === selectedSessionId);
  if (!session) return;
  const readings = getValidSessionReadings(session);
  sessionSelection.mode = mode;
  recomputeSessionSelection(readings);
  document.querySelectorAll('#sessionDetailTableBody input[data-session-idx]').forEach(cb => {
    cb.checked = sessionSelection.indices.has(Number(cb.dataset.sessionIdx));
  });
  syncSessionSelectionUI(readings.length);
}

function toggleSelectAllSession(checked) {
  const session = savedSessions.find(item => item.id === selectedSessionId);
  const readings = getValidSessionReadings(session);
  if (checked) {
    sessionSelection.mode = 'all';
    sessionSelection.indices = new Set(readings.map((_, idx) => idx));
  } else {
    sessionSelection.mode = 'custom';
    sessionSelection.indices = new Set();
  }
  document.querySelectorAll('#sessionDetailTableBody input[data-session-idx]').forEach(cb => {
    cb.checked = checked;
  });
  syncSessionSelectionUI(readings.length);
}

function toggleSessionRowSelection(idx, checked) {
  const session = savedSessions.find(item => item.id === selectedSessionId);
  const totalCount = getValidSessionReadings(session).length;
  sessionSelection.mode = 'custom';
  if (checked) sessionSelection.indices.add(idx);
  else sessionSelection.indices.delete(idx);
  syncSessionSelectionUI(totalCount);
}

function viewSessionDetail(sessionId) {
  const session = savedSessions.find(item => item.id === sessionId);
  const panel = document.getElementById('sessionDetailPanel');
  if (!session || !panel) return;

  selectedSessionId = session.id;
  sessionSelection.mode = 'all';
  renderSessionsTable();

  document.getElementById('sessionDetailTitle').textContent = session.name;
  const badge = document.getElementById('sessionDetailBadge');
  if (session.source === 'imported') {
    badge.className = 'px-2 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-100 text-indigo-700';
    badge.textContent = 'Import File';
  } else {
    badge.className = 'px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-100 text-emerald-700';
    badge.textContent = 'Rekaman Sesi';
  }

  document.getElementById('sessionDetailMeta').textContent =
    `${session.device || 'CABIN_NOSE_V4'} • ${formatDateTime(session.startedAt)} - ${formatDateTime(session.endedAt)} • Durasi ${formatDuration(session.durationSec)} • ${session.readings.length} sampel`;

  const summaryContainer = document.getElementById('sessionDetailSummary');
  summaryContainer.innerHTML = SENSORS_META.map(meta => {
    const values = session.readings.map(r => Number(r.sensors?.[meta.key] || 0));
    const avg = values.length ? values.reduce((acc, v) => acc + v, 0) / values.length : 0;
    const peak = values.length ? Math.max(...values) : 0;
    return `
      <div class="bg-white rounded-xl p-3 border border-slate-200/80">
        <div class="text-[11px] font-bold text-slate-700 mono">${meta.code}</div>
        <div class="text-[10px] text-slate-400 truncate">${meta.name}</div>
        <div class="mt-2 flex items-baseline justify-between text-[11px] mono">
          <span class="text-slate-500">Avg: <strong class="text-slate-800">${avg.toFixed(meta.dec)}</strong></span>
          <span class="text-slate-500">Max: <strong class="text-blue-600">${peak.toFixed(meta.dec)}</strong></span>
        </div>
      </div>
    `;
  }).join('');

  const detailBody = document.getElementById('sessionDetailTableBody');
  const detailReadings = getValidSessionReadings(session);
  recomputeSessionSelection(detailReadings);

  detailBody.innerHTML = detailReadings.length
    ? detailReadings.map((item, idx) => {
        const checkedAttr = sessionSelection.indices.has(idx) ? 'checked' : '';
        const statusKey = resolveReadingStatus(item);
        const badgeClass = statusKey === 'BAHAYA'
          ? 'bg-rose-50 text-rose-700'
          : statusKey === 'WASPADA'
          ? 'bg-amber-50 text-amber-700'
          : 'bg-emerald-50 text-emerald-700';
        return `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-4">
            <input
              type="checkbox"
              data-session-idx="${idx}"
              ${checkedAttr}
              onchange="toggleSessionRowSelection(Number(this.dataset.sessionIdx), this.checked)"
              aria-label="Pilih sampel sesi #${idx + 1}"
              class="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
            />
          </td>
          <td class="py-2.5 px-4 text-slate-400">${idx + 1}</td>
          <td class="py-2.5 px-4 text-slate-500 whitespace-nowrap">${escapeHtml(formatDateTime(item.timestamp))}</td>
          <td class="py-2.5 px-4 text-slate-700 whitespace-nowrap">${escapeHtml(item.device || session.device || 'CABIN_NOSE_V4')}</td>
          <td class="py-2.5 px-4"><span class="px-2 py-0.5 rounded font-bold text-[11px] ${badgeClass}">${statusKey}</span></td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq2_asap_ppm || 0).toFixed(1)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq3_alkohol_mgl || 0).toFixed(3)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq135_voc_ppm || 0).toFixed(3)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq7_co_ppm || 0).toFixed(1)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq9_hidrokarbon_ppm || 0).toFixed(1)}</td>
          <td class="py-2.5 px-4">${Number(item.sensors.mq4_metana_ppm || 0).toFixed(1)}</td>
        </tr>
        `;
      }).join('')
    : '<tr><td colspan="11" class="py-8 text-center text-slate-400">Tidak ada pembacaan valid pada sesi ini.</td></tr>';

  syncSessionSelectionUI(detailReadings.length);
  panel.classList.remove('hidden');
  renderSessionDetailChart(session);
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderSessionDetailChart(session) {
  const canvas = document.getElementById('sessionDetailChart');
  if (!canvas) return;

  const info = document.getElementById('sessionDetailChartInfo');
  const chartReadings = (Array.isArray(session.readings) ? session.readings : []).filter(
    item => item && item.sensors
  );
  const readingCount = chartReadings.length;
  if (info) {
    info.textContent = `${readingCount} sampel • ${formatDuration(session.durationSec)}`;
  }

  if (typeof Chart === 'undefined') {
    if (info) info.textContent = 'Chart.js gagal dimuat — cek koneksi internet';
    return;
  }

  // Saturasi angka ekstrem: bila Rs mendekati R0, rumus datasheet menghasilkan
  // nilai ribuan/jutaan yang membuat skala chart "flat" di bawah. Nilai raksasa
  // diredam agar sumbu Y tetap fokus ke rentang operasional.
  const CLAMP_MAX = 5000;
  const clampValue = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, CLAMP_MAX);
  };

  const labels = chartReadings.map((item, idx) => {
    const time = formatTimeOnly(item.timestamp);
    return readingCount > 40 ? time : `${time} (#${idx + 1})`;
  });
  const valuesOf = key => chartReadings.map(item => clampValue(item.sensors?.[key]));

  if (sessionDetailChart) {
    sessionDetailChart.destroy();
    sessionDetailChart = null;
  }

  sessionDetailChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'MQ-2 (Asap/LPG)',    data: valuesOf('mq2_asap_ppm'),        borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.08)', tension: 0.42, borderWidth: 2.3, pointRadius: readingCount > 60 ? 0 : 2, pointHoverRadius: 5, yAxisID: 'y' },
        { label: 'MQ-7 (CO)',          data: valuesOf('mq7_co_ppm'),           borderColor: '#ef4444', backgroundColor: 'rgba(239, 68, 68, 0.08)',  tension: 0.42, borderWidth: 2.3, pointRadius: readingCount > 60 ? 0 : 2, pointHoverRadius: 5, yAxisID: 'y' },
        { label: 'MQ-135 (VOC, sumbu kanan)', data: valuesOf('mq135_voc_ppm'), borderColor: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.08)', tension: 0.42, borderWidth: 2.3, pointRadius: readingCount > 60 ? 0 : 2, pointHoverRadius: 5, yAxisID: 'y1' },
        { label: 'MQ-3 (Alc x100)',    data: valuesOf('mq3_alkohol_mgl').map(v => v * 100), borderColor: '#8b5cf6', backgroundColor: 'rgba(139, 92, 246, 0.08)', tension: 0.42, borderWidth: 1.8, pointRadius: readingCount > 60 ? 0 : 2, pointHoverRadius: 4, borderDash: [4, 4], yAxisID: 'y' },
        { label: 'MQ-9 (Hidrokarbon)', data: valuesOf('mq9_hidrokarbon_ppm'),  borderColor: '#3b82f6', backgroundColor: 'rgba(59, 130, 246, 0.08)', tension: 0.42, borderWidth: 1.8, pointRadius: readingCount > 60 ? 0 : 2, pointHoverRadius: 4, yAxisID: 'y' },
        { label: 'MQ-4 (Metana)',      data: valuesOf('mq4_metana_ppm'),       borderColor: '#06b6d4', backgroundColor: 'rgba(6, 182, 212, 0.08)',  tension: 0.42, borderWidth: 1.8, pointRadius: readingCount > 60 ? 0 : 2, pointHoverRadius: 4, yAxisID: 'y' }
      ]
    },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'bottom',
          labels: { usePointStyle: true, boxWidth: 7, padding: 14, font: { size: 11, family: 'Plus Jakarta Sans' }, color: '#475569' }
        },
        tooltip: {
          backgroundColor: '#ffffff',
          titleColor: '#0f172a',
          bodyColor: '#334155',
          borderColor: '#e2e8f0',
          borderWidth: 1,
          padding: 12,
          boxPadding: 5,
          usePointStyle: true,
          titleFont: { weight: 'bold', size: 12 },
          bodyFont: { family: 'JetBrains Mono', size: 11 },
          callbacks: {
            label: formatChartTooltip
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: '#94a3b8', font: { size: 11 }, maxTicksLimit: 8 }
        },
        y: {
          beginAtZero: false,
          grace: '12%',
          border: { display: false },
          grid: { color: '#f1f5f9' },
          ticks: { color: '#94a3b8', font: { size: 11 } },
          title: { display: true, text: 'PPM (5 sensor)', color: '#94a3b8', font: { size: 10 } }
        },
        y1: {
          beginAtZero: true,
          position: 'right',
          border: { display: false },
          grid: { drawOnChartArea: false },
          ticks: { color: '#10b981', font: { size: 11 } },
          title: { display: true, text: 'MQ-135 PPM', color: '#10b981', font: { size: 10 } }
        }
      }
    }
  });
}

function closeSessionDetail() {
  selectedSessionId = null;
  sessionSelection.mode = 'all';
  sessionSelection.indices.clear();
  const panel = document.getElementById('sessionDetailPanel');
  if (panel) panel.classList.add('hidden');
  if (sessionDetailChart) {
    sessionDetailChart.destroy();
    sessionDetailChart = null;
  }
  renderSessionsTable();
}

async function deleteSession(sessionId) {
  if (!confirm('Hapus sesi ini dari riwayat?')) {
    return;
  }

  const base = getApiBase();
  try {
    await fetch(`${base}/api/cabin-nose/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE'
    });
  } catch (_) {}

  savedSessions = savedSessions.filter(item => item.id !== sessionId);
  saveLocalSessions(savedSessions);

  if (selectedSessionId === sessionId) {
    closeSessionDetail();
  } else {
    renderSessionsTable();
  }
  updateSessionUI();
}

// ==================== UPLOAD / IMPORT DATA KE HISTORY ====================
function triggerHistoryUpload() {
  const input = document.getElementById('historyUploadInput');
  if (input) {
    input.value = '';
    input.click();
  }
}

function parseCsvLine(line, delimiter) {
  const cells = [];
  let current = '';
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (inQuotes && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function normalizeHeaderKey(header) {
  return String(header || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function mapSensorHeader(normKey) {
  if (normKey.includes('mq2') || normKey.includes('asap')) return 'mq2_asap_ppm';
  if (normKey.includes('mq3') || normKey.includes('alkohol') || normKey.includes('alc')) return 'mq3_alkohol_mgl';
  if (normKey.includes('mq135') || normKey.includes('voc')) return 'mq135_voc_ppm';
  if (normKey.includes('mq7') || normKey === 'co' || normKey.includes('coppm')) return 'mq7_co_ppm';
  if (normKey.includes('mq9') || normKey.includes('hidrokarbon') || normKey === 'hc') return 'mq9_hidrokarbon_ppm';
  if (normKey.includes('mq4') || normKey.includes('metana') || normKey.includes('ch4')) return 'mq4_metana_ppm';
  return null;
}

function parseNumericCell(rawValue) {
  if (rawValue === null || rawValue === undefined) return null;
  const cleaned = String(rawValue).trim().replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parseCsvToReadings(csvText) {
  const rawLines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));

  if (rawLines.length < 2) {
    throw new Error('File CSV harus berisi header dan minimal 1 baris data.');
  }

  const headerLine = rawLines[0];
  const commaCount = (headerLine.match(/,/g) || []).length;
  const semiCount = (headerLine.match(/;/g) || []).length;
  const delimiter = semiCount > commaCount ? ';' : ',';

  const headers = parseCsvLine(headerLine, delimiter).map(normalizeHeaderKey);
  const timestampIdx = headers.findIndex(h => h.includes('timestamp') || h.includes('waktu') || h === 'time' || h === 'date');
  const deviceIdx = headers.findIndex(h => h.includes('device') || h.includes('perangkat') || h === 'unit');
  const statusIdx = headers.findIndex(h => h.includes('status') || h.includes('kondisi'));

  const sensorIndices = {};
  headers.forEach((h, idx) => {
    const field = mapSensorHeader(h);
    if (field && sensorIndices[field] === undefined) {
      sensorIndices[field] = idx;
    }
  });

  const requiredFields = SENSORS_META.map(m => m.key);
  const missingCols = requiredFields.filter(field => sensorIndices[field] === undefined);
  if (missingCols.length > 0) {
    throw new Error(`Kolom sensor tidak lengkap pada CSV (${missingCols.join(', ')}).`);
  }

  const readings = [];
  for (let rowIdx = 1; rowIdx < rawLines.length; rowIdx += 1) {
    const cols = parseCsvLine(rawLines[rowIdx], delimiter);
    const sensors = {};
    let validRow = true;

    for (const field of requiredFields) {
      const num = parseNumericCell(cols[sensorIndices[field]]);
      if (num === null) {
        validRow = false;
        break;
      }
      sensors[field] = num;
    }

    if (!validRow) continue;

    const rawTimestamp = timestampIdx >= 0 ? cols[timestampIdx] : '';
    const parsedDate = rawTimestamp ? new Date(rawTimestamp) : null;
    const timestamp = parsedDate && !Number.isNaN(parsedDate.getTime())
      ? parsedDate.toISOString()
      : (rawTimestamp || new Date(Date.now() + rowIdx * 1000).toISOString());
    const device = deviceIdx >= 0 && cols[deviceIdx] ? cols[deviceIdx] : 'IMPORT_CSV';
    const status = statusIdx >= 0 ? cols[statusIdx] : '';

    readings.push({ timestamp, device, status, sensors });
  }

  if (!readings.length) {
    throw new Error('Tidak ditemukan baris data sensor yang valid di dalam file CSV.');
  }

  return readings;
}

function parseJsonToReadings(jsonText) {
  const parsed = JSON.parse(jsonText);
  let sourceArray = [];
  let customName = '';

  if (Array.isArray(parsed)) {
    sourceArray = parsed;
  } else if (parsed && Array.isArray(parsed.readings)) {
    sourceArray = parsed.readings;
    if (typeof parsed.name === 'string') customName = parsed.name.trim();
  } else if (parsed && Array.isArray(parsed.data)) {
    sourceArray = parsed.data;
  } else {
    throw new Error('Format JSON harus berupa array data pembacaan atau objek sesi dengan properti readings.');
  }

  const readings = [];
  const requiredFields = SENSORS_META.map(m => m.key);

  sourceArray.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const sensorSrc = item.sensors && typeof item.sensors === 'object' ? item.sensors : item;
    const sensors = {};

    for (const field of requiredFields) {
      const num = parseNumericCell(sensorSrc[field]);
      if (num === null) return;
      sensors[field] = num;
    }

    const timestamp = typeof item.timestamp === 'string' && item.timestamp.trim()
      ? item.timestamp.trim()
      : new Date(Date.now() + index * 1000).toISOString();
    const device = typeof item.device === 'string' && item.device.trim()
      ? item.device.trim()
      : 'IMPORT_JSON';
    const status = typeof item.status === 'string' ? item.status.trim() : '';

    readings.push({ timestamp, device, status, sensors });
  });

  if (!readings.length) {
    throw new Error('Tidak ditemukan data sensor yang valid di dalam file JSON.');
  }

  return { readings, customName };
}

async function handleHistoryUpload(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const lowerName = file.name.toLowerCase();
    let readings = [];
    let importedName = file.name.replace(/\.(csv|json)$/i, '');

    if (lowerName.endsWith('.json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
      const result = parseJsonToReadings(text);
      readings = result.readings;
      if (result.customName) importedName = result.customName;
    } else {
      readings = parseCsvToReadings(text);
    }

    const startedAt = readings[0].timestamp;
    const endedAt = readings[readings.length - 1].timestamp;
    const startMs = new Date(startedAt).getTime();
    const endMs = new Date(endedAt).getTime();
    const durationSec = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
      ? Math.round((endMs - startMs) / 1000)
      : Math.max(0, (readings.length - 1) * 2);

    const sessionPayload = {
      id: `imp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: importedName || `Import ${formatDateTime(new Date().toISOString())}`,
      device: readings[readings.length - 1].device || 'IMPORT_DATA',
      source: 'imported',
      startedAt,
      endedAt,
      durationSec,
      readings
    };

    const saved = await persistSessionRecord(sessionPayload);
    updateSessionUI();
    viewSessionDetail(saved.id);
  } catch (err) {
    alert('Gagal mengimpor file: ' + err.message);
  }
}

const DASHBOARD_POLL_MS = 2000;
const FETCH_TIMEOUT_MS = 8000;

function fetchWithTimeout(url, options = {}) {
  // AbortController mencegah request menggantung yang membuat polling "menempel".
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function fetchDashboardData() {
  // Saat USB aktif, data live datang langsung dari serial. Tetapi bila tidak ada
  // paket masuk > 6 detik (kabel lepas / ADS macet), tetap fallback ke server
  // agar grafik tidak terlihat "beku".
  const usbFresh = usbSerial.connected && Date.now() - usbSerial.lastReadingMs < 6000;
  if (usbFresh) return;

  const base = getApiBase();
  try {
    const [resLatest, resHistory] = await Promise.all([
      fetchWithTimeout(`${base}/api/cabin-nose/latest`),
      fetchWithTimeout(`${base}/api/cabin-nose/history`)
    ]);

    if (resHistory.ok) {
      const historyJson = await resHistory.json();
      cachedHistory = Array.isArray(historyJson) ? historyJson : [];
      refreshChartFromHistory(cachedHistory);
      updateLogsAndActivities(cachedHistory);
      captureReadingsIntoSession(cachedHistory);
    }

    if (resLatest.ok) {
      const latest = await resLatest.json();
      if (latest && latest.sensors) {
        updateDashboardUI(latest, cachedHistory);
        setLiveConnectionBadge('server-ok');
      }
    } else if (resLatest.status === 404) {
      setLiveConnectionBadge('ready');
    }
  } catch (err) {
    setLiveConnectionBadge('offline');
  }
}

function switchTab(tabName) {
  let targetTab = tabName;
  if (targetTab === 'sensors') {
    targetTab = 'overview';
    const disclosure = document.getElementById('sensorDetailsDisclosure');
    if (disclosure) disclosure.open = true;
  }

  const tabs = ['overview', 'logs'];
  const titles = {
    overview: 'Overview',
    logs: 'Riwayat Pembacaan Sensor'
  };

  tabs.forEach(t => {
    const section = document.getElementById(`section-${t}`);
    if (section) section.classList.toggle('hidden', t !== targetTab);

    const btn = document.getElementById(`nav-${t}`);
    if (btn) {
      btn.className = t === targetTab
        ? 'nav-btn px-4 py-1.5 rounded-lg text-xs font-semibold bg-white text-slate-900 shadow-sm transition'
        : 'nav-btn px-4 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 transition';
      if (t === targetTab) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    }

    const mbtn = document.getElementById(`mnav-${t}`);
    if (mbtn) {
      mbtn.className = t === targetTab
        ? 'mnav-btn flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-blue-600 transition'
        : 'mnav-btn flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-slate-500 transition';
      if (t === targetTab) mbtn.setAttribute('aria-current', 'page');
      else mbtn.removeAttribute('aria-current');
    }
  });

  const titleEl = document.getElementById('pageTitle');
  if (titleEl) titleEl.textContent = titles[targetTab] || titles.overview;

  if (targetTab === 'overview' && gasChart) {
    requestAnimationFrame(() => gasChart.resize());
  }
}

function buildReadingsCsv(readings, includeSessionCol = false) {
  const baseHeader = 'Timestamp,Device,Fase,Status,MQ2_Asap_PPM,MQ3_Alkohol_mgL,MQ135_VOC_PPM,MQ7_CO_PPM,MQ9_Hidrokarbon_PPM,MQ4_Metana_PPM';
  const headers = [includeSessionCol ? `Session,${baseHeader}` : baseHeader];
  const rows = readings.map(r => {
    const cols = [
      `"${String(r.timestamp ?? '').replace(/"/g, '""')}"`,
      `"${String(r.device ?? 'CABIN_NOSE_V4').replace(/"/g, '""')}"`,
      `"${String(r.fase ?? 'idle').replace(/"/g, '""')}"`,
      resolveReadingStatus(r),
      r.sensors.mq2_asap_ppm,
      r.sensors.mq3_alkohol_mgl,
      r.sensors.mq135_voc_ppm,
      r.sensors.mq7_co_ppm,
      r.sensors.mq9_hidrokarbon_ppm,
      r.sensors.mq4_metana_ppm
    ];
    if (includeSessionCol) {
      cols.unshift(`"${String(r._sessionName ?? '').replace(/"/g, '""')}"`);
    }
    return cols.join(',');
  });
  return headers.concat(rows).join('\n');
}

function downloadCsvFile(csvContent, filename) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilePart(text) {
  return String(text || 'sesi')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'sesi';
}

function exportCSV() {
  const valid = getValidLiveReadings(cachedHistory);
  if (!valid.length) {
    alert('Belum ada data sensor untuk diunduh.');
    return;
  }
  const selected = valid.filter(r => liveSelection.keys.has(makeReadingKey(r)));
  if (!selected.length) {
    alert('Pilih minimal 1 baris data untuk diekspor.');
    return;
  }
  const csvContent = buildReadingsCsv(selected);
  downloadCsvFile(csvContent, `CabinNose_Live_${new Date().toISOString().slice(0, 10)}.csv`);
}

function exportSessionCSV(sessionId, readingsOverride = null) {
  const session = savedSessions.find(item => item.id === sessionId);
  const readings = Array.isArray(readingsOverride)
    ? readingsOverride
    : getValidSessionReadings(session);
  if (!session || !readings.length) {
    alert('Data sesi tidak tersedia untuk diunduh.');
    return;
  }
  const csvContent = buildReadingsCsv(readings);
  const datePart = (session.startedAt || new Date().toISOString()).slice(0, 10);
  downloadCsvFile(csvContent, `CabinNose_${sanitizeFilePart(session.name)}_${datePart}.csv`);
}

function exportSelectedSessionCSV() {
  if (!selectedSessionId) {
    alert('Pilih sesi terlebih dahulu.');
    return;
  }
  const session = savedSessions.find(item => item.id === selectedSessionId);
  const validReadings = getValidSessionReadings(session);
  const selected = validReadings.filter((_, idx) => sessionSelection.indices.has(idx));
  if (!selected.length) {
    alert('Pilih minimal 1 baris data sesi untuk diekspor.');
    return;
  }
  exportSessionCSV(selectedSessionId, selected);
}

function exportSelectedSessionsListCSV() {
  const chosen = savedSessions.filter(s => selectedSessionIds.has(s.id));
  if (!chosen.length) {
    alert('Pilih minimal 1 sesi untuk diekspor.');
    return;
  }
  if (chosen.length === 1) {
    exportSessionCSV(chosen[0].id);
    return;
  }

  const merged = [];
  for (const session of chosen) {
    for (const r of getValidSessionReadings(session)) {
      merged.push({ ...r, _sessionName: session.name });
    }
  }
  if (!merged.length) {
    alert('Sesi yang dipilih tidak memiliki data sensor.');
    return;
  }
  const csvContent = buildReadingsCsv(merged, true);
  downloadCsvFile(csvContent, `CabinNose_${chosen.length}_Sesi_${new Date().toISOString().slice(0, 10)}.csv`);
}

async function resetData() {
  if (!confirm('Reset semua data pembacaan live di server?')) {
    return;
  }
  const base = getApiBase();
  try {
    const res = await fetch(`${base}/api/cabin-nose/reset`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    location.reload();
  } catch (err) {
    alert('Gagal mereset data.');
  }
}

function bindUsbButtonFallback() {
  document.querySelectorAll('button').forEach(btn => {
    const id = (btn.id || '').toLowerCase();
    const txt = (btn.textContent || '').toLowerCase();
    if ((id.includes('usb') || txt.includes('hubungkan usb')) && !btn.getAttribute('onclick')) {
      btn.addEventListener('click', connectUSB);
    }
  });
}

bindUsbButtonFallback();
renderSensorCards({});
updateSessionUI();
fetchSessions();
fetchDashboardData();

const initialHash = window.location.hash.replace('#', '');
if (initialHash === 'sensors') {
  switchTab('sensors');
} else if (initialHash === 'logs') {
  switchTab('logs');
}

// setTimeout berantai: interval berikutnya baru dijadwalkan setelah request selesai,
// sehingga saat jaringan lambat tidak terjadi penumpukan request yang saling menimpa.
(function startDashboardPolling() {
  const tick = async () => {
    try {
      await fetchDashboardData();
    } finally {
      setTimeout(tick, DASHBOARD_POLL_MS);
    }
  };
  setTimeout(tick, DASHBOARD_POLL_MS);
})();
