const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const fs = require('fs');

const PORT_NAME = process.env.SERIAL_PORT || 'COM10';
const BAUD_RATE = 115200;
const API_URL = process.env.API_URL || 'https://webiot-seven.vercel.app/api/cabin-nose';
const CSV_LOG = 'dataset_cabin_nose.csv';

// --- PROTOKOL PENGUJIAN: 10 SESI x 3 FASE ---
const TOTAL_SESI = 10;
const DURASI_BASELINE_DETIK = 60;   // Fase 1: 1 menit ('b')
const DURASI_PAPARAN_DETIK = 60;    // Fase 2: 1 menit ('p')
const DURASI_RECOVERY_DETIK = 240;  // Fase 3: 4 menit ('r', rentang 3–5 menit)

// Nilai kalibrasi R0 dalam kOhm
const R0 = { mq2: 10.0, mq9: 9.0, mq135: 12.0, mq4: 11.0, mq7: 8.0, mq3: 15.0 };

let sesiSekarang = 0;
let faseSekarang = 'idle';
let sisaDetik = 0;
let autoTimer = null;

function hitungPPM(rsKOhm, r0KOhm, a, b) {
  if (!Number.isFinite(rsKOhm) || rsKOhm <= 0) return 0;
  const ratio = Math.max(0.0001, rsKOhm / r0KOhm);
  return a * Math.pow(ratio, b);
}

// Batas status selaras dengan dashboard (MQ-3 waspada 0.60, bahaya 0.85 mg/L)
function getStatus(mq2, mq3, mq135, mq7, mq9, mq4) {
  if (mq2 >= 300 || mq3 >= 0.85 || mq135 >= 400 || mq7 >= 35 || mq9 >= 300 || mq4 >= 300) {
    return 'BAHAYA';
  }
  if (mq2 >= 150 || mq3 >= 0.60 || mq135 >= 200 || mq7 >= 15 || mq9 >= 200 || mq4 >= 200) {
    return 'WASPADA';
  }
  return 'AMAN';
}

function pastikanHeaderCSV() {
  if (!fs.existsSync(CSV_LOG)) {
    const header = 'millis,sesi,fase,pompa,mq2,mq9,mq135,mq4,mq7,mq3,rs_mq2,rs_mq9,rs_mq135,rs_mq4,rs_mq7,rs_mq3\n';
    fs.writeFileSync(CSV_LOG, header);
  }
}

const port = new SerialPort({ path: PORT_NAME, baudRate: BAUD_RATE });
const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

function kirimKeESP(cmd) {
  if (port && port.isOpen) {
    port.write(cmd + '\n');
  }
}

function setFaseESP(cmd, namaFase, durasi) {
  faseSekarang = namaFase;
  sisaDetik = durasi;
  kirimKeESP(cmd);
  console.log(`\n>>> [SESI ${sesiSekarang}/${TOTAL_SESI}] FASE: ${namaFase.toUpperCase()} (${durasi} detik) <<<`);
}

function hentikanSesi() {
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
  faseSekarang = 'idle';
  sisaDetik = 0;
  kirimKeESP('i');
  kirimKeESP('off');
}

function mulaiSesiOtomatis() {
  if (autoTimer) {
    console.log('[INFO] Sesi sedang berjalan. Ketik "stop" untuk membatalkan.');
    return;
  }
  if (sesiSekarang >= TOTAL_SESI) {
    console.log(`[SELESAI] Seluruh ${TOTAL_SESI} sesi sudah rampung. Ketik "reset" untuk mengulang dari Sesi 1.`);
    return;
  }

  sesiSekarang++;
  kirimKeESP('on');
  setFaseESP('b', 'baseline', DURASI_BASELINE_DETIK);

  autoTimer = setInterval(() => {
    sisaDetik--;
    if (sisaDetik > 0) {
      if (sisaDetik % 15 === 0 || sisaDetik <= 5) {
        console.log(`   [Sesi ${sesiSekarang}/${TOTAL_SESI} | ${faseSekarang}] sisa ${sisaDetik}s...`);
      }
      return;
    }

    if (faseSekarang === 'baseline') {
      setFaseESP('p', 'paparan', DURASI_PAPARAN_DETIK);
    } else if (faseSekarang === 'paparan') {
      setFaseESP('r', 'recovery', DURASI_RECOVERY_DETIK);
    } else if (faseSekarang === 'recovery') {
      hentikanSesi();
      console.log(`\n=== [SELESAI] Sesi ${sesiSekarang}/${TOTAL_SESI} rampung! ===`);
      if (sesiSekarang < TOTAL_SESI) {
        console.log(`Ketik "mulai" untuk lanjut ke Sesi ${sesiSekarang + 1}/${TOTAL_SESI}.\n`);
      } else {
        console.log(`SELAMAT! Semua ${TOTAL_SESI} sesi selesai direkam ke ${CSV_LOG}.\n`);
      }
    }
  }, 1000);
}

