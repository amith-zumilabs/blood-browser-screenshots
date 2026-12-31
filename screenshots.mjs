#!/usr/bin/env node
// Screenshot every page in a sitemap or URL list, using several Blood Browser processes in parallel.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { installAnimationControl, pauseAnimation } from './animation.mjs';
import { findIssues, inspectPage, issuesCsv, pagesCsv, printAudit } from './audit.mjs';
import { isPrivateHost, leadsToPrivate } from './network.mjs';
import { clearCookieBanner, releasePinned } from './overlays.mjs';
import { buildSidecar, readPageDetails, saveSidecar, saveThumbnail } from './sidecar.mjs';

const HELP = `Usage: node screenshots.mjs <source...> [options]
       node screenshots.mjs             Asks what to capture, then builds the command

<source>  A website, such as example.com, to capture every page in its sitemap; the URL or local path
          of a sitemap.xml (sitemap indexes and .gz work too), or of a text file with one URL per line
          (# starts a comment); or, with --pages, the address of a page. Several can be given
      --pages              The sources are the pages themselves: capture just those

Capture
  -c, --concurrency <n>    Blood Browser processes to run in parallel (4)
  -v, --viewport <WxH>     Resolution; repeat or separate with commas (1280x720)
  -m, --mode <mode>        full, viewport or both (full)
  -s, --scale <n>          Device pixel ratio (1)
  -f, --format <fmt>       png or jpeg (png)
  -q, --quality <1-100>    JPEG quality (80)
  -o, --out <dir>          Output directory (screenshots)
      --flat               Put every picture directly in the output directory instead of one folder per site,
                           named site__path-code__size-mode. The code comes from the URL, so different pages
                           never share a name, and several runs can safely use the same directory
      --no-sidecar         Don't write a .<picture>.json next to each picture. It holds the time, address,
                           title, resolution and description of the page, for file browsers such as ZumiFiles
      --no-thumbnail       Don't write a .<picture>.thumbnail.jpg next to each picture. It shows the top of the
                           page, 320 pixels at most

Loading
      --wait-until <state> domcontentloaded, load or networkidle (networkidle)
      --idle-timeout <ms>  Longest wait for a quiet network before capturing anyway (10000)
      --wait-for <css>     Also wait for this selector to be visible
      --delay <ms>         Extra wait before capturing (0)
      --timeout <ms>       Limit for each navigation or wait step (30000)
      --page-timeout <ms>  Limit for one page load in all, after which it fails without a retry (60000)
      --page-memory <MiB>  Most memory a page may use, 768 to 1536 (1536)
      --no-scroll          Don't scroll full pages first to trigger lazy images
      --user-agent <text>  Override the User-Agent
      --insecure           Ignore TLS certificate errors

Overlays
      --cookies <action>   Cookie banners: auto, reject, accept, hide or keep (auto). auto rejects if
                           that is free, else accepts. A banner that can't be answered is hidden,
                           as is one where accepting made the page fail
      --cookie-selector <css>  Click this instead, on sites whose banner isn't recognised
      --cookie-wait <ms>   How long to look for a banner after loading (1000)
      --set-cookie <name=value>   Set this cookie before each page loads, such as one that records a cookie
                           choice. With --cookies keep, that also saves looking for the banner. Repeatable.
                           Only for the pages of one site, as others must not receive it
      --set-storage <name=value>  The same for sites that record it in localStorage. Repeatable
      --hide <css>         Hide these elements from the moment the page starts loading, such as a test server's
                           toolbar. Repeatable
      --keep-sticky        Leave sticky and fixed elements alone in full-page captures

Audit
      --audit              Also check headings, titles, descriptions, canonical links, structured data, images,
                           links and script errors, at the first resolution. Writes audit-issues.csv,
                           audit-pages.csv and audit.json to the output directory, replacing the last audit
      --audit-only         The same without taking screenshots
      --audit-ignore <css> Leave out these parts of the page, such as a test toolbar
      --audit-title-prefix <text>  Text a test server adds to the start of titles, to leave out
      --audit-links <n>    Most linked pages of the same site to request if they aren't in the list (5000)

Run
      --origin <url>       Open every listed page and nested sitemap on this server instead, such as
                           http://localhost:8080, and block the pages' requests to the servers it replaces
      --allow-images       With --origin, still let images through from the replaced servers. Pages where some
                           fail are retried. If one is refused with HTTP 429, 403 or 503, no more are requested,
                           and pages that need them count as failed and aren't saved
      --allow-private-networks  Let public sites load things from this computer and its private network. Not needed
                           when the address you give is itself a private one, such as localhost
      --filter <text>      Only URLs containing this text, ignoring case; repeat to match any of several
      --exclude <text>     Skip URLs containing this text, ignoring case; repeat to skip more
  -l, --limit <n>          Only the first n URLs (after filtering)
      --retries <n>        Extra attempts after a failure (1)
      --stop-on <codes>    Abandon a site on these HTTP statuses, as code or code:times-in-a-row, or none
                           (429,403:3,503:3). Such pages count as failed and aren't saved or retried
      --skip-existing      Keep screenshots that are already in the output directory
      --dry-run            List the URLs without opening them
  -h, --help               Show this help

The output directory also gets results.json (every page load) and summary.json (totals and timings).
With --flat, results.json keeps the entries of earlier runs.

Exit code: 0 all captured, 1 some captures failed, 2 bad arguments or source,
3 a site was abandoned, or live images were, because it is blocking or limiting requests.`;

class UsageError extends Error {}

// Addresses, titles and error messages come from websites, and must not be able to control the terminal.
for (const method of ['log', 'warn', 'error']) {
  const print = console[method].bind(console);
  console[method] = (...items) => print(...items.map((item) => (typeof item === 'string' ? item.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '') : item)));
}

