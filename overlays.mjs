// Clears what covers a page before a screenshot: cookie banners, and sticky or fixed elements.
// The functions marked "in the page" are sent to the browser, so they can't use anything outside themselves.

// Runs in the page (and in each frame). Finds a cookie banner and clicks, hides or just looks for it.
// Returns 'none', 'clicked', 'hidden' or 'found'.
function consentStep({ action, step }) {
  const VENDORS = [
    // [banner, reject, accept]
    ['#onetrust-banner-sdk', '#onetrust-reject-all-handler, .ot-pc-refuse-all-handler', '#onetrust-accept-btn-handler'],
    ['#CybotCookiebotDialog', '#CybotCookiebotDialogBodyButtonDecline', '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll, #CybotCookiebotDialogBodyButtonAccept'],
    ['#didomi-host', '#didomi-notice-disagree-button, .didomi-continue-without-agreeing', '#didomi-notice-agree-button'],
    ['#usercentrics-root, #usercentrics-cmp-ui', '[data-testid="uc-deny-all-button"], #deny', '[data-testid="uc-accept-all-button"], #accept'],
    ['#truste-consent-track, #consent_blackbar', '#truste-consent-required', '#truste-consent-button'],
    ['.cky-consent-container', '.cky-btn-reject', '.cky-btn-accept'],
    ['.osano-cm-window', '.osano-cm-denyAll, .osano-cm-deny', '.osano-cm-acceptAll, .osano-cm-accept-all'],
    ['#iubenda-cs-banner', '.iubenda-cs-reject-btn', '.iubenda-cs-accept-btn'],
    ['.cmplz-cookiebanner', '.cmplz-deny', '.cmplz-accept'],
    ['.fc-consent-root', '.fc-cta-do-not-consent', '.fc-cta-consent'],
    ['.klaro .cookie-notice, .klaro .cookie-modal', '.cn-decline', '.cm-btn-success'],
  ];
  const REJECT = new RegExp([
    '^(i )?(reject|decline|deny|refuse|disagree)( to)?( all)?( (optional|additional|non-essential|unnecessary))?( cookies)?$',
    '^((use|allow|accept) )?(only )?(strictly )?(essential|necessary|required)( cookies)?( only)?$',
    '^(continue|proceed) without (accepting|agreeing|consent)$',
    '^(alle )?(ablehnen|verweigern)$', '^alle ablehnen$', '^nur (notwendige|erforderliche|essenzielle)( cookies)?.*$',
    '^(tout|tous) (refuser|rejeter)$', '^refuser( tout| tous)?$', '^continuer sans accepter$',
    '^rechazar( todo| todas)?( las cookies)?$', '^rifiuta( tutti| tutto)?$', '^(alles )?(weigeren|afwijzen)$', '^rejeitar( tudo| todos)?$',
    '^(odmawiam|odrzuć( wszystkie| wszystko)?)$', '^(avvis|avvisa|afvis|neka)( alle| alla)?$', '^hafna( öllum)?$',
  ].join('|'), 'i');
  const ACCEPT = new RegExp([
    '^(i )?(accept|agree|allow|consent)( to)?( all)?( cookies)?( (and|&) (continue|close|proceed))?$',
    '^(ok|okay|got it|i understand|understood)$', '^(yes,? )?i (accept|agree)$',
    '^(alle )?(cookies )?(akzeptieren|zustimmen|erlauben)$', '^(tout )?accepter( tout| et continuer)?$', "^j'accepte$",
    '^aceptar( todo| todas)?( las cookies)?$', '^accetta( tutti| tutto)?$', '^(alles )?(accepteren|toestaan)$', '^aceitar( tudo| todos)?$',
    '^(zgoda|zgadzam się|akceptuję|zaakceptuj( wszystkie)?)$', '^(godta|godkänn|acceptera|tillad|accepter)( alle| alla)?$', '^samþykkja( allt| allar)?$',
    '^((read|continue) )?(for )?free with ads( and cookies)?$', '^accept (and|&) (read|continue) (for )?free$',
  ].join('|'), 'i');

  const all = [];
  const collect = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  };
  collect(document);
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  };
  const parent = (el) => el.parentElement ?? el.getRootNode().host ?? null;
  const label = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').replace(/[.!→›»×]+$/, '').trim();
  const framed = window !== window.top;

  // 1. Consent tools with known markup.
  let banner;
  let button;
  for (const [box, reject, accept] of VENDORS) {
    const host = all.find((el) => el.matches(box));
    if (!host) continue;
    const target = all.find((el) => el.matches(action === 'accept' ? accept : reject) && visible(el));
    if (target || visible(host)) {
      banner = host;
      button = target;
      break;
    }
  }

  // 2. Anything else: a button with a familiar label, inside an overlay that talks about cookies.
  if (!button) {
    const overlay = (el) => {
      let match = null;
      for (let e = el; e && e !== document.body && e !== document.documentElement; e = parent(e)) {
        const named = /cookie|consent|gdpr/i.test(`${e.id} ${e.getAttribute('class') ?? ''}`);
        const floating = /fixed|sticky/.test(getComputedStyle(e).position) || e.matches('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]');
        if ((named || floating) && !e.querySelector('main, article')) match = e;
      }
      return match ?? (framed ? document.body : null);
    };
    for (const el of all) {
      if (!el.matches('button, [role="button"], input[type="button"], input[type="submit"], a:not([href]), a[href^="#"], a[href^="javascript"]')) continue;
      const text = label(el);
      if (text.length > 60 || !visible(el)) continue;
      const rejects = REJECT.test(text);
      const accepts = ACCEPT.test(text);
      if (!rejects && !accepts) continue;
      const box = overlay(el);
      if (!box || !/cookie|consent|gdpr/i.test(box.innerText || box.textContent)) continue;
      banner ??= box;
      if (action === 'accept' ? accepts : rejects) {
        banner = box;
        button = el;
        break;
      }
    }
  }

  if (!banner) return 'none';
  if (step === 'look') return 'found';
  if (step === 'click' && button) {
    button.click();
    return 'clicked';
  }
  if (step === 'click') return 'found';

  const hide = (el) => el.style.setProperty('display', 'none', 'important');
  hide(banner);
  // The dimmed layer behind it, and the scroll lock.
  for (const el of all) {
    if (getComputedStyle(el).position !== 'fixed' || el.innerText?.trim()) continue;
    const box = el.getBoundingClientRect();
    if (box.width < innerWidth * 0.9 || box.height < innerHeight * 0.9) continue;
    const style = getComputedStyle(el);
    const alpha = /rgba\(.*,\s*([\d.]+)\)/.exec(style.backgroundColor)?.[1] ?? 1;
    if ((alpha > 0 && alpha < 1) || (style.opacity < 1 && alpha > 0)) hide(el);
  }
  for (const el of [document.documentElement, document.body]) {
    if (getComputedStyle(el).overflowY === 'hidden') el.style.setProperty('overflow', 'visible', 'important');
  }
  return 'hidden';
}

