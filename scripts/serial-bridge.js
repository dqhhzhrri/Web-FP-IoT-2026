const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const fs = require('fs');

const PORT_NAME = process.env.SERIAL_PORT || 'COM10';
const BAUD_RATE = 115200;
const API_URL = process.env.API_URL || 'https://webiot-seven.vercel.app/api/cabin-nose';
const MODE_SIMULASI = process.argv.includes('--simulasi');
const CSV_LOG = MODE_SIMULASI ? 'dataset_simulasi.csv' : 'dataset_cabin_nose.csv';

// --- KONFIGURASI PROTOKOL PENGUJIAN ---
const TOTAL_SESI = 10;
const DURASI_BASELINE_DETIK = 60;   // Fase 1: 1 menit
const DURASI_PAPARAN_DETIK = 60;    // Fase 2: 1 menit
const DURASI_RECOVERY_DETIK = 240;  // Fase 3: 4 menit (rentang 3–5 menit)

// Nilai kalibrasi R0 dalam kOhm
const R0 = { mq2: 10, mq3: 15, mq135: 12, mq7: 8, mq9: 9, mq4: 11 };

let sesiSekarang = 0;
let faseSekarang = 'idle';
let sisaDetik = 0;
let pompaOn = 0;
let autoTimer = null;

function hitungPPM(rsKOhm, r0KOhm, a, b) {
  if (!Number.isFinite(rsKOhm) || rsKOhm <= 0) return 0;
  const ratio = Math.max(0.0001, rsKOhm / r0KOhm);
  return a * Math.pow(ratio, b);
}