function readOptions() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        pages: { type: 'boolean', default: false },
        concurrency: { type: 'string', short: 'c', default: '4' },
        viewport: { type: 'string', short: 'v', multiple: true, default: ['1280x720'] },
        mode: { type: 'string', short: 'm', default: 'full' },
        scale: { type: 'string', short: 's', default: '1' },
        format: { type: 'string', short: 'f', default: 'png' },
        quality: { type: 'string', short: 'q', default: '80' },
        out: { type: 'string', short: 'o', default: 'screenshots' },
        flat: { type: 'boolean', default: false },
        'no-sidecar': { type: 'boolean', default: false },
        'no-thumbnail': { type: 'boolean', default: false },
        'wait-until': { type: 'string', default: 'networkidle' },
        'idle-timeout': { type: 'string', default: '10000' },
        'wait-for': { type: 'string' },
        delay: { type: 'string', default: '0' },
        timeout: { type: 'string', default: '30000' },
        'page-timeout': { type: 'string', default: '60000' },
        'page-memory': { type: 'string', default: '1536' },
        'no-scroll': { type: 'boolean', default: false },
        cookies: { type: 'string', default: 'auto' },
        'cookie-selector': { type: 'string' },
        'cookie-wait': { type: 'string', default: '1000' },
        'set-cookie': { type: 'string', multiple: true, default: [] },
        'set-storage': { type: 'string', multiple: true, default: [] },
        hide: { type: 'string', multiple: true, default: [] },
        'keep-sticky': { type: 'boolean', default: false },
        'user-agent': { type: 'string' },
        audit: { type: 'boolean', default: false },
        'audit-only': { type: 'boolean', default: false },
        'audit-ignore': { type: 'string' },
        'audit-title-prefix': { type: 'string' },
        'audit-links': { type: 'string', default: '5000' },
        insecure: { type: 'boolean', default: false },
        origin: { type: 'string' },
        'allow-images': { type: 'boolean', default: false },
        'allow-private-networks': { type: 'boolean', default: false },
        filter: { type: 'string', multiple: true, default: [] },
        exclude: { type: 'string', multiple: true, default: [] },
        limit: { type: 'string', short: 'l' },
        retries: { type: 'string', default: '1' },
        'stop-on': { type: 'string', default: '429,403:3,503:3' },
        'skip-existing': { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values: v, positionals } = parsed;
  if (v.help) {
    console.log(HELP);
    process.exit(0);
  }
  if (!positionals.length) throw new UsageError('Say what to capture: a website, a sitemap, a URL list, or pages with --pages. See --help.');

  const integer = (name, min, max = Number.MAX_SAFE_INTEGER) => {
    const n = Number(v[name]);
    if (v[name].trim() === '' || !Number.isInteger(n) || n < min || n > max) {
      throw new UsageError(`--${name} must be a whole number from ${min}${max < Number.MAX_SAFE_INTEGER ? ` to ${max}` : ''}`);
    }
    return n;
  };
  const choice = (name, allowed) => {
    if (!allowed.includes(v[name])) throw new UsageError(`--${name} must be one of: ${allowed.join(', ')}`);
    return v[name];
  };
  const pairs = (name) => v[name].map((text) => {
    const at = text.indexOf('=');
    if (at < 1) throw new UsageError(`--${name} must look like name=value`);
    return { name: text.slice(0, at).trim(), value: text.slice(at + 1) };
  });
  const scale = Number(v.scale);
  if (!(scale >= 0.1 && scale <= 8)) throw new UsageError('--scale must be from 0.1 to 8');

  const viewports = [...new Set(v.viewport.flatMap((s) => s.split(',')).map((s) => s.trim().toLowerCase()))].map((s) => {
    const match = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/.exec(s);
    if (!match) throw new UsageError(`Bad viewport "${s}". Use WIDTHxHEIGHT, such as 1280x720.`);
    return { width: Number(match[1]), height: Number(match[2]) };
  });
  if (v.filter.some((text) => !text.trim())) throw new UsageError('--filter needs some text to look for');
  if (v.exclude.some((text) => !text.trim())) throw new UsageError('--exclude needs some text to look for');
  const origin = v.origin === undefined ? undefined : normalizeUrl(v.origin);
  if (origin === null || (origin && new URL(origin).href !== `${new URL(origin).origin}/`)) {
    throw new UsageError('--origin must be just a server, such as http://localhost:8080');
  }
  if (v['allow-images'] && !origin) throw new UsageError('--allow-images only makes sense with --origin');
  const stopOn = new Map();
  if (v['stop-on'].trim().toLowerCase() !== 'none') {
    for (const part of v['stop-on'].split(',')) {
      const match = /^\s*([45]\d\d)(?::([1-9]\d*))?\s*$/.exec(part);
      if (!match) throw new UsageError(`Bad --stop-on "${part}". Use codes such as 429 or 403:3, separated by commas, or none.`);
      stopOn.set(Number(match[1]), Number(match[2] ?? 1));
    }
  }
  const mode = choice('mode', ['full', 'viewport', 'both']);
  const audit = v.audit || v['audit-only'];
  if (audit && v['skip-existing']) throw new UsageError('--audit needs to open every page, so it cannot be used with --skip-existing');

  return {
    sources: v.pages ? positionals : positionals.map(resolveSource),
    pages: v.pages,
    origin: origin && new URL(origin).origin,
    listedUrls: new Map(), // Address on --origin -> address in the source. Filled in while reading it
    allowPrivate: v['allow-private-networks'], // Also set while reading the source, if that is private
    replacedHosts: new Set(), // Filled in while reading the source
    liveImages: v['allow-images'] ? { requested: 0, refused: null } : null, // Shared by all pages
    filters: v.filter.map((text) => text.trim().toLowerCase()),
    excludes: v.exclude.map((text) => text.trim().toLowerCase()),
    concurrency: integer('concurrency', 1, 128),
    viewports,
    modes: v['audit-only'] ? [] : mode === 'both' ? ['viewport', 'full'] : [mode],
    audit: audit && { ignore: v['audit-ignore'], titlePrefix: v['audit-title-prefix'], maxLinks: integer('audit-links', 0) },
    auditOnly: v['audit-only'],
    scale,
    format: choice('format', ['png', 'jpeg']),
    quality: integer('quality', 1, 100),
    out: path.resolve(v.out),
    flat: v.flat,
    sidecar: !v['no-sidecar'],
    thumbnail: !v['no-thumbnail'],
    waitUntil: choice('wait-until', ['domcontentloaded', 'load', 'networkidle']),
    idleTimeout: integer('idle-timeout', 1),
    waitFor: v['wait-for'],
    delay: integer('delay', 0),
    timeout: integer('timeout', 1),
    pageTimeout: integer('page-timeout', 1),
    pageMemory: integer('page-memory', 768, 1536),
    scroll: !v['no-scroll'],
    cookies: {
      action: choice('cookies', ['auto', 'reject', 'accept', 'hide', 'keep']),
      selector: v['cookie-selector'],
      wait: integer('cookie-wait', 0),
    },
    setCookies: pairs('set-cookie'),
    setStorage: pairs('set-storage'),
    hide: v.hide,
    keepSticky: v['keep-sticky'],
    userAgent: v['user-agent'],
    insecure: v.insecure,
    limit: v.limit === undefined ? Infinity : integer('limit', 1),
    retries: integer('retries', 0),
    stopOn,
    skipExisting: v['skip-existing'],
    dryRun: v['dry-run'],
  };
}

// ---------- Source: website, sitemap, text list or pages ----------

// Allow example.com and example.com/sitemap.xml, unless there is a local file of that name. A missing urls.txt
// looks like a website too, but is more likely to be a mistyped file name.
function resolveSource(text) {
  if (existsSync(text) || !/^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(\/|$)/i.test(text)) return text;
  if (/^[^/]*\.(txt|xml|gz|csv|json|md)$/i.test(text)) return text;
  return normalizeUrl(text) ?? text;
}

