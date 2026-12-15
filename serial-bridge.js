const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');

// Sesuaikan COM port ESP32-C3 (cek di Arduino IDE / Device Manager)
const COM_PORT = 'COM3';
const BAUD_RATE = 115200;
// Arahkan ke localhost:3000 (atau ganti ke URL Vercel kamu)
const API_URL = 'https://webiot-seven.vercel.app/api/cabin-nose';

const port = new SerialPort({ path: COM_PORT, baudRate: BAUD_RATE });
const parser = port.pipe(new ReadlineParser({ delimiter: '\r\n' }));

port.on('open', () => {
  console.log(`Terhubung ke ESP32-C3 di ${COM_PORT} (${BAUD_RATE} bps)`);
});

parser.on('data', async (line) => {
  const jsonStart = line.indexOf('{');
  if (jsonStart === -1) return; // Abaikan log scan I2C / WiFi biasa

  const jsonText = line.slice(jsonStart).trim();

  try {
    const payload = JSON.parse(jsonText);
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await res.json();
    console.log(`[${res.status}] Data sensor masuk -> Device: ${payload.device || 'E-Nose'}`);
  } catch (err) {
    console.error('Gagal meneruskan data serial:', err.message);
  }
});
