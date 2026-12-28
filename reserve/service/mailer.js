'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');

const TIMEOUT_MS = 15000;

const base64Lines = text => Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');

// Encoded words may hold 75 characters and must not split a UTF-8 character.
function encodeHeader(text) {
    if (/^[\x20-\x7e]*$/.test(text)) return text;
    const words = [];
    let chunk = '';
    for (const char of text) {
        if (Buffer.byteLength(chunk + char) > 42) {
            words.push(chunk);
            chunk = '';
        }
        chunk += char;
    }
    words.push(chunk);
    return words.map(word => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join('\r\n ');
}

const addressOf = from => (/<([^>]+)>/.exec(from) || [null, from])[1];

function buildMessage({ from, to, subject, text, html }) {
    if (/[\r\n]/.test(from + to + subject)) throw new Error('Line break in a mail header');
    const boundary = `qrtool-${crypto.randomUUID()}`;
    const part = (type, body) => `--${boundary}\r\nContent-Type: ${type}; charset=utf-8\r\n`
        + `Content-Transfer-Encoding: base64\r\n\r\n${base64Lines(body)}\r\n`;
    return [
        `From: ${from}`,
        `To: ${to}`,
        `Subject: ${encodeHeader(subject)}`,
        `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
        `Message-ID: <${crypto.randomUUID()}@${addressOf(from).split('@')[1]}>`,
        'Auto-Submitted: auto-generated',
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`
    ].join('\r\n') + `\r\n\r\n${part('text/plain', text)}${part('text/html', html)}--${boundary}--\r\n`;
}

// Submission over implicit TLS (smtps://user:pass@host:465). Plain smtp:// is
// accepted for a local test server only.
async function sendSmtp(smtpUrl, { from, to, message }) {
    const url = new URL(smtpUrl);
    const secure = url.protocol === 'smtps:';
    if (!secure && !(url.protocol === 'smtp:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) {
        throw new Error('SMTP_URL must use smtps://');
    }
    const port = Number(url.port) || 465;
    const socket = secure
        ? tls.connect({ host: url.hostname, port, servername: url.hostname })
        : net.connect({ host: url.hostname, port });
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('SMTP timeout')));

    const replies = [];
    const waiting = [];
    let failure = null;
    let buffer = '';
    const fail = error => {
        failure = failure || error;
        for (const w of waiting.splice(0)) w.reject(failure);
    };
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('SMTP connection closed')));
    socket.on('data', data => {
        buffer += data;
        let end;
        while ((end = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (!/^\d{3}( |$)/.test(line)) continue; // "250-..." continues
            if (waiting.length) waiting.shift().resolve(line);
            else replies.push(line);
        }
    });
    const reply = () => new Promise((resolve, reject) => {
        if (replies.length) resolve(replies.shift());
        else if (failure) reject(failure);
        else waiting.push({ resolve, reject });
    });
    // `step` names the command in errors, so credentials never reach a log.
    async function command(step, line, expected) {
        if (line !== null) socket.write(`${line}\r\n`);
        const answer = await reply();
        if (answer.startsWith(expected)) return;
        // refused: this address will never take the mail, so trying again is no use.
        throw Object.assign(new Error(`SMTP ${step}: ${answer.slice(0, 3)}`), { refused: step === 'RCPT' && answer.startsWith('5') });
    }
    try {
        await command('greeting', null, '220');
        await command('EHLO', 'EHLO qrtool', '250');
        if (url.username) {
            const auth = Buffer.from(`\0${decodeURIComponent(url.username)}\0${decodeURIComponent(url.password)}`).toString('base64');
            await command('AUTH', `AUTH PLAIN ${auth}`, '235');
        }
        await command('MAIL', `MAIL FROM:<${addressOf(from)}>`, '250');
        await command('RCPT', `RCPT TO:<${to}>`, '250');
        await command('DATA', 'DATA', '354');
        await command('message', `${message}.`, '250');
        socket.write('QUIT\r\n');
    } finally {
        socket.end();
        socket.setTimeout(1000, () => socket.destroy());
    }
}

function createMailer({ smtpUrl, dir, from }) {
    return async function send(to, { subject, text, html }) {
        const message = buildMessage({ from, to, subject, text, html });
        if (smtpUrl) return sendSmtp(smtpUrl, { from, to, message });
        // Development without a mail server: the newest mail is the last file.
        const name = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
        fs.writeFileSync(path.join(dir, `${name}.html`), html);
        fs.writeFileSync(path.join(dir, `${name}.txt`), `${subject}\n\n${text}`);
    };
}

module.exports = { buildMessage, createMailer, encodeHeader };