const MAX_SOURCE = 100 * 1024 * 1024; // Sitemaps may be 50 MB at most

async function readSource(source, timeout) {
  let data;
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status} for ${source}`), { status: response.status });
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > MAX_SOURCE) throw new Error(`${source} is larger than 100 MB`);
      chunks.push(chunk);
    }
    data = Buffer.concat(chunks);
  } else {
    data = await readFile(source);
  }
  if (data[0] === 0x1f && data[1] === 0x8b) {
    try {
      data = gunzipSync(data, { maxOutputLength: MAX_SOURCE });
    } catch (error) {
      throw new Error(error.code === 'ERR_BUFFER_TOO_LARGE' ? `${source} is larger than 100 MB once unpacked` : `${source} can't be unpacked: ${error.message}`);
    }
  }
  return data.toString('utf8').replace(/^\uFEFF/, '');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (text) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, name) =>
    name ? ENTITIES[name.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)));

function sitemapLocations(xml) {
  return [...xml.matchAll(/<loc(?:\s[^>]*)?>([\s\S]*?)<\/loc>/gi)].map(([, raw]) => {
    const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
    return cdata ? cdata[1].trim() : decodeXml(raw).trim();
  });
}

function normalizeUrl(text) {
  let candidate = text;
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(text)) {
    candidate = `${/^(localhost|127\.0\.0\.1)([:/]|$)/i.test(text) ? 'http' : 'https'}://${text}`;
  }
  if (!URL.canParse(candidate)) return null;
  const url = new URL(candidate);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
}

// Where a website says its sitemaps are, or else the usual places.
async function findSitemaps(site, timeout) {
  const read = async (url) => {
    try {
      return await readSource(url, timeout);
    } catch (error) {
      if (error.status === 429 || !error.status) throw error; // Limiting us, or out of reach
      return '';
    }
  };
  const robots = await read(new URL('/robots.txt', site).href);
  const listed = [...robots.matchAll(/^[ \t]*sitemap[ \t]*:[ \t]*(\S+)/gim)]
    .map(([, url]) => (URL.canParse(url, site) ? new URL(url, site).href : null)).filter(Boolean);
  if (listed.length) return [...new Set(listed)];
  for (const place of ['/sitemap.xml', '/sitemap_index.xml']) {
    const url = new URL(place, site).href;
    if (/<(?:[\w-]+:)?(?:urlset|sitemapindex)[\s>]/i.test(await read(url))) return [url];
  }
  return [];
}

const isWeb = (text) => /^https?:\/\//i.test(text);
const siteOf = (url) => new URL(url).host.replace(/^www\./, '');

// Cookies and storage can hold a login, so they may only go to the one site that the user means.
function checkCredentials(urls, options) {
  if (!options.setCookies.length && !options.setStorage.length) return;
  const given = options.origin ? [options.origin] : options.pages ? [] : options.sources.filter(isWeb);
  const wanted = given[0] ?? urls[0];
  const others = [...given, ...urls].filter((url) => siteOf(url) !== siteOf(wanted));
  if (others.length) {
    throw new UsageError(`--set-cookie and --set-storage are only for the pages of one site. They would also go to ${[...new Set(others.map(siteOf))].slice(0, 5).join(', ')}. Use --filter ${siteOf(wanted)} to leave those out`);
  }
  if (new URL(wanted).protocol === 'https:' && urls.some((url) => new URL(url).protocol === 'http:')) {
    throw new UsageError('--set-cookie and --set-storage would be sent unencrypted, because some pages are listed with http://. Use --filter https:// to leave those out');
  }
}

async function collectUrls(options) {
  const { timeout, limit, filters, excludes, stopOn, origin, replacedHosts } = options;
  const urls = new Set();
  const found = new Set();
  const excluded = new Set();
  const seen = new Set();
  const locate = (text) => {
    const url = normalizeUrl(text);
    if (!url || !origin || new URL(url).origin === origin) return url;
    const { host, pathname, search, hash } = new URL(url);
    if (host !== new URL(origin).host) replacedHosts.add(host);
    return origin + pathname + search + hash;
  };
  const add = (text) => {
    const url = locate(text);
    if (url) {
      found.add(url);
      if (!options.listedUrls.has(url)) options.listedUrls.set(url, normalizeUrl(text));
      const matches = (text) => url.toLowerCase().includes(text);
      if (filters.length && !filters.some(matches)) return;
      if (excludes.some(matches)) excluded.add(url);
      else urls.add(url);
    } else console.warn(`Skipping invalid URL: ${text}`);
  };
  // What the user names may be private. What a public site names may not.
  const named = [options.origin, ...options.sources.map((source) => (options.pages ? normalizeUrl(source) : source))].filter((source) => source && isWeb(source) && URL.canParse(source));
  const anyPrivate = async (list) => (await Promise.all([...new Set(list.map((url) => new URL(url).hostname))].map(leadsToPrivate))).some(Boolean);
  options.allowPrivate ||= await anyPrivate(named);
  const visitSitemaps = async (locations, fromFile = false) => {
    for (const child of locations) {
      const url = locate(child);
      if (!url) {
        console.warn(`Skipping invalid sitemap URL: ${child}`);
        continue;
      }
      if (!options.allowPrivate && !fromFile && isPrivateHost(new URL(url).hostname)) {
        console.warn(`Skipping sitemap on a private address: ${url}`);
        continue;
      }
      try {
        await visit(url);
      } catch (error) {
        if (stopOn.has(error.status)) throw error;
        console.warn(`Skipping sitemap ${url}: ${error.message}`);
      }
    }
  };
  const visit = async (location) => {
    if (seen.has(location) || urls.size >= limit) return;
    seen.add(location);
    const text = await readSource(location, timeout);
    if (/<(?:[\w-]+:)?sitemapindex[\s>]/i.test(text)) {
      await visitSitemaps(sitemapLocations(text), !isWeb(location));
    } else if (/<(?:[\w-]+:)?urlset[\s>]/i.test(text)) {
      options.fromSitemap = true;
      sitemapLocations(text).forEach(add);
    } else if (/^\s*</.test(text)) {
      throw new Error(`${location} is a web page or other markup, not a sitemap or a text list of URLs. To capture just that page, add --pages`);
    } else {
      for (const line of text.split(/\r?\n/)) {
        const entry = line.trim();
        if (entry && !entry.startsWith('#')) add(entry.split(/\s+/)[0]);
      }
    }
  };
  for (const source of options.sources) {
    if (options.pages) {
      add(source);
    } else if (/^https?:\/\/[^/?#]+\/?$/i.test(source)) {
      const sitemaps = await findSitemaps(source, timeout);
      if (!sitemaps.length) throw new Error(`No sitemap found for ${source}. Give a sitemap address or a text file of URLs, or add --pages to capture just that page`);
      console.error(`Using ${sitemaps.length > 3 ? `${sitemaps.length} sitemaps from robots.txt` : sitemaps.join(', ')}`);
      await visitSitemaps(sitemaps);
    } else {
      await visit(source);
    }
  }
  // A list on this computer is the user's own, so its pages count as named by the user.
  if (!options.allowPrivate && !options.pages && options.sources.some((source) => !isWeb(source))) options.allowPrivate = await anyPrivate([...urls]);
  if (!options.allowPrivate) {
    const hidden = [...urls].filter((url) => isPrivateHost(new URL(url).hostname));
    hidden.forEach((url) => urls.delete(url));
    if (hidden.length) console.error(`Skipped ${hidden.length} on a private address, such as ${hidden[0]}. To capture them too, add --allow-private-networks`);
  }
  if (filters.length) {
    // To stderr, so that --dry-run output stays a clean list.
    console.error(urls.size >= limit
      ? `Filter: using the first ${limit} matching URLs`
      : `Filter matched ${urls.size} of ${found.size} URLs`);
    if (found.size && !urls.size) throw new Error(`No URLs contain ${filters.map((f) => `"${f}"`).join(' or ')}`);
  }
  if (excludes.length) console.error(`Excluded ${excluded.size} URL${excluded.size === 1 ? '' : 's'}`);
  const chosen = [...urls].slice(0, limit);
  if (chosen.length) checkCredentials(chosen, options);
  return chosen;
}

// ---------- Jobs ----------

// One job is one page load: a URL at one resolution, giving one file per mode.
function planJobs(urls, options) {
  const taken = new Set();
  const jobs = [];
  for (const url of urls) {
    const { host, pathname, search, hash } = new URL(url);
    const clean = (s) => s.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '');
    const digest = createHash('sha256').update(url).digest('hex').slice(0, 8);
    const slug = clean(pathname) || 'index';
    // In one shared folder the code is always there: a name must not depend on which other URLs are in this run,
    // or a later run could overwrite another page's picture. The cuts keep names under the usual limit of 255.
    let base = options.flat
      ? `${clean(host).slice(0, 80)}__${slug.slice(0, 120)}-${digest}`
      : path.join(clean(host), slug.slice(0, 120));
    // Lower case, because macOS and Windows file names ignore case.
    if (!options.flat && (search || hash || slug.length > 120 || taken.has(base.toLowerCase()))) base += `-${digest}`;
    taken.add(base.toLowerCase());

    for (const viewport of options.auditOnly ? options.viewports.slice(0, 1) : options.viewports) {
      const size = `${viewport.width}x${viewport.height}${options.scale === 1 ? '' : `@${options.scale}x`}`;
      const shots = options.modes.map((mode) => ({
        mode,
        file: `${base}__${size}-${mode}.${options.format === 'jpeg' ? 'jpg' : 'png'}`,
      }));
      jobs.push({ url, viewport, size, shots, audit: Boolean(options.audit) && viewport === options.viewports[0] });
    }
  }
  return jobs;
}

