'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.join(__dirname, '..');
const SITE_ID = '32b62544-1363-4358-9e37-0acd30296a2a';
const UMAMI_SRC = 'src="https://stats.mahoje.dk/s.js"';

function pages(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        if (entry.name.startsWith('.') || ['node_modules', 'dist'].includes(entry.name)) return [];
        const file = path.join(dir, entry.name);
        return entry.isDirectory() ? pages(file) : file.endsWith('.html') ? [file] : [];
    });
}

const tracked = () => pages(ROOT).filter(file => fs.readFileSync(file, 'utf8').includes(UMAMI_SRC));

test('every tracked page loads Umami once, with the site id, the production hostnames and the scrub function', () => {
    const files = tracked();
    assert.equal(files.length, 28);
    for (const file of files) {
        const html = fs.readFileSync(file, 'utf8');
        const tags = html.match(/<script defer src="https:\/\/stats\.mahoje\.dk\/s\.js"[^>]*><\/script>/g) || [];
        assert.deepEqual(tags, [`<script defer src="https://stats.mahoje.dk/s.js" data-website-id="${SITE_ID}" data-domains="qrtool.dk,www.qrtool.dk" data-before-send="umamiBeforeSend"></script>`], file);
        assert.match(html, /<link rel="dns-prefetch" href="https:\/\/stats.mahoje.dk">/, file);
        // The scrub function must be defined before the tracker tag
        assert.ok(html.indexOf('window.umamiBeforeSend') < html.indexOf(UMAMI_SRC), file);
        const built = fs.readFileSync(path.join(ROOT, 'dist', path.relative(ROOT, file)), 'utf8');
        assert.ok(built.includes('https://stats.mahoje.dk/s.js'), file);
    }
});

test('no page, script or config refers to the retired Plausible server any more', () => {
    for (const file of [...pages(ROOT), ...['nginx.conf', '.htaccess', 'sw.js', 'app.js'].map(f => path.join(ROOT, f))]) {
        const text = fs.readFileSync(file, 'utf8');
        assert.doesNotMatch(text, /plausible|holstjensen\.eu/i, path.relative(ROOT, file));
    }
});

test('both CSP configurations permit the Umami host for scripts and connections, and nothing else', () => {
    for (const file of ['nginx.conf', '.htaccess']) {
        const config = fs.readFileSync(path.join(ROOT, file), 'utf8');
        for (const directive of ['script-src', 'connect-src']) {
            const sources = config.match(new RegExp(directive + ' ([^;]+)'))[1];
            assert.ok(sources.includes('https://stats.mahoje.dk'), `${file} ${directive}`);
            assert.doesNotMatch(sources, /holstjensen/, `${file} ${directive}`);
        }
    }
});

function parseCsp(file) {
    const config = fs.readFileSync(path.join(ROOT, file), 'utf8');
    // Anchored at line start so a commented-out header does not count.
    const line = config.split('\n').find(l => /^\s*(add_header|Header always set)\s+Content-Security-Policy\s+"/.test(l));
    assert.ok(line, file + ' has no Content-Security-Policy');
    const policy = line.match(/Content-Security-Policy\s+"([^"]+)"/)[1];
    const directives = new Map();
    for (const part of policy.split(';').map(s => s.trim()).filter(Boolean)) {
        const [name, ...sources] = part.split(/\s+/);
        directives.set(name, sources.slice().sort().join(' '));
    }
    return directives;
}

test('Apache and nginx enforced CSPs agree on the directives they share', () => {
    const nginx = parseCsp('nginx.conf');
    const apache = parseCsp('.htaccess');
    const shared = ['upgrade-insecure-requests', 'default-src', 'script-src', 'style-src', 'img-src', 'font-src', 'connect-src'];
    for (const name of shared) {
        assert.ok(nginx.has(name), 'nginx.conf lacks ' + name);
        assert.ok(apache.has(name), '.htaccess lacks ' + name);
        assert.equal(apache.get(name), nginx.get(name), name + ' differs between .htaccess and nginx.conf');
    }
});

// ---- the inline statistics script --------------------------------------------

function statsScript(file) {
    const html = fs.readFileSync(file, 'utf8');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(code => code.includes('umamiBeforeSend'));
    assert.equal(scripts.length, 1, path.relative(ROOT, file));
    return scripts[0];
}

