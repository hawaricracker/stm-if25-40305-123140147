# Tugas 3: Respiratory Tracking dari Gerak Bahu

Aplikasi web *webcam live* sisi klien (*client-side browser*) untuk melacak gerakan naik-turun bahu, mengubahnya menjadi sinyal respirasi, membersihkan noise melalui pipeline DSP, dan menghitung laju napas (`napas/menit`) serta *Counter Napas* secara *real-time*.

## Identitas & Tautan Pengumpulan

| Komponen | Keterangan |
| --- | --- |
| **Mata Kuliah** | IF25-40305 Sistem Teknologi Multimedia |
| **NIM** | `123140147` |
| **Nama** | `M. Fadhil Hawari` |
| **URL Aplikasi (Vercel)** | https://stm-if25-40305-123140147-03respirat.vercel.app/ |
| **Folder Repositori GitHub** | https://github.com/hawaricracker/stm-if25-40305-123140147/tree/main/03_respiratory_tracking |
| **Video Demo (1-3 Menit)** | https://drive.google.com/file/d/15qqbZdE0LQLnTmJNbFYO4rXRIN63sfII/view?usp=sharing |

---

## Cara Menggunakan Aplikasi

1. Buka URL Vercel di atas pada browser modern (dapat dibuka langsung tanpa login maupun di mode Incognito).
2. Klik tombol **Aktifkan Kamera** di bawah kotak pratinjau webcam dan berikan izin kamera.
3. Posisikan tubuh tegak pada jarak **50-80 cm** dari kamera dengan pencahayaan cukup sehingga bahu kiri, bahu kanan, dan kontras terhadap latar belakang terlihat jelas.
4. Pilih metode pelacakan di bilah atas:
   - **Metode A: Farneback (Klasik):** geser atau ubah ukuran kotak ROI ke batas bahu atas dan latar belakang (bisa memakai mouse/sentuhan atau tombol panah keyboard saat fokus berada di pratinjau kamera; tahan `Shift + Panah` untuk geser lebih lebar). Klik **Reset Kotak ROI** untuk kembali ke posisi awal.
   - **Metode B: MediaPipe Pose (11 & 12):** lokasi bahu kiri (`11`) dan bahu kanan (`12`) terdeteksi otomatis, tidak perlu menggeser kotak ROI.
5. Tahan posisi stabil minimal **3 detik** hingga grafik sinyal bersih tampil dan minimal **15 detik** agar angka **Laju Napas (`napas/mnt`)** stabil muncul.
6. Kontrol tambahan pada panel **Kontrol & Aksi** (filter Butterworth `0,1-0,7 Hz` aktif otomatis di seluruh sesi):
   - **Jeda (`Space`):** menjeda sementara atau melanjutkan pelacakan.
   - **Reset (`R`):** mengulang *Counter Napas* dan timer durasi ke `0`.
   - **Simpan PNG:** mengunduh gambar (`1040x640`) perbandingan sinyal mentah (sebelum preprocessing) dan sinyal bersih setelah Butterworth + Detrend + MAD beserta ringkasan angka laju napas.

### Menjalankan Secara Lokal

Karena aplikasi memakai ES Modules (`<script type="module">`) dan akses webcam `getUserMedia` membutuhkan konteks aman (`HTTPS` atau `localhost`), jalankan server HTTP lokal dari dalam folder `03_respiratory_tracking`:

```bash
python -m http.server 8000
```

Lalu buka `http://localhost:8000` di browser.

---

## Rancangan Pipeline