// Returns undefined when there was no banner, else 'rejected', 'accepted', 'clicked' or 'hidden'.
export async function clearCookieBanner(page, { action, selector, wait }) {
  if (action === 'keep') return undefined;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Frames come and go, and a click can reload the page. Neither is an error here.
  const run = (frame, step, as) => frame.evaluate(consentStep, { action: as, step }).catch(() => 'none');
  // auto: reject where that is offered for free, else accept. Buttons that ask for payment never match either.
  const choices = action === 'auto' ? ['reject', 'accept'] : [action];
  const deadline = Date.now() + wait;

  for (;;) {
    if (selector) {
      const custom = page.locator(selector).first();
      if (await custom.isVisible()) {
        await custom.click();
        await pause(500);
        return 'clicked';
      }
    }
    for (const frame of page.frames()) {
      let result = 'none';
      let used;
      for (used of choices) {
        result = await run(frame, action === 'hide' ? 'look' : 'click', used);
        if (result !== 'found') break;
      }
      if (result === 'none') continue;
      if (result === 'clicked') {
        const gone = Date.now() + 2000;
        while (Date.now() < gone) {
          await pause(150);
          if (frame.isDetached() || (await run(frame, 'look', used)) === 'none') {
            await page.waitForLoadState('load').catch(() => {});
            // Fade-outs of the backdrop. Accepting also lets more content load.
            await pause(used === 'accept' ? 1000 : 300);
            return used === 'accept' ? 'accepted' : 'rejected';
          }
        }
      }
      if (frame === page.mainFrame()) {
        await run(frame, 'hide', used);
      } else {
        const element = await frame.frameElement();
        await element.evaluate((el) => el.style.setProperty('display', 'none', 'important'));
      }
      return 'hidden';
    }
    if (Date.now() >= deadline) return undefined;
    await pause(200);
  }
}

// Runs in the page, scrolled to the top. A full-page picture is much taller than the viewport, so anything pinned
// to the viewport lands in the middle of the content. Sticky elements go back to their place in the page. A fixed
// header stays at the top, a layer behind the content stays, and everything else that is fixed is hidden.
export function releasePinned() {
  // Consent boxes often lock scrolling by pinning the whole page. Undo that instead of hiding the page.
  for (const el of [document.documentElement, document.body]) {
    if (getComputedStyle(el).position === 'fixed') el.style.setProperty('position', 'static', 'important');
    if (getComputedStyle(el).overflowY === 'hidden') el.style.setProperty('overflow', 'visible', 'important');
  }
  // On a page that fits the viewport, pinned elements are where they belong. Often they are the page: menus, games.
  if ((document.scrollingElement ?? document.documentElement).scrollHeight <= innerHeight + 1) return;
  const pageText = document.body.innerText.length;
  // Some sites put all their content in one fixed element.
  const isContent = (el) => pageText > 0 && (el.innerText?.length ?? 0) > pageText / 2;
  const visit = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) visit(el.shadowRoot);
      const style = getComputedStyle(el);
      if (style.position === 'sticky') {
        el.style.setProperty('position', 'relative', 'important');
        el.style.setProperty('inset', 'auto', 'important');
      } else if (style.position === 'fixed') {
        const box = el.getBoundingClientRect();
        const header = box.top >= -1 && box.top < 5 && box.width >= innerWidth * 0.5 && box.height < innerHeight * 0.5;
        const backdrop = Number(style.zIndex) < 0;
        if (el === document.body || isContent(el)) continue;
        // Zero-sized elements are wrappers. Their fixed children are judged on their own.
        if (header || backdrop || !box.width || !box.height) continue;
        el.style.setProperty('display', 'none', 'important');
      }
    }
  };
  visit(document);
}