port.on('open', () => {
  console.log(`[SERIAL] Terhubung ke ${PORT_NAME} (Cabin-Nose v4) -> target ${API_URL}`);
  console.log(`[PROTOKOL] ${TOTAL_SESI} Sesi | Baseline ${DURASI_BASELINE_DETIK}s -> Paparan ${DURASI_PAPARAN_DETIK}s -> Recovery ${DURASI_RECOVERY_DETIK}s`);
  console.log('[PERINTAH] mulai | stop | reset | on | off | balik | help | b | p | r | i\n');
});

port.on('error', (err) => console.error(`[SERIAL ERROR] ${err.message}`));

process.stdin.setEncoding('utf8');
process.stdin.on('data', (input) => {
  const cmd = input.trim().toLowerCase();
  if (!cmd) return;

  if (cmd === 'mulai' || cmd === 'auto') {
    mulaiSesiOtomatis();
  } else if (cmd === 'stop') {
    hentikanSesi();
    console.log('[STOP] Sesi dihentikan, pompa OFF, posisi IDLE.');
  } else if (cmd === 'reset') {
    hentikanSesi();
    sesiSekarang = 0;
    console.log('[RESET] Penghitung sesi kembali ke 0.');
  } else {
    if (cmd === 'b') { sesiSekarang++; faseSekarang = 'baseline'; }
    if (cmd === 'p') faseSekarang = 'paparan';
    if (cmd === 'r') faseSekarang = 'recovery';
    if (cmd === 'i') faseSekarang = 'idle';
    kirimKeESP(cmd);
  }
});

let lastPost = 0;

parser.on('data', async (rawLine) => {
  const line = rawLine.trim();
  if (!line) return;

  if (line.startsWith('#') || line.startsWith('millis,')) {
    console.log(line);
    if (line.startsWith('millis,')) pastikanHeaderCSV();
    return;
  }

  // Format CSV 16 kolom:
  // 0:millis, 1:sesi, 2:fase, 3:pompa, 4..9:V, 10..15:rs (mq2,mq9,mq135,mq4,mq7,mq3)
  const cols = line.split(',');
  if (cols.length !== 16) return;

  pastikanHeaderCSV();
  if (sesiSekarang > 0) cols[1] = String(sesiSekarang);
  if (faseSekarang !== 'idle') cols[2] = faseSekarang;
  fs.appendFileSync(CSV_LOG, cols.join(',') + '\n');

  const rs = cols.slice(10, 16).map(Number);
  if (rs.every((v) => Number.isNaN(v))) {
    console.log('[SKIP] Semua sensor NaN (cek daya 5V di J1)');
    return;
  }

  const mq2_ppm   = hitungPPM(rs[0], R0.mq2,   574.25, -2.222);
  const mq9_ppm   = hitungPPM(rs[1], R0.mq9,   1000.0, -2.186);
  const mq135_ppm = hitungPPM(rs[2], R0.mq135, 116.60, -2.769);
  const mq4_ppm   = hitungPPM(rs[3], R0.mq4,   1012.7, -2.786);
  const mq7_ppm   = hitungPPM(rs[4], R0.mq7,   99.04,  -1.518);
  const mq3_mgl   = hitungPPM(rs[5], R0.mq3,   0.40,   -1.431);

  if (Date.now() - lastPost >= 2000) {
    lastPost = Date.now();
    const payload = {
      device: 'CABIN_NOSE_V4',
      sesi: Number(cols[1]) || sesiSekarang,
      fase: cols[2] || faseSekarang,
      pompa: Number(cols[3]),
      status: getStatus(mq2_ppm, mq3_mgl, mq135_ppm, mq7_ppm, mq9_ppm, mq4_ppm),
      mq2_asap_ppm: Number(mq2_ppm.toFixed(2)),
      mq3_alkohol_mgl: Number(mq3_mgl.toFixed(3)),
      mq135_voc_ppm: Number(mq135_ppm.toFixed(2)),
      mq7_co_ppm: Number(mq7_ppm.toFixed(2)),
      mq9_hidrokarbon_ppm: Number(mq9_ppm.toFixed(2)),
      mq4_metana_ppm: Number(mq4_ppm.toFixed(2)),
    };

    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      console.log(
        `[WEB ${res.status}] Sesi ${payload.sesi} (${payload.fase}) | Pompa:${payload.pompa} | ${payload.status} | MQ3:${payload.mq3_alkohol_mgl}`
      );
    } catch (err) {
      console.error(`[WEB ERROR] ${err.message}`);
    }
  }
});