function getStatus(mq2, mq3, mq135, mq7, mq9, mq4) {
  if (mq2 >= 300 || mq3 >= 0.25 || mq135 >= 400 || mq7 >= 35 || mq9 >= 300 || mq4 >= 300) {
    return 'BAHAYA';
  }
  if (mq2 >= 150 || mq3 >= 0.05 || mq135 >= 200 || mq7 >= 15 || mq9 >= 200 || mq4 >= 200) {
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

function kirimKeESP(cmd, port) {
  if (!MODE_SIMULASI && port && port.isOpen) {
    port.write(cmd + '\n');
  }
}

function setFase(cmd, namaFase, durasi, port) {
  faseSekarang = namaFase;
  sisaDetik = durasi;
  kirimKeESP(cmd, port);
  console.log(`\n>>> [SESI ${sesiSekarang}/${TOTAL_SESI}] FASE: ${namaFase.toUpperCase()} (${durasi} detik) <<<`);
}

function hentikanSesi(port) {
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
  faseSekarang = 'idle';
  sisaDetik = 0;
  pompaOn = 0;
  kirimKeESP('i', port);
  kirimKeESP('off', port);
}

function mulaiSesiOtomatis(port) {
  if (autoTimer) {
    console.log('[INFO] Sesi sedang berjalan. Ketik "stop" jika ingin membatalkan.');
    return;
  }
  if (sesiSekarang >= TOTAL_SESI) {
    console.log(`[SELESAI] Seluruh ${TOTAL_SESI} sesi sudah rampung. Ketik "reset" untuk mengulang dari Sesi 1.`);
    return;
  }

  sesiSekarang++;
  pompaOn = 1;
  kirimKeESP('on', port);
  setFase('b', 'baseline', DURASI_BASELINE_DETIK, port);

  autoTimer = setInterval(() => {
    sisaDetik--;

    if (sisaDetik > 0) {
      if (sisaDetik % 15 === 0 || sisaDetik <= 5) {
        console.log(`   [Sesi ${sesiSekarang}/${TOTAL_SESI} | ${faseSekarang}] sisa ${sisaDetik}s...`);
      }
      return;
    }

    if (faseSekarang === 'baseline') {
      setFase('p', 'paparan', DURASI_PAPARAN_DETIK, port);
    } else if (faseSekarang === 'paparan') {
      setFase('r', 'recovery', DURASI_RECOVERY_DETIK, port);
    } else if (faseSekarang === 'recovery') {
      hentikanSesi(port);
      console.log(`\n=== [SELESAI] Sesi ${sesiSekarang}/${TOTAL_SESI} rampung! ===`);
      if (sesiSekarang < TOTAL_SESI) {
        console.log(`Ketik "mulai" untuk lanjut ke Sesi ${sesiSekarang + 1}/${TOTAL_SESI}.\n`);
      } else {
        console.log(`SELAMAT! Semua ${TOTAL_SESI} sesi selesai direkam ke ${CSV_LOG}.\n`);
      }
    }
  }, 1000);
}

async function kirimPayloadKeWeb(payload) {
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    console.log(
      `[WEB ${res.status}] Sesi ${payload.sesi}/${TOTAL_SESI} (${payload.fase}) | ${payload.status} | MQ3:${payload.mq3_alkohol_mgl} | Resp:${text.slice(0, 60)}`
    );
  } catch (err) {
    console.error(`[WEB ERROR] ${err.message}`);
  }
}

let port = null;
let lastPost = 0;

if (MODE_SIMULASI) {
  pastikanHeaderCSV();
  const startTime = Date.now();
  console.log(`[SIMULASI] Aktif tanpa hardware -> target ${API_URL}`);
  console.log(`[SIMULASI] Log dummy disimpan ke ${CSV_LOG}`);
  console.log('[PERINTAH] Ketik: mulai | stop | reset\n');

  setInterval(() => {
    // Simulasi penurunan resistansi Rs saat paparan (konsentrasi gas naik)
    const faktor = faseSekarang === 'paparan' ? 0.55 : faseSekarang === 'recovery' ? 0.82 : 1.0;
    const rand = (base) => Number((base * faktor + (Math.random() - 0.5) * 0.4).toFixed(2));

    const rs = [
      rand(18.5), // rs_mq2
      rand(14.2), // rs_mq9
      rand(22.0), // rs_mq135
      rand(16.8), // rs_mq4
      rand(13.5), // rs_mq7
      rand(26.4), // rs_mq3
    ];

    const v = rs.map((r) => Number((5.0 / (1 + r / 10)).toFixed(4)));
    const elapsed = Date.now() - startTime;
    const csvLine = `${elapsed},${sesiSekarang},${faseSekarang},${pompaOn},${v.join(',')},${rs.join(',')}\n`;
    fs.appendFileSync(CSV_LOG, csvLine);

    const mq2_ppm = hitungPPM(rs[0], R0.mq2, 574.25, -2.222);
    const mq9_ppm = hitungPPM(rs[1], R0.mq9, 1000.0, -2.186);
    const mq135_ppm = hitungPPM(rs[2], R0.mq135, 116.6, -2.769);
    const mq4_ppm = hitungPPM(rs[3], R0.mq4, 1012.7, -2.786);
    const mq7_ppm = hitungPPM(rs[4], R0.mq7, 99.04, -1.518);
    const mq3_mgl = hitungPPM(rs[5], R0.mq3, 0.4, -1.431);

    kirimPayloadKeWeb({
      device: 'CABIN_NOSE_01',
      sesi: sesiSekarang,
      total_sesi: TOTAL_SESI,
      fase: faseSekarang,
      sisa_detik: sisaDetik,
      pompa: pompaOn,
      status: getStatus(mq2_ppm, mq3_mgl, mq135_ppm, mq7_ppm, mq9_ppm, mq4_ppm),
      mq2_asap_ppm: Number(mq2_ppm.toFixed(2)),
      mq3_alkohol_mgl: Number(mq3_mgl.toFixed(3)),
      mq135_voc_ppm: Number(mq135_ppm.toFixed(2)),
      mq7_co_ppm: Number(mq7_ppm.toFixed(2)),
      mq9_hidrokarbon_ppm: Number(mq9_ppm.toFixed(2)),
      mq4_metana_ppm: Number(mq4_ppm.toFixed(2)),
    });
  }, 2000);
} else {
  port = new SerialPort({ path: PORT_NAME, baudRate: BAUD_RATE });
  const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

  port.on('open', () => {
    console.log(`[SERIAL] Terhubung ke ${PORT_NAME} -> target ${API_URL}`);
    console.log(`[PROTOKOL] ${TOTAL_SESI} Sesi | Baseline ${DURASI_BASELINE_DETIK}s -> Paparan ${DURASI_PAPARAN_DETIK}s -> Recovery ${DURASI_RECOVERY_DETIK}s`);
    console.log('[PERINTAH] Ketik: mulai | stop | reset | b | p | r | i | on | off\n');
  });

  port.on('error', (err) => {
    console.error(`[SERIAL ERROR] ${err.message}`);
  });

  parser.on('data', async (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;

    if (line.startsWith('#') || line.startsWith('millis,')) {
      console.log(line);
      if (line.startsWith('millis,')) pastikanHeaderCSV();
      return;
    }

    const cols = line.split(',');
    if (cols.length !== 16) return;

    pastikanHeaderCSV();
    cols[1] = String(sesiSekarang);
    cols[2] = faseSekarang;
    fs.appendFileSync(CSV_LOG, cols.join(',') + '\n');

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
      await kirimPayloadKeWeb({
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
      });
    }
  });
}

// Pembaca input perintah dari Terminal VS Code
process.stdin.setEncoding('utf8');
process.stdin.on('data', (input) => {
  const cmd = input.trim().toLowerCase();
  if (!cmd) return;

  if (cmd === 'mulai' || cmd === 'auto') {
    mulaiSesiOtomatis(port);
  } else if (cmd === 'stop') {
    hentikanSesi(port);
    console.log('[STOP] Sesi dihentikan, pompa OFF, posisi IDLE.');
  } else if (cmd === 'reset') {
    hentikanSesi(port);
    sesiSekarang = 0;
    console.log('[RESET] Penghitung sesi dikembalikan ke 0.');
  } else {
    if (cmd === 'b') { sesiSekarang++; faseSekarang = 'baseline'; }
    if (cmd === 'p') faseSekarang = 'paparan';
    if (cmd === 'r') faseSekarang = 'recovery';
    if (cmd === 'i') faseSekarang = 'idle';
    if (cmd === 'on') pompaOn = 1;
    if (cmd === 'off') pompaOn = 0;
    kirimKeESP(cmd, port);
  }
});