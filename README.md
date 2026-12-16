# Web-FP-IoT-2026

Struktur folder dan file pada dashbord web kami.

```
Web-FP-IoT-2026/
├── api/
│   └── index.js                # Server Express di Vercel (terima POST dari laptop & layani GET ke web)
├── node_modules/               # Folder penyimpanan library hasil npm install
├── public/                     # Folder frontend statis yang ditampilkan di Vercel
│   ├── app.js                  # Skrip client-side untuk fetch data API & update angka/grafik dashboard
│   ├── dashboard.html          # Halaman dashboard monitoring 6 sensor MQ & status fase
│   └── index.html              # Halaman utama (landing page) web
├── scripts/
│   └── serial-bridge.js        # Jembatan aktif USB (COM10) -> rekam CSV & kirim data ke Vercel (npm run live)
├── .gitignore                  # Daftar file/folder yang tidak ikut di-push ke GitHub
├── dataset_cabin_nose.csv      # File output rekaman dataset mentah sensor selama 10 sesi pengujian
├── index.js                    # Server Express versi lokal (cadangan sebelum dipindah ke api/index.js)
├── package-lock.json           # Pengunci versi detail seluruh paket npm
├── package.json                # Daftar dependensi & shortcut perintah terminal (npm run live / dev)
├── README.md                   # Catatan dokumentasi proyek
├── serial-bridge.js            # File duplikat versi lama (aman dihapus agar tidak tertukar dengan folder scripts/)
└── vercel.json                 # Konfigurasi routing Vercel (arahkan /api/* ke api/index.js & web ke public/)
```