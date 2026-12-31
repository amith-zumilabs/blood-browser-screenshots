// Content and SEO checks: what to read from each page, and what counts as a problem on one page or across the site.

const LIMITS = { titleMin: 15, titleMax: 60, descriptionMin: 50, descriptionMax: 160, wordsMin: 100 };

// Every check, its severity, and how it reads in the summary.
const CHECKS = {
  'load-failed': ['error', 'Page could not be loaded'],
  'http-error': ['error', 'Listed page returns an error'],
  'broken-link': ['error', 'Broken internal link (one per address)'],
  'canonical-broken': ['error', 'Canonical link points to an error page'],
  'title-missing': ['error', 'No title'],
  'h1-missing': ['error', 'No H1'],
  'jsonld-invalid': ['error', 'Structured data is not valid JSON'],
  'redirected': ['warning', 'Listed page leads to a different page'],
  'noindex-everywhere': ['warning', 'Every page is marked noindex, as test servers often are'],
  'noindex': ['warning', 'Listed page is marked noindex'],
  'canonical-missing': ['warning', 'No canonical link'],
  'canonical-multiple': ['warning', 'Several different canonical links'],
  'canonical-other': ['warning', 'Canonical link points to a different page'],
  'title-multiple': ['warning', 'Several titles'],
  'title-duplicate': ['warning', 'Title shared with other pages'],
  'description-missing': ['warning', 'No meta description'],
  'description-duplicate': ['warning', 'Description shared with other pages'],
  'heading-skipped': ['warning', 'Heading level skipped'],
  'heading-empty': ['warning', 'Empty heading'],
  'image-alt': ['warning', 'Images without an alt attribute'],
  'link-unnamed': ['warning', 'Links with no text or label'],
  'lang-missing': ['warning', 'No page language'],
  'hreflang-invalid': ['warning', 'Invalid hreflang code'],
  'viewport-missing': ['warning', 'No mobile viewport tag'],
  'jsonld-incomplete': ['warning', 'Structured data without a type or context'],
  'broken-resource': ['warning', 'File used by pages returns an error (one per file)'],
  'script-error': ['warning', 'JavaScript error (one per message)'],
  'orphan': ['warning', 'No other checked page links here'],
  'h1-multiple': ['notice', 'More than one H1'],
  'title-length': ['notice', `Title outside ${LIMITS.titleMin}-${LIMITS.titleMax} characters`],
  'description-length': ['notice', `Description outside ${LIMITS.descriptionMin}-${LIMITS.descriptionMax} characters`],
  'hreflang-self': ['notice', 'hreflang links leave out the page itself'],
  'social-missing': ['notice', 'Open Graph tags missing'],
  'jsonld-missing': ['notice', 'No structured data'],
  'thin-content': ['notice', `Fewer than ${LIMITS.wordsMin} words in the main content`],
};
const SEVERITIES = ['error', 'warning', 'notice'];

