import axios from 'axios';
import { formatGajianCountdown } from './gajian.js';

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
async function callGemini(promptText, { temperature = 0.7, maxOutputTokens = 2048, thinkingBudget = null } = {}) {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || GEMINI_API_KEY;
  if (!apiKey) return null;
  const model = process.env.GEMINI_MODEL?.trim() || GEMINI_MODEL;
  const generationConfig = {
    temperature,
    maxOutputTokens,
    ...(thinkingBudget !== null ? { thinkingConfig: { thinkingBudget } } : {}),
  };
  const res = await axios.post(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig,
    },
    { timeout: 20000, signal: AbortSignal.timeout(20000) }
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
      timeout: 20000,
      signal: AbortSignal.timeout(20000),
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
 * Generate draf jurnal naratif 3 paragraf dengan konteks memori magang untuk submit portal.
 */
export async function generateNarrativeJournal(
  story,
  { memory = '', previousDraft = null, revisionNote = '', date = '', summarizeFn = generateTextWithAI } = {}
) {
  const cleanStory = String(story || '').trim();
  if (!cleanStory) throw new Error('Cerita kegiatan kosong.');

  const revisionBlock = previousDraft && revisionNote
    ? [
        '',
        'DRAFT SEBELUMNYA:',
        `Uraian Aktivitas: ${previousDraft.activity_log}`,
        `Pembelajaran yang Diperoleh: ${previousDraft.lesson_learned}`,
        `Kendala yang Dialami: ${previousDraft.obstacles}`,
        '',
        `CATATAN REVISI PENGGUNA: "${revisionNote.trim()}"`,
        'Perbarui draft sebelumnya mengikuti catatan revisi pengguna tanpa menghilangkan bagian lain yang masih relevan.',
      ].join('\n')
    : '';

  const prompt = [
    'Kamu membantu peserta magang menulis laporan harian resmi MagangHub Kemnaker dalam Bahasa Indonesia baku dan natural.',
    'Gaya tulisan: tiap kolom berupa 1 paragraf naratif yang rapi dan mengalir (bukan bullet list, tanpa markdown, tanpa tag HTML).',
    'Aturan ketat:',
    '1. Hanya tulis kegiatan berdasarkan cerita pengguna dan konteks memori yang relevan. JANGAN mengarang proyek, angka, atau kejadian yang tidak disebutkan.',
    '2. Jika ada kemungkinan typo atau singkatan (mis. "wap" -> "WAF" jika sesuai memori), perbaiki dengan wajar dan jelaskan singkat di field "assumptions". Jika tidak ada asumsi khusus, isi "assumptions" dengan string kosong "".',
    '3. Masing-masing field "activity_log", "lesson_learned", dan "obstacles" WAJIB minimal 130 karakter dan maksimal 900 karakter (portal mensyaratkan minimal 100 karakter).',
    '4. Jika pengguna tidak menyebut kendala spesifik, jelaskan kendala teknis wajar dari aktivitas yang disebutkan (mis. proses penelusuran/penyesuaian pada aktivitas tersebut) tanpa mengarang insiden baru.',
    '5. Balas HANYA JSON valid tanpa markdown fence dengan struktur persis:',
    '{"assumptions":"","activity_log":"","lesson_learned":"","obstacles":"","memory_note":"1 kalimat ringkas fakta project/istilah/kegiatan hari ini untuk memori"}',
    date ? `\nTanggal: ${date}` : '',
    memory ? `\nMEMORI KONTEKS MAGANG:\n${memory}` : '',
    `\nCERITA PENGGUNA:\n"${cleanStory}"`,
    revisionBlock,
  ].filter(Boolean).join('\n');

  const raw = await summarizeFn(prompt, { temperature: 0.35, maxOutputTokens: 2048 });
  if (!raw) throw new Error('AI tidak merespons. Coba kirim ulang sebentar lagi.');

  const cleaned = raw.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  let parsed;
  try {
    if (start === -1 || end === -1 || end < start) throw new Error('no json');
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    throw new Error('Format hasil draf AI tidak valid. Coba ulangi /absen.');
  }
  const draft = {
    assumptions: String(parsed.assumptions || '').trim(),
    activity_log: String(parsed.activity_log || '').trim(),
    lesson_learned: String(parsed.lesson_learned || '').trim(),
    obstacles: String(parsed.obstacles || '').trim(),
    memory_note: String(parsed.memory_note || '').trim().slice(0, 220),
  };

  if (!draft.activity_log || !draft.lesson_learned || !draft.obstacles) {
    throw new Error('Hasil draf AI tidak lengkap (ada kolom kosong).');
  }
  return draft;
}

const FALLBACK_MORNING_OPENERS = [
  'Kopi dulu sebentar, baru cicil satu task paling ringan biar ritmenya kebentuk ☕',
  'Nggak perlu langsung ngebut — yang penting hari ini ada satu progress nyata yang beres.',
  'Cek prioritas pagi ini, beresin yang paling ganggu dulu supaya siang lebih santai.',
  'Gas tipis-tipis aja, jangan lupa minum air dan istirahat mata tiap beberapa jam.',
  'Kalau ada blocker, catat dan lempar lebih pagi biar nggak numpuk pas sore.',
  'Ambil satu masalah kecil dulu buat pemanasan, sisanya biasanya ikut ngalir.',
  'Fokus ke hal yang bisa dikontrol hari ini; bug dan drama kerjaan diselesaikan satu per satu.',
  'Tutup hari nanti dengan catatan rapi biar pas sore tinggal santai.',
];

function escapeHtmlPlain(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function getWibDayIndex(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now).split('-').map(Number);
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86_400_000);
}

