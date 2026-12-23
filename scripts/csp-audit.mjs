// CSP audit: serves dist/ with both CSP headers from nginx.conf (the enforced policy as
// well as the report-only one, so a page that only works because the enforced policy
// allows it, e.g. an inline script under 'unsafe-inline', breaks here too), drives the
// site in Chromium (every page in the sitemap, QR generation, downloads, batch ZIP,
// logo upload, scan from an image and from the camera, geolocation, service worker
// incl. offline) and returns every CSP violation, every request by resource type and
// origin, and the reports the browser POSTed to /csp-report.
// CLI: node scripts/csp-audit.mjs   (build first; exit 1 on violations)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startServer } from './quality/server.mjs';
import { chromeFlags, chromeExecutable, sitemapPaths } from './quality/browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUBBED_THIRD_PARTY = ['https://stats.mahoje.dk'];

export function readPolicy(nginxFile = path.join(root, 'nginx.conf')) {
  const conf = fs.readFileSync(nginxFile, 'utf8');
  const header = (name) => (conf.match(new RegExp(`add_header\\s+${name}\\s+(["'])([^]*?)\\1`)) || [])[2];
  return {
    policy: header('Content-Security-Policy-Report-Only'),
    enforced: header('Content-Security-Policy'),
    endpoints: header('Reporting-Endpoints'),
  };
}

// upgrade-insecure-requests only matters behind https; the audit server is plain http on
// 127.0.0.1, so that directive is dropped. Everything else is served as configured.
const forLocalHttp = (policy) => policy.split(';').map((d) => d.trim())
  .filter((d) => d && d !== 'upgrade-insecure-requests').join('; ');

// The audit steps after the page loads: generator, scanner and service worker.
async function exerciseFeatures({ context, page, newPage, collect, origin, tmp, log }) {
  // 2. Generator: QR code, every file format, logo, tabs, geolocation, batch ZIP.
  for (const base of ['/', '/en/']) {
    await page.goto(origin + base, { waitUntil: 'load' });
    await page.fill('#qrText', 'https://example.com/csp');
    await page.waitForSelector('#downloadBtn:not([disabled])');
    for (const format of ['png', 'jpg', 'svg', 'webp', 'pdf']) {
      if (format === 'webp') await page.click('#moreSettingsBtn');
      await page.click(`[data-format="${format}"]`);
      const download = page.waitForEvent('download');
      await page.click('#downloadBtn');
      const file = await download;
      if (format === 'png' && base === '/') await file.saveAs(path.join(tmp, 'qr.png'));
    }
    await page.click('#moreTypesBtn');
    for (const tab of await page.$$eval('.tab-button[data-tab]', (b) => b.map((x) => x.dataset.tab))) {
      await page.click(`.tab-button[data-tab="${tab}"]`);
      await page.waitForTimeout(50);
    }
    await page.click('.tab-button[data-tab="geo"]');
    await page.click('#geoLocateBtn');
    await page.waitForFunction(() => document.getElementById('geoLat').value !== '');
    await page.click('.tab-button[data-tab="text"]');
    await page.setInputFiles('#logoFileInput', path.join(root, 'og-image.png'));
    await page.waitForSelector('#logoPreviewWrap:not([hidden])', { state: 'attached' }).catch(() => {});
    await page.waitForTimeout(300);
    await page.click('#batchToggle');
    await page.fill('#batchInput', 'https://a.example\nhttps://b.example');
    const zip = page.waitForEvent('download');
    await page.click('#batchGenerateBtn');
    await zip;
    await page.click('#batchSheetBtn').catch(() => {});
    await page.waitForTimeout(300);
    await collect(page);
  }
  log('generator done');

  // 3. Scanner: read the PNG we just downloaded, then the (fake) camera.
  for (const scanPath of ['/scan-qr-kode', '/en/scan-qr-code']) {
    await page.goto(origin + scanPath, { waitUntil: 'load' });
    await page.setInputFiles('#scanFileInput', path.join(tmp, 'qr.png'));
    await page.waitForSelector('#scanResult', { state: 'visible', timeout: 10000 });
    await page.click('#startScanBtn');
    await page.waitForSelector('#scannerViewport', { state: 'visible' });
    await page.waitForTimeout(800);
    await collect(page);
  }
  log('scanner done');

  // 4. Service worker: install, take control, then load pages offline from its cache.
  const sw = await newPage();
  await sw.goto(origin + '/', { waitUntil: 'load' });
  // The registration is an inline script, so a policy that blocks it would leave
  // serviceWorker.ready pending forever: wait a bounded time and fail with a reason.
  const ready = await sw.evaluate(() => Promise.race([
    navigator.serviceWorker.ready.then(() => true),
    new Promise((resolve) => { setTimeout(() => resolve(false), 15000); }),
  ]));
  if (!ready) {
    await collect(sw);
    throw new Error('the service worker never became ready (is its inline registration blocked by CSP?)');
  }
  await sw.reload({ waitUntil: 'load' });
  await sw.waitForTimeout(500);
  await context.setOffline(true);
  await sw.goto(origin + '/wifi-qr-kode', { waitUntil: 'load' }).catch(() => {});
  await sw.goto(origin + '/does-not-exist-offline', { waitUntil: 'load' }).catch(() => {});
  await collect(sw);
  await context.setOffline(false);
  log('service worker done');
}