```mermaid
flowchart TD
  CAM["Webcam Live"] --> MODE{"Pilih Metode"}

  MODE -->|"Metode A: Klasik"| ROI["Crop ROI Bahu & Pra-proses"]
  ROI --> FB["Optical Flow Farneback"]
  FB --> FBMF{"Gerak Besar?"}
  FBMF -->|"Ya"| FBKEEP["Freeze Sinyal"]
  FBMF -->|"Tidak"| FBPOS["Akumulasi Posisi Vertikal"]

  MODE -->|"Metode B: Hybrid Pose"| DOWN["Pra-proses Frame"]
  DOWN --> LK["Pelacakan Lucas-Kanade Tiap Frame"]
  DOWN -->|"Tiap 24 Frame"| MP["Deteksi Bahu MediaPipe Pose"]
  MP --> ANCHOR["Koreksi Jangkar & Tanam Ulang Fitur"]
  LK --> LKMF{"Gerak Besar?"}
  LKMF -->|"Ya"| MPFREEZE["Freeze Sinyal"]
  LKMF -->|"Tidak"| LKPOS["Akumulasi Posisi % Lebar Bahu"]

  FBKEEP --> BUF["Buffer Sinyal 30 Detik"]
  FBPOS --> BUF
  MPFREEZE --> BUF
  LKPOS --> BUF

  BUF --> RESAMP["Resampling 10 Hz"]
  RESAMP --> DET["Linear Detrend"]
  DET --> BW["Filter Bandpass Butterworth 0,1-0,7 Hz"]
  BW --> MAD["Hitung Ambang Adaptif MAD & Masking Freeze"]
  MAD --> FLAT{"Sinyal Datar?"}
  FLAT -->|"Ya"| ISFLAT["Tidak Dihitung"]
  FLAT -->|"Tidak"| PEAKS["Deteksi Puncak Napas"]
  PEAKS --> BPM["Hitung Laju Napas dari Median Jarak Puncak"]
  PEAKS --> CNT["Tambah Counter Napas"]
```

### Alasan Pemilihan Setiap Langkah

1. **Sinkronisasi Frame Webcam:**
   Loop hanya memproses saat frame video baru benar-benar tiba agar perhitungan kecepatan gerak bahu tidak berlipat ganda. *Jika dibuang:* pembacaan kecepatan menjadi terlalu tinggi dan memicu *freeze* palsu berulang kali.
2. **Metode A: Optical Flow Farnebäck pada ROI Bahu:**
   Gerak vertikal dirata-ratakan dari piksel ROI yang diperkecil dan dihaluskan supaya noise kamera berkurang, tanpa memakai model *deep learning*. *Jika pra-proses blur atau pengecilan ROI dibuang:* noise latar membesar dan komputasi OpenCV.js menjadi lebih berat.
3. **Metode B: Hybrid MediaPipe Pose Tiap 24 Frame + Lucas-Kanade:**
   MediaPipe mendeteksi posisi serta lebar bahu otomatis sebagai acuan tiap 24 frame, lalu Lucas-Kanade melacak titik fitur bahu di tiap frame. *Jika hanya memakai MediaPipe tiap frame tanpa Lucas-Kanade:* getaran kecil bawaan titik pose membuat *Counter Napas* terus bertambah meski tubuh diam.
4. **Motion Freeze Multi-Sumbu:**
   Membekukan akumulasi sinyal sesaat ketika bahu bergeser, condong, miring, atau menyentak melebihi batas wajar pernapasan. *Jika dibuang:* gerakan berganti posisi duduk akan terbaca sebagai beberapa napas palsu.
5. **Resampling 10 Hz, Detrend, & Butterworth 0,1-0,7 Hz:**
   Menyeragamkan jarak waktu sampel webcam ke 10 Hz, membuang kemiringan tren lambat (*detrend*), lalu menyaring sinyal di luar rentang napas normal `0,1-0,7 Hz`. *Jika dibuang:* perubahan postur jangka panjang dan getaran kecil kamera mengganggu pembacaan puncak gelombang.
6. **Ambang Adaptif MAD & Estimasi Laju Napas:**
   Menentukan tinggi minimal puncak napas dari sebaran median sinyal dan menolak riak kecil saat diam (`sigma < 0,09`), lalu menghitung laju napas dari jarak median antar-puncak yang valid. *Jika dibuang:* noise kecil mudah melewati batas puncak dan ikut terhitung sebagai napas.

### Temuan Eksperimen & Alasan Desain

