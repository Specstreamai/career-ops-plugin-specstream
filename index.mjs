// @ts-check
// career-ops-plugin-specstream: job postings from SpecStream web search.
// Guide: https://github.com/career-ops-hq/career-ops/blob/main/docs/PLUGINS.md
//
// One query per call:  node plugins.mjs run specstream search "<query>"
//
// The hook only RETURNS Job[]. The engine then drops postings already in the
// tracker, the pipeline or scan history, applies data/blacklist.md and the
// portals.yml title_filter / location_filter (manifest jobPostings: true), and
// writes data/pipeline.md.
//
// One GET to https://api.specstream.ai/v1/web-search per query, with the key
// from SPECSTREAM_API_KEY as a Bearer token. A request carries the query text,
// the result count, the speed and the domains to search, nothing else: no CV,
// no tracker rows, no pipeline. All network access goes through ctx.fetch, so
// the engine enforces the manifest's allowedHosts (api.specstream.ai).
//
// Results are LEADS, not confirmed vacancies. Nothing here checks that a role
// is still open. The pipeline mode does that before anything is evaluated.
//
// The ATS table, URL cleanup and title parsing are adapted from
// keenableai/career-ops-plugin-keenable (MIT, Copyright (c) 2026 Keenable).
// The remote marker, clampInt and redact are adapted from
// Codexnever/career-ops-plugin-exa (MIT, Copyright (c) 2026 Chaitanya).

const SEARCH_URL = 'https://api.specstream.ai/v1/web-search';
const MAX_QUERY_CHARS = 2000;
const DEFAULT_MAX = 10;
const MAX_MAX = 50;
const MAX_DOMAINS = 20;
// The engine's default hook timeout is 15s; one request has to fit inside it.
const TIMEOUT_MS = 12_000;
const SPEEDS = new Set(['fast', 'default']);

// Adapted from career-ops-plugin-keenable (MIT).
const seg = (u, i) => u.pathname.split('/').filter(Boolean)[i] || '';

// Employer ATS hosts searched by default. Each entry knows what one posting's
// path looks like, so a board's index page (jobs.lever.co/acme) never comes
// back as a job.
const ATS = [
  { host: 'job-boards.greenhouse.io', posting: /^\/[^/]+\/jobs\/\d+/, company: (u) => seg(u, 0) },
  { host: 'boards.greenhouse.io', posting: /^\/[^/]+\/jobs\/\d+/, company: (u) => seg(u, 0) },
  { host: 'jobs.lever.co', posting: /^\/[^/]+\/[0-9a-f-]{36}(\/|$)/i, company: (u) => seg(u, 0) },
  { host: 'jobs.ashbyhq.com', posting: /^\/[^/]+\/[0-9a-f-]{36}(\/|$)/i, company: (u) => seg(u, 0) },
  { host: 'apply.workable.com', posting: /^\/[^/]+\/j\/[0-9a-z]+/i, company: (u) => seg(u, 0) },
  { host: 'jobs.smartrecruiters.com', posting: /^\/[^/]+\/\d{6,}/, company: (u) => seg(u, 0) },
  { host: 'myworkdayjobs.com', posting: /\/job\//, company: (u) => u.hostname.split('.')[0] },
];

export const DEFAULT_DOMAINS = Object.freeze(ATS.map((a) => a.host));

const hostIs = (hostname, host) => hostname === host || hostname.endsWith(`.${host}`);
const atsFor = (u) => ATS.find((a) => hostIs(u.hostname.toLowerCase(), a.host)) || null;

// Adapted from career-ops-plugin-exa (MIT).
// Same reading of a remote marker as the scanner's titleSignalsRemote: "remote"
// must end the title, be followed by punctuation, or by " in ...", and a
// negation before it ("Non-Remote") wins.
const REMOTE_RE = /(?<![a-z])remote(?=$|\s*[^a-z\s]|\s+in\b)/i;
const NOT_REMOTE_RE = /\b(?:non|not|no)[^a-z]*remote/i;

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

const DOMAIN_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/;

/** Plain host names only, lowercased, at most 20 (the API's limit). */
function domainList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const d of value) {
    if (typeof d !== 'string') continue;
    const host = d.trim().toLowerCase();
    if (DOMAIN_RE.test(host) && !out.includes(host)) out.push(host);
  }
  return out.slice(0, MAX_DOMAINS);
}

function settingsOf(ctx) {
  const s = (ctx && ctx.settings) || {};
  const include = domainList(s.include_domains);
  const country = typeof s.country === 'string' ? s.country.trim().toLowerCase() : '';
  return {
    maxResults: clampInt(s.max_results, 1, MAX_MAX, DEFAULT_MAX),
    speed: SPEEDS.has(s.speed) ? s.speed : 'fast',
    includeDomains: include.length ? include : [...DEFAULT_DOMAINS],
    excludeDomains: domainList(s.exclude_domains),
    country: /^[a-z]{2}$/.test(country) ? country : '',
  };
}

/** The request URL for one query. GET form: include_domains is repeated. */
export function buildUrl(query, settings) {
  const params = new URLSearchParams();
  params.set('q', query);
  params.set('num', String(settings.maxResults));
  params.set('speed', settings.speed);
  for (const d of settings.includeDomains) params.append('include_domains', d);
  for (const d of settings.excludeDomains) params.append('exclude_domains', d);
  if (settings.country) params.set('country', settings.country);
  return `${SEARCH_URL}?${params.toString()}`;
}

