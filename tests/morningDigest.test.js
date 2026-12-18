import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRssItems,
  matchJobRole,
  filterAndPickJobs,
  selectNewsItems,
  buildMorningDigest,
  safeHttpUrl,
} from '../morningDigest.js';

test('parseRssItems decodes CDATA, entities, and drops unsafe URLs', () => {
  const xml = `
    <rss version="2.0"><channel>
      <item>
        <title><![CDATA[AI &amp; Cloud: Tren 2026 <script>]]></title>
        <link>https://example.com/news?a=1&amp;b=2</link>
        <pubDate>Fri, 18 Dec 2026 07:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Bad Link</title>
        <link>javascript:alert(1)</link>
      </item>
    </channel></rss>
  `;
  const items = parseRssItems(xml, 'CNBC Tech', { topic: 'tech' });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'AI & Cloud: Tren 2026');
  assert.equal(items[0].url, 'https://example.com/news?a=1&b=2');
  assert.equal(items[0].topic, 'tech');
  assert.equal(safeHttpUrl('javascript:alert(1)'), null);
});

test('matchJobRole and filterAndPickJobs diversify roles and exclude non-engineering jobs', () => {
  assert.equal(matchJobRole('Senior Backend Engineer (Go/Node)'), 'Backend');
  assert.equal(matchJobRole('Frontend React Developer'), 'Frontend');
  assert.equal(matchJobRole('Fullstack TypeScript Developer'), 'Fullstack');
  assert.equal(matchJobRole('DevOps / Platform Engineer'), 'DevOps');
  assert.equal(matchJobRole('Solutions Architect'), 'Architect');
  assert.equal(matchJobRole('Software Engineer'), 'Engineer');
  assert.equal(matchJobRole('Sales Marketing Manager'), null);
  assert.equal(matchJobRole('Remote Office Assistant', 'frontend react'), null);
  assert.equal(matchJobRole('Desarrollador Backend Python'), null);

  const rawJobs = [
    { title: 'Backend Engineer 1', company: 'A', url: 'https://a.test/1', publishedAt: 10 },
    { title: 'Backend Engineer 2', company: 'B', url: 'https://a.test/2', publishedAt: 9 },
    { title: 'Frontend Developer', company: 'C', url: 'https://a.test/3', publishedAt: 8 },
    { title: 'Full-Stack Developer', company: 'D', url: 'https://a.test/4', publishedAt: 7 },
    { title: 'DevOps Engineer', company: 'E', url: 'https://a.test/5', publishedAt: 6 },
    { title: 'Cloud Architect', company: 'F', url: 'https://a.test/6', publishedAt: 5 },
    { title: 'Enterprise Account Sales', company: 'G', url: 'https://a.test/7', publishedAt: 11 },
  ];
  const picked = filterAndPickJobs(rawJobs, 5);
  assert.equal(picked.length, 5);
  const tags = picked.map((j) => j.roleTag);
  assert.ok(tags.includes('Backend'));
  assert.ok(tags.includes('Frontend'));
  assert.ok(tags.includes('Fullstack'));
  assert.ok(tags.includes('DevOps'));
  assert.ok(tags.includes('Architect'));
});

test('selectNewsItems balances tech and finance topics and deduplicates titles', () => {
  const items = [
    { title: 'AI Chips Boom', topic: 'tech', publishedAt: 100 },
    { title: 'AI Chips Boom!', topic: 'tech', publishedAt: 99 },
    { title: 'New LLM Open Source', topic: 'tech', publishedAt: 90 },
    { title: 'IHSG Menguat Pagi Ini', topic: 'finance', publishedAt: 95 },
    { title: 'BI Tahan Suku Bunga', topic: 'finance', publishedAt: 85 },
  ];
  const picked = selectNewsItems(items, 4);
  assert.equal(picked.length, 4);
  assert.equal(picked.filter((i) => i.topic === 'tech').length, 2);
  assert.equal(picked.filter((i) => i.topic === 'finance').length, 2);
});

test('buildMorningDigest builds escaped HTML links with AI summary and degrades cleanly if AI fails', async () => {
  const mockGet = async (url) => {
    if (url.includes('cnbcindonesia.com/tech')) {
      return {
        data: `<rss><channel><item><title>AI Agents &lt;2026&gt;</title><link>https://cnbc.test/ai?x=1&amp;y=2</link><pubDate>Fri, 18 Dec 2026 07:00:00 GMT</pubDate></item></channel></rss>`,
      };
    }
    if (url.includes('cnbcindonesia.com/market')) {
      return {
        data: `<rss><channel><item><title>IHSG &amp; Rupiah Menguat</title><link>https://cnbc.test/fin</link><pubDate>Fri, 18 Dec 2026 07:00:00 GMT</pubDate></item></channel></rss>`,
      };
    }
    if (url.includes('remotive.com/api/remote-jobs?category=software-dev')) {
      return {
        data: {
          jobs: [
            { title: 'Backend Engineer', company_name: 'Acme & Co', url: 'https://jobs.test/be', publication_date: '2026-12-18T06:00:00Z' },
          ],
        },
      };
    }
    throw new Error('upstream timeout');
  };

  const digestWithAI = await buildMorningDigest({
    httpGet: mockGet,
    summarizeFn: async () => '```json\n{"news":[{"id":"N1","summary":"Agen AI makin diadopsi."},{"id":"N2","summary":"Pasar domestik positif."}],"jobs":[{"id":"J1","note":"Node/Go remote"}]}\n```',
  });
  assert.match(digestWithAI, /Berita Tech, AI &amp; Finance/);
  assert.match(digestWithAI, /href="https:\/\/cnbc\.test\/ai\?x=1&amp;y=2"/);
  assert.match(digestWithAI, /AI Agents &lt;2026&gt;/);
  assert.match(digestWithAI, /Agen AI makin diadopsi\./);
  assert.match(digestWithAI, /Acme &amp; Co/);
  assert.match(digestWithAI, /Node\/Go remote/);

  const digestFallback = await buildMorningDigest({
    httpGet: mockGet,
    summarizeFn: async () => { throw new Error('quota exceeded'); },
  });
  assert.match(digestFallback, /IHSG &amp; Rupiah Menguat/);
  assert.match(digestFallback, /Backend Engineer/);
});