// ---------- Blood Browser process ----------

const launcher = createRequire(import.meta.url).resolve('@context-dot-dev/blood-browser/launcher.cjs');
const children = new Set();

async function launchBrowser(options) {
  const args = [launcher, 'serve', '--cdp', '--port=0', '--no-first-page', `--page-memory-mb=${options.pageMemory}`];
  if (options.insecure) args.push('--ignore-certificate-errors');
  if (options.allowPrivate) args.push('--allow-private-networks');
  // Whoever can reach the browser's port can read its pages and cookies, so it needs a password. Not as an argument,
  // because other users of this computer can see those.
  const token = randomBytes(24).toString('hex');
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BLOOD_BROWSER_TOKEN: token } });
  children.add(child);
  const exited = new Promise((resolve) => child.once('close', resolve));
  child.once('close', () => children.delete(child));

  const stop = async () => {
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 3000);
    await exited;
    clearTimeout(force);
  };

  try {
    const endpoint = await new Promise((resolve, reject) => {
      let log = '';
      const timer = setTimeout(() => reject(new Error(`Blood Browser did not start in time. ${log.trim()}`)), 60000);
      const onData = (chunk) => {
        log = (log + chunk).slice(-8192);
        const match = /DevTools listening on (ws:\/\/\S+)\s/.exec(log);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        reject(new Error(`Blood Browser exited with ${code}. ${log.trim()}`));
      });
    });
    const connection = await chromium.connectOverCDP(endpoint, { timeout: 15000, headers: { Authorization: `Bearer ${token}` } });
    return {
      connection,
      close: async () => {
        await Promise.race([connection.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000).unref())]);
        await stop();
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

// ---------- Capture ----------

// Runs in the page: scroll down so lazy images load, wait for them, then go back to the top.
// Returns how many images were still loading when the time ran out.
async function scrollThrough(limitMs) {
  const deadline = Date.now() + limitMs;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const root = document.scrollingElement ?? document.documentElement;
  // currentSrc stays empty while Blood Browser loads a lazy image, so go by the attributes. Images that are hidden
  // or off to the side (carousels) may never load, so don't wait for those. One without a height does count: many
  // only get theirs once they have loaded.
  const loading = (img) => {
    if (img.complete || !(img.currentSrc || img.getAttribute('src') || img.srcset)) return false;
    if (!img.getClientRects().length || getComputedStyle(img).visibility === 'hidden') return false;
    const box = img.getBoundingClientRect();
    return box.right >= 0 && box.left < innerWidth;
  };
  const waiting = () => [...document.images].filter(loading).length;
  // Images that arrive push the rest of the page down, perhaps past where we looked, so go again if it grew.
  for (let height = -1; height !== root.scrollHeight && Date.now() < deadline;) {
    height = root.scrollHeight;
    for (let y = 0; y < root.scrollHeight && Date.now() < deadline; y += innerHeight) {
      scrollTo({ top: y, behavior: 'instant' });
      await pause(50);
    }
    while (Date.now() < deadline && waiting()) await pause(50);
  }
  const late = waiting();
  scrollTo({ top: 0, behavior: 'instant' });
  await pause(400); // Headers that slide in while scrolling need time to slide out again
  return late;
}