function redact(message, secret) {
  let out = String(message ?? '');
  if (typeof secret === 'string' && secret.length >= 6) out = out.split(secret).join('«redacted»');
  return out.slice(0, 300);
}

/**
 * The readable part of a failed request. ctx.fetch throws on a non-2xx answer
 * with a message of the form `HTTP <status>: <body>`, where the body is
 * SpecStream's `{"error": {"code", "message"}}`. The body can be cut short, so
 * a JSON parse is tried first and a plain match on "message" second.
 * @param {unknown} err
 */
export function errorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const status = err && typeof err === 'object' && 'status' in err ? Number(err.status) : NaN;
  const m = /^HTTP (\d{3}):?\s*([\s\S]*)$/.exec(raw);
  const code = Number.isFinite(status) ? status : (m ? Number(m[1]) : NaN);
  const body = m ? m[2] : '';
  let message = '';
  if (body) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && parsed.error && typeof parsed.error.message === 'string') message = parsed.error.message;
    } catch {
      const loose = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(body);
      if (loose) message = loose[1].replace(/\\"/g, '"');
    }
  }
  if (Number.isFinite(code)) return message ? `HTTP ${code}: ${message}` : `HTTP ${code}`;
  return raw || 'request failed';
}

function titleCase(text) {
  return text.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

/** https, no tracking query or fragment, no trailing apply step. */
function cleanAtsUrl(u) {
  const out = new URL(u.href);
  out.protocol = 'https:';
  out.search = '';
  out.hash = '';
  out.pathname = out.pathname.replace(/\/(application|apply)\/?$/i, '').replace(/\/+$/, '');
  return out.href;
}

/** Title and employer from the page title shapes the ATSes use. */
export function splitTitle(raw) {
  let title = String(raw || '').replace(/\s+/g, ' ').trim();
  let company = '';
  let m;
  if ((m = /^Job Application for (.+) at (.+)$/i.exec(title))) [, title, company] = m;
  else if ((m = /^Job Application for (.+)$/i.exec(title))) [, title] = m;
  else if ((m = /^(.+\S)\s+@\s+([^@]+)$/.exec(title))) [, title, company] = m;
  else if ((m = /^(.+?)\s+[-|]\s+Careers at (.+)$/i.exec(title))) [, title, company] = m;
  return { title: title.trim(), company: company.trim() };
}

function companyFromHost(u) {
  const labels = u.hostname.toLowerCase().replace(/^(www|careers|jobs|apply|boards)\./, '').split('.');
  return labels.length >= 2 ? titleCase(labels[labels.length - 2]) : titleCase(labels[0] || '');
}

/** One SpecStream source as a career-ops Job, or null when it is not a posting. */
export function toJob(source, includeDomains) {
  let u;
  try { u = new URL(String((source && source.url) || '')); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!includeDomains.some((d) => hostIs(u.hostname.toLowerCase(), d))) return null;
  const ats = atsFor(u);
  if (ats && !ats.posting.test(u.pathname)) return null;
  const { title, company } = splitTitle(source.title);
  if (!title) return null;
  return {
    title: title.slice(0, 250),
    url: ats ? cleanAtsUrl(u) : u.href,
    company: company || (ats ? titleCase(ats.company(u)) : companyFromHost(u)),
    location: REMOTE_RE.test(title) && !NOT_REMOTE_RE.test(title) ? 'Remote' : '',
  };
}

async function specstreamSearch(ctx, url, apiKey) {
  let res;
  try {
    res = await ctx.fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      timeoutMs: TIMEOUT_MS,
    });
  } catch (err) {
    throw new Error(`SpecStream search failed: ${redact(errorMessage(err), apiKey)}`);
  }
  if (res && res.ok === false) {
    const text = await res.text().catch(() => '');
    const err = new Error(`HTTP ${res.status}: ${text}`);
    // @ts-ignore
    err.status = res.status;
    throw new Error(`SpecStream search failed: ${redact(errorMessage(err), apiKey)}`);
  }
  const body = await res.json();
  // Every success body is {"data": {...}}.
  const data = body && typeof body === 'object' ? body.data : null;
  return data && Array.isArray(data.sources) ? data.sources : [];
}

export default {
  /**
   * @param {string} query one search, e.g. "senior data engineer remote"
   * @param {any} ctx engine context (fetch, env, settings, log, normalizePostingUrl)
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string}>>}
   */
  async search(query, ctx) {
    const q = typeof query === 'string' ? query.trim().replace(/\s+/g, ' ') : '';
    if (!q) throw new Error('specstream search needs a query: node plugins.mjs run specstream search "<query>"');
    const apiKey = String(ctx?.env?.SPECSTREAM_API_KEY || '').trim();
    if (!apiKey) throw new Error('SPECSTREAM_API_KEY is missing. Add it to your .env.');

    const settings = settingsOf(ctx);
    const url = buildUrl(q.slice(0, MAX_QUERY_CHARS), settings);
    if (typeof ctx.log === 'function') ctx.log(`specstream: searching (up to ${settings.maxResults}): ${q}`);

    const sources = await specstreamSearch(ctx, url, apiKey);
    const seen = new Set();
    const jobs = [];
    for (const s of sources) {
      const job = toJob(s, settings.includeDomains);
      if (!job) continue;
      const key = (typeof ctx.normalizePostingUrl === 'function' && ctx.normalizePostingUrl(job.url)) || job.url;
      if (seen.has(key)) continue;
      seen.add(key);
      jobs.push(job);
    }
    return jobs;
  },
};