test('every tracked page carries the same statistics script', () => {
    const [first, ...rest] = tracked().map(statsScript);
    for (const code of rest) assert.equal(code, first);
});

// Runs the real inline script against a stub of the few browser APIs it uses.
function loadStats({ umami = true } = {}) {
    const calls = [];
    const timers = [];
    const listeners = [];
    const window = umami ? { umami: { track: (...args) => calls.push(JSON.parse(JSON.stringify(args))) } } : {};
    const sandbox = {
        window,
        location: new URL('https://qrtool.dk/'),
        URL,
        URLSearchParams,
        document: { addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }) },
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); }
    };
    vm.runInNewContext(statsScript(path.join(ROOT, 'index.html')), sandbox);
    const click = href => {
        const u = new URL(href);
        const anchor = { protocol: u.protocol, hostname: u.hostname, origin: u.origin, pathname: u.pathname };
        for (const l of listeners.filter(x => x.type === 'click')) l.fn({ target: { closest: () => anchor } });
    };
    return { window, calls, timers, listeners, click };
}

test('statistics script: the query string is cut to utm_* and ref before anything is sent', () => {
    const { window } = loadStats();
    const out = window.umamiBeforeSend('pageview', { url: 'https://qrtool.dk/wifi-qr-kode?token=abc&utm_source=nyhedsbrev&ref=x#del', referrer: '' });
    assert.equal(out.url, '/wifi-qr-kode?utm_source=nyhedsbrev&ref=x');
    const plain = window.umamiBeforeSend('event', { url: 'https://qrtool.dk/?code=secret&email=a@b.dk', name: 'x' });
    assert.equal(plain.url, '/');
});

test('statistics script: referrers lose their query, same-site ones arrive as a path', () => {
    const { window } = loadStats();
    assert.equal(window.umamiBeforeSend('pageview', { url: '/a', referrer: '/b?token=1' }).referrer, '/b');
    assert.equal(window.umamiBeforeSend('pageview', { url: '/c', referrer: 'https://www.google.com/search?q=hemmeligt#x' }).referrer, 'https://www.google.com/search');
});

test('statistics script: a repeated pageview for the same URL is dropped, named events are not', () => {
    const { window } = loadStats();
    assert.ok(window.umamiBeforeSend('pageview', { url: '/a' }));
    assert.equal(window.umamiBeforeSend('pageview', { url: '/a' }), false);
    assert.ok(window.umamiBeforeSend('pageview', { url: '/b' }));
    assert.ok(window.umamiBeforeSend('event', { url: '/b', name: 'Outbound Link: Click' }));
});

test('statistics script: outbound link clicks and file downloads keep the Plausible event names', () => {
    const { calls, click } = loadStats();
    click('https://mahoje.dk/vaerktoejer?secret=1');
    click('https://example.com/guide.pdf?token=1');
    click('https://qrtool.dk/skabelon.zip');
    assert.deepEqual(calls, [
        ['Outbound Link: Click', { url: 'https://mahoje.dk/vaerktoejer' }],
        ['File Download', { url: 'https://example.com/guide.pdf' }],
        ['File Download', { url: 'https://qrtool.dk/skabelon.zip' }]
    ]);
});

test('statistics script: links to the site itself, blob: downloads and mailto: are never reported', () => {
    const { calls, click } = loadStats();
    click('https://qrtool.dk/wifi-qr-kode');
    click('blob:https://qrtool.dk/3b9d4e0a-0000-4000-8000-000000000000');
    click('mailto:kontakt@mahope.dk');
    assert.deepEqual(calls, []);
});

test('statistics script: a tracker that has not loaded (ad blocker) never throws, and the event is retried', () => {
    const { window, calls, timers, click } = loadStats({ umami: false });
    assert.doesNotThrow(() => click('https://mahoje.dk/'));
    assert.equal(timers.length, 1);
    window.umami = { track: (...args) => calls.push(JSON.parse(JSON.stringify(args))) };
    timers.shift().fn();
    assert.deepEqual(calls, [['Outbound Link: Click', { url: 'https://mahoje.dk/' }]]);
});
