'use strict';

// Sections 8, 9, 13, 19 and 25 of the Danish Consumer Contracts Act: what a consumer is told
// before the purchase, is told again by mail, and asks for before the subscription begins.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startService } = require('./helpers/service');
const { run: admin } = require('../service/admin');
const { contract } = require('../service/contract');
const { MIGRATIONS, openDatabase } = require('../service/db');
const { receipt } = require('../service/mails');

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '\'').replace(/\s+/g, ' ');
const checkouts = s => s.stripeCalls.filter(call => call.path === 'checkout/sessions').length;
const requestOf = (s, email = 'owner@example.com') => s.db.prepare('SELECT start_requested_at AS at, start_request AS words, start_plan AS plan FROM accounts WHERE email = ?').get(email);
const firstInvoice = {
    customer: 'cus_1', amount_paid: 19900, amount_due: 19900, currency: 'dkk', number: 'QR-0001', billing_reason: 'subscription_create', attempt_count: 1,
    total_taxes: [{ amount: 3980 }], hosted_invoice_url: 'https://invoice.stripe.com/i/test', lines: { data: [{ period: { end: Date.UTC(2027, 11, 24, 12) / 1000 }, pricing: { type: 'price_details', price_details: { price: 'price_year' }, unit_amount_decimal: '19900' } }] }
};
const monthInvoice = {
    ...firstInvoice, amount_paid: 2900, amount_due: 2900, total_taxes: [{ amount: 580 }],
    lines: { data: [{ period: { end: Date.UTC(2027, 1, 15, 12) / 1000 }, pricing: { type: 'price_details', price_details: { price: 'price_month' }, unit_amount_decimal: '2900' } }] }
};

// What both the page and the mail must hold, in the words of annex 1 and 3 where the act has words.
const TOLD = {
    da: [
        'op til 3 dynamiske QR-koder', 'inkl. moms', 'fornyes automatisk', 'Der er ingen binding', 'Du opsiger på din konto', 'Med kort gennem Stripe', 'Mahope, CVR 39413892, Rørmaen 14, 5270 Odense N, telefon 32 33 13 13.', 'meddele os (Mahope, Rørmaen 14, 5270 Odense N, telefon 32 33 13 13, kontakt@mahope.dk)', 'Købelovens regler om mangler',
        'Toldboden 2, 8800 Viborg', 'De har ret til at træde tilbage fra denne aftale uden begrundelse inden for 14 dage.', '14 dage efter den dag, hvor aftalen blev indgået.', '/fortryd?lang=da',
        'skal De betale os et beløb, som står i forhold til omfanget af de ydelser, der er leveret', 'Standardfortrydelsesformular', 'Forbrugerens navn:', 'Du beholder prisen, så længe abonnementet kører uden afbrydelse', 'Skifter du mellem måned og år, får du den pris, der gælder på det tidspunkt, og den beholder du derefter'
    ],
    en: [
        'up to 3 dynamic QR codes', 'including VAT', 'renews automatically', 'There is no minimum period', 'You cancel in your account', 'By card through Stripe', '(CVR) 39413892, Rørmaen 14, 5270 Odense N, Denmark, telephone +45 32 33 13 13.', 'inform us (Mahope, Rørmaen 14, 5270 Odense N, Denmark, telephone +45 32 33 13 13, kontakt@mahope.dk)', 'Danish Sale of Goods Act',
        'Toldboden 2, 8800 Viborg', 'You have the right to withdraw from this contract within 14 days without giving any reason.', '14 days from the day of the conclusion of the contract.', '/fortryd?lang=en',
        'you shall pay us an amount which is in proportion to what has been provided', 'Model withdrawal form', 'Name of consumer:', 'You keep the price for as long as the subscription runs without a break', 'If you switch between month and year, you get the price at that time, and you keep it from then on'
    ]
};

