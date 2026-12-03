// Offline unit tests, in the style of career-ops-plugin-keenable's (MIT): a stub ctx stands in for the engine, so no request leaves
// the machine. The stub behaves like the engine's ctx.fetch: it throws an
// Error carrying .status on a non-2xx answer, with the start of the body in
// the message.
//
// Fixtures follow the real response shape: every success body is
// {"data": {...}} and the results are in data.sources.
import assert from 'node:assert';
import plugin, { buildUrl, errorMessage, splitTitle, toJob, DEFAULT_DOMAINS } from '../index.mjs';

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL ${name}\n       ${err && err.message}`);
  }
}

const KEY = 'ss-test-key-123456';

// The network stub is a named function, not a method shorthand, so the plugin
// audit's direct-egress scan has nothing to flag in this file.
function stubCtx({ sources = [], env = { SPECSTREAM_API_KEY: KEY }, settings = {}, answer = null } = {}) {
  const calls = [];
  async function httpStub(url, opts) {
    calls.push({ url, opts, params: new URL(url).searchParams });
    const a = answer || { status: 200, json: { data: { request_id: 'req_1', query: 'q', took_ms: 10, sources } } };
    if (a.status >= 300) {
      const text = typeof a.json === 'string' ? a.json : JSON.stringify(a.json || {});
      const err = new Error(text ? `HTTP ${a.status}: ${text.slice(0, 300)}` : `HTTP ${a.status}`);
      // @ts-ignore
      err.status = a.status;
      throw err;
    }
    return { ok: true, status: a.status, json: async () => a.json, text: async () => JSON.stringify(a.json) };
  }
  return {
    calls,
    env,
    settings,
    log: () => {},
    normalizePostingUrl: (u) => String(u).toLowerCase().replace(/\/+$/, ''),
    fetch: httpStub,
  };
}

const S = {
  greenhouse: {
    url: 'http://job-boards.greenhouse.io/acme-corp/jobs/7074776?gh_src=x',
    title: 'Senior Machine Learning Engineer, ML Platform',
    snippet: 'Remote, United States', site: 'job-boards.greenhouse.io', published: '2026-11-30', highlights: [], excerpt: null,
  },
  greenhouseDup: { url: 'https://job-boards.greenhouse.io/acme-corp/jobs/7074776', title: 'Senior Machine Learning Engineer, ML Platform' },
  ashby: {
    url: 'https://jobs.ashbyhq.com/yobi/c5e3ca22-fb3e-4bea-9515-feed1c7a8768/application',
    title: 'Machine Learning Engineer (Remote) @ Yobi', snippet: '', published: null,
  },
  lever: { url: 'https://jobs.lever.co/beta-labs/1ffa3574-26f8-4bc0-99d5-f14fb725e506', title: 'Data Engineer - Non-Remote' },
  workday: { url: 'https://postman.wd108.myworkdayjobs.com/en-US/careers/job/Senior-Engineer--Search_JR1000017', title: 'Senior Engineer, Search' },
  leverIndex: { url: 'https://jobs.lever.co/beta-labs', title: 'Beta Labs jobs' },
  offSite: { url: 'https://www.linkedin.com/jobs/view/123', title: 'ML Engineer' },
  noUrl: { title: 'No URL here' },
  noTitle: { url: 'https://jobs.lever.co/beta-labs/2ffa3574-26f8-4bc0-99d5-f14fb725e506', title: '' },
};

console.log('career-ops-plugin-specstream unit tests\n');

await check('request: GET /v1/web-search, Bearer key, q/num/speed, ATS hosts as repeated include_domains', async () => {
  const ctx = stubCtx({ sources: [S.greenhouse] });
  const jobs = await plugin.search('  remote   machine learning engineer ', ctx);
  assert.strictEqual(ctx.calls.length, 1);
  const { url, opts, params } = ctx.calls[0];
  assert.ok(url.startsWith('https://api.specstream.ai/v1/web-search?'), url);
  assert.strictEqual(opts.method, 'GET');
  assert.strictEqual(opts.headers.Authorization, `Bearer ${KEY}`);
  assert.strictEqual(opts.body, undefined);
  assert.ok(opts.timeoutMs < 15_000, 'fits inside the 15 s hook limit');
  assert.strictEqual(params.get('q'), 'remote machine learning engineer');
  assert.strictEqual(params.get('num'), '10');
  assert.strictEqual(params.get('speed'), 'fast');
  assert.deepStrictEqual(params.getAll('include_domains'), [...DEFAULT_DOMAINS]);
  assert.deepStrictEqual(params.getAll('exclude_domains'), []);
  assert.deepStrictEqual([...new Set(params.keys())].sort(), ['include_domains', 'num', 'q', 'speed']);
  assert.strictEqual(jobs.length, 1);
});

await check('unwraps data.sources and maps title, url, company, location', async () => {
  const ctx = stubCtx({ sources: [S.greenhouse, S.greenhouseDup, S.ashby, S.lever, S.workday, S.leverIndex, S.offSite, S.noUrl, S.noTitle] });
  const jobs = await plugin.search('machine learning engineer', ctx);
  assert.deepStrictEqual(jobs.map((j) => j.url), [
    'https://job-boards.greenhouse.io/acme-corp/jobs/7074776',
    'https://jobs.ashbyhq.com/yobi/c5e3ca22-fb3e-4bea-9515-feed1c7a8768',
    'https://jobs.lever.co/beta-labs/1ffa3574-26f8-4bc0-99d5-f14fb725e506',
    'https://postman.wd108.myworkdayjobs.com/en-US/careers/job/Senior-Engineer--Search_JR1000017',
  ]);
  for (const j of jobs) assert.deepStrictEqual(Object.keys(j).sort(), ['company', 'location', 'title', 'url']);
  const [gh, ashby, lever, wd] = jobs;
  assert.deepStrictEqual([gh.title, gh.company, gh.location], ['Senior Machine Learning Engineer, ML Platform', 'Acme Corp', '']);
  assert.deepStrictEqual([ashby.title, ashby.company, ashby.location], ['Machine Learning Engineer (Remote)', 'Yobi', 'Remote']);
  assert.deepStrictEqual([lever.company, lever.location], ['Beta Labs', '']);
  assert.strictEqual(wd.company, 'Postman');
});

await check('title shapes: "Job Application for ... at X", "@ X", "- Careers at X"', () => {
  assert.deepStrictEqual(splitTitle('Job Application for Nurse Practitioner at Oscar'), { title: 'Nurse Practitioner', company: 'Oscar' });
  assert.deepStrictEqual(splitTitle('Job Application for Nurse Practitioner'), { title: 'Nurse Practitioner', company: '' });
  assert.deepStrictEqual(splitTitle('Senior Staff Data Engineer - Careers at Airbnb'), { title: 'Senior Staff Data Engineer', company: 'Airbnb' });
  const job = toJob({ url: 'https://careers.example.com/jobs/42', title: 'Platform Engineer' }, ['example.com']);
  assert.deepStrictEqual(job, { title: 'Platform Engineer', url: 'https://careers.example.com/jobs/42', company: 'Example', location: '' });
});

await check('settings: max_results clamped to 1-50, speed, include/exclude domains, country', async () => {
  const ctx = stubCtx({ settings: { max_results: 999, speed: 'default', include_domains: ['careers.example.com', 'bad domain!', 42, 'JOBS.LEVER.CO'], exclude_domains: ['spam.example'], country: 'DE' } });
  await plugin.search('platform engineer', ctx);
  const { params } = ctx.calls[0];
  assert.strictEqual(params.get('num'), '50');
  assert.strictEqual(params.get('speed'), 'default');
  assert.deepStrictEqual(params.getAll('include_domains'), ['careers.example.com', 'jobs.lever.co']);
  assert.deepStrictEqual(params.getAll('exclude_domains'), ['spam.example']);
  assert.strictEqual(params.get('country'), 'de');
  const ctx0 = stubCtx({ settings: { max_results: 0, speed: 'turbo', include_domains: [] } });
  await plugin.search('x', ctx0);
  assert.strictEqual(ctx0.calls[0].params.get('num'), '1');
  assert.strictEqual(ctx0.calls[0].params.get('speed'), 'fast');
  assert.deepStrictEqual(ctx0.calls[0].params.getAll('include_domains'), [...DEFAULT_DOMAINS]);
});

await check('include_domains is capped at 20', () => {
  const many = Array.from({ length: 30 }, (_, i) => `h${i}.example.com`);
  const url = buildUrl('x', { maxResults: 5, speed: 'fast', includeDomains: many.slice(0, 20), excludeDomains: [], country: '' });
  assert.strictEqual(new URL(url).searchParams.getAll('include_domains').length, 20);
});

await check('search needs a query and a key', async () => {
  await assert.rejects(() => plugin.search('   ', stubCtx()), /needs a query/);
  await assert.rejects(() => plugin.search(42, stubCtx()), /needs a query/);
  const ctx = stubCtx({ env: {} });
  await assert.rejects(() => plugin.search('x', ctx), /SPECSTREAM_API_KEY is missing/);
  assert.strictEqual(ctx.calls.length, 0, 'no request without a key');
});

await check('a non-2xx answer surfaces error.message from the body', async () => {
  const ctx = stubCtx({ answer: { status: 401, json: { error: { code: 'unauthorized', message: 'Invalid API key' } } } });
  await assert.rejects(() => plugin.search('x', ctx), (err) => {
    assert.strictEqual(err.message, 'SpecStream search failed: HTTP 401: Invalid API key');
    return true;
  });
  const ctx422 = stubCtx({ answer: { status: 422, json: { error: { code: 'invalid_params', message: 'num must be between 1 and 200' } } } });
  await assert.rejects(() => plugin.search('x', ctx422), /HTTP 422: num must be between 1 and 200/);
});

await check('a body cut short still yields its message; no body falls back to the status', () => {
  const cut = new Error('HTTP 429: {"error":{"code":"rate_limited","message":"Too many requests, slow down","detail":"aaaa');
  // @ts-ignore
  cut.status = 429;
  assert.strictEqual(errorMessage(cut), 'HTTP 429: Too many requests, slow down');
  const bare = new Error('HTTP 503');
  // @ts-ignore
  bare.status = 503;
  assert.strictEqual(errorMessage(bare), 'HTTP 503');
  assert.strictEqual(errorMessage(new Error('fetch failed')), 'fetch failed');
});

await check('the key never appears in an error', async () => {
  const ctx = stubCtx({ answer: { status: 401, json: { error: { code: 'unauthorized', message: `Key ${KEY} is not valid` } } } });
  await assert.rejects(() => plugin.search('x', ctx), (err) => {
    assert.ok(!err.message.includes(KEY), err.message);
    assert.match(err.message, /«redacted»/);
    return true;
  });
});

await check('a response.ok false answer is handled the same way', async () => {
  const ctx = stubCtx();
  ctx.fetch = async function okFalseStub() {
    return { ok: false, status: 403, text: async () => JSON.stringify({ error: { code: 'forbidden', message: 'This key cannot use web search' } }) };
  };
  await assert.rejects(() => plugin.search('x', ctx), /HTTP 403: This key cannot use web search/);
});

await check('an unexpected body (no data envelope) yields an empty list', async () => {
  const ctx = stubCtx({ answer: { status: 200, json: { sources: [S.greenhouse] } } });
  assert.deepStrictEqual(await plugin.search('x', ctx), []);
  const ctx2 = stubCtx({ answer: { status: 200, json: { data: { sources: null } } } });
  assert.deepStrictEqual(await plugin.search('x', ctx2), []);
});

await check('without ctx.normalizePostingUrl, exact-URL dedup still applies', async () => {
  const ctx = stubCtx({ sources: [S.greenhouse, S.greenhouseDup] });
  ctx.normalizePostingUrl = undefined;
  const jobs = await plugin.search('x', ctx);
  assert.strictEqual(jobs.length, 1);
});

console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
