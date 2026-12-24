'use strict';

// The site shows no ads, and the policies say so in both languages. These tests
// keep the two together: turning ads on must also change the policies, the CSP
// and this file. The prepared AdSense parts are in scripts/adsense-prepared.mjs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const AD_HOSTS = /googlesyndication|googleadservices|googletagservices|doubleclick|adtrafficquality|fundingchoicesmessages|adsbygoogle/;

const MONTHS = {
    da: ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'],
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
};
const DATE = { da: /<p>Opdateret (\d+)\. ([a-z]+) (\d{4})\.<\/p>/, en: /<p>Updated (\d+) ([A-Z][a-z]+) (\d{4})\.<\/p>/ };
const NO_ADS = {
    da: 'Der vises ingen annoncer, og der indlæses ingen annoncescripts.',
    en: 'No ads are shown and no ad scripts are loaded.'
};

test('no ads: nothing in the built site, nginx.conf or .htaccess names a Google ad host', () => {
    const built = fs.readdirSync(path.join(ROOT, 'dist'), { recursive: true })
        .filter(file => /\.(html|js|css|json)$/.test(file)).map(file => path.join('dist', file));
    assert.ok(built.filter(file => file.endsWith('.html')).length > 30, 'expected the built pages');
    assert.deepEqual([...built, 'nginx.conf', '.htaccess'].filter(rel => AD_HOSTS.test(read(rel))), []);
});

test('no ads: the policies say so, with the same date in Danish and English', () => {
    for (const [da, en] of [['privatlivspolitik.html', 'en/privacy-policy.html'], ['cookiepolitik.html', 'en/cookie-policy.html']]) {
        const [daDate, enDate] = Object.entries({ da, en }).map(([lang, rel]) => {
            const html = read(rel);
            assert.ok(html.includes(NO_ADS[lang]), rel);
            const date = DATE[lang].exec(html);
            assert.ok(date && MONTHS[lang].includes(date[2]), `${rel} has no valid date`);
            return `${date[3]}-${MONTHS[lang].indexOf(date[2]) + 1}-${date[1]}`;
        });
        assert.equal(daDate, enDate, `${da} and ${en}`);
    }
});
