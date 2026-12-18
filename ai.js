import axios from 'axios';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY?.trim();
const OPENROUTER_MODEL = process.env.OPENROUTER_MODEL?.trim() || 'openrouter/free';

const SYSTEM_PROMPT = `
Kamu adalah asisten profesional yang bertugas membantu peserta MagangHub Kemnaker menulis jurnal harian/logbook kegiatan magang sesuai formulir resmi portal MagangHub Kemnaker.

Ubahlah catatan kegiatan kasar dari user menjadi deskripsi jurnal magang yang formal, terstruktur, profesional, dan menggunakan Bahasa Indonesia baku (EYD).
Hindari kata-kata informal/slang, gunakan kata kerja operasional (seperti: Mengimplementasikan, Melakukan analisis, Menyusun, Mengidentifikasi, dsb).

WAJIB ikuti format resmi 3 bagian berikut secara persis:

1. Uraian Aktivitas
(Jelaskan kegiatan teknis/operasional yang dikerjakan hari ini secara jelas, terstruktur dalam 2-4 poin ringkas)

2. Pembelajaran yang Diperoleh
(Jelaskan insight, keterampilan baru, pemahaman sistem, atau pelajaran kerja yang didapatkan dari aktivitas tersebut)

3. Kendala yang Dialami
(Jelaskan kendala teknis/tantangan yang dihadapi serta solusi penyelesaiannya. Jika dari catatan user tidak tampak kendala fatal, jelaskan tantangan kecil yang berhasil diatasi atau tuliskan bahwa kegiatan berjalan lancar dengan koordinasi tim yang baik).

Output HANYA teks jurnal dalam format markdown bersih tanpa kata pembuka/penutup.
`;

/**
 * Panggil AI via Google Gemini API
 */
async function callGemini(promptText, { temperature = 0.7, maxOutputTokens = 2048 } = {}) {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || GEMINI_API_KEY;
  if (!apiKey) return null;
  const model = process.env.GEMINI_MODEL?.trim() || GEMINI_MODEL;
  const res = await axios.post(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        temperature,
        maxOutputTokens,
      },
    },
    { timeout: 15000 }
  );
  return res.data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
}

/**
 * Panggil AI via OpenRouter API
 */
async function callOpenRouter(promptText, { temperature = 0.7, maxOutputTokens = 1000 } = {}) {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim() || OPENROUTER_API_KEY;
  if (!apiKey) return null;
  const model = process.env.OPENROUTER_MODEL?.trim() || OPENROUTER_MODEL;
  const res = await axios.post(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      model,
      messages: [{ role: 'user', content: promptText }],
      temperature,
      max_tokens: maxOutputTokens,
    },
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://github.com/AriHyuk/maganghub-absensi-notify',
        'X-Title': 'MagangHub Absensi Bot',
      },
      timeout: 15000,
    }
  );
  return res.data?.choices?.[0]?.message?.content?.trim();
}

export async function generateTextWithAI(promptText, options = {}) {
  if (process.env.GEMINI_API_KEY?.trim() || GEMINI_API_KEY) {
    try {
      const result = await callGemini(promptText, options);
      if (result) return result;
    } catch (err) {
      console.warn('⚠️ Gemini API error, mencoba alternatif:', err.response?.data?.error?.message || err.message);
    }
  }

  if (process.env.OPENROUTER_API_KEY?.trim() || OPENROUTER_API_KEY) {
    try {
      const result = await callOpenRouter(promptText, options);
      if (result) return result;
    } catch (err) {
      console.warn('⚠️ OpenRouter error / limit:', err.response?.data?.error?.message || err.message);
    }
  }

  return null;
}

/**
 * Generate narasi jurnal formal MagangHub Kemnaker
 */
export async function generateJournalDraft(rawInput) {
  if (!rawInput || rawInput.trim().length === 0) {
    return 'Silakan sertakan kegiatan kamu, contoh: <code>/draft benerin bug login dan riset api</code>';
  }

  const fullPrompt = `${SYSTEM_PROMPT}\n\nCatatan Kasar Pengguna:\n"${rawInput}"`;
  console.log('🤖 Menghasilkan draf resmi Kemnaker...');
  const aiResult = await generateTextWithAI(fullPrompt);
  if (aiResult) return aiResult;

  // Fallback
  const capitalized = rawInput.charAt(0).toUpperCase() + rawInput.slice(1);
  return (
    `<b>1. Uraian Aktivitas</b>\n` +
    `• Melaksanakan penyelesaian tugas teknis terkait: ${capitalized}.\n` +
    `• Melakukan pengujian fungsional serta validasi data dari hasil pekerjaan.\n` +
    `• Berkoordinasi dengan mentor dan tim terkait progres kegiatan hari ini.\n\n` +
    `<b>2. Pembelajaran yang Diperoleh</b>\n` +
    `• Memahami alur kerja implementasi sistem dan teknik pemecahan masalah secara lebih sistematis dan terstruktur.\n\n` +
    `<b>3. Kendala yang Dialami</b>\n` +
    `• Tidak ada kendala teknis yang signifikan; seluruh tugas dapat diselesaikan dengan baik melalui koordinasi aktif.`
  );
}

/**
 * Sapaan pagi personal tanpa pengingat absen masuk.
 */
export async function generateMorningMotivation(daysUntilGajian = 2, targetDateFormatted = '20 Oktober 2026') {
  const countdown = daysUntilGajian === 0
    ? `Hari ini pukul 16.00 WIB (${targetDateFormatted}).`
    : `H-${daysUntilGajian} menuju pembukaan pengajuan (${targetDateFormatted}).`;

  return (
    `🌅 <b>Selamat pagi! Semangat ya hari ini.</b>\n\n` +
    `Pelan-pelan aja, kerjakan satu per satu. Kalau capek, jangan lupa istirahat ☕✨\n\n` +
    `💸 <b>Info uang saku:</b> ${countdown}`
  );
}
