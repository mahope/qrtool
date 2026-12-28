'use strict';

// Whose address a limit counts. A header like cf-connecting-ip can be written by anybody who
// reaches the server around Cloudflare, so it only counts when Cloudflare is who connected.

const net = require('node:net');
const { networkOf } = require('./http');

// How to update the list, and what happens when it is out of date: DEPLOYMENT.md, "Cloudflares adresser".
const CLOUDFLARE = {
    source: 'https://www.cloudflare.com/ips/',
    read: '2026-12-24',
    ranges: [
        '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20',
        '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
        '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'
    ]
};
const DAY = 24 * 60 * 60 * 1000;

const familyOf = address => (net.isIPv4(address) ? 'ipv4' : 'ipv6');

const cloudflare = new net.BlockList();
for (const range of CLOUDFLARE.ranges) {
    const [address, bits] = range.split('/');
    cloudflare.addSubnet(address, Number(bits), familyOf(address));
}

// One address and nothing else, with an IPv4 address inside IPv6 as plain IPv4. Otherwise null.
function readAddress(text) {
    const address = String(text || '').trim();
    if (!net.isIP(address) || address.includes('%')) return null;
    const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (dotted) return dotted[1];
    const hex = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/i.exec(address);
    if (!hex) return address;
    const [high, low] = hex.slice(1).map(group => parseInt(group, 16));
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

const isCloudflare = address => cloudflare.check(address, familyOf(address));

function createClientIp({ header, log, now }) {
    let quietUntil = 0;

    return req => {
        // The proxy in front of us appends the address it saw, so earlier entries can be forged.
        const forwarded = req.headers['x-forwarded-for'];
        const seen = readAddress(String(forwarded || '').split(',').at(-1));
        const peer = seen || readAddress(req.socket.remoteAddress) || 'unknown';
        if (header === 'x-forwarded-for' || !req.headers[header]) return networkOf(peer);

        if (peer !== 'unknown' && (seen || !forwarded) && isCloudflare(peer)) {
            // Two of them are joined with a comma, and that is not an address.
            return networkOf(readAddress(req.headers[header]) || peer);
        }
        if (quietUntil <= now()) {
            quietUntil = now() + DAY;
            log(`${header} came from outside Cloudflare's addresses and was not used. Normal if somebody goes around Cloudflare; if it is said every day, see "Cloudflares adresser" in DEPLOYMENT.md`);
        }
        return networkOf(peer);
    };
}

module.exports = { CLOUDFLARE, createClientIp, isCloudflare, readAddress };