- **Motion Freeze + MAD Non-Freeze:** Gerak badan besar sempat menyeret ambang puncak naik sehingga napas normal ikut terabaikan; sampel zona *freeze* kini dikecualikan dari `MAD` agar tidak merusak ambang napas berikutnya.
- **Sinkronisasi Frame Kamera:** `requestAnimationFrame` sempat memicu *freeze* palsu pada `VY = 25 px/dtk` karena menghitung frame duplikat; pemrosesan dikunci hanya saat frame baru tiba lewat `requestVideoFrameCallback`.
- **Metode B Hybrid 24 Frame + Lucas-Kanade:** MediaPipe tiap frame memiliki *jitter* `~1 px` yang memicu counter naik saat diam; solusinya MediaPipe hanya dipakai mendeteksi jangkar bahu `11` & `12` tiap `24 frame`, sedangkan `23` frame antaranya dilacak Lucas-Kanade (`% lebar bahu`) dengan *freeze* 4-sumbu.
- **Tanpa CLAHE, Tanpa FFT, & 100% Client-Side JS:** CLAHE dihapus karena memperkuat noise latar, FFT diganti *median* jarak antar-puncak yang lebih stabil pada jendela `15-30 dtk`, serta UI/DSP di-*throttle* ke `10 Hz` agar webcam lancar `30 FPS` di browser tanpa mengirim video ke server.

---

## Parameter Penting Pipeline

| Tahap | Parameter / Berkas | Nilai Aktual | Fungsi |
| --- | --- | --- | --- |
| Jendela Analisis | `WINDOW_SEC` (`js/dsp.js`) | `30.0 dtk` | Panjang riwayat sinyal untuk detrend, MAD, dan grafik |
| Durasi Minimal BPM | `MIN_BPM_SEC` (`js/dsp.js`) | `15.0 dtk` | Durasi minimal sebelum angka `napas/mnt` ditampilkan |
| Laju Sampling & Render | `FS` (`js/dsp.js`) & `app.js` | `FS = 10.0 Hz`, update DSP & grafik dibatasi `10 Hz` (`100 ms`), webcam `ideal 30 FPS` | Menyamakan laju resampling DSP sekaligus menjaga pratinjau ringan |
| Bandpass Filter | `BUTTER_SOS` (`js/dsp.js`) | Butterworth orde 2, `0,1-0,7 Hz` (`sosfiltfilt`), selalu aktif | Loloskan `6-42 napas/menit`, zero-phase |
| Ambang Puncak & Datar | `MIN_PROM_ABS` (`js/app.js`, `js/dsp.js`) | `minPromAbs = 0,15`, `minSigma = 0,09` | Menolak riak sangat kecil saat subjek diam |
| Jarak & Jeda Counter | `distance`, `updateCounter` (`js/dsp.js`) | `1,4 dtk` / `tPeak <= tNow - 0,6 dtk`, jeda `1,2 dtk` | Batas napas cepat maks ~42,8/mnt & cegah hitung ganda |
| Metode A (Farneback) | `tracker-farneback.js` & `app.js` | ROI default `{0.58, 0.74, 0.22, 0.22}`, `96x72`, `maxVy = 25`, `maxVx = 12,5 px/dtk`, cooldown `0,4 dtk` | Dense optical flow klasik pada ROI bahu |
| Metode B (Pose + LK) | `tracker-pose.js` & `app.js` | `DETECT_INTERVAL = 24`, frame kerja `320x240` (input Pose & LK), max `12` fitur/bahu, `trimmedMean` 20%, `maxVy = 9,5`, `maxVx = 7,5`, `maxScale = 20,0`, `maxTilt = 9,5`, `hardSpike = 18,0`, `maxAnchorErrPct = 10%`, cooldown `0,45 dtk` | Deteksi bahu 11 & 12 berkala + pelacakan LK mikro |

---

## Bukti Preprocessing (Sebelum vs Sesudah)

