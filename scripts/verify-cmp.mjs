// The site shows no ads today. This is the check to pass before that is changed.
// Verifies Google's published consent message ("Privatliv og meddelelser") and
// consent withdrawal against real Google responses.
//
// Default mode serves the local dist/ build under https://qrtool.dk inside the
// browser (Playwright routing, no deploy, nothing leaves this machine for
// qrtool.dk). The ad script, the withdrawal button and the extra CSP hosts from
// adsense-prepared.mjs are added to the pages and to both CSP headers from
// nginx.conf in that browser only. Every Google request goes to the real network. Google therefore sees the real site domain and
// answers as it would in production. With --live the real https://qrtool.dk is
// used as it is, so the first step fails for as long as ads are off.
//
// Steps: the consent dialog appears in a fresh profile -> "Consent" is saved ->
// after a reload the dialog stays closed and the choice is kept -> the policy
// page button reopens the dialog -> "Do not consent" is saved -> after a reload
// the changed choice is kept. Enforced CSP violations fail the run; report-only
// violations are listed.
//
// The dialog is only shown to visitors in the EEA, the UK and Switzerland, so
// run it from there. CLI:
//   npm run build && node scripts/verify-cmp.mjs [--live] [--page /en/privacy-policy] [--headed]
// Exit 0 when every step passed, 1 otherwise.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { chromeExecutable, chromeFlags } from './quality/browser.mjs';
import { withAdHosts, withAdsense } from './adsense-prepared.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://qrtool.dk';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.webp': 'image/webp', '.ico': 'image/x-icon',
};
const DIALOG = '.fc-consent-root';
const CONSENT = '.fc-cta-consent';
const DO_NOT_CONSENT = '.fc-cta-do-not-consent';

export function nginxHeaders(nginxFile = path.join(root, 'nginx.conf')) {
  const conf = fs.readFileSync(nginxFile, 'utf8');
  const headers = {};
  for (const name of ['Content-Security-Policy', 'Content-Security-Policy-Report-Only', 'Reporting-Endpoints']) {
    const value = (conf.match(new RegExp(`add_header\\s+${name}\\s+(["'])([^]*?)\\1`)) || [])[2];
    if (!value) throw new Error(`nginx.conf has no ${name} header`);
    headers[name.toLowerCase()] = name.startsWith('Content-Security-Policy') ? withAdHosts(value) : value;
  }
  return headers;
}

