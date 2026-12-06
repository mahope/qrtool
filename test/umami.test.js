'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');

function pages(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        if (entry.name.startsWith('.') || ['node_modules', 'dist'].includes(entry.name)) return [];
        const file = path.join(dir, entry.name);
        return entry.isDirectory() ? pages(file) : file.endsWith('.html') ? [file] : [];
    });
}

test('every Plausible page also loads Umami once with the site id', () => {
    const tracked = pages(ROOT).filter(file => fs.readFileSync(file, 'utf8').includes('src="https://analytics.holstjensen.eu/'));
    assert.equal(tracked.length, 26);
    for (const file of tracked) {
        const html = fs.readFileSync(file, 'utf8');
        assert.equal((html.match(/<script defer src="https:\/\/stats.mahoje.dk\/s.js" data-website-id="32b62544-1363-4358-9e37-0acd30296a2a"><\/script>/g) || []).length, 1, file);
        assert.match(html, /<link rel="dns-prefetch" href="https:\/\/stats.mahoje.dk">/);
        const built = fs.readFileSync(path.join(ROOT, 'dist', path.relative(ROOT, file)), 'utf8');
        assert.ok(built.includes('https://stats.mahoje.dk/s.js'), file);
        assert.ok(built.includes('https://analytics.holstjensen.eu/js/'), file);
    }
});

test('both CSP configurations permit both analytics hosts for scripts and connections', () => {
    for (const file of ['nginx.conf', '.htaccess']) {
        const config = fs.readFileSync(path.join(ROOT, file), 'utf8');
        for (const directive of ['script-src', 'connect-src']) {
            const sources = config.match(new RegExp(directive + ' ([^;]+)'))[1];
            assert.ok(sources.includes('https://analytics.holstjensen.eu'));
            assert.ok(sources.includes('https://stats.mahoje.dk'));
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
