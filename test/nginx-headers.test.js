'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const conf = fs.readFileSync(path.join(__dirname, '..', 'nginx.conf'), 'utf8');
const policy = (conf.match(/add_header\s+Permissions-Policy\s+"([^"]*)"/) || [])[1] || '';

test('Permissions-Policy lets the page itself use geolocation (the location tab needs it)', () => {
  assert.match(policy, /(^|,\s*)geolocation=\(self\)(,|$)/);
});

test('Permissions-Policy keeps the camera for the page and the microphone off', () => {
  assert.match(policy, /(^|,\s*)camera=\(self\)(,|$)/);
  assert.match(policy, /(^|,\s*)microphone=\(\)(,|$)/);
});

const directives = conf.replace(/^\s*#.*$/gm, '');

test('nginx listens on the site port only', () => {
  assert.deepEqual(directives.match(/\blisten\s+[^;]+;/g), ['listen 80;']);
});

test('nginx writes no visitor addresses: no access log, and no error lines about a request', () => {
  assert.deepEqual(directives.match(/\baccess_log\s+[^;]+;/g), ['access_log off;']);
  assert.deepEqual(directives.match(/\berror_log\s+[^;]+;/g), ['error_log /var/log/nginx/error.log crit;']);
});

test('version.json is never cached and keeps the security headers', () => {
  const block = (directives.match(/location = \/version\.json \{([^}]*)\}/) || [])[1] || '';
  assert.match(block, /^\s*expires -1;\s*$/, 'an add_header here would drop every header set on the server');
});

test('the image has exactly one health check, and it only asks the container itself', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  const checks = dockerfile.match(/^HEALTHCHECK .*$/gm) || [];
  assert.equal(checks.length, 1);
  assert.deepEqual(checks[0].match(/https?:\/\/[^/\s]+/g), ['http://127.0.0.1']);
});