test('contract: the account page tells everything before the payment, and the box is not ticked', async t => {
    const s = await startService(t);
    for (const lang of ['da', 'en']) {
        const { text: page } = await s.request('/konto', { cookie: await s.login(`${lang}@example.com`, lang) });
        for (const part of TOLD[lang]) assert.ok(text(page).includes(part), `${lang}: ${part}`);
        for (const price of lang === 'da' ? ['29 kr. pr. måned', '199 kr. pr. år'] : ['DKK 29 per month', 'DKK 199 per year']) assert.ok(text(page).includes(price), price);
        const box = /<input type="checkbox" name="start"[^>]*>/.exec(page)[0];
        assert.match(box, / required/);
        assert.doesNotMatch(box, /checked/);
        assert.ok(page.indexOf(box) < page.indexOf('name="plan"'), 'the box comes before the buttons');
    }
});

test('contract: without the box there is no checkout, and with it the words and the time are stored', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    for (const start of [undefined, '', '0', 'on']) {
        const answer = await s.request('/konto/abonnement', { cookie, data: { plan: 'year', ...(start !== undefined && { start }) } });
        assert.equal(answer.status, 400);
        assert.match(answer.text, /role="alert"[^]{0,400}Sæt kryds, før du betaler/);
    }
    assert.equal(checkouts(s), 0);
    assert.deepEqual({ ...requestOf(s) }, { at: null, words: null, plan: null });

    assert.equal((await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } })).status, 303);
    assert.equal(checkouts(s), 1);
    const stored = requestOf(s);
    assert.equal(stored.at, s.time);
    assert.equal(stored.plan, 'year');
    assert.match(stored.words, /begynder med det samme/);
    const { text: page } = await s.request('/konto', { cookie });
    assert.ok(page.includes(stored.words), 'what is stored is what the page said');
    // The operator needs it to work out what the customer may have to pay for.
    s.db.prepare("INSERT INTO withdrawals (key, name, email, receipt_to, lang, created_at) VALUES ('k', 'Kim', 'owner@example.com', 'owner@example.com', 'da', ?)").run(s.time);
    const lines = [];
    await admin(s.db, ['withdrawal', '1'], { config: s.config, send: s.send, print: line => lines.push(line), now: s.now });
    assert.ok(lines.join('\n').includes(`Asked to begin at once: ${new Date(s.time).toISOString()} (year)`));
});

test('contract: the first receipt holds the whole contract and the request, later ones do not', async t => {
    for (const lang of ['da', 'en']) {
        const s = await startService(t);
        const cookie = await s.login('owner@example.com', lang);
        await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
        await s.setSubscription('active');
        await s.event('invoice.paid', firstInvoice, { id: 'evt_1' });
        const first = s.mails.at(-1);
        for (const part of [...TOLD[lang], requestOf(s).words, lang === 'da' ? '199 kr. pr. år' : 'DKK 199 per year']) {
            assert.ok(first.text.replace(/\s+/g, ' ').includes(part), `${lang} text: ${part}`);
            assert.ok(text(first.html).includes(part), `${lang} html: ${part}`);
        }
        assert.doesNotMatch(first.text, /29 kr\. pr\. måned|DKK 29 per month/, 'only the price that was bought');
        assert.ok(first.html.length < 60000, 'Gmail cuts long mails');
        await s.event('invoice.paid', { ...firstInvoice, billing_reason: 'subscription_cycle' }, { id: 'evt_2' });
        assert.doesNotMatch(s.mails.at(-1).text, /Rørmaen|32 33 13 13|Standardfortrydelsesformular|Model withdrawal form/);
    }
});

test('contract: a payment without a stored request is confirmed without claiming one', async t => {
    const s = await startService(t);
    await s.subscriber();
    s.db.exec('UPDATE accounts SET start_requested_at = NULL, start_request = NULL, start_plan = NULL');
    await s.event('invoice.paid', firstInvoice, { id: 'evt_1' });
    const mail = s.mails.at(-1).text;
    assert.match(mail, /De har ret til at træde tilbage/);
    assert.doesNotMatch(mail, /Du bad om|Jeg beder om|null/);
});