// Lets only images through to the replaced servers, and none at all once one of those servers refuses.
async function allowLiveImages(page, session, options) {
  const live = options.liveImages;
  const seen = { failed: 0, broken: 0, heldBack: 0 };
  const isLive = (request) => URL.canParse(request.url()) && options.replacedHosts.has(new URL(request.url()).host);
  // Not context.route(), for the same reason as below.
  session.on('Fetch.requestPaused', ({ requestId, resourceType }) => {
    const image = resourceType === 'Image';
    if (image && live.refused) seen.heldBack++;
    const allow = image && !live.refused;
    if (allow) live.requested++;
    session.send(...(allow
      ? ['Fetch.continueRequest', { requestId }]
      : ['Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }])).catch(() => {}); // The page may be gone
  });
  await session.send('Fetch.enable', {
    patterns: [...options.replacedHosts].map((host) => ({ urlPattern: `*://${host}/*`, requestStage: 'Request' })),
  });
  page.on('response', (response) => {
    if (response.status() < 400 || !isLive(response.request())) return;
    if ([429, 403, 503].includes(response.status())) {
      seen.heldBack++;
      if (live.refused) return;
      live.refused = { status: response.status(), url: response.url(), requested: live.requested };
      console.log(`STOPPING live images: HTTP ${response.status()} for ${response.url()}`);
    } else seen.broken++;
  });
  page.on('requestfailed', (request) => {
    // Pages cancel images themselves, and that is no loss.
    if (isLive(request) && request.resourceType() === 'image' && !/BLOCKED|ABORTED/i.test(request.failure()?.errorText ?? '')) seen.failed++;
  });
  return seen;
}

async function capture(browser, job, options, onStep, onAccept) {
  const context = await browser.connection.newContext({
    viewport: job.viewport,
    deviceScaleFactor: options.scale,
    ignoreHTTPSErrors: options.insecure,
    ...(options.userAgent && { userAgent: options.userAgent }),
  });
  try {
    await installAnimationControl(context);
    if (options.setCookies.length) {
      await context.addCookies(options.setCookies.map((cookie) => ({ ...cookie, url: new URL(job.url).origin })));
    }
    if (options.setStorage.length) {
      await context.addInitScript(({ items, site }) => {
        // The page may have been redirected to another site, such as a sign-in service. That one must not get them.
        const secure = location.protocol === 'https:' || location.protocol === site.protocol;
        if (window !== window.top || !secure || location.host.replace(/^www\./, '') !== site.host) return;
        try {
          for (const { name, value } of items) if (localStorage.getItem(name) === null) localStorage.setItem(name, value);
        } catch {
          // Storage is blocked here, such as on about:blank
        }
      }, { items: options.setStorage, site: { host: siteOf(job.url), protocol: new URL(job.url).protocol } });
    }
    if (options.hide.length) {
      // Before anything is drawn, so that hidden parts cost nothing. One emoji makes Blood Browser load the system's
      // emoji font, which on macOS takes nearly 400 MB for each page.
      await context.addInitScript((css) => {
        const add = () => {
          const style = document.createElement('style');
          style.textContent = css;
          (document.head ?? document.documentElement).append(style);
        };
        if (document.documentElement) add();
        else {
          new MutationObserver((_, observer) => {
            if (!document.documentElement) return;
            observer.disconnect();
            add();
          }).observe(document, { childList: true });
        }
      }, options.hide.map((selector) => `${selector} { display: none !important; }`).join('\n'));
    }
    const timings = {};
    let mark = Date.now();
    const lap = (name) => {
      timings[name] = Date.now() - mark;
      mark = Date.now();
    };
    onStep('loading');
    const page = await context.newPage();
    page.setDefaultTimeout(options.timeout);
    let blocked = 0;
    let images;
    if (options.replacedHosts.size) {
      // Not context.route(): that adds "Cache-Control: no-cache" to every request, so the server's caches are skipped.
      const session = await context.newCDPSession(page);
      await session.send('Network.enable');
      if (options.liveImages) images = await allowLiveImages(page, session, options);
      else await session.send('Network.setBlockedURLs', { urls: [...options.replacedHosts].map((host) => `*://${host}/*`) });
      page.on('requestfailed', (request) => {
        if (!options.replacedHosts.has(new URL(request.url()).host)) return;
        if (!images || request.resourceType() !== 'image') blocked++;
      });
    }
    // Blood Browser gives up on heavy WebGL scenes, which leaves them blank or partly drawn.
    let brokenWebGL = false;
    page.on('console', (message) => {
      if (/WebGL draw was cut off|THREE\.WebGLProgram: Shader Error/.test(message.text())) brokenWebGL = true;
    });
    const badResponses = new Map();
    const scriptErrors = new Set();
    if (job.audit) {
      page.on('response', (r) => {
        if (r.status() >= 400 && !r.request().isNavigationRequest()) badResponses.set(r.url(), r.status());
      });
      page.on('pageerror', (error) => scriptErrors.add(String(error?.message ?? error).split('\n')[0].slice(0, 300)));
    }
    const response = await page.goto(job.url, {
      waitUntil: options.waitUntil === 'domcontentloaded' ? 'domcontentloaded' : 'load',
      timeout: options.timeout,
    });

    const notes = [];
    const status = response?.status() ?? null;
    if (options.stopOn.has(status)) {
      const retryAfter = await response.headerValue('retry-after').catch(() => null);
      throw Object.assign(new Blocked(`HTTP ${status}`), { status, retryAfter });
    }
    if (status >= 400) notes.push(`HTTP ${status}`);

    // Pages that poll never go quiet, so running out of time here is a note and not a failure.
    const idle = async () => {
      if (options.waitUntil !== 'networkidle') return;
      try {
        await page.waitForLoadState('networkidle', { timeout: options.idleTimeout });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        notes.push('network never went idle');
      }
    };
    await idle();
    const checkImages = () => {
      if (images?.heldBack) throw new ImagesRefused(`Needs images that the live site refuses (HTTP ${options.liveImages.refused.status})`);
      if (images?.failed && !options.lastAttempt) throw new Error(`${images.failed} live image${images.failed === 1 ? '' : 's'} failed to load`);
    };
    checkImages();
    lap('load');
    onStep('checking for a cookie banner');
    const cookieBanner = await clearCookieBanner(page, options.cookies);
    if (cookieBanner === 'accepted') onAccept();
    if (cookieBanner) notes.push(`cookie banner ${cookieBanner}`);
    if (options.waitFor || options.delay) onStep('waiting');
    if (options.waitFor) await page.locator(options.waitFor).first().waitFor();

    const files = [];
    let bytes = 0;
    let blank = false;
    if (options.delay) await page.waitForTimeout(options.delay);
    let audit;
    if (job.audit) {
      onStep('checking the content');
      // Before any capture, as that scrolls the page and changes some of its elements.
      const limit = (ms) => new Error(`Page stopped responding for ${ms} ms while checking its content`);
      audit = await withDeadline(page.evaluate(inspectPage, options.audit.ignore), options.timeout, limit);
      audit.robotsHeader = response?.headers()['x-robots-tag'] ?? '';
      audit.badResponses = [...badResponses].map(([url, code]) => ({ url, status: code }));
      audit.scriptErrors = [...scriptErrors];
    }
    let details;
    if (options.sidecar && job.shots.length) {
      // A page too busy to answer can still give a picture, and its address and time are known without it.
      details = await withDeadline(page.evaluate(readPageDetails), 5000).catch(() => {
        notes.push('page details not read');
        return { url: page.url(), title: '', tags: [], meta: {} };
      });
    }
    lap('prepare');
    for (const { mode, file } of job.shots) {
      onStep(mode === 'full' ? 'capturing the full page' : 'capturing the viewport');
      if (mode === 'full') {
        // Scrolling can set off animations that belong in the picture, so only pause early if they swamp the page.
        await pauseAnimation(page, 'if slow');
        // evaluate() has no limit of its own, and a busy page can leave it hanging. Failing here leads to a retry.
        const limit = options.idleTimeout + 5000;
        const stuck = (ms) => new Error(`Page stopped responding for ${ms} ms while scrolling`);
        if (options.scroll) {
          const late = await withDeadline(page.evaluate(scrollThrough, options.idleTimeout), limit, stuck);
          if (late) notes.push(`${late} image${late === 1 ? '' : 's'} still loading, so missing`);
        }
        if (!options.keepSticky) await withDeadline(page.evaluate(releasePinned), limit, stuck);
      }
      checkImages(); // Scrolling brings in more of them
      await pauseAnimation(page, true);
      const takenAt = new Date();
      const image = await page.screenshot({
        fullPage: mode === 'full',
        type: options.format,
        ...(options.format === 'jpeg' && { quality: options.quality }),
        timeout: options.timeout,
      });
      const target = path.join(options.out, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, image);
      if (options.thumbnail) {
        // While the page is still paused, so that both show the same. The picture itself is safe if this fails.
        await withDeadline(saveThumbnail(page, target, job.viewport, options.scale), 5000).catch(() => notes.push('no thumbnail'));
      }
      await pauseAnimation(page, false);
      if (details) {
        const listedUrl = options.listedUrls.get(job.url);
        await saveSidecar(target, buildSidecar({ picture: target, takenAt, details, listedUrl, mode, viewport: job.viewport, scale: options.scale }));
      }
      files.push(file);
      bytes += image.length;
      // A PNG with next to nothing in it compresses to almost nothing. Its size in pixels is at bytes 16 to 24.
      if (options.format === 'png' && image.length / (image.readUInt32BE(16) * image.readUInt32BE(20)) < 0.01) blank = true;
    }
    lap('capture');
    if (blank) notes.push('looks blank');
    if (brokenWebGL) notes.push('3D graphics incomplete');
    const finalUrl = page.url();
    if (blocked) notes.push(`${blocked} request${blocked === 1 ? '' : 's'} to the replaced server blocked`);
    const missing = images ? images.failed + images.broken : 0;
    if (missing) notes.push(`${missing} live image${missing === 1 ? '' : 's'} missing`);
    if (isOtherPage(job.url, finalUrl)) notes.push(`${LANDED}${finalUrl}`);
    return { status, finalUrl, files, bytes, notes, timings, ...(audit && { audit }) };
  } finally {
    // Not awaited for long: a hung page is dealt with by replacing the browser.
    await Promise.race([context.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000).unref())]);
  }
}

const LANDED = 'ended up on ';

// Whether a site sent us to a different page. Moving to https, adding www or a trailing slash, or changing the query doesn't count.
function isOtherPage(from, to) {
  const place = (text) => {
    const { host, pathname } = new URL(text);
    return `${host.replace(/^www\./, '')}${pathname.replace(/\/+$/, '')}`.toLowerCase();
  };
  return place(from) !== place(to);
}

class PageTimeout extends Error {}
class Blocked extends Error {}
class ImagesRefused extends Error {}

// The limit for a whole page. Also covers steps that Playwright itself doesn't time out, such as evaluate().
function withDeadline(promise, ms, makeError = (limit) => new PageTimeout(`Page did not finish within ${limit} ms`)) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(makeError(ms)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

function duration(ms) {
  if (ms < 60000) return seconds(ms);
  const total = Math.round(ms / 1000);
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return `${h ? `${h}h ` : ''}${m}m ${s}s`;
}

async function runJobs(jobs, options) {
  const runStarted = Date.now();
  const results = new Array(jobs.length);
  const browsers = Math.min(options.concurrency, jobs.length);
  const active = new Map(); // Job index -> what it is doing, for progress messages
  const queue = jobs.map((job, index) => index);
  let done = 0;
  let ready = 0;
  let quietSince = Date.now();
  let quietLimit = 3000;
  const stopped = new Map(); // Host -> why its pages were abandoned
  const inARow = new Map(); // "host status" -> consecutive refusals
  const hostOf = (job) => new URL(job.url).host;

  // Takes the next page whose site hasn't been abandoned.
  const takeJob = () => {
    while (queue.length) {
      const index = queue.shift();
      if (!stopped.has(hostOf(jobs[index]))) return index;
    }
    return undefined;
  };

  const refuse = (error, job) => {
    const host = hostOf(job);
    const key = `${host} ${error.status}`;
    const count = (inARow.get(key) ?? 0) + 1;
    inARow.set(key, count);
    if (stopped.has(host) || count < options.stopOn.get(error.status)) return;
    stopped.set(host, { host, status: error.status, url: job.url, retryAfter: error.retryAfter });
    say(`${clock()}  STOPPING ${host}: it answered HTTP ${error.status}${count > 1 ? ` ${count} times in a row` : ''}. Abandoning its other pages.`);
    // Cut off this site's pages that are still loading, so that they don't send more requests.
    for (const other of active.values()) {
      if (other.job !== job && hostOf(other.job) === host) other.browser?.close().catch(() => {});
    }
  };

  const clock = () => `+${duration(Date.now() - runStarted)}`.padStart(8);
  const say = (text) => {
    quietSince = Date.now();
    console.log(text);
  };
  // Say what is going on whenever nothing has been printed for a while.
  const progress = setInterval(() => {
    if (Date.now() - quietSince < quietLimit || !active.size) return;
    quietLimit = 10000;
    const steps = {};
    for (const { step } of active.values()) steps[step] = (steps[step] ?? 0) + 1;
    say(`${clock()}  ... ${done} of ${jobs.length} done, ${active.size} in progress: ${Object.entries(steps).map(([step, n]) => `${n} ${step}`).join(', ')}`);
    const slow = [...active.values()].filter((a) => Date.now() - a.started > 10000).sort((a, b) => a.started - b.started);
    for (const a of slow.slice(0, 5)) console.log(`${' '.repeat(12)}${a.job.size} ${a.job.url} (${a.step}, ${duration(Date.now() - a.started)})`);
    if (slow.length > 5) console.log(`${' '.repeat(12)}and ${slow.length - 5} more over 10s`);
  }, 500);
  say(`${clock()}  Starting ${browsers} browser${browsers === 1 ? '' : 's'}...`);

  const worker = async () => {
    let browser;
    try {
      for (let index = takeJob(); index !== undefined; index = takeJob()) {
        const job = jobs[index];
        const host = hostOf(job);
        const started = Date.now();
        const state = { job, started, step: 'starting a browser' };
        active.set(index, state);
        let outcome;
        let attempts = 0;
        for (let attempt = 0; attempt <= options.retries; attempt++) {
          attempts++;
          try {
            if (!browser) {
              state.step = 'starting a browser';
              browser = await launchBrowser(options);
              if (++ready === browsers) say(`${clock()}  All browsers started, loading pages...`);
            }
            state.browser = browser;
            if (stopped.has(host)) break;
            // Accepting cookies brings in adverts that can overload a page. If that is how the last attempt failed,
            // leave the banner unanswered this time and just hide it.
            const settings = { ...options, lastAttempt: attempt === options.retries };
            if (state.accepted && options.cookies.action === 'auto') settings.cookies = { ...options.cookies, action: 'hide' };
            const work = capture(browser, job, settings, (step) => { state.step = step; }, () => { state.accepted = true; });
            outcome = { ok: true, ...(await withDeadline(work, options.pageTimeout)) };
            for (const status of options.stopOn.keys()) inARow.delete(`${host} ${status}`);
            break;
          } catch (error) {
            if (error instanceof Blocked) {
              outcome = { ok: false, status: error.status, error: error.message };
              refuse(error, job);
              break;
            }
            if (stopped.has(host)) {
              await browser?.close();
              browser = undefined;
              break;
            }
            outcome = { ok: false, error: error.message.split('\n')[0] };
            if (error instanceof ImagesRefused) break; // Nothing wrong with the browser
            // Start over with a fresh process: this one may have crashed or hung.
            state.step = 'closing a failed browser';
            await browser?.close();
            browser = undefined;
            if (stopped.has(host)) break;
            // A page that used up its whole limit would only do so again.
            if (error instanceof PageTimeout) break;
            if (attempt < options.retries) {
              const change = state.accepted && options.cookies.action === 'auto' ? ' (this time without accepting cookies)' : '';
              say(`${clock()}  Retrying ${job.size} ${job.url}${change}: ${outcome.error}`);
            }
          }
        }
        active.delete(index);
        quietLimit = 3000;
        if (!outcome) continue; // Cut off by the stop: neither done nor failed
        results[index] = { url: job.url, viewport: job.size, ...outcome, attempts, ms: Date.now() - started };
        const notes = [...(outcome.notes ?? []), ...(outcome.ok && attempts > 1 ? [`${attempts} attempts`] : [])];
        const detail = outcome.ok ? notes.map((n) => ` (${n})`).join('') : `: ${outcome.error}`;
        const count = String(++done).padStart(String(jobs.length).length);
        say(`[${count}/${jobs.length}] ${clock()}  ${outcome.ok ? 'ok  ' : 'FAIL'} ${seconds(results[index].ms).padStart(6)}  ${job.size} ${job.url}${detail}`);
      }
    } finally {
      await browser?.close();
    }
  };
  try {
    await Promise.all(Array.from({ length: browsers }, worker));
  } finally {
    clearInterval(progress);
  }
  return { results, stopped: [...stopped.values()] }; // Pages that weren't done leave a gap
}

// ---------- Summary ----------

function summarize(results, { elapsedMs, skipped, browsers, stopped, planned }) {
  const ok = results.filter((r) => r.ok);
  const times = ok.map((r) => r.ms).sort((a, b) => a - b);
  const percentile = (p) => times[Math.max(0, Math.ceil(times.length * p) - 1)] ?? null;
  const mean = (list) => (list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : null);
  const banners = {};
  for (const note of ok.flatMap((r) => r.notes)) {
    const action = /^cookie banner (.+)$/.exec(note)?.[1];
    if (action) banners[action] = (banners[action] ?? 0) + 1;
  }
  const brief = ({ url, viewport, ms }) => ({ url, viewport, ms });
  return {
    finishedAt: new Date().toISOString(),
    elapsedMs,
    browsers,
    stopped,
    pageLoads: { total: results.length, ok: ok.length, failed: results.length - ok.length, skipped, notDone: planned - results.length },
    retried: results.filter((r) => r.attempts > 1).length,
    incomplete3d: ok.filter((r) => r.notes.includes('3D graphics incomplete')).length,
    missingImages: ok.flatMap((r) => r.notes.filter((n) => /\bmissing$/.test(n)).map((note) => ({ ...brief(r), note }))),
    looksBlank: ok.filter((r) => r.notes.includes('looks blank')).map(brief),
    redirected: ok.filter((r) => r.notes.some((n) => n.startsWith(LANDED))).map((r) => ({ ...brief(r), finalUrl: r.finalUrl })),
    httpErrors: ok.filter((r) => r.status >= 400).length,
    screenshots: ok.reduce((n, r) => n + r.files.length, 0),
    bytes: ok.reduce((n, r) => n + r.bytes, 0),
    pagesPerMinute: elapsedMs ? Math.round((ok.length / elapsedMs) * 600000) / 10 : null,
    pageMs: { mean: mean(times), median: percentile(0.5), p95: percentile(0.95), max: percentile(1) },
    phaseMeanMs: Object.fromEntries(['load', 'prepare', 'capture'].map((name) => [name, mean(ok.map((r) => r.timings[name]))])),
    cookieBanners: banners,
    slowest: [...ok].sort((a, b) => b.ms - a.ms).slice(0, 5).map(brief),
    failures: results.filter((r) => !r.ok).map((r) => ({ ...brief(r), error: r.error })),
  };
}

function printSummary(s, out) {
  const row = (name, value) => console.log(`  ${name.padEnd(15)}${value}`);
  const { total, ok, failed, skipped, notDone } = s.pageLoads;
  console.log('\nSummary');
  row('Page loads', `${ok} ok, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}${notDone ? `, ${notDone} not done` : ''}`);
  if (total) {
    if (s.screenshots) row('Screenshots', `${s.screenshots} (${(s.bytes / 1e6).toFixed(1)} MB)`);
    row('Total time', `${duration(s.elapsedMs)} with ${s.browsers} browser${s.browsers === 1 ? '' : 's'}`);
  }
  if (ok) {
    row('Speed', `${s.pagesPerMinute} pages/min`);
    row('Time per page', `mean ${seconds(s.pageMs.mean)}, median ${seconds(s.pageMs.median)}, 95% within ${seconds(s.pageMs.p95)}, max ${seconds(s.pageMs.max)}`);
    const phase = s.phaseMeanMs;
    row('Mean by step', `load ${seconds(phase.load)}, banner and waits ${seconds(phase.prepare)}, capture ${seconds(phase.capture)}`);
  }
  const banners = Object.entries(s.cookieBanners).map(([action, n]) => `${n} ${action}`);
  if (banners.length) row('Cookie banners', banners.join(', '));
  if (s.httpErrors) row('HTTP errors', `${s.httpErrors} captured with status 400 or above`);
  if (s.incomplete3d) row('Incomplete 3D', `${s.incomplete3d} may be blank or partly drawn`);
  if (s.retried) row('Retried', s.retried);
  if (s.redirected.length) {
    console.log('  Ended up on another page, so the picture may not be the one you wanted');
    for (const r of s.redirected.slice(0, 20)) console.log(`    ${r.url} -> ${r.finalUrl}`);
    if (s.redirected.length > 20) console.log(`    and ${s.redirected.length - 20} more in summary.json`);
  }
  if (s.missingImages.length) {
    console.log('  Images missing, even after any retry');
    for (const r of s.missingImages.slice(0, 20)) console.log(`    ${r.url} (${r.note})`);
    if (s.missingImages.length > 20) console.log(`    and ${s.missingImages.length - 20} more in summary.json`);
  }
  if (s.liveImages) row('Live images', `${s.liveImages.requested} requested${s.liveImages.refused ? `, then refused with HTTP ${s.liveImages.refused.status}. Wait before trying again` : ''}`);
  if (s.looksBlank.length) {
    console.log('  Look blank, worth checking');
    for (const r of s.looksBlank.slice(0, 20)) console.log(`    ${r.viewport} ${r.url}`);
    if (s.looksBlank.length > 20) console.log(`    and ${s.looksBlank.length - 20} more in summary.json`);
  }
  if (ok > 1) {
    console.log('  Slowest');
    for (const r of s.slowest) console.log(`    ${seconds(r.ms).padStart(6)}  ${r.viewport} ${r.url}`);
  }
  if (failed) {
    console.log('  Failed');
    for (const r of s.failures.slice(0, 20)) console.log(`    ${r.viewport} ${r.url}: ${r.error}`);
    if (failed > 20) console.log(`    and ${failed - 20} more in summary.json`);
  }
  row('Output', out);
  if (s.stopped.length) {
    console.log('\nAbandoned early, because the site is refusing or limiting requests:');
    for (const { host, status, retryAfter } of s.stopped) {
      const wait = !retryAfter ? '' : `, asks for ${/^\d+$/.test(retryAfter) ? duration(retryAfter * 1000) : `a pause until ${retryAfter}`}`;
      console.log(`  ${host}: HTTP ${status}${wait}`);
    }
    console.log(`Wait before trying again, then run the same command with a lower -c (it was ${s.browsers}) and --skip-existing to carry on from here.`);
  }
}

// ---------- Main ----------

// Reads a report left by an earlier run. Throws if a file of that name came from something else.
async function readReport(file, isOurs) {
  if (!existsSync(file)) return undefined;
  let report;
  try {
    report = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    // Not ours either
  }
  if (!isOurs(report)) throw new Error(`${file} isn't a report from this script, so it won't be overwritten. Choose another --out.`);
  return report;
}
const isResults = (report) => Array.isArray(report) && report.every((r) => r?.url && r.viewport);
const isAudit = (report) => Array.isArray(report?.issues) && Array.isArray(report.counts);
const isSummary = (report) => Boolean(report?.pageLoads);

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.once(signal, () => process.exit(code));
}
process.on('exit', () => children.forEach((child) => child.kill('SIGTERM')));

async function main() {
  // Only for a person at a terminal: a script or an AI assistant couldn't answer, and gets the usual error.
  if (process.argv.length === 2 && process.stdin.isTTY && process.stdout.isTTY) {
    const { guide } = await import('./guide.mjs');
    process.exitCode = await guide();
    return;
  }
  const options = readOptions();
  if (!options.pages) console.error(`Reading ${options.sources.join(', ')}...`);
  const urls = await collectUrls(options);
  if (!urls.length) throw new Error(`No URLs found in ${options.sources.join(', ')}`);
  if (options.dryRun) {
    console.log(urls.join('\n'));
    return;
  }

  const report = path.join(options.out, 'results.json');
  const keepEarlier = options.skipExisting || options.flat;
  if (keepEarlier) {
    // Find out about files that aren't ours now, not after the run.
    await readReport(report, isResults);
    await readReport(path.join(options.out, 'summary.json'), isSummary);
  }

  const auditReport = path.join(options.out, 'audit.json');
  if (options.audit) await readReport(auditReport, isAudit);

  const all = planJobs(urls, options);
  const jobs = options.skipExisting
    ? all.filter((job) => !job.shots.every(({ file }) => existsSync(path.join(options.out, file))))
    : all;
  const skipped = all.length - jobs.length;
  console.log(`${urls.length} URLs x ${all.length / urls.length} resolutions = ${all.length} page loads` +
    `${skipped ? `, ${skipped} already done` : ''}; ${Math.min(options.concurrency, jobs.length)} browsers`);

  const started = Date.now();
  const { results: loaded, stopped } = await runJobs(jobs, options);
  const elapsedMs = Date.now() - started;
  await mkdir(options.out, { recursive: true });
  // The audit has its own files, so keep its details out of results.json.
  const audited = jobs.flatMap((job, i) => (job.audit && loaded[i] ? [loaded[i]] : []));
  const results = loaded.filter(Boolean).map(({ audit, ...result }) => result);
  let earlier = [];
  if (keepEarlier) {
    // Keep what earlier runs recorded for pages that weren't loaded this time.
    const key = (r) => `${r.viewport} ${r.url}`;
    const fresh = new Set(results.map(key));
    earlier = (await readReport(report, isResults) ?? []).filter((r) => !fresh.has(key(r)));
  }
  // An audit without pictures must not replace the record of pictures already in the directory.
  if (!options.auditOnly) await writeFile(report, `${JSON.stringify([...earlier, ...results], null, 2)}\n`);

  const summary = summarize(results, { elapsedMs, skipped, browsers: Math.min(options.concurrency, jobs.length), stopped, planned: jobs.length });
  if (options.liveImages) summary.liveImages = options.liveImages;
  if (!options.auditOnly) await writeFile(path.join(options.out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  printSummary(summary, options.out);
  if (options.audit) {
    const audit = await findIssues(audited, {
      ...options.audit,
      origin: options.origin,
      replacedHosts: options.replacedHosts,
      concurrency: options.concurrency,
      timeout: options.timeout,
      userAgent: options.userAgent,
      wholeSite: Boolean(options.fromSitemap) && !options.filters.length && options.limit === Infinity && audited.length === jobs.filter((j) => j.audit).length,
      isOtherPage,
      say: (text) => console.log(`\n${text}`),
    });
    const files = [['audit-issues.csv', issuesCsv(audit)], ['audit-pages.csv', pagesCsv(audited, audit)], ['audit.json', `${JSON.stringify(audit, null, 2)}\n`]];
    for (const [name, content] of files) await writeFile(path.join(options.out, name), content);
    printAudit(audit, files.map(([name]) => path.join(options.out, name)));
  }
  process.exitCode = stopped.length || options.liveImages?.refused ? 3 : summary.pageLoads.failed ? 1 : 0;
}

main().catch((error) => {
  console.error(`Error: ${error.message}${error.cause ? ` (${error.cause.message})` : ''}`);
  process.exitCode = error.status === 429 ? 3 : 2;
});