function distFile(distDir, pathname) {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  const base = path.resolve(distDir, rel);
  if (base !== distDir && !base.startsWith(distDir + path.sep)) return null;
  for (const c of [base, `${base}.html`, path.join(base, 'index.html')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

function parseArgs(argv) {
  const opts = { live: false, page: '/privatlivspolitik', headed: false, timeout: 20000 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--live') opts.live = true;
    else if (argv[i] === '--headed') opts.headed = true;
    else if (argv[i] === '--page') opts.page = argv[++i];
    else if (argv[i] === '--timeout') opts.timeout = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return opts;
}

// Starts listening for Google's TCF data in the page and returns once the listener
// is in place. The returned function resolves with the data when the CMP reports one
// of `statuses` (or null on timeout).
const LOADED = ['tcloaded', 'useractioncomplete'];
const AFTER_CHOICE = ['useractioncomplete'];
async function listenForTcData(page, timeout, statuses) {
  await page.evaluate(({ ms, statuses }) => { window.__cmpTcData = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    const ask = () => {
      if (typeof window.__tcfapi !== 'function') { setTimeout(ask, 250); return; }
      window.__tcfapi('addEventListener', 2, (data, ok) => {
        if (!ok || !data || !statuses.includes(data.eventStatus)) return;
        clearTimeout(timer);
        resolve({ eventStatus: data.eventStatus, tcString: data.tcString, gdprApplies: data.gdprApplies, purpose1: data.purpose?.consents?.['1'] === true });
      });
    };
    ask();
  }); }, { ms: timeout, statuses });
  return () => page.evaluate(() => window.__cmpTcData);
}

const tcData = async (page, timeout) => (await listenForTcData(page, timeout, LOADED))();

// Clicks a choice in the dialog and returns the TCF data it was saved as. Only
// 'useractioncomplete' counts: a 'tcloaded' event can still carry the choice from
// before the click. The listener is added before the click, because the CMP may send
// that event only once.
async function choose(page, button, timeout) {
  const saved = await listenForTcData(page, timeout, AFTER_CHOICE);
  await button.click();
  return saved();
}

async function dialogVisible(page, timeout) {
  try {
    await page.locator(DIALOG).first().waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
}

export async function verifyCmp(opts) {
  const distDir = path.join(root, 'dist');
  if (!opts.live && !fs.existsSync(path.join(distDir, 'index.html'))) throw new Error('dist/ is missing: run npm run build first');
  const headers = opts.live ? null : nginxHeaders();
  const steps = [];
  const log = opts.log || console.log;
  const step = (name, ok, detail = '') => { steps.push({ name, ok, detail }); log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`); return ok; };
  const executablePath = chromeExecutable();
  const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: !opts.headed, args: opts.headed ? [] : chromeFlags() });
  const violations = [];
  const googleHosts = new Set();

  try {
    // A fresh context is a fresh profile: no cookies, no stored consent.
    const context = await browser.newContext({ locale: 'da-DK', timezoneId: 'Europe/Copenhagen', serviceWorkers: 'block' });
    if (!opts.live) {
      await context.route(`${SITE}/**`, (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith('/csp-report')) return route.fulfill({ status: 204 });
        let file = distFile(distDir, url.pathname);
        let status = 200;
        if (!file) { file = path.join(distDir, '404.html'); status = 404; }
        const body = file.endsWith('.html') ? withAdsense(fs.readFileSync(file, 'utf8')) : fs.readFileSync(file);
        return route.fulfill({ status, body, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', ...headers } });
      });
    }
    // Tests only: replace Google with a fake CMP to prove the steps above can pass and fail.
    if (opts.googleStub) {
      await context.route('https://*.googlesyndication.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: opts.googleStub }));
      await context.route('https://*.adtrafficquality.google/**', (route) => route.fulfill({ status: 204 }));
    }
    await context.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cmpViolations = window.__cmpViolations || [];
        window.__cmpViolations.push({ directive: e.effectiveDirective, blocked: e.blockedURI, disposition: e.disposition });
      });
    });
    context.on('request', (r) => {
      const host = new URL(r.url()).hostname;
      if (/google|doubleclick|gstatic|adtrafficquality/.test(host)) googleHosts.add(host);
    });

    const page = await context.newPage();
    const url = `${SITE}${opts.page}`;
    const collect = async () => { violations.push(...await page.evaluate(() => window.__cmpViolations || []).catch(() => [])); };

    await page.goto(url, { waitUntil: 'load' });
    const shown = await dialogVisible(page, opts.timeout);
    if (!step('Consent dialog appears in a fresh profile', shown, shown ? '' : `no ${DIALOG} within ${opts.timeout} ms (message not published, site not approved, or not visiting from the EEA/UK/CH)`)) {
      const api = await page.evaluate(() => ({ googlefc: typeof window.googlefc, tcfapi: typeof window.__tcfapi, ready: !!window.googlefc?.getConsentStatus }));
      log(`     googlefc: ${api.googlefc}, __tcfapi: ${api.tcfapi}, consent API loaded: ${api.ready}, fundingchoicesmessages.google.com requested: ${googleHosts.has('fundingchoicesmessages.google.com')}`);
      await collect();
      return { steps, violations, googleHosts: [...googleHosts] };
    }

    const accepted = await choose(page, page.locator(CONSENT).first(), opts.timeout);
    step('"Consent" is saved', !!accepted?.tcString && accepted.purpose1, accepted ? `purpose 1 consent: ${accepted.purpose1}` : 'no TCF data');
    await collect();

    await page.reload({ waitUntil: 'load' });
    const afterReload = await tcData(page, opts.timeout);
    const reshown = await dialogVisible(page, 3000);
    step('After reload the dialog stays closed and consent is kept', !reshown && afterReload?.tcString === accepted?.tcString && afterReload?.purpose1 === true,
      reshown ? 'dialog shown again' : `same TC string: ${afterReload?.tcString === accepted?.tcString}`);

    const button = page.locator('#revoke-consent');
    let buttonShown = false;
    try { await button.waitFor({ state: 'visible', timeout: opts.timeout }); buttonShown = true; } catch { /* reported below */ }
    if (!step('"Privatlivsindstillinger" button is shown', buttonShown, buttonShown ? '' : 'button stays hidden (CONSENT_API_READY or showRevocationMessage missing)')) { await collect(); return { steps, violations, googleHosts: [...googleHosts] }; }

    await button.click();
    const reopened = await dialogVisible(page, opts.timeout);
    if (!step('The button reopens the consent dialog', reopened)) { await collect(); return { steps, violations, googleHosts: [...googleHosts] }; }

    const refuse = page.locator(DO_NOT_CONSENT).first();
    if (!step('Dialog offers "Do not consent"', await refuse.isVisible(), 'enable the "Do not consent" button in the AdSense message, or change the choice by hand via "Manage options"')) {
      await collect();
      return { steps, violations, googleHosts: [...googleHosts] };
    }
    const refused = await choose(page, refuse, opts.timeout);
    step('Changed choice ("Do not consent") is saved', !!refused?.tcString && refused.purpose1 === false && refused.tcString !== accepted?.tcString, refused ? `purpose 1 consent: ${refused.purpose1}` : 'no TCF data');
    await collect();

    await page.reload({ waitUntil: 'load' });
    const kept = await tcData(page, opts.timeout);
    step('Changed choice is kept after reload', kept?.tcString === refused?.tcString && kept?.purpose1 === false && !(await dialogVisible(page, 3000)));
    await collect();
    return { steps, violations, googleHosts: [...googleHosts] };
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  console.log(`CMP check (${opts.live ? 'live site' : 'local dist/ served as qrtool.dk, real Google'}) on ${opts.page}`);
  const { steps, violations, googleHosts } = await verifyCmp(opts);
  const enforced = violations.filter((v) => v.disposition === 'enforce');
  const reported = violations.filter((v) => v.disposition !== 'enforce');
  console.log(`Google hosts contacted: ${googleHosts.sort().join(', ') || 'none'}`);
  for (const v of enforced) console.log(`BLOCKED by CSP: ${v.directive} ${v.blocked}`);
  for (const v of reported) console.log(`report-only: ${v.directive} ${v.blocked}`);
  const ok = steps.length > 0 && steps.every((s) => s.ok) && enforced.length === 0;
  console.log(ok ? 'All CMP checks passed.' : 'CMP check FAILED.');
  process.exitCode = ok ? 0 : 1;
}
