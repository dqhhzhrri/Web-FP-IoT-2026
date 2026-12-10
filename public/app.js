// Definisi Metadata 6 Sensor MQ
const SENSORS_META = [
  { key: 'mq2_asap_ppm',        code: 'MQ-2',   slot: 'S1 • ADS1 A0 (RL 10k)',  name: 'Asap, LPG & Propana',   unit: 'PPM',  max: 350, warn: 150, danger: 300, dec: 1, color: '#f97316' },
  { key: 'mq3_alkohol_mgl',     code: 'MQ-3',   slot: 'S2 • ADS1 A1 (RL 200k)', name: 'Uap Alkohol / Etanol',  unit: 'mg/L', max: 0.35,warn: 0.12,danger: 0.25,dec: 3, color: '#8b5cf6' },
  { key: 'mq135_voc_ppm',       code: 'MQ-135', slot: 'S3 • ADS1 A2 (RL 20k)',  name: 'VOC, Benzena & Amonia', unit: 'PPM',  max: 500, warn: 200, danger: 400, dec: 1, color: '#06b6d4' },
  { key: 'mq7_co_ppm',          code: 'MQ-7',   slot: 'S4 • ADS1 A3 (RL 10k)',  name: 'Karbon Monoksida (CO)', unit: 'PPM',  max: 50,  warn: 15,  danger: 35,  dec: 1, color: '#ef4444' },
  { key: 'mq9_hidrokarbon_ppm', code: 'MQ-9',   slot: 'S5 • ADS2 A0 (RL 10k)',  name: 'Gas Hidrokarbon',       unit: 'PPM',  max: 350, warn: 200, danger: 300, dec: 1, color: '#eab308' },
  { key: 'mq4_metana_ppm',      code: 'MQ-4',   slot: 'S6 • ADS2 A1 (RL 10k)',  name: 'Gas Metana (CH4)',      unit: 'PPM',  max: 350, warn: 200, danger: 300, dec: 1, color: '#10b981' }
];

let cachedHistory = [];

// Setup Chart.js dengan gaya smooth spline & tooltip terang
const ctx = document.getElementById('gasTrendChart').getContext('2d');
const gasChart = new Chart(ctx, {
  type: 'line',
  data: {
    labels: [],
    datasets: [
      { label: 'MQ-2 (Asap/LPG)',    data: [], borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.08)', tension: 0.42, borderWidth: 2.3, pointRadius: 0, pointHoverRadius: 5 },
      { label: 'MQ-7 (CO)',          data: [], borderColor: '#ef4444', backgroundColor: 'rgba(239, 68, 68, 0.08)',  tension: 0.42, borderWidth: 2.3, pointRadius: 0, pointHoverRadius: 5 },
      { label: 'MQ-135 (VOC)',       data: [], borderColor: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.08)', tension: 0.42, borderWidth: 2.3, pointRadius: 0, pointHoverRadius: 5 },
      { label: 'MQ-3 (Alc x100)',    data: [], borderColor: '#8b5cf6', backgroundColor: 'rgba(139, 92, 246, 0.08)', tension: 0.42, borderWidth: 1.8, pointRadius: 0, pointHoverRadius: 4, borderDash: [4, 4] },
      { label: 'MQ-9 (Hidrokarbon)', data: [], borderColor: '#3b82f6', backgroundColor: 'rgba(59, 130, 246, 0.08)', tension: 0.42, borderWidth: 1.8, pointRadius: 0, pointHoverRadius: 4 },
      { label: 'MQ-4 (Metana)',      data: [], borderColor: '#06b6d4', backgroundColor: 'rgba(6, 182, 212, 0.08)',  tension: 0.42, borderWidth: 1.8, pointRadius: 0, pointHoverRadius: 4 }
    ]
  },
  options: {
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
        bodyFont: { family: 'JetBrains Mono', size: 11 }
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: { color: '#94a3b8', font: { size: 11 }, maxTicksLimit: 8 }
      },
      y: {
        beginAtZero: true,
        border: { display: false },
        grid: { color: '#f1f5f9' },
        ticks: { color: '#94a3b8', font: { size: 11 } }
      }
    }
  }
});