test('contract: an older database gets the columns and keeps its accounts', t => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-')), 'old.db');
    t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
    const old = new DatabaseSync(file);
    for (const sql of MIGRATIONS.slice(0, 4)) old.exec(sql);
    old.exec("PRAGMA user_version = 4; INSERT INTO accounts (email, lang, created_at, app_user_id) VALUES ('a@example.com', 'da', 1, 'x')");
    old.close();
    const db = openDatabase(file);
    assert.deepEqual({ ...db.prepare('SELECT email, start_requested_at, start_request, start_plan FROM accounts').get() }, { email: 'a@example.com', start_requested_at: null, start_request: null, start_plan: null });
    db.close();
});

test('receipt: the renewal and the right of withdrawal are two paragraphs, each with its own link', () => {
    const config = { baseUrl: 'https://konto.example.com', siteUrl: 'https://example.com' };
    const url = `${config.baseUrl}/konto`;
    for (const [lang, cancel, withdraw] of [['da', 'Opsig på din konto', 'Fortryd aftale'], ['en', 'Cancel in your account', 'Withdraw from contract here']]) {
        const mail = receipt({ lang, invoice: { amount_paid: 19900, currency: 'dkk' }, url, config });
        const links = [[cancel, url], [withdraw, `${config.baseUrl}/fortryd?lang=${lang}`]];
        for (const [label, target] of links) {
            assert.match(mail.html, new RegExp(`<p class="muted"[^>]*>[^<]+<a [^>]*href="${target.replace('?', '\\?')}"[^>]*>${label}</a></p>`));
            assert.ok(mail.text.split('\n\n').some(part => part.endsWith(`${label}: ${target}`)), `${label} ends its own paragraph`);
        }
    }
});

// Annex 1 to the act as amended by section 1, no. 20, of Act no. 723 of 20 June 2025, and annex I to Directive 2011/83/EU
// as amended by Directive (EU) 2023/2673. Copied from retsinformation.dk and EUR-Lex: change them only when the law does.
test('contract: the instructions on withdrawal are the ones in force, word for word', () => {
    const seller = { da: 'Mahope, Rørmaen 14, 5270 Odense N, telefon 32 33 13 13, kontakt@mahope.dk', en: 'Mahope, Rørmaen 14, 5270 Odense N, Denmark, telephone +45 32 33 13 13, kontakt@mahope.dk' };
    const expected = {
        da: [
            'De har ret til at træde tilbage fra denne aftale uden begrundelse inden for 14 dage.',
            'Fortrydelsesfristen udløber 14 dage efter den dag, hvor aftalen blev indgået.',
            `For at udøve fortrydelsesretten skal De meddele os (${seller.da}) Deres beslutning om at fortryde denne aftale i en utvetydig erklæring (f.eks. ved postbesørget brev eller e-mail). De kan benytte den vedhæftede standardfortrydelsesformular, men det er ikke obligatorisk.`,
            'De kan også udøve Deres fortrydelsesret online på https://konto.example.com/fortryd?lang=da. Hvis De anvender denne onlinefunktion, sender vi Dem uden unødig forsinkelse en kvittering for modtagelse af fortrydelsen på et varigt medium (f.eks. pr. e-mail), herunder dens indhold og datoen og tidspunktet for indsendelse.',
            'Fortrydelsesfristen er overholdt, hvis De sender Deres meddelelse om udøvelse af fortrydelsesretten, inden fortrydelsesfristen er udløbet.'
        ],
        en: [
            'You have the right to withdraw from this contract within 14 days without giving any reason.',
            'The withdrawal period will expire after 14 days from the day of the conclusion of the contract.',
            `To exercise the right of withdrawal, you must inform us (${seller.en}) of your decision to withdraw from this contract by an unequivocal statement (e.g. a letter sent by post or email). You may use the attached model withdrawal form, but it is not obligatory.`,
            'You can also exercise your right of withdrawal online at https://konto.example.com/fortryd?lang=en. If you use this online feature, we will send you an acknowledgement of receipt of the withdrawal on a durable medium (e.g. by email), including its content and the date and time of its submission, without undue delay.',
            'To meet the withdrawal deadline, it is sufficient for you to send your communication concerning your exercise of the right of withdrawal before the withdrawal period has expired.'
        ]
    };
    for (const lang of ['da', 'en']) {
        const parts = contract({ lang, config: { baseUrl: 'https://konto.example.com', maxCodes: 50 } });
        assert.deepEqual(parts[1].paragraphs, expected[lang]);
    }
});

