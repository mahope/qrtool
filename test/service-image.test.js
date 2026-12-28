const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const rules = fs.readFileSync(path.join(root, 'service/Dockerfile.dockerignore'), 'utf8')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));

// The rules of Docker that this file uses: the last one that matches decides, "!" takes a file back, and a rule for a folder covers all in it.
function isInImage(file) {
    let kept = true;
    for (const rule of rules) {
        const back = rule.startsWith('!');
        const pattern = rule.slice(back ? 1 : 0).replace(/\/$/, '').replace(/[.+^${}()|[\]\\]/g, '\\$&')
            .replace(/\*\*\/|\*/g, found => (found === '*' ? '[^/]*' : '(?:.*/)?'));
        if (new RegExp(`^${pattern}(?:/.*)?$`).test(file)) kept = back;
    }
    return kept;
}

test('the secrets Dokploy writes beside the Dockerfile stay out of the image', () => {
    for (const file of ['service/.env', 'service/.env.production', 'service/deep/.env', '.env']) assert.equal(isInImage(file), false, file);
});

test('all the service needs is still in the image', () => {
    const service = fs.readdirSync(path.join(root, 'service'), { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && !/^(Dockerfile|\.env)/.test(entry.name))
        .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
    assert.ok(service.includes('service/server.js'));
    for (const file of [...service, 'lib/qrcode.js', 'fonts/schibsted-grotesk-latin.woff2', 'icon.svg']) assert.equal(isInImage(file), true, file);
});