function getApiBase() {
  return window.location.origin;
}

// Render Kartu Sensor ke Container
function renderSensorCards(sensorsData = {}) {
  const filterText = (document.getElementById('searchInput')?.value || '').toLowerCase();
  const html = SENSORS_META.filter(m =>
    m.code.toLowerCase().includes(filterText) || m.name.toLowerCase().includes(filterText)
  ).map(m => {
    const val = Number(sensorsData[m.key] || 0);
    const pct = Math.min(100, Math.max(0, (val / m.max) * 100));

    let badgeClass = 'bg-emerald-50 text-emerald-700';
    let badgeText = 'Normal';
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

  document.getElementById('sensorGridOverview').innerHTML = html;
  document.getElementById('sensorGridFull').innerHTML = html;
}

function filterSensors() {
  const latest = cachedHistory.length ? cachedHistory[cachedHistory.length - 1].sensors : {};
  renderSensorCards(latest);
}

// Update Tampilan KPI & Status
function updateDashboardUI(latest, history) {
  const s = latest.sensors;
  const devName = latest.device || 'CABIN_NOSE_01';
  document.getElementById('sidebarDevice').textContent = devName;
  document.getElementById('lastSyncClock').textContent = new Date(latest.timestamp).toLocaleTimeString('id-ID');

  // KPI 1: Status Kabin
  const statusEl = document.getElementById('kpiStatusValue');
  const pillEl = document.getElementById('kpiStatusPill');
  const arrowEl = document.getElementById('kpiStatusArrow');
  const alertDot = document.getElementById('alertIndicator');

  statusEl.textContent = latest.status;
  if (latest.status === 'BAHAYA') {
    statusEl.className = 'text-2xl font-extrabold text-rose-600';
    pillEl.className = 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-50 text-rose-700';
    pillEl.textContent = 'Gas berbahaya terdeteksi!';
    arrowEl.className = 'text-xs font-bold text-rose-600';
    arrowEl.textContent = '▲ ALERT';
    alertDot.classList.remove('hidden');
  } else if (latest.status === 'WASPADA') {
    statusEl.className = 'text-2xl font-extrabold text-amber-600';
    pillEl.className = 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-50 text-amber-700';
    pillEl.textContent = 'Kualitas udara menurun';
    arrowEl.className = 'text-xs font-bold text-amber-600';
    arrowEl.textContent = '▲ WARN';
    alertDot.classList.remove('hidden');
  } else {
    statusEl.className = 'text-2xl font-extrabold text-emerald-600';
    pillEl.className = 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700';
    pillEl.textContent = 'Udara kabin bersih';
    arrowEl.className = 'text-xs font-bold text-emerald-600';
    arrowEl.textContent = '● OK';
    alertDot.classList.add('hidden');
  }

  document.getElementById('subCO').textContent = s.mq7_co_ppm.toFixed(1);
  document.getElementById('subVOC').textContent = s.mq135_voc_ppm.toFixed(1);

  // KPI 2: Active Sensors
  document.getElementById('kpiActiveCount').textContent = '6';
  document.getElementById('kpiActivePct').textContent = '100%';
  const healthBadge = document.getElementById('kpiSensorHealthBadge');
  healthBadge.className = 'inline-block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700';
  healthBadge.textContent = 'Semua Sensor Aktif';

  // KPI 3: Highest Gas Reading
  const ppmCandidates = [
    { name: 'MQ-2 (Asap)', val: s.mq2_asap_ppm },
    { name: 'MQ-135 (VOC)', val: s.mq135_voc_ppm },
    { name: 'MQ-7 (CO)', val: s.mq7_co_ppm },
    { name: 'MQ-9 (HC)', val: s.mq9_hidrokarbon_ppm },
    { name: 'MQ-4 (CH4)', val: s.mq4_metana_ppm }
  ];
  const peak = ppmCandidates.reduce((a, b) => (b.val > a.val ? b : a));
  document.getElementById('kpiPeakVal').textContent = peak.val.toFixed(1);
  document.getElementById('kpiPeakSensor').textContent = `Dominan: ${peak.name}`;
  document.getElementById('subAlc').textContent = s.mq3_alkohol_mgl.toFixed(3);
  document.getElementById('subCH4').textContent = s.mq4_metana_ppm.toFixed(1);

  // KPI 4: Recorded Samples
  document.getElementById('kpiPacketCount').textContent = history.length;
  document.getElementById('subLPG').textContent = s.mq2_asap_ppm.toFixed(1);
  document.getElementById('subHC').textContent = s.mq9_hidrokarbon_ppm.toFixed(1);

  renderSensorCards(s);
}

// Render Recent Activities & Tabel Logs
function updateLogsAndActivities(history) {
  const reversed = [...history].reverse();

  const actHtml = reversed.slice(0, 6).map(item => {
    let dotColor = 'bg-emerald-500';
    let title = `Pembacaan Normal (${item.device})`;
    if (item.status === 'BAHAYA') {
      dotColor = 'bg-rose-500';
      title = `Peringatan Bahaya: Gas Tinggi!`;
    } else if (item.status === 'WASPADA') {
      dotColor = 'bg-amber-500';
      title = `Waspada: Udara Kabin Menurun`;
    }
    const timeStr = new Date(item.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const summary = `CO: ${item.sensors.mq7_co_ppm.toFixed(1)} ppm • VOC: ${item.sensors.mq135_voc_ppm.toFixed(0)} ppm`;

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

  if (reversed.length > 0) {
    document.getElementById('recentActivityList').innerHTML = actHtml;
  }

  const tableHtml = reversed.map(item => {
    const badge = item.status === 'BAHAYA'
      ? 'bg-rose-50 text-rose-700'
      : item.status === 'WASPADA'
      ? 'bg-amber-50 text-amber-700'
      : 'bg-emerald-50 text-emerald-700';

    return `
      <tr class="hover:bg-slate-50">
        <td class="py-2.5 px-4 text-slate-500">${new Date(item.timestamp).toLocaleTimeString('id-ID')}</td>
        <td class="py-2.5 px-4"><span class="px-2 py-0.5 rounded font-bold text-[11px] ${badge}">${item.status}</span></td>
        <td class="py-2.5 px-4">${item.sensors.mq2_asap_ppm.toFixed(1)}</td>
        <td class="py-2.5 px-4">${item.sensors.mq3_alkohol_mgl.toFixed(3)}</td>
        <td class="py-2.5 px-4">${item.sensors.mq135_voc_ppm.toFixed(1)}</td>
        <td class="py-2.5 px-4">${item.sensors.mq7_co_ppm.toFixed(1)}</td>
        <td class="py-2.5 px-4">${item.sensors.mq9_hidrokarbon_ppm.toFixed(1)}</td>
        <td class="py-2.5 px-4">${item.sensors.mq4_metana_ppm.toFixed(1)}</td>
      </tr>
    `;
  }).join('');

  if (reversed.length > 0) {
    document.getElementById('logsTableBody').innerHTML = tableHtml;
  }
}

// Fetch Data dari Server
async function fetchDashboardData() {
  const base = getApiBase();
  const liveBadge = document.getElementById('liveBadge');
  const liveDot = document.getElementById('liveDot');
  const liveText = document.getElementById('liveText');

  try {
    const [resLatest, resHistory] = await Promise.all([
      fetch(`${base}/api/cabin-nose/latest`),
      fetch(`${base}/api/cabin-nose/history`)
    ]);

    if (resHistory.ok) {
      cachedHistory = await resHistory.json();
      gasChart.data.labels = cachedHistory.map(d => new Date(d.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      gasChart.data.datasets[0].data = cachedHistory.map(d => d.sensors.mq2_asap_ppm);
      gasChart.data.datasets[1].data = cachedHistory.map(d => d.sensors.mq7_co_ppm);
      gasChart.data.datasets[2].data = cachedHistory.map(d => d.sensors.mq135_voc_ppm);
      gasChart.data.datasets[3].data = cachedHistory.map(d => d.sensors.mq3_alkohol_mgl * 100);
      gasChart.data.datasets[4].data = cachedHistory.map(d => d.sensors.mq9_hidrokarbon_ppm);
      gasChart.data.datasets[5].data = cachedHistory.map(d => d.sensors.mq4_metana_ppm);
      gasChart.update('none');

      updateLogsAndActivities(cachedHistory);
    }

    if (resLatest.ok) {
      const latest = await resLatest.json();
      updateDashboardUI(latest, cachedHistory);

      liveBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
      liveDot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500';
      liveText.textContent = 'Perangkat Terhubung';
    } else if (resLatest.status === 404) {
      liveBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200';
      liveDot.className = 'w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse';
      liveText.textContent = 'Siap Menerima Data';
    }
  } catch (err) {
    liveBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200';
    liveDot.className = 'w-1.5 h-1.5 rounded-full bg-rose-500';
    liveText.textContent = 'Koneksi Terputus';
  }
}

// Navigasi Tab Sidebar
function switchTab(tabName) {
  const tabs = ['overview', 'sensors', 'logs'];
  const titles = {
    overview: 'Overview',
    sensors: '6-MQ Sensor Array',
    logs: 'Riwayat Pembacaan Sensor'
  };

  tabs.forEach(t => {
    document.getElementById(`section-${t}`).classList.toggle('hidden', t !== tabName);
    const btn = document.getElementById(`nav-${t}`);
    if (btn) {
      btn.className = t === tabName
        ? 'nav-btn w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold bg-blue-600 text-white shadow-sm shadow-blue-600/20 transition'
        : 'nav-btn w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 transition';
    }
  });
  document.getElementById('pageTitle').textContent = titles[tabName];
}

// Export Riwayat ke CSV
function exportCSV() {
  if (!cachedHistory.length) {
    alert('Belum ada data sensor untuk diunduh.');
    return;
  }
  const headers = ['Timestamp,Device,Status,MQ2_Asap_PPM,MQ3_Alkohol_mgL,MQ135_VOC_PPM,MQ7_CO_PPM,MQ9_Hidrokarbon_PPM,MQ4_Metana_PPM'];
  const rows = cachedHistory.map(r => [
    r.timestamp,
    r.device,
    r.status,
    r.sensors.mq2_asap_ppm,
    r.sensors.mq3_alkohol_mgl,
    r.sensors.mq135_voc_ppm,
    r.sensors.mq7_co_ppm,
    r.sensors.mq9_hidrokarbon_ppm,
    r.sensors.mq4_metana_ppm
  ].join(','));

  const blob = new Blob([headers.concat(rows).join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `CabinNose_Report_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}


// Generate Dummy Data ke Server (50 sampel, timestamp 2 detik mundur)
async function generateDemoData() {
  const base = getApiBase();
  try {
    const res = await fetch(`${base}/api/cabin-nose/demo`, { method: 'POST' });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.message || 'Gagal memuat data dummy');
    }
    await fetchDashboardData();
  } catch (err) {
    alert('Gagal memuat data dummy: ' + err.message);
  }
}

// Reset Data di Server
async function resetData() {
  const base = getApiBase();
  try {
    await fetch(`${base}/api/cabin-nose/reset`, { method: 'DELETE' });
    location.reload();
  } catch (err) {
    alert('Gagal mereset data.');
  }
}

// Inisialisasi Awal & Interval Polling 2 Detik
renderSensorCards({});
fetchDashboardData();
setInterval(fetchDashboardData, 2000);