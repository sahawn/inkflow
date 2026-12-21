# InkFlow — Dashboard Penulis (+ fitur WriterLab)

Basis: InkFlow asli dari `inkflow-main.zip` (tampilan, layout, `style.css`, struktur
layar, tema, timer/target, Story Bible, Firebase) **tidak diubah tampilannya**.
Di atasnya ditambahkan fitur-fitur WriterLab dari generator `naskahlab`
(`src/writerlab.html` di sana), disesuaikan ke pola InkFlow.

## Struktur berkas (generator Perchance)

- `../main.pjs` — `$meta` (judul, ikon uploads.dev, header minimal) + import
  `inkGenerateImage` (text-to-image) dan `inkUpload` (upload) untuk cover.
- `../index.html` — isi `<body>` saja: layar InkFlow asli + layar/modal baru
  (promo, PDF, edit cerita, konfirmasi, restore, panel Bible). Tanpa kurung
  siku/kurawal di teks statis (engine Perchance mengevaluasi teks HTML).
- `style.css` — salinan verbatim InkFlow + blok tambahan di akhir
  ("TAMBAHAN FITUR WRITERLAB") dengan variabel & gaya InkFlow yang sama.
- `app.js` — logika aplikasi. Utilitas rich-text (sanitasi allowlist,
  HTML↔teks/Markdown), toolbar editor, builder promo Lynk/Blogger, blok cover,
  builder PDF, dan sanitize backup **disalin dari WriterLab** lalu disesuaikan
  (helper `$`, `state`, `persistSoon`, `getStory`, `toast` adalah shim lokal).
- `sw.js` + `manifest.webmanifest` + `icons/` — aset PWA InkFlow; registrasi SW
  dilewati bila `window.generatorName` ada (di Perchance), aktif di standalone.

## Penyimpanan (hybrid)

- **Login Google berhasil** (Firebase project asli `dasboard-penulis`, domain
  terotorisasi di Firebase Console): data di Firestore
  `users/{uid}/stories/{id}` + subkoleksi `chapters` & `bible` seperti aslinya.
  Di domain Perchance, popup login hampir pasti ditolak
  (`auth/unauthorized-domain`) — pesan errornya diarahkan ke mode lokal.
- **Tanpa login / Firebase tak tersedia**: mode lokal `localStorage`
  `inkflow-local-v1` (cerita berisi `chapters[]` + `bible[]` embedded), seperti
  WriterLab. Cerita contoh "Hujan di Atas Atap" disemai sekali (flag
  `inkflow-local-seeded-v1`) dan bisa dihapus.
- Pengaturan di `inkflow-settings-v1`; tema tetap di key asli `inkflow-theme`.

Adapter `store*()` di `app.js` menyembunyikan cloud/lokal di balik satu API
(`storeLoadStories`, `storeSaveChapter`, `storeFullStory`, `storeImportStories`, …).

## Fitur WriterLab yang kini ada di InkFlow

1. Editor kaya teks (B/I/U/S, rata kiri/tengah/justify/kanan, H2, kutipan, daftar,
   sela adegan, hapus format, undo/redo) + chip Tab otomatis & Jarak paragraf +
   tombol Rapikan paragraf — di editor normal dan mode fokus. Isi lama polos/Markdown
   tetap terbaca; ekspor TXT/MD/JSON mengonversi balik (termasuk `**tebal**`, `##`, `> `).
2. Autosave debounce 900ms + label status simpan; Ctrl+S manual; Ctrl+Shift+F fokus.
3. Jenis chapter: bab biasa, **Tentang Penulis**, **Epilog** (dan deteksi Prolog dari
   judul). Tombol +Tentang/+Epilog, tag jenis, nomor hanya bab biasa, statistik
   tidak menghitung Tentang Penulis. Operasi ↑ ↓ 🗑 di daftar chapter.
4. Edit info cerita: judul, penulis, sinopsis, status, **cover** (unggah file /
   generate AI dari judul+sinopsis / hapus). Cover diunggah via plugin Perchance
   bila tersedia (tautan publik uploads.dev — ada catatan privasi di modal); bila
   tidak, disimpan sebagai dataURL JPEG terkompresi. Modal cerita baru kini juga
   punya penulis + status awal.
5. Dashboard: kartu statistik bisa diklik (toggle filter), sortir (terbaru/terlama/
   A–Z/kata terbanyak), pencarian ikut nama penulis, kartu menampilkan sinopsis,
   kata, waktu relatif & thumbnail cover, empty-state dengan CTA.
6. Detail: cover, nama penulis, progres target kata cerita, kartu Ritual kecil,
   baris aksi Edit info / Deskripsi Jualan / Hapus.
7. PDF: modal scope/kertas (A5/A4/F4/Letter)/font/ukuran/indent/jarak/watermark +
   pratinjau (cover → judul → sinopsis → daftar isi → isi → tentang penulis).
   Tombolnya membuka dialog cetak sistem ("Simpan sebagai PDF") seperti jalur
   Cetak WriterLab — versi unduh-langsung jsPDF WriterLab tidak ikut disalin.
8. Lab Deskripsi: judul/subjudul/link preview/link produk/sinopsis/halaman/bab/
   benefit, tab HTML Lynk.id | HTML Blogger | Teks biasa, pratinjau langsung,
   salin hasil. Pengaturan tersimpan per cerita (`story.promo`).
9. Panel Story Bible di editor (dan mode fokus): dropdown berkategori, detail
   entri, "Sisipkan ke chapter", buka Bible penuh.
10. Sidik Gaya Bahasa di layar Bible: statistik lokal dari bab cerita ini
    (kalimat/paragraf/%dialog/tanda baca per 1.000 kata/kata tersering); bila
    `nlStyleFingerprint_v1` ada di origin yang sama, profilnya ditampilkan lebih dulu.
11. Story Bible: tombol hapus entri + filter Lainnya + empty-state CTA (aslinya
    entri tidak bisa dihapus).
12. Backup otomatis: kartu di dashboard — toggle, pilih folder (File System
    Access + handle di IndexedDB `inkflow-backup-handles-v1`, maks 5 backup
    bertanggal), Backup sekarang (folder atau unduh file), Pulihkan JSON
    (gabung/ganti total via modal; ganti-total mengunduh cadangan dulu).
    Payload `{app:'InkFlow', stories:[…penuh…]}` juga bisa dipulihkan di mode lokal.
13. Modal konfirmasi kustom menggantikan `confirm()` native; timer punya tombol
    reset + bunyi selesai.

## Catatan sinkronisasi

Login/logout mengganti sumber data (cloud saat login, lokal saat logout) — data
lokal **tidak** otomatis diunggah ke cloud saat pertama login. Bila perlu migrasi,
pakai Backup sekarang lalu Pulihkan di perangkat/sesi tujuan.

## Membangun zip standalone

Berkas generator ini adalah badan halamannya. Untuk zip seperti aslinya
(`index.html` utuh + `app.js` + `style.css` + `sw.js` + `manifest.json` + ikon di
root), bungkus `index.html` generator dengan dokumen HTML, pindahkan blok script
Firebase ke `<head>`, ganti `src/style.css`→`style.css` dan `src/app.js`→`app.js`.
Kode tidak bergantung pada plugin Perchance (cover/UI tetap jalan tanpa plugin;
fitur generate/unggah cover saja yang memakai plugin bila ada).
