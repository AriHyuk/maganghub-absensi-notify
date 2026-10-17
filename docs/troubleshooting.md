# 🛠️ Troubleshooting Guide: Telegram Bot & Vercel Cron

Dokumen ini berisi catatan *post-mortem* dan panduan *troubleshooting* dari kasus dimana notifikasi Telegram (seperti Reminder Absen) **gagal terkirim secara diam-diam (silent failure)** meskipun cron job di Vercel berjalan dengan status 200 OK.

## ⚠️ Kasus yang Terjadi (September 2026)
1. **Gejala:** Cron job Vercel berjalan otomatis jam 15:00 WIB, API mengembalikan status `200 OK`, log menunjukkan "Mengirim reminder...", tapi pesan tidak pernah masuk ke Telegram.
2. **Kendala Debugging:** Vercel Cron tidak menampilkan error di layar saat dipanggil secara manual, dan Vercel KV (database Redis) terlanjur mengunci status menjadi `alreadySent = true`, sehingga percobaan berikutnya otomatis di-*skip*.

## 🔍 Akar Masalah (Root Cause)
Setelah ditelusuri, masalahnya bukan pada token atau Vercel, melainkan:
1. **Telegram API Error (Bad Request - can't parse entities):** 
   Pesan mengandung string `<apa yang lo kerjain hari ini>`. Telegram (yang di-set menggunakan `parse_mode: 'HTML'`) mengira ini adalah tag HTML `<apa>` yang tidak valid, sehingga API Telegram menolak pesan tersebut.
2. **Error Tersembunyi (Swallowed Error):** 
   Fungsi `sendTelegramNotification` menggunakan `try...catch`. Saat axios melempar error, error hanya di-print menggunakan `console.error` dan fungsi tidak me-return status gagal.
3. **Premature Caching (Locking):** 
   Kode langsung mengeksekusi `kvSet(reminderKey, '1', 86400)` setelah memanggil fungsi pengirim pesan, TANPA mengecek apakah pesan benar-benar sukses terkirim. Akibatnya, meskipun Telegram gagal mengirim, sistem menganggap sudah sukses dan memblokir pengiriman berikutnya.

---

## 🛠️ Cara Mencegah & Memperbaiki di Masa Depan

### 1. Jangan Gunakan Karakter `<` atau `>` Sembarangan
Jika mengirim pesan menggunakan `parse_mode: 'HTML'`, **hindari penggunaan angle brackets (`<` atau `>`)** untuk teks biasa (contoh: *placeholder*). Gunakan kurung siku `[` dan `]` atau *escape characters* (`&lt;` dan `&gt;`).

- ❌ Salah: `Ketik /draft <pekerjaanmu>` (Telegram akan crash)
- ✅ Benar: `Ketik /draft [pekerjaanmu]`

### 2. Tangkap & Return Pesan Error dari Telegram
Jika fungsi bot API gagal, error HTTP-nya harus diekstrak agar kita tahu persis di mana salahnya.
```javascript
// Di dalam sendTelegramNotification:
try {
  await axios.post(tgUrl, { ... });
  return 'Success';
} catch (err) {
  const errMsg = err.response?.data?.description || err.message;
  console.error('❌ Gagal mengirim notifikasi Telegram:', errMsg);
  return errMsg; // <- PENTING: Return errornya agar bisa dibaca pemanggil
}
```

### 3. Hanya Kunci Cache Jika Benar-Benar Sukses (Strict Deduplication)
Jangan me-lock Vercel KV (atau database apapun) sebelum memastikan bahwa pengiriman dari pihak ke-3 (Telegram API) benar-benar mengembalikan status sukses.
```javascript
const tgResult = await sendTelegramNotification(text, CHAT_ID);
if (tgResult === 'Success') {
  await kvSet(reminderKey, '1', 86400); // Lock hanya jika sukses!
} else {
  // Biarkan terbuka agar bisa dicoba ulang (retry)
  console.error('Batal lock cache karena pengiriman gagal:', tgResult);
}
```

### 4. Teknik Debugging Endpoint Vercel Serverless
Kalau API Vercel lo gagal tapi statusnya `200 OK` (seperti cron), tambahkan *payload debug* yang me-return *environment variables* (tanpa mengekspos token) dan pesan error terakhir, lalu pasang di fitur **early return**.

```javascript
// Contoh payload debug
return res.status(200).json({ 
  status: 'ok',
  debug: {
    has_tg_token: !!TELEGRAM_TOKEN,
    has_chat_id: !!CHAT_ID,
    telegram_error: tgResult
  }
});
```

Dengan langkah di atas, jika bot kembali *silent*, panggil endpoint `/api/cron` secara manual di browser dan baca key `telegram_error` pada file JSON yang muncul.

---

## ⚠️ Kasus 2: Notifikasi "Angin-anginan" & Sering Ngaret / Weekend Tidak Muncul (Oktober 2026)

### 1. Gejala
1. Notifikasi jam 15:00 WIB di hari kerja terkadang datang terlambat (ngaret 15–45 menit).
2. Di akhir pekan (Sabtu & Minggu), pesan liburan (`🏖️ Weekend Vibe Check!`) tidak pernah masuk sama sekali.

### 2. Akar Masalah (Dual Runner Mismatch)
Sistem ini memiliki dua runner terpisah: **GitHub Actions** (`notify.yml`) dan **Vercel Cron** (`vercel.json`).

| Runner | Jadwal Aktif | Karakteristik & Kendala |
| :--- | :--- | :--- |
| **GitHub Actions** (`notify.yml`) | `*/30 1-11 * * 1-5` (08:00–18:00 WIB, Senin–Jumat) | **Queue Delay:** Pada jam-jam sibuk global (08:00 UTC / 15:00 WIB), runner gratisan GitHub Actions sering mengalami antrean sehingga eksekusi terlambat.<br>**Libur Weekend:** Expression `1-5` hanya berjalan hari Senin–Jumat; **Sabtu dan Minggu tidak pernah jalan sama sekali**. |
| **Vercel Cron** (`vercel.json`) | `55 0 * * *` (07:55 WIB setiap hari) | **Tertinggal di Mode Uji Coba:** Nilai `55 0 * * *` adalah sisa testing tanggal 30 September yang belum dikembalikan ke `0 8 * * *` (15:00 WIB).<br>Ketika cron nembak jam 07:55 WIB, guard clause di `api/cron.js` (`currentHour >= 15`) menolak eksekusi, sehingga pemanggilan menjadi **NO-OP**. |

**Kesimpulan:**
- Pada hari kerja, notifikasi jam 15:00 WIB murni dieksekusi oleh GitHub Actions yang sering terkena delay antrean runner.
- Pada akhir pekan, GitHub Actions mati (`1-5`) dan Vercel Cron nembak di jam yang salah (07:55 WIB). Akibatnya, logic weekend di jam 15:00 WIB **tidak ada yang memicu sama sekali**.

### 3. Solusi & Best Practices
1. **Kembalikan Jadwal Vercel Cron ke Jam 15:00 WIB:**
   Ubah `vercel.json` agar cron `/api/cron` berjalan setiap hari pukul 08:00 UTC (15:00 WIB):
   ```json
   {
     "path": "/api/cron",
     "schedule": "0 8 * * *"
   }
   ```
   *Keunggulan:* Vercel Cron berjalan tepat pada menitnya (zero queue delay) dan aktif setiap hari (Senin–Minggu), sehingga notifikasi weekend dan reminder jam 15:00 hari kerja terkirim presisi.
2. **Pisahkan Peran Runner dengan Jelas:**
   - **Vercel Cron:** Khusus untuk trigger waktu kritis (Alarm pagi jam 05:00, Reminder jam 15:00, dan Weekend check).
   - **GitHub Actions:** Khusus untuk polling status berkala (tiap 30 menit) saat jam kerja untuk memantau status approval mentor.

