'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'site.js'), 'utf8');

// Runs lib/site.js against a page with only the theme and menu buttons.
function run({ systemDark = false, storage }) {
    const element = () => {
        const attributes = {};
        const listeners = {};
        return {
            attributes,
            setAttribute: (name, value) => { attributes[name] = value; },
            getAttribute: name => (name in attributes ? attributes[name] : null),
            removeAttribute: name => { delete attributes[name]; },
            classList: { toggle() {}, contains: () => false },
            addEventListener: (name, fn) => { listeners[name] = fn; },
            click: () => listeners.click()
        };
    };
    const html = element();
    const byId = { themeToggle: element(), siteMenu: element(), menuToggle: element() };
    const context = {
        document: {
            documentElement: html,
            getElementById: id => byId[id] || null,
            querySelectorAll: () => [],
            addEventListener() {}
        },
        matchMedia: () => ({ matches: systemDark })
    };
    Object.defineProperty(context, 'localStorage', { get: storage });
    vm.runInNewContext(source, context);
    return { theme: () => html.getAttribute('data-theme'), ...byId };
}

test('lib/site.js: system theme, saved overrides and toggle', () => {
    for (const systemDark of [false, true]) {
        for (const saved of [null, 'invalid', 'light', 'dark']) {
            const stored = { theme: saved };
            const page = run({
                systemDark,
                storage: () => ({ getItem: key => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } })
            });
            const valid = saved === 'light' || saved === 'dark';
            assert.equal(page.theme(), valid ? saved : null, 'system preference must stay in CSS');
            const effective = valid ? saved : systemDark ? 'dark' : 'light';
            page.themeToggle.click();
            assert.equal(page.theme(), effective === 'dark' ? 'light' : 'dark');
            assert.equal(stored.theme, page.theme());
            page.themeToggle.click();
            assert.equal(page.theme(), effective, 'a second click restores the original theme');
        }
    }
});

test('lib/site.js: the menu and the theme button work when storage is blocked', () => {
    const page = run({ storage: () => { throw new Error('SecurityError'); } });
    page.themeToggle.click();
    assert.equal(page.theme(), 'dark');
    page.menuToggle.click();
    assert.equal(page.menuToggle.getAttribute('aria-expanded'), 'true');
});