Gunakan tombol **Simpan PNG** di aplikasi setelah merekam minimal 15-30 detik untuk masing-masing metode. Setiap gambar ekspor berukuran `1040x640` dan langsung menampilkan perbandingan panel atas (**1. Sinyal Mentah**) dengan panel bawah (**2. Setelah Preprocessing: Butterworth 0,1-0,7 Hz + Detrend + MAD**). Simpan hasilnya ke folder `img/`:

| Metode | Grafik Sebelum vs Sesudah (`Simpan PNG`) | Catatan Pengamatan |
| --- | --- | --- |
| **Metode A: Farneback (Klasik)** | ![Preprocessing Metode A](img/farneback.png) | `20 dtk` \| `24,0 napas/mnt` (`Counter: 7`). Riak frekuensi tinggi di ~4 dtk awal & pergeseran baseline (`-1,5..6,4`) bersih menjadi kurva terpusat di nol (`thr 0,20`, `6 puncak` valid). |
| **Metode B: Pose 1/24 + LK** | ![Preprocessing Metode B](img/mediapipe.png) | `18 dtk` \| `26,1 napas/mnt` (`Counter: 7`). Riak kecil di ~3 dtk awal & akhir (`-0,7..1,4`) terhaluskan menjadi gelombang sinusoidal bersih (`thr 0,07`, `6 puncak` valid). |

Tangkapan layar antarmuka berjalan untuk kedua metode:

| Metode A: Farneback (Klasik) | Metode B: MediaPipe Pose 1/24 + LK |
| --- | --- |
| ![Demo Metode A](img/a_demo.png) | ![Demo Metode B](img/b_demo.png) |

- **Live Metode A (`img/a_demo.png`):** `30 FPS`, `18,8 napas/mnt`, `Counter: 4 (16,7 dtk)`, `MAD/Prom: 0,85/0,43`, `thr 0,21`.
- **Live Metode B (`img/b_demo.png`):** `30 FPS`, `Pose 1/24 + LK (23 ttk)`, `12,8 napas/mnt`, `Counter: 3 (17,4 dtk)`, `thr 0,06`, serta `Motion Freeze` (`GERAK BESAR - DIABAIKAN`) menahan gerak mendadak.

---

## Hasil Uji Mandiri

| Skenario Uji | Manual (hitung napas) | Metode A: Farneback (hitung napas) | Galat A | Metode B: Pose + LK (hitung napas) | Galat B | Catatan |
| --- | --- | --- | --- | --- | --- | --- |
| Napas Pelan | 3 | 4 | +1 (33,3%) | 3 | 0 (0%) | Metode B tepat, A lebih 1 napas |
| Napas Normal | 5 | 6 | +1 (20,0%) | 6 | +1 (20,0%) | Keduanya selisih +1 napas |

---

## Kesimpulan Metode & Preprocessing Terbaik

- **Metode Terbaik (Metode B: Pose 1/24 + Lucas-Kanade):** Pada uji mandiri, Metode B mencatat galat rata-rata lebih kecil (`0,5` napas / `10,0%`, tepat `0` galat saat napas pelan) dibanding Metode A (`1,0` napas / `26,7%`), serta melacak bahu `11` & `12` otomatis (`% lebar bahu`) tanpa perlu menggeser kotak ROI. Kedua metode sama-sama berjalan konstan `30 FPS`.
- **Manfaat Preprocessing:** Linear Detrend dan Butterworth Bandpass `0,1-0,7 Hz` terbukti meredam riak awal & drift baseline (`img/farneback.png`, `img/mediapipe.png`), ambang adaptif **MAD** menyesuaikan `thr` ke skala sinyal (`0,20-0,21` pada Farneback vs `0,06-0,07` pada Pose), dan **Motion Freeze** (`img/b_demo.png`) menahan gerak badan besar agar tidak dihitung sebagai napas.

---

## Keterbatasan & Privasi