// policyOverride replaces the report-only policy, enforcedOverride the enforced one.
// pagesOnly stops after loading every sitemap page (for the cheaper negative controls).
export async function runAudit({ distDir = path.join(root, 'dist'), log = () => {}, policyOverride, enforcedOverride, pagesOnly = false } = {}) {
  const { policy: configured, enforced: configuredEnforced, endpoints } = readPolicy();
  const policy = policyOverride || configured;
  const enforced = enforcedOverride || configuredEnforced;
  if (!policy) throw new Error('nginx.conf has no Content-Security-Policy-Report-Only header');
  if (!enforced) throw new Error('nginx.conf has no Content-Security-Policy header');

  const posted = [];
  const server = await startServer(distDir, 0, {
    headers: {
      'Content-Security-Policy': forLocalHttp(enforced),
      'Content-Security-Policy-Report-Only': policy,
      'Reporting-Endpoints': endpoints,
    },
    handler(req, res) {
      if (!req.url.startsWith('/csp-report')) return false;
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { posted.push(body); res.writeHead(204).end(); });
      return true;
    },
  });

  const violations = [];
  const requests = [];
  const errors = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-csp-'));
  const executablePath = chromeExecutable();
  let browser;
  try {
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      args: [...chromeFlags(), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    });
  } catch (err) {
    // Tagged so callers can tell "no browser here" apart from a page that broke under CSP.
    err.code = 'NO_BROWSER';
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }

  try {
    const context = await browser.newContext({
      acceptDownloads: true,
      permissions: ['geolocation', 'camera'],
      geolocation: { latitude: 55.6761, longitude: 12.5683 },
    });
    // The third-party analytics hosts are stubbed with an empty script so the run needs no
    // network. That means what they would request in turn (beacons such as the
    // stats.mahoje.dk pageview calls, further scripts) is not exercised here, so connect-src
    // for those hosts is untested; anything else that leaves the local server is recorded
    // and refused.
    for (const origin of STUBBED_THIRD_PARTY) {
      await context.route(`${origin}/**`, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
    }
    await context.addInitScript(() => {
      window.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cspViolations.push({
          directive: e.effectiveDirective, blocked: e.blockedURI, source: e.sourceFile || '',
          line: e.lineNumber, sample: e.sample, disposition: e.disposition, page: location.pathname,
        });
      });
    });

    // On the context (not the page) so the service worker's own fetches are recorded too.
    context.on('request', (r) => requests.push({ type: r.resourceType(), origin: new URL(r.url()).origin, url: r.url() }));

    const origin = server.origin;
    const newPage = async () => {
      const page = await context.newPage();
      page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
      return page;
    };
    const collect = async (page) => {
      violations.push(...await page.evaluate(() => window.__cspViolations.splice(0)).catch(() => []));
    };

    // 1. Every page in the sitemap.
    const page = await newPage();
    for (const p of sitemapPaths(path.join(distDir, 'sitemap.xml'))) {
      await page.goto(origin + p, { waitUntil: 'load' });
      await page.waitForTimeout(150);
      await collect(page);
    }
    log('pages done');

    if (!pagesOnly) await exerciseFeatures({ context, page, newPage, collect, origin, tmp, log });
  } catch (err) {
    if (violations.length) {
      err.message += `\nCSP violations collected before the failure:\n${JSON.stringify(violations.slice(0, 10), null, 2)}`;
    }
    throw err;
  } finally {
    await browser.close();
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const origins = {};
  for (const r of requests) {
    (origins[r.type] ||= new Set()).add(r.origin === server.origin ? "'self'" : r.origin);
  }
  return {
    policy, enforced, violations, errors, posted,
    resources: Object.fromEntries(Object.entries(origins).map(([type, set]) => [type, [...set].sort()])),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await runAudit({ log: (m) => console.error(m) });
  console.log(JSON.stringify({ resources: result.resources, violations: result.violations, reportsPosted: result.posted.length, pageErrors: result.errors }, null, 2));
  process.exit(result.violations.length || result.errors.length ? 1 : 0);
}
