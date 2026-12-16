const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const fs = require('fs');

const PORT_NAME = process.env.SERIAL_PORT || 'COM10';
const BAUD_RATE = 115200;
// Arahkan ke localhost saat dev, atau ke Vercel jika ingin langsung update web live
const API_URL = process.env.API_URL || 'https://webiot-seven.vercel.app/api/cabin-nose';
const CSV_LOG = 'dataset_cabin_nose.csv';

const R0 = { mq2: 10, mq3: 15, mq135: 12, mq7: 8, mq9: 9, mq4: 11 }; // kOhm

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

port.on('open', () => {
  console.log(`[SERIAL] Terhubung ke ${PORT_NAME} -> target ${API_URL}`);
  console.log('[SERIAL] Ketik perintah di terminal lalu Enter: b | p | r | i | on | off');
});

port.on('error', (err) => {
  console.error(`[SERIAL ERROR] ${err.message}`);
});

// Teruskan input keyboard terminal ke ESP32 (b, p, r, i, on, off)
process.stdin.setEncoding('utf8');
process.stdin.on('data', (input) => {
  const cmd = input.trim();
  if (cmd) port.write(cmd + '\n');
});

let lastPost = 0;

parser.on('data', async (rawLine) => {
  const line = rawLine.trim();
  if (!line) return;

  if (line.startsWith('#') || line.startsWith('millis,')) {
    console.log(line);
    if (line.startsWith('millis,') && !fs.existsSync(CSV_LOG)) {
      fs.writeFileSync(CSV_LOG, line + '\n');
    }
    return;
  }

  let payload = null;

  // Format 1: JSON (dari kode lama)
  if (line.startsWith('Mengirim:')) {
    try {
      payload = JSON.parse(line.replace('Mengirim:', '').trim());
    } catch (_) {}
  } else {
    // Format 2: CSV dari kode Arra (16 kolom)
    const cols = line.split(',');
    if (cols.length === 16) {
      fs.appendFileSync(CSV_LOG, line + '\n');

      const rs = cols.slice(10, 16).map(Number); // [mq2, mq9, mq135, mq4, mq7, mq3]
      if (rs.some((v) => Number.isNaN(v))) {
        console.log(`[SKIP] Sensor masih NaN (cek daya 5V ADS1115)`);
        return;
      }

      const mq2_ppm = hitungPPM(rs[0], R0.mq2, 574.25, -2.222);
      const mq9_ppm = hitungPPM(rs[1], R0.mq9, 1000.0, -2.186);
      const mq135_ppm = hitungPPM(rs[2], R0.mq135, 116.6, -2.769);
      const mq4_ppm = hitungPPM(rs[3], R0.mq4, 1012.7, -2.786);
      const mq7_ppm = hitungPPM(rs[4], R0.mq7, 99.04, -1.518);
      const mq3_mgl = hitungPPM(rs[5], R0.mq3, 0.4, -1.431);

      payload = {
        device: 'CABIN_NOSE_01',
        sesi: Number(cols[1]),
        fase: cols[2],
        pompa: Number(cols[3]),
        status: getStatus(mq2_ppm, mq3_mgl, mq135_ppm, mq7_ppm, mq9_ppm, mq4_ppm),
        mq2_asap_ppm: Number(mq2_ppm.toFixed(2)),
        mq3_alkohol_mgl: Number(mq3_mgl.toFixed(3)),
        mq135_voc_ppm: Number(mq135_ppm.toFixed(2)),
        mq7_co_ppm: Number(mq7_ppm.toFixed(2)),
        mq9_hidrokarbon_ppm: Number(mq9_ppm.toFixed(2)),
        mq4_metana_ppm: Number(mq4_ppm.toFixed(2)),
      };
    }
  }

  // Kirim ke API web tiap 2 detik
  if (payload && Date.now() - lastPost >= 2000) {
    lastPost = Date.now();
    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      console.log(`[WEB ${res.status}] ${payload.status} | Fase: ${payload.fase || '-'} | MQ3: ${payload.mq3_alkohol_mgl}`);
    } catch (err) {
      console.error(`[WEB ERROR] ${err.message}`);
    }
  }
});