/**
 * Sapaan pagi dinamis dengan tanggal WIB dan status uang saku yang deterministik.
 */
export async function generateMorningMotivation(
  daysUntilGajian = 2,
  targetDateFormatted = '20 Oktober 2026',
  {
    gajianInfo = null,
    now = new Date(),
    claim = null,
    claimStatus = 'unavailable',
    aiFn = generateTextWithAI,
    useAi = true,
  } = {}
) {
  const todayLabel = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);
  const weekday = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
  }).format(now);
  const countdown = gajianInfo
    ? formatGajianCountdown(gajianInfo, now, { claim, claimStatus })
    : (daysUntilGajian === 0
        ? `Hari ini pukul 16.00 WIB (${targetDateFormatted}).`
        : `H-${daysUntilGajian} menuju pembukaan pengajuan (${targetDateFormatted}).`);

  const dayIndex = getWibDayIndex(now);
  const fallbackOpener = FALLBACK_MORNING_OPENERS[Math.abs(dayIndex) % FALLBACK_MORNING_OPENERS.length];
  let opener = fallbackOpener;

  if (useAi && aiFn) {
    const prompt = [
      `Tulis 1-2 kalimat sapaan pagi singkat (maksimal 160 karakter) dalam Bahasa Indonesia santai dan hangat untuk seorang programmer magang di hari ${weekday}.`,
      `Variasi ke-${Math.abs(dayIndex) % 31}.`,
      'Aturan: teks biasa tanpa tag HTML, tanpa markdown, tanpa tanda kutip, JANGAN ulangi sapaan "Selamat pagi"/"Pagi" karena sudah ada di judul, JANGAN sebut tanggal atau nominal uang, JANGAN menyinggung status absensi, kode, atau pengajuan uang saku.',
    ].join('\n');
    try {
      const generated = await aiFn(prompt, { temperature: 0.9, maxOutputTokens: 512, thinkingBudget: 0 });
      const rawClean = String(generated || '')
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .replace(/^(selamat\s+)?pagi[,!.\s—-]*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      const cleaned = rawClean ? rawClean.charAt(0).toUpperCase() + rawClean.slice(1) : '';
      if (cleaned.length >= 20 && cleaned.length <= 220 && /([.!?]|\p{Extended_Pictographic})$/u.test(cleaned)) {
        opener = cleaned;
      }
    } catch {
      opener = fallbackOpener;
    }
  }

  return (
    `🌅 <b>Selamat pagi!</b>\n` +
    `<i>${todayLabel}</i>\n\n` +
    `${escapeHtmlPlain(opener)}\n\n` +
    `💸 <b>Info uang saku:</b> ${escapeHtmlPlain(countdown)}`
  );
}