// Runs in the page, so it can't use anything from outside.
export function inspectPage(ignore) {
  const squash = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
  const kept = (el) => !(ignore && el.closest(ignore));
  const all = (css) => [...document.querySelectorAll(css)].filter(kept);
  // What a screen reader would come across. Text that is only hidden visually still counts.
  const exposed = (el) => {
    if (el.closest('[aria-hidden="true"], [inert]')) return false;
    if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true });
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  };
  const labelled = (el) => squash((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent).join(' '));
  const name = (el) => labelled(el) || squash(el.getAttribute('aria-label')) || squash(el.textContent)
    || squash([...el.querySelectorAll('img[alt], [aria-label]')].map((c) => c.getAttribute('aria-label') || c.getAttribute('alt')).join(' '))
    || squash(el.getAttribute('title'));
  const metas = (key) => all('meta').filter((m) => (m.getAttribute('name') ?? m.getAttribute('property') ?? '').toLowerCase() === key)
    .map((m) => squash(m.getAttribute('content')));
  const absolute = (href) => {
    try { return new URL(href, document.baseURI).href; } catch { return href; }
  };

  const headings = all('h1, h2, h3, h4, h5, h6, [role="heading"]')
    .filter((h) => !['presentation', 'none'].includes(h.getAttribute('role')) && exposed(h))
    .map((h) => ({ level: Number(h.getAttribute('aria-level')) || Number(/^H([1-6])$/.exec(h.tagName)?.[1] ?? 2), text: name(h).slice(0, 120) }));

  const structured = all('script[type="application/ld+json"]').map((script) => {
    let data;
    try { data = JSON.parse(script.textContent); } catch (error) { return { error: error.message }; }
    const items = (Array.isArray(data) ? data : [data]);
    const parts = items.flatMap((item) => (Array.isArray(item?.['@graph']) ? item['@graph'] : [item]));
    return {
      types: parts.flatMap((part) => part?.['@type'] ?? []),
      complete: items.every((item) => item?.['@context']) && parts.every((part) => part?.['@type']),
    };
  });

  const main = document.querySelector('main, [role="main"]') ?? document.body;
  const anchors = all('a[href]');
  return {
    titles: [...document.querySelectorAll('head > title')].map((t) => squash(t.textContent)),
    descriptions: metas('description'),
    robots: [...metas('robots'), ...metas('googlebot')].join(', '),
    canonicals: all('link[rel~="canonical" i][href]').map((l) => absolute(l.getAttribute('href'))),
    hreflang: all('link[rel~="alternate" i][hreflang]').map((l) => ({ lang: l.getAttribute('hreflang'), href: absolute(l.getAttribute('href')) })),
    lang: squash(document.documentElement.getAttribute('lang')),
    viewport: metas('viewport').length > 0,
    social: Object.fromEntries(['og:title', 'og:description', 'og:image', 'og:url'].map((key) => [key, metas(key)[0] ?? ''])),
    structured,
    headings,
    imagesWithoutAlt: all('img:not([alt])')
      .filter((i) => exposed(i) && !['presentation', 'none'].includes(i.getAttribute('role')) && !i.getAttribute('aria-label') && !i.getAttribute('aria-labelledby'))
      .map((i) => absolute(i.getAttribute('src') ?? i.getAttribute('data-src') ?? '')),
    unnamedLinks: anchors.filter((a) => exposed(a) && !name(a)).map((a) => absolute(a.getAttribute('href'))),
    links: [...new Set(anchors.map((a) => absolute(a.getAttribute('href'))).filter((href) => /^https?:/i.test(href)).map((href) => href.replace(/#.*$/s, '')))],
    words: (squash(main?.innerText ?? main?.textContent).match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length,
  };
}

const bare = (url) => url.replace(/#.*$/s, '');
const same = (a, b) => bare(a).replace(/\/+$/, '') === bare(b).replace(/\/+$/, '');
const quote = (text) => `"${text.length > 100 ? `${text.slice(0, 100)}...` : text}"`;
const some = (list, n = 3) => `${list.slice(0, n).join(' ; ')}${list.length > n ? ` ; and ${list.length - n} more` : ''}`;

// Asks for the status of one address. Redirects are only followed within the same server, so that a local copy of a
// site can't send us to the live one.
async function linkStatus(url, { timeout, userAgent }) {
  const ask = async (method) => {
    let at = url;
    for (let hop = 0; hop < 10; hop++) {
      const response = await fetch(at, { method, redirect: 'manual', signal: AbortSignal.timeout(timeout), headers: userAgent ? { 'user-agent': userAgent } : {} });
      await response.body?.cancel();
      const next = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !next) return { status: response.status };
      const target = URL.canParse(next, at) ? new URL(next, at) : null;
      if (!target || target.origin !== new URL(url).origin) return { status: response.status };
      at = target.href;
    }
    return { problem: 'redirects in a loop' };
  };
  try {
    const head = await ask('HEAD');
    // Some servers answer HEAD wrongly, so only trust bad news from a normal request.
    return head.problem || head.status >= 400 ? await ask('GET') : head;
  } catch (error) {
    return { unknown: error.cause?.code ?? error.name };
  }
}

async function checkAddresses(urls, options) {
  const statuses = new Map();
  const limited = new Set(); // Servers that asked us to slow down
  const queue = [...urls];
  await Promise.all(Array.from({ length: Math.min(options.concurrency, 16) }, async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      const { host } = new URL(url);
      if (limited.has(host)) statuses.set(url, { unknown: 'not checked' });
      else {
        const result = await linkStatus(url, options);
        if (result.status === 429) limited.add(host);
        statuses.set(url, result);
      }
    }
  }));
  return statuses;
}

// Goes through what inspectPage() found. Each entry of pages is one result with an `audit` property if it was read.
export async function findIssues(pages, options) {
  const { origin, replacedHosts, titlePrefix, maxLinks, wholeSite, isOtherPage, say } = options;
  const issues = [];
  const add = (check, page, detail = '', affected = [page]) => issues.push({ severity: CHECKS[check][0], check, page, detail, affected });

  // The address on the server being checked, if --origin moved the site there.
  const local = (href) => {
    if (!URL.canParse(href)) return href;
    const url = new URL(href);
    return origin && replacedHosts.has(url.host) ? origin + url.pathname + url.search + url.hash : url.href;
  };
  const known = new Map(); // Address -> status, for pages that were opened anyway
  const linkedFrom = new Map();
  const resources = new Map();
  const scripts = new Map();
  const titles = new Map();
  const descriptions = new Map();
  const canonicalOf = [];
  const collect = (map, key, page) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(page);
  };

  // On a test server that hides everything from search engines, noindex says nothing about the single page.
  const hidden = (a) => /\b(noindex|none)\b/i.test(`${a.robots}, ${a.robotsHeader}`);
  const readable = pages.filter((p) => p.audit && p.status < 400);
  const allHidden = readable.length > 1 && readable.every((p) => hidden(p.audit));
  if (allHidden) {
    const { url, audit: a } = readable[0];
    add('noindex-everywhere', url, a.robotsHeader ? `X-Robots-Tag header: ${a.robotsHeader}` : `robots tag: ${a.robots}`, readable.map((p) => p.url));
  }

  for (const page of pages) {
    const { url } = page;
    if (!page.ok) {
      add('load-failed', url, page.error);
      continue;
    }
    known.set(bare(url), page.status);
    if (page.status >= 400) {
      add('http-error', url, `HTTP ${page.status}`);
      continue;
    }
    if (isOtherPage(url, page.finalUrl)) {
      add('redirected', url, `Leads to ${page.finalUrl}`);
      continue;
    }
    const a = page.audit;
    for (const href of a.links) {
      const target = bare(local(href));
      if (new URL(target).origin === new URL(url).origin) collect(linkedFrom, target, url);
    }
    for (const { url: file, status } of a.badResponses) collect(resources, `${status} ${file}`, url);
    for (const message of a.scriptErrors) collect(scripts, message, url);

    const noindex = !allHidden && hidden(a);
    if (noindex) add('noindex', url, [a.robots && `robots tag: ${a.robots}`, a.robotsHeader && `X-Robots-Tag header: ${a.robotsHeader}`].filter(Boolean).join(' ; '));

    const title = titlePrefix && a.titles[0]?.startsWith(titlePrefix) ? a.titles[0].slice(titlePrefix.length).trim() : a.titles[0] ?? '';
    a.title = title;
    if (!title) add('title-missing', url);
    else {
      if (title.length < LIMITS.titleMin || title.length > LIMITS.titleMax) add('title-length', url, `${title.length} characters: ${quote(title)}`);
      if (!noindex) collect(titles, title, url);
    }
    if (a.titles.length > 1) add('title-multiple', url, some(a.titles.map(quote)));

    const description = a.descriptions[0] ?? '';
    if (!description) add('description-missing', url);
    else {
      if (description.length < LIMITS.descriptionMin || description.length > LIMITS.descriptionMax) add('description-length', url, `${description.length} characters: ${quote(description)}`);
      if (!noindex) collect(descriptions, description, url);
    }

    const canonicals = [...new Set(a.canonicals.map(local))];
    if (!canonicals.length) add('canonical-missing', url);
    else if (canonicals.length > 1) add('canonical-multiple', url, some(canonicals));
    else {
      if (!same(canonicals[0], url)) add('canonical-other', url, canonicals[0]);
      if (new URL(url).origin === (URL.canParse(canonicals[0]) && new URL(canonicals[0]).origin)) canonicalOf.push([url, bare(canonicals[0])]);
    }

    if (!a.lang) add('lang-missing', url);
    const badLangs = a.hreflang.map((h) => h.lang).filter((lang) => !/^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i.test(lang));
    if (badLangs.length) add('hreflang-invalid', url, some([...new Set(badLangs)], 10));
    if (a.hreflang.length && !a.hreflang.some((h) => same(local(h.href), url))) add('hreflang-self', url);
    if (!a.viewport) add('viewport-missing', url);

    const ones = a.headings.filter((h) => h.level === 1);
    if (!ones.length) add('h1-missing', url);
    if (ones.length > 1) add('h1-multiple', url, some(ones.map((h) => quote(h.text)), 5));
    const empty = a.headings.filter((h) => !h.text);
    if (empty.length) add('heading-empty', url, empty.map((h) => `H${h.level}`).join(', '));
    const skips = a.headings.slice(1).flatMap((h, i) => (h.level > a.headings[i].level + 1 ? [`H${a.headings[i].level} to H${h.level} at ${quote(h.text)}`] : []));
    if (skips.length) add('heading-skipped', url, some(skips));

    if (a.imagesWithoutAlt.length) add('image-alt', url, `${a.imagesWithoutAlt.length}: ${some(a.imagesWithoutAlt)}`);
    if (a.unnamedLinks.length) add('link-unnamed', url, `${a.unnamedLinks.length}: ${some(a.unnamedLinks)}`);

    const missing = Object.entries(a.social).filter(([, value]) => !value).map(([key]) => key);
    if (missing.length) add('social-missing', url, missing.join(', '));
    if (!a.structured.length) add('jsonld-missing', url);
    for (const block of a.structured) {
      if (block.error) add('jsonld-invalid', url, block.error);
      else if (!block.complete) add('jsonld-incomplete', url, block.types.join(', '));
    }
    if (a.words < LIMITS.wordsMin) add('thin-content', url, `${a.words} words`);
  }

  for (const [check, map] of [['title-duplicate', titles], ['description-duplicate', descriptions]]) {
    for (const [text, on] of map) {
      if (on.size < 2) continue;
      for (const url of on) add(check, url, `${on.size} pages have ${quote(text)}`);
    }
  }
  for (const [key, on] of resources) add('broken-resource', key.slice(4), `HTTP ${key.slice(0, 3)}, used by ${on.size} pages, such as ${some([...on])}`, [...on]);
  for (const [message, on] of scripts) add('script-error', [...on][0], `On ${on.size} pages: ${message}`, [...on]);

  // Links between pages. Those that weren't opened as pages still need a request.
  const unknown = [...new Set([...linkedFrom.keys(), ...canonicalOf.map(([, target]) => target)])].filter((url) => !known.has(url));
  const toCheck = unknown.slice(0, maxLinks);
  if (toCheck.length) say(`Checking ${toCheck.length} linked addresses that aren't in the list...`);
  const statuses = await checkAddresses(toCheck, options);
  let unverified = unknown.length - toCheck.length;
  const verdict = (url) => {
    if (known.has(url)) return known.get(url) >= 400 ? `HTTP ${known.get(url)}` : null;
    const { status, problem } = statuses.get(url) ?? {};
    // Refusing an automated request (401, 403, 429) says nothing about whether the page is there.
    return problem ?? (status === 404 || status === 410 || status >= 500 ? `HTTP ${status}` : null);
  };
  for (const result of statuses.values()) if (result.unknown || [401, 403, 429].includes(result.status)) unverified++;
  for (const [target, on] of linkedFrom) {
    const bad = verdict(target);
    if (bad) add('broken-link', target, `${bad}, linked from ${on.size} pages, such as ${some([...on])}`, [...on]);
  }
  for (const [url, target] of canonicalOf) {
    if (!same(url, target) && verdict(target)) add('canonical-broken', url, `${verdict(target)}: ${target}`);
  }
  if (wholeSite) {
    const linked = new Set([...linkedFrom].filter(([target, on]) => [...on].some((url) => !same(url, target))).map(([target]) => target.replace(/\/+$/, '')));
    for (const { url, ok, status } of pages) {
      if (ok && status < 400 && new URL(url).pathname !== '/' && !linked.has(bare(url).replace(/\/+$/, ''))) add('orphan', url);
    }
  }

  const order = Object.keys(CHECKS);
  issues.sort((x, y) => order.indexOf(x.check) - order.indexOf(y.check) || y.affected.length - x.affected.length);
  const counts = order.map((check) => {
    const found = issues.filter((i) => i.check === check);
    return { check, severity: CHECKS[check][0], meaning: CHECKS[check][1], issues: found.length, pages: new Set(found.flatMap((i) => i.affected)).size };
  }).filter((c) => c.issues);
  return {
    issues,
    counts,
    checked: pages.filter((p) => p.audit?.title !== undefined).length,
    linksFound: linkedFrom.size,
    linksRequested: toCheck.length,
    linksUnverified: unverified,
    orphansChecked: wholeSite,
  };
}

function csv(rows) {
  const cell = (value) => {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // Page text must not run as a spreadsheet formula
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`; // The mark makes Excel read it as UTF-8
}

export const issuesCsv = ({ issues }) => csv([
  ['severity', 'check', 'meaning', 'page', 'pages affected', 'detail'],
  ...issues.map((i) => [i.severity, i.check, CHECKS[i.check][1], i.page, i.affected.length, i.detail]),
]);

export const pagesCsv = (pages, { issues }) => {
  const count = new Map();
  for (const i of issues) if (i.affected.length === 1) count.set(i.page, (count.get(i.page) ?? 0) + 1);
  return csv([
    ['page', 'status', 'own issues', 'title', 'title length', 'description', 'description length', 'canonical', 'robots', 'language', 'H1', 'headings', 'words', 'structured data'],
    ...pages.map((p) => {
      const a = p.audit;
      if (a?.title === undefined) return [p.url, p.status, count.get(p.url) ?? 0];
      const description = a.descriptions[0] ?? '';
      return [p.url, p.status, count.get(p.url) ?? 0, a.title, a.title.length, description, description.length, a.canonicals[0], a.robots, a.lang,
        a.headings.filter((h) => h.level === 1).map((h) => h.text).join(' | '), a.headings.map((h) => h.level).join(' '), a.words,
        a.structured.flatMap((s) => s.types ?? []).join(', ')];
    }),
  ]);
};

export function printAudit(audit, files) {
  console.log(`\nAudit of ${audit.checked} pages`);
  if (!audit.counts.length) console.log('  Nothing found');
  for (const severity of SEVERITIES) {
    const list = audit.counts.filter((c) => c.severity === severity).sort((a, b) => b.pages - a.pages);
    if (!list.length) continue;
    console.log(`  ${{ error: 'Errors', warning: 'Warnings', notice: 'Notices' }[severity]}`);
    for (const c of list) console.log(`    ${String(c.issues).padStart(6)}  ${c.meaning}${c.pages > c.issues ? `, affecting ${c.pages} pages` : ''}`);
  }
  console.log(`  Internal links ${audit.linksFound} addresses${audit.linksUnverified ? `, ${audit.linksUnverified} of them could not be checked` : ''}`);
  if (!audit.orphansChecked) console.log('  Pages that nothing links to are only looked for with a whole sitemap');
  for (const file of files) console.log(`  ${file}`);
}