### Keterbatasan Sistem
- Memerlukan kontras yang cukup antara pakaian di bahu dan latar belakang (pada Metode A, baju polos sewarna dinding di dalam ROI menurunkan akurasi *optical flow*; pada Metode B, tekstur bahu/kerah yang terlalu minim mengurangi jumlah sudut *goodFeaturesToTrack* sehingga turun ke grid fallback).
- Pencahayaan sangat redup memicu *auto-exposure* kamera laptop sehingga FPS webcam turun ke ~10-12 FPS dan meningkatkan noise sensor.
- Gerakan tubuh berulang dengan frekuensi mirip napas (`0,1-0,7 Hz`) namun cukup pelan sehingga tidak memicu *motion freeze* (`vy` di bawah ambang) masih dapat ikut terbaca sebagai gelombang sinyal.
- Posisi bahu kanan dan kiri minimal harus terlihat jelas di frame kamera (`landmarks[11]` & `landmarks[12]` dengan `visibility >= 0,4` untuk Metode B).

### Privasi Pengguna
Seluruh akses kamera dan pemrosesan visi komputer (OpenCV.js 4.10.0, MediaPipe Tasks Vision 0.10.18, serta filter DSP JavaScript) berjalan **100% lokal di browser pengguna**. Aplikasi ini tidak menyimpan rekaman video, tidak mengunggah frame webcam ke server mana pun, dan dikonfigurasi dengan header `Permissions-Policy: camera=(self)` pada `vercel.json`.

---

## Struktur Folder `03_respiratory_tracking`

```text
03_respiratory_tracking/
├── README.md                  # Dokumentasi rancangan pipeline, parameter, & hasil uji
├── index.html                 # Struktur antarmuka web tunggal
├── styles.css                 # Tata letak responsif & skema warna terang/gelap
├── vercel.json                # Kebijakan header Vercel (Permissions-Policy: camera=(self))
├── assets/
│   └── mascot.jpg             # Ilustrasi dekoratif antarmuka
├── img/
│   ├── a_demo.png             # Tangkapan layar aplikasi live Metode A (Farneback)
│   ├── b_demo.png             # Tangkapan layar aplikasi live Metode B (Pose 1/24 + LK)
│   ├── farneback.png          # Grafik sebelum vs sesudah preprocessing Metode A
│   └── mediapipe.png          # Grafik sebelum vs sesudah preprocessing Metode B
└── js/
    ├── app.js                 # Orkestrasi webcam, frame-gating, UI, ROI drag/keyboard, & ekspor PNG
    ├── dsp.js                 # Resampling 10 Hz, detrend, Butterworth 0,1-0,7 Hz, MAD, peak & counter
    ├── chart.js               # Renderer kanvas HiDPI & eksport perbandingan PNG
    ├── tracker-farneback.js   # Metode A: OpenCV.js Dense Optical Flow Farneback
    └── tracker-pose.js        # Metode B: Hybrid MediaPipe Pose (1/24 frame) + Lucas-Kanade
```

---

## Catatan Penggunaan AI

Sesuai ketentuan tugas *AI Boleh Ngoding, Arsitektur Pipeline Milikmu*:
- **Bagian yang dibantu AI:** penulisan *boilerplate* antarmuka HTML/CSS responsif dan tema terang/gelap, pengikatan API kamera `getUserMedia` / `requestVideoFrameCallback`, renderer grafik kanvas HiDPI dan ekspor PNG, pemuatan/integrasi CDN OpenCV.js 4.10.0 & MediaPipe Tasks Vision serta debugging manajemen memori `cv.Mat`.
- **Bagian rancangan & validasi mahasiswa:** penentuan strategi perbandingan Metode A (Farnebäck ROI bahu) vs Metode B (*hybrid* MediaPipe 1/24 frame + Lucas-Kanade), observasi langsung efek *motion freeze* yang sempat menyeret ambang MAD, identifikasi masalah *jitter* dan counter naik saat diam di MediaPipe, penentuan pengabaian CLAHE & FFT serta penggunaan jarak antar-puncak dengan Butterworth `0,1-0,7 Hz`, penyetelan ambang gerak besar berdasarkan uji webcam, serta pelaksanaan uji mandiri 1 menit dan perekaman video demo.