test('contract: the first receipt has the period and the price that were paid, also with two tabs', async t => {
    for (const [paid, invoice, chosen, right, wrong] of [
        ['year', firstInvoice, ['year', 'month'], /199 kr\. pr\. år inkl\. moms/, /29 kr\./],
        ['month', monthInvoice, ['month', 'year'], /29 kr\. pr\. måned inkl\. moms/, /199 kr\./]
    ]) {
        const s = await startService(t);
        const cookie = await s.login('owner@example.com');
        for (const plan of chosen) await s.request('/konto/abonnement', { cookie, data: { plan, start: '1' } });
        assert.equal(requestOf(s).plan, chosen[1], 'the last one asked for, until something is paid');
        await s.event('invoice.paid', invoice, { id: 'evt_1' });
        assert.match(s.mails.at(-1).text, right);
        assert.doesNotMatch(s.mails.at(-1).text, wrong);
        assert.equal(requestOf(s).plan, paid, 'what the operator sees is what was paid');
        assert.equal(requestOf(s).at, s.time);
    }
});

test('contract: the price in the first receipt is the one charged, not the one in the code', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com', 'en');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'month', start: '1' } });
    const line = monthInvoice.lines.data[0];
    await s.event('invoice.paid', { ...monthInvoice, amount_paid: 3950, lines: { data: [{ ...line, pricing: { ...line.pricing, unit_amount_decimal: '3950' } }] } }, { id: 'evt_1' });
    assert.match(s.mails.at(-1).text, /DKK 39\.50 per month including VAT/);
    assert.doesNotMatch(s.mails.at(-1).text, /DKK 29/);
});

test('contract: an invoice without an amount gives the receipt both prices, never 0 or NaN', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'month', start: '1' } });
    const line = monthInvoice.lines.data[0];
    for (const [i, amount] of [null, undefined, '', '0', 'x'].entries()) {
        await s.event('invoice.paid', { ...monthInvoice, lines: { data: [{ ...line, pricing: { ...line.pricing, unit_amount_decimal: amount } }] } }, { id: `evt_${i}` });
        assert.equal(s.mails.length, i + 2);
        assert.match(s.mails.at(-1).text, /29 kr\. pr\. måned eller 199 kr\. pr\. år/, String(amount));
        assert.doesNotMatch(s.mails.at(-1).text, /NaN|(?<![\d.,])0 kr/, String(amount));
    }
});

test('contract: the prices are the same on the buttons, in the contract and on the pricing pages', async t => {
    const s = await startService(t);
    const root = path.join(__dirname, '..');
    for (const [lang, file, pay] of [['da', 'priser.html', 'Betal'], ['en', 'en/pricing.html', 'Pay']]) {
        const page = text((await s.request('/konto', { cookie: await s.login(`${lang}@example.com`, lang) })).text);
        const priceRow = contract({ lang, config: s.config })[0].rows[1][1];
        const [, month, year] = lang === 'da' ? /^(.+) eller (.+?) inkl\./.exec(priceRow) : /^(.+) or (.+?) including/.exec(priceRow);
        for (const price of [month, year]) {
            assert.ok(page.includes(`${pay} ${price}`), `button: ${price}`);
            assert.ok(text(fs.readFileSync(path.join(root, file), 'utf8')).includes(price), `${file}: ${price}`);
        }
    }
});
