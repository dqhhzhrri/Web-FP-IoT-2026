const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const fs = require('fs');

const PORT_NAME = process.env.SERIAL_PORT || 'COM10';
const BAUD_RATE = 115200;
const API_URL = process.env.API_URL || 'https://webiot-seven.vercel.app/api/cabin-nose';
const CSV_LOG = 'dataset_cabin_nose.csv';

// --- KONFIGURASI PROTOKOL PENGUJIAN ---
const TOTAL_SESI = 10;
const DURASI_BASELINE_DETIK = 60;   // Fase 1: 1 menit
const DURASI_PAPARAN_DETIK = 60;    // Fase 2: 1 menit
const DURASI_RECOVERY_DETIK = 240;  // Fase 3: 4 menit (ubah ke 180 untuk 3 mnt, atau 300 untuk 5 mnt)

const R0 = { mq2: 10, mq3: 15, mq135: 12, mq7: 8, mq9: 9, mq4: 11 }; // kOhm

let sesiSekarang = 0;
let faseSekarang = 'idle';
let sisaDetik = 0;
let autoTimer = null;

function hitungPPM(rsKOhm, r0KOhm, a, b) {
  if (!Number.isFinite(rsKOhm) || rsKOhm <= 0) return 0;
  const ratio = Math.max(0.0001, rsKOhm / r0KOhm);
  return a * Math.pow(ratio, b);
}

function getStatus(mq2, mq3, mq135, mq7, mq9, mq4) {
  if (mq7 > 35 || mq2 > 300 || mq3 > 0.25 || mq135 > 400) return 'BAHAYA';
  if (mq7 > 15 || mq135 > 200 || mq9 > 200 || mq4 > 200) return 'WASPADA';
  return 'AMAN';
}

const port = new SerialPort({ path: PORT_NAME, baudRate: BAUD_RATE });
const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

function setFaseESP(cmd, namaFase, durasi) {
  faseSekarang = namaFase;
  sisaDetik = durasi;
  port.write(cmd + '\n');
  console.log(`\n>>> [SESI ${sesiSekarang}/${TOTAL_SESI}] FASE: ${namaFase.toUpperCase()} (${durasi} detik) <<<`);
}

function mulaiSesiOtomatis() {
  if (autoTimer) {
    console.log('[INFO] Sesi sedang berjalan. Ketik "stop" jika ingin membatalkan.');
    return;
  }
  if (sesiSekarang >= TOTAL_SESI) {
    console.log(`[SELESAI] Seluruh ${TOTAL_SESI} sesi sudah selesai! Ketik "reset" untuk mengulang dari Sesi 1.`);
    return;
  }

  sesiSekarang++;
  // Mulai Fase 1: Baseline (60 detik) & nyalakan pompa
  port.write('on\n');
  setFaseESP('b', 'baseline', DURASI_BASELINE_DETIK);

  autoTimer = setInterval(() => {
    sisaDetik--;

    if (sisaDetik > 0) {
      if (sisaDetik % 15 === 0 || sisaDetik <= 5) {
        console.log(`   [Sesi ${sesiSekarang}/${TOTAL_SESI} | ${faseSekarang}] sisa ${sisaDetik}s...`);
      }
      return;
    }

    // Transisi otomatis antar-fase
    if (faseSekarang === 'baseline') {
      setFaseESP('p', 'paparan', DURASI_PAPARAN_DETIK);
    } else if (faseSekarang === 'paparan') {
      setFaseESP('r', 'recovery', DURASI_RECOVERY_DETIK);
    } else if (faseSekarang === 'recovery') {
      clearInterval(autoTimer);
      autoTimer = null;
      faseSekarang = 'idle';
      port.write('i\n');
      port.write('off\n');
      console.log(`\n=== [SELESAI] Sesi ${sesiSekarang}/${TOTAL_SESI} rampung! ===`);
      if (sesiSekarang < TOTAL_SESI) {
        console.log(`Ketik "mulai" untuk lanjut ke Sesi ${sesiSekarang + 1}/${TOTAL_SESI}.\n`);
      } else {
        console.log(`SELAMAT! Semua ${TOTAL_SESI} sesi selesai direkam ke ${CSV_LOG}.\n`);
      }
    }
  }, 1000);
}

