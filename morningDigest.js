import axios from 'axios';
import { generateTextWithAI } from './ai.js';
import { makeJobId, loadJobsState, loadJobProfile, recordShownJobs, buildJobActionButtons } from './jobStore.js';

const REQUEST_TIMEOUT_MS = 8000;
const USER_AGENT = 'Mozilla/5.0 (compatible; NotifyAbsensiBot/1.0)';

export const NEWS_SOURCES = [
  { name: 'CNBC Tech', topic: 'tech', url: 'https://www.cnbcindonesia.com/tech/rss' },
  { name: 'TechCrunch AI', topic: 'tech', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  { name: 'Hacker News', topic: 'tech', url: 'https://hnrss.org/frontpage?count=10' },
  { name: 'CNBC Market', topic: 'finance', url: 'https://www.cnbcindonesia.com/market/rss' },
  { name: 'Google Finance ID', topic: 'finance', url: 'https://news.google.com/rss/search?q=keuangan+OR+ihsg+OR+ekonomi+digital&hl=id&gl=ID&ceid=ID:id' },
];

export const JOB_SOURCES = [
  { name: 'Remotive Dev', type: 'remotive', url: 'https://remotive.com/api/remote-jobs?category=software-dev&limit=25' },
  { name: 'Remotive DevOps', type: 'remotive', url: 'https://remotive.com/api/remote-jobs?category=devops-sysadmin&limit=15' },
  { name: 'Himalayas', type: 'himalayas', url: 'https://himalayas.app/jobs/api?limit=25' },
  { name: 'Jobicy', type: 'jobicy', url: 'https://jobicy.com/api/v2/remote-jobs?count=25&industry=dev' },
  { name: 'WeWorkRemotely', type: 'rss', url: 'https://weworkremotely.com/categories/remote-programming-jobs.rss' },
];

const ROLE_BUCKETS = [
  { tag: 'Backend', pattern: /\b(back[\s-]?end|golang|laravel|node\.?js|java|python|api developer)\b/i },
  { tag: 'Frontend', pattern: /\b(front[\s-]?end|react|vue|next\.?js|angular|ui engineer)\b/i },
  { tag: 'Fullstack', pattern: /\b(full[\s-]?stack)\b/i },
  { tag: 'DevOps', pattern: /\b(devops|sre|site reliability|platform engineer|cloud engineer|kubernetes|infra)\b/i },
  { tag: 'Architect', pattern: /\b(architect|principal engineer|staff engineer)\b/i },
  { tag: 'Engineer', pattern: /\b(software engineer|software developer|systems engineer|ai engineer|ml engineer|engineer)\b/i },
];

const NON_TECH_EXCLUDE = /\b(sales|marketing|recruiter|human resources|accountant|legal|customer support|content writer|payroll|nurse|therapist|office assistant|executive assistant|virtual assistant)\b/i;

export function decodeEntities(str = '') {
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function safeHttpUrl(raw) {
  try {
    const parsed = new URL(String(raw || '').trim());
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

export function escapeTelegramHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractTag(block, tagName) {
  const m = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i').exec(block);
  return m ? decodeEntities(m[1]) : '';
}

function extractLink(block) {
  const direct = extractTag(block, 'link');
  const directUrl = safeHttpUrl(direct);
  if (directUrl) return directUrl;
  const hrefMatch = /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/i.exec(block);
  return hrefMatch ? safeHttpUrl(decodeEntities(hrefMatch[1])) : null;
}

export function parseRssItems(xml, source, meta = {}) {
  if (typeof xml !== 'string' || !xml.trim()) return [];
  const matches = xml.match(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi) || [];
  const items = [];
  for (const block of matches) {
    const title = extractTag(block, 'title');
    const url = extractLink(block);
    if (!title || !url) continue;
    const rawDate = extractTag(block, 'pubDate') || extractTag(block, 'published') || extractTag(block, 'updated');
    const ts = rawDate ? Date.parse(rawDate) : 0;
    items.push({
      title,
      url,
      source,
      publishedAt: Number.isFinite(ts) ? ts : 0,
      ...meta,
    });
  }
  return items;
}

export function matchJobRole(title = '') {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle || NON_TECH_EXCLUDE.test(cleanTitle)) return null;
  if (/\b(desarrollador|ingeniero|entwickler|architekt|programmierer)\b/i.test(cleanTitle)) return null;
  const matched = ROLE_BUCKETS.find((b) => b.pattern.test(cleanTitle));
  return matched ? matched.tag : null;
}

function parseJobRecords(source, data) {
  if (!data || typeof data !== 'object') return [];
  if (source.type === 'remotive' || source.type === 'jobicy') {
    const list = Array.isArray(data.jobs) ? data.jobs : [];
    return list.map((j) => ({
      title: decodeEntities(j.title || j.jobTitle || ''),
      company: decodeEntities(j.company_name || j.companyName || ''),
      url: safeHttpUrl(j.url),
      location: decodeEntities(j.candidate_required_location || j.jobGeo || 'Remote'),
      tags: Array.isArray(j.tags) ? j.tags.join(' ') : String(j.jobType || ''),
      source: source.name,
      publishedAt: Date.parse(j.publication_date || j.pubDate || '') || 0,
    }));
  }
  if (source.type === 'himalayas') {
    const list = Array.isArray(data.jobs) ? data.jobs : [];
    return list.map((j) => ({
      title: decodeEntities(j.title || ''),
      company: decodeEntities(j.companyName || ''),
      url: safeHttpUrl(j.applicationLink || j.guid),
      location: Array.isArray(j.locationRestrictions) && j.locationRestrictions.length
        ? j.locationRestrictions.slice(0, 2).join(', ')
        : 'Remote',
      tags: Array.isArray(j.categories) ? j.categories.join(' ') : '',
      source: source.name,
      publishedAt: Number(j.pubDate) ? Number(j.pubDate) * 1000 : (Date.parse(j.pubDate || '') || 0),
    }));
  }
  return [];
}

function dedupeByKey(items, keyFn) {
  const seen = new Set();
  return items.filter((item) => {
    const key = keyFn(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function selectNewsItems(items, limit = 4) {
  const sorted = dedupeByKey(
    [...items].sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0)),
    (item) => item.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 48)
  );
  const pickRoundRobinBySource = (list, targetCount) => {
    const bySource = new Map();
    for (const item of list) {
      const key = item.source || 'other';
      if (!bySource.has(key)) bySource.set(key, []);
      bySource.get(key).push(item);
    }
    const result = [];
    let moved = true;
    while (result.length < targetCount && moved) {
      moved = false;
      for (const arr of bySource.values()) {
        if (arr.length > 0) {
          result.push(arr.shift());
          moved = true;
          if (result.length >= targetCount) break;
        }
      }
    }
    return result;
  };

  const half = Math.ceil(limit / 2);
  const tech = pickRoundRobinBySource(sorted.filter((i) => i.topic === 'tech'), half);
  const finance = pickRoundRobinBySource(sorted.filter((i) => i.topic === 'finance'), limit - tech.length);
  const picked = [];
  for (let i = 0; i < Math.max(tech.length, finance.length); i++) {
    if (i < tech.length) picked.push(tech[i]);
    if (i < finance.length) picked.push(finance[i]);
  }
  for (const item of sorted) {
    if (picked.length >= limit) break;
    if (!picked.includes(item)) picked.push(item);
  }
  return picked.slice(0, limit);
}

export function filterAndPickJobs(rawJobs, limit = 5, { keyword = '', excludeIds = new Set(), skippedIds = new Set() } = {}) {
  const kw = String(keyword || '').trim().toLowerCase();
  const matched = rawJobs
    .map((job) => {
      const roleTag = matchJobRole(job.title);
      if (!roleTag || !job.title || !job.url) return null;
      const id = job.id || makeJobId(job);
      if (skippedIds.has(id)) return null;
      if (kw) {
        const haystack = `${job.title} ${job.company || ''} ${job.tags || ''} ${job.location || ''} ${roleTag}`.toLowerCase();
        if (!haystack.includes(kw)) return null;
      }
      return { ...job, id, roleTag, _seen: excludeIds.has(id) };
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (a._seen !== b._seen) return a._seen ? 1 : -1;
      return (b.publishedAt || 0) - (a.publishedAt || 0);
    });

  // For default feed (no keyword), strictly hide already-seen jobs.
  // For manual keyword search, prefer unseen first and fall back to seen matches if needed.
  const filtered = kw ? matched : matched.filter((j) => !j._seen);

  const unique = dedupeByKey(
    filtered,
    (j) => `${j.title.toLowerCase().replace(/[^a-z0-9]/g, '')}:${(j.company || '').toLowerCase()}`
  );

  // Round-robin across role buckets so FE/BE/Fullstack/DevOps/Architect/Engineer are balanced
  const buckets = new Map(ROLE_BUCKETS.map((b) => [b.tag, []]));
  for (const job of unique) buckets.get(job.roleTag)?.push(job);

  const picked = [];
  let added = true;
  while (picked.length < limit && added) {
    added = false;
    for (const { tag } of ROLE_BUCKETS) {
      const list = buckets.get(tag);
      if (list && list.length > 0) {
        const { _seen, ...cleanJob } = list.shift();
        picked.push(cleanJob);
        added = true;
        if (picked.length >= limit) break;
      }
    }
  }
  return picked;
}

async function fetchSource(url, responseType = 'text', httpGet = axios.get) {
  const res = await httpGet(url, {
    timeout: REQUEST_TIMEOUT_MS,
    responseType,
    headers: { 'User-Agent': USER_AGENT },
  });
  return res.data;
}

export async function fetchMorningNews({ limit = 4, httpGet = axios.get } = {}) {
  const settled = await Promise.allSettled(
    NEWS_SOURCES.map(async (src) => parseRssItems(await fetchSource(src.url, 'text', httpGet), src.name, { topic: src.topic }))
  );
  const all = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  return selectNewsItems(all, limit);
}

export async function fetchMatchingJobs({ limit = 5, keyword = '', excludeIds = new Set(), skippedIds = new Set(), httpGet = axios.get } = {}) {
  const settled = await Promise.allSettled(
    JOB_SOURCES.map(async (src) => {
      if (src.type === 'rss') {
        const xml = await fetchSource(src.url, 'text', httpGet);
        return parseRssItems(xml, src.name).map((item) => {
          const [companyPart, ...rest] = item.title.split(':');
          const hasPrefix = rest.length > 0 && companyPart.length < 40;
          return {
            title: hasPrefix ? rest.join(':').trim() : item.title,
            company: hasPrefix ? companyPart.trim() : src.name,
            url: item.url,
            location: 'Remote',
            tags: '',
            source: src.name,
            publishedAt: item.publishedAt,
          };
        });
      }
      const data = await fetchSource(src.url, 'json', httpGet);
      return parseJobRecords(src, data);
    })
  );
  const all = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  return filterAndPickJobs(all, limit, { keyword, excludeIds, skippedIds });
}

async function enrichWithAI(news, jobs, { profile = '', summarizeFn = generateTextWithAI } = {}) {
  if ((news.length === 0 && jobs.length === 0) || typeof summarizeFn !== 'function') return null;
  const hasProfile = Boolean(String(profile || '').trim());
  const prompt = [
    'Ringkas item berita dan loker di bawah dalam Bahasa Indonesia yang singkat dan tajam.',
    hasProfile
      ? 'Bandingkan setiap loker dengan PROFIL PENGGUNA dan beri skor kecocokan 0-100 (integer) serta note singkat match/gap (maks 6 kata). Jangan mengarang skill pengguna.'
      : 'Untuk setiap loker beri note singkat highlight role/stack (2-5 kata).',
    'Balas HANYA JSON valid tanpa markdown fence dengan struktur:',
    hasProfile
      ? '{"news":[{"id":"N1","summary":"1 kalimat ringkas intinya"}],"jobs":[{"id":"J1","score":80,"note":"Node/Go cocok; perlu AWS"}]}'
      : '{"news":[{"id":"N1","summary":"1 kalimat ringkas intinya"}],"jobs":[{"id":"J1","note":"2-5 kata highlight role/stack"}]}',
    hasProfile ? `\nPROFIL PENGGUNA:\n${profile}\n` : '',
    'BERITA:',
    ...news.map((n, i) => `N${i + 1}: [${n.topic}/${n.source}] ${n.title}`),
    '',
    'LOKER:',
    ...jobs.map((j, i) => `J${i + 1}: [${j.roleTag}] ${j.title} @ ${j.company || '-'} (${j.location || 'Remote'}) ${j.tags ? `[${j.tags.slice(0, 80)}]` : ''}`),
  ].join('\n');

  try {
    const raw = await summarizeFn(prompt, { temperature: 0.3, maxOutputTokens: 1024 });
    if (!raw) return null;
    const cleaned = raw.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
    const parsed = JSON.parse(cleaned);
    const newsMap = new Map((parsed.news || []).map((x) => [x.id, String(x.summary || '').trim()]));
    const jobMap = new Map((parsed.jobs || []).map((x) => [x.id, String(x.note || '').trim()]));
    const scoreMap = new Map();
    if (hasProfile) {
      for (const x of parsed.jobs || []) {
        const n = Number(x.score);
        if (Number.isFinite(n)) scoreMap.set(x.id, Math.min(100, Math.max(0, Math.round(n))));
      }
    }
    return { newsMap, jobMap, scoreMap };
  } catch {
    return null;
  }
}

export async function buildMorningDigestPayload({
  includeNews = true,
  includeJobs = true,
  newsLimit = 4,
  jobLimit = 5,
  keyword = '',
  trackState = false,
  profile,
  httpGet = axios.get,
  summarizeFn = generateTextWithAI,
} = {}) {
  const jobState = trackState ? loadJobsState() : { seen: [], skipped: [] };
  const effectiveProfile = profile !== undefined ? profile : (trackState ? loadJobProfile() : '');
  const excludeIds = new Set(jobState.seen);
  const skippedIds = new Set(jobState.skipped);

  const [news, rawPickedJobs] = await Promise.all([
    includeNews ? fetchMorningNews({ limit: newsLimit, httpGet }) : Promise.resolve([]),
    includeJobs ? fetchMatchingJobs({ limit: jobLimit, keyword, excludeIds, skippedIds, httpGet }) : Promise.resolve([]),
  ]);

  if (news.length === 0 && rawPickedJobs.length === 0) {
    return { text: '', jobs: [], replyMarkup: null };
  }

  const aiNotes = await enrichWithAI(news, rawPickedJobs, { profile: effectiveProfile, summarizeFn });

  const jobs = rawPickedJobs
    .map((job, idx) => ({
      ...job,
      id: job.id || makeJobId(job),
      score: aiNotes?.scoreMap.get(`J${idx + 1}`) ?? null,
      note: aiNotes?.jobMap.get(`J${idx + 1}`) || '',
    }))
    .sort((a, b) => {
      if (a.score !== null && b.score !== null && b.score !== a.score) return b.score - a.score;
      if (a.score !== null && b.score === null) return -1;
      if (a.score === null && b.score !== null) return 1;
      return 0;
    });

  if (trackState && jobs.length > 0) {
    recordShownJobs(jobs);
  }

  const sections = [];

  const appendBounded = (header, lines, maxLen) => {
    let block = header;
    for (const line of lines) {
      const next = `${block}\n${line}`;
      if (next.length > maxLen) break;
      block = next;
    }
    return block === header ? '' : block;
  };

  if (news.length > 0) {
    const lines = news.map((item, idx) => {
      const badge = item.topic === 'finance' ? '💹' : '🤖';
      const summary = aiNotes?.newsMap.get(`N${idx + 1}`);
      const link = `<a href="${escapeTelegramHtml(item.url)}">${escapeTelegramHtml(item.title)}</a>`;
      return `${badge} ${link} <i>(${escapeTelegramHtml(item.source)})</i>${summary ? `\n   ${escapeTelegramHtml(summary)}` : ''}`;
    });
    const sec = appendBounded('📰 <b>Berita Tech, AI &amp; Finance:</b>', lines, 1800);
    if (sec) sections.push(sec);
  }

  if (jobs.length > 0) {
    const jobHeader = keyword
      ? `💼 <b>Info Loker IT (Filter: ${escapeTelegramHtml(keyword)}):</b>`
      : '💼 <b>Info Loker IT (Remote/Global):</b>';
    const lines = jobs.map((job, idx) => {
      const scoreBadge = job.score !== null ? ` <b>${job.score}%</b>` : '';
      const company = job.company ? ` — ${escapeTelegramHtml(job.company)}` : '';
      const note = job.note ? ` <i>(${escapeTelegramHtml(job.note)})</i>` : '';
      const link = `<a href="${escapeTelegramHtml(job.url)}">${escapeTelegramHtml(job.title)}</a>`;
      return `${idx + 1}. <b>[${escapeTelegramHtml(job.roleTag)}]</b>${scoreBadge} ${link}${company}${note}`;
    });
    const used = sections.join('\n\n').length;
    const sec = appendBounded(jobHeader, lines, Math.max(800, 3400 - used));
    if (sec) sections.push(sec);
  }

  return {
    text: sections.join('\n\n'),
    jobs,
    replyMarkup: trackState && jobs.length > 0 ? buildJobActionButtons(jobs) : null,
  };
}

export async function buildMorningDigest(options = {}) {
  const payload = await buildMorningDigestPayload({ ...options, trackState: options.trackState ?? false });
  return payload.text;
}
