kamu tidak perlu merubah semua hanya beberap ahal berikut :
1. hapus fitur status `aman`, `waspada`, dan  `bahaya`
2. tambahakan fitur sesi jadi setelah di colok kabel daya dan dayanya tuh ada button start, pause, dan stop. dan setiap sesui seteah di sv bisa dilihat di histori dan bbisa dilihat detailnya.
3. pastiakn data per sesi ada fitur export csv nya.
4. bagain side kiri di card perangkat e-nose dihapus aja.
5. hapus data dummy dan tombolnya.
6. buatkan fitur upload data di history dan pastikan setelah import data, datanya otomatis menjadi tabel2 sesuai format yg ada.

yg lainnya biarkan saja!

---

## Status & Perintah Lanjutan

Semua 6 perubahan kode sudah diterapkan dan lolos cek sintaks (`node --check`):
- `index.js`: hapus validasi/field status (`AMAN`/`WASPADA`/`BAHAYA`), hapus endpoint `/api/cabin-nose/demo`, tambah API sesi (`GET/POST/DELETE /api/cabin-nose/sessions`).
- `serial-bridge.js`: hapus log `payload.status`.
- `public/index.html`: hapus tampilan status kabin dari badge live.
- `public/dashboard.html`: hapus card "Perangkat E-Nose" di sidebar kiri, hapus tombol "Generate Dummy Data", hapus elemen status `aman`/`waspada`/`bahaya`, tambah panel kontrol sesi (`Start`, `Pause`, `Stop & Simpan`), tabel Riwayat Sesi + Detail Sesi, tombol Export CSV per sesi, dan tombol Upload Data (CSV/JSON).
- `public/app.js`: implementasi kontrol sesi, penyimpanan sesi (server + `localStorage`), tampilan detail sesi, export CSV per sesi, serta parser upload CSV/JSON otomatis ke tabel.

### Tugas yang tersisa untuk sesi/agen berikutnya:
1. Install dependensi karena `node_modules` belum terpasang:
   ```powershell
   npm install
   ```
2. Jalankan server lokal dan verifikasi end-to-end:
   ```powershell
   node index.js
   ```
3. Uji alur berikut di browser (`http://localhost:3000/dashboard.html`) & API:
   - Kirim `POST /api/cabin-nose` tanpa field `status` (pastikan diterima `201` dan tidak ada label `AMAN`/`WASPADA`/`BAHAYA`).
   - Pastikan `POST /api/cabin-nose/demo` mengembalikan `404` dan tombol dummy serta card `Perangkat E-Nose` di sidebar sudah hilang.
   - Uji tombol `Start` -> `Pause` -> `Lanjutkan` -> `Stop & Simpan`, lalu cek sesi muncul di tab `Riwayat Pembacaan` dan bisa dibuka lewat tombol `Detail`.
   - Uji `Export CSV` pada salah satu sesi, lalu uji `Upload Data (CSV / JSON)` menggunakan file CSV hasil export tersebut dan pastikan otomatis masuk menjadi baris sesi + tabel detail sesuai format.
   - Perbaiki jika ditemukan bug kecil di UI/UX saat pengujian langsung.