function hentikanSesi() {
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
  faseSekarang = 'idle';
  sisaDetik = 0;
  port.write('i\n');
  port.write('off\n');
  console.log('[STOP] Sesi dihentikan manual, pompa OFF, posisi IDLE.');
}

port.on('open', () => {
  console.log(`[SERIAL] Terhubung ke ${PORT_NAME} -> target ${API_URL}`);
  console.log(`[PROTOKOL] ${TOTAL_SESI} Sesi | Baseline ${DURASI_BASELINE_DETIK}s -> Paparan ${DURASI_PAPARAN_DETIK}s -> Recovery ${DURASI_RECOVERY_DETIK}s`);
  console.log('[PERINTAH] Ketik: mulai (jalankan 1 sesi otomatis) | stop | reset | b | p | r | i | on | off\n');
});

port.on('error', (err) => {
  console.error(`[SERIAL ERROR] ${err.message}`);
});

process.stdin.setEncoding('utf8');
process.stdin.on('data', (input) => {
  const cmd = input.trim().toLowerCase();
  if (!cmd) return;

  if (cmd === 'mulai' || cmd === 'auto') {
    mulaiSesiOtomatis();
  } else if (cmd === 'stop') {
    hentikanSesi();
  } else if (cmd === 'reset') {
    hentikanSesi();
    sesiSekarang = 0;
    console.log('[RESET] Penghitung sesi dikembalikan ke 0.');
  } else {
    // Perintah manual langsung ke ESP32
    if (cmd === 'b') { sesiSekarang++; faseSekarang = 'baseline'; }
    if (cmd === 'p') faseSekarang = 'paparan';
    if (cmd === 'r') faseSekarang = 'recovery';
    if (cmd === 'i') faseSekarang = 'idle';
    port.write(cmd + '\n');
  }
});

let lastPost = 0;

parser.on('data', async (rawLine) => {
  const line = rawLine.trim();
  if (!line) return;

  if (line.startsWith('#') || line.startswith('millis,')) {
    console.log(line);
    if (line.startsWith('millis,') && !fs.existsSync(CSV_LOG)) {
      fs.writeFileSync(CSV_LOG, line + '\n');
    }
    return;
  }

  const cols = line.split(',');
  if (cols.length !== 16) return;

  // Timpa kolom sesi & fase dengan penghitung sesi yang sinkron (1..10)
  cols[1] = String(sesiSekarang);
  cols[2] = faseSekarang;
  const syncedCsvLine = cols.join(',');

  fs.appendFileSync(CSV_LOG, syncedCsvLine + '\n');

  const rs = cols.slice(10, 16).map(Number); // [mq2, mq9, mq135, mq4, mq7, mq3]
  if (rs.some((v) => Number.isNaN(v))) {
    console.log('[SKIP] Sensor masih NaN (cek daya 5V ADS1115)');
    return;
  }

  const mq2_ppm = hitungPPM(rs[0], R0.mq2, 574.25, -2.222);
  const mq9_ppm = hitungPPM(rs[1], R0.mq9, 1000.0, -2.186);
  const mq135_ppm = hitungPPM(rs[2], R0.mq135, 116.6, -2.769);
  const mq4_ppm = hitungPPM(rs[3], R0.mq4, 1012.7, -2.786);
  const mq7_ppm = hitungPPM(rs[4], R0.mq7, 99.04, -1.518);
  const mq3_mgl = hitungPPM(rs[5], R0.mq3, 0.4, -1.431);

  if (Date.now() - lastPost >= 2000) {
    lastPost = Date.now();
    const payload = {
      device: 'CABIN_NOSE_01',
      sesi: sesiSekarang,
      total_sesi: TOTAL_SESI,
      fase: faseSekarang,
      sisa_detik: sisaDetik,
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
      console.log(`[WEB ${res.status}] Sesi ${sesiSekarang}/${TOTAL_SESI} (${faseSekarang}) | ${payload.status} | MQ3:${payload.mq3_alkohol_mgl}`);
    } catch (err) {
      console.error(`[WEB ERROR] ${err.message}`);
    }
  }
});