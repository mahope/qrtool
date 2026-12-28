'use strict';

const { contract } = require('./contract');
const { html, raw } = require('./html');

// All mails share this layout. Colors are the site's tokens (docs/design.md).
const FONT = "font-family:'Schibsted Grotesk',Arial,Helvetica,sans-serif";
const COMPANY = 'QR Tool, Mahope, CVR 39413892';

// `quiet` gives an outlined button, for a mail where something else is the main thing.
// `note` is a text, or a list of { text, label, url }: a paragraph each, ending in a link.
function layout({ lang, subject, preheader, heading, paragraphs, code, rows = [], button, quiet = false, note, sections = [], config }) {
    const p = text => html`<p class="fg" style="margin:0 0 16px;color:#0d0f12">${text}</p>`;
    const row = ([label, value]) => html`<tr>
<td class="muted rule" width="130" valign="top" style="width:130px;padding:10px 16px 10px 0;border-bottom:1px solid #e4e7ea;color:#5f656e;${raw(FONT)};font-size:14px;line-height:20px">${label}</td>
<td class="fg rule" align="left" valign="top" style="padding:10px 0;word-break:break-word;overflow-wrap:anywhere;border-bottom:1px solid #e4e7ea;color:#0d0f12;${raw(FONT)};font-size:14px;line-height:20px">${value}</td>
</tr>`;
    const table = lines => lines.length > 0 && html`<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin:0 0 24px">${lines.map(row)}</table>`;
    const section = part => html`<h2 class="fg" style="margin:32px 0 12px;${raw(FONT)};font-size:18px;line-height:24px;font-weight:600;color:#0d0f12">${part.heading}</h2>
${table(part.rows || [])}${(part.paragraphs || []).map(line => html`<p class="fg" style="margin:0 0 12px;font-size:14px;line-height:21px;color:#0d0f12;word-break:break-word;overflow-wrap:anywhere">${line}</p>`)}`;
    const notes = [note || []].flat().map(part => part.text ? part : { text: part });
    const document = html`<!DOCTYPE html>
<html lang="${lang}" dir="ltr" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${subject}</title>
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<style>*{font-family:Arial,sans-serif!important}</style>
<![endif]-->
<style>
@media (max-width:620px){.px{padding-left:20px!important;padding-right:20px!important}}
@media (prefers-color-scheme:dark){
.bench{background-color:#0b0d0f!important}
.fg{color:#f2f3f5!important}.muted{color:#979ea8!important}.rule{border-color:#22272c!important}
.quiet{border-color:#6d747e!important}.quiet a{color:#f2f3f5!important}
}
[data-ogsc] .fg{color:#f2f3f5!important}
[data-ogsc] .muted{color:#979ea8!important}
[data-ogsb] .bench{background-color:#0b0d0f!important}
[data-ogsc] .quiet a{color:#f2f3f5!important}
</style>
</head>
<body class="bench" bgcolor="#ffffff" style="margin:0;padding:0;background-color:#ffffff">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all" aria-hidden="true">${preheader}</div>
<div role="article" aria-roledescription="email" aria-label="${subject}" lang="${lang}" dir="ltr">
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#ffffff" class="bench" style="background-color:#ffffff">
<tr><td class="px" align="center" style="padding:40px 32px">
<!--[if mso]><table role="presentation" width="560" border="0" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
<div style="max-width:560px;margin:0 auto">
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
<tr><td class="rule" align="left" style="padding:0 0 20px;border-bottom:1px solid #e4e7ea">
<a href="${config.siteUrl}" style="text-decoration:none"><img src="${config.baseUrl}/static/mail-logo.png" width="48" height="48" alt="QR Tool" style="display:block;border:0;width:48px;height:48px"></a>
</td></tr>
</table>
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
<tr><td class="rule" align="left" style="padding:32px 0;border-bottom:1px solid #e4e7ea;${raw(FONT)};font-size:16px;line-height:25px">
<h1 class="fg" style="margin:0 0 16px;${raw(FONT)};font-size:26px;line-height:32px;font-weight:600;letter-spacing:-0.5px;color:#0d0f12">${heading}</h1>
${paragraphs.map(p)}
${code && html`<p class="fg" style="margin:0 0 24px;${raw(FONT)};font-size:36px;line-height:44px;font-weight:bold;letter-spacing:6px;color:#0d0f12">${code}</p>`}
${table(rows)}
${button && html`<table role="presentation" border="0" cellpadding="0" cellspacing="0"><tr>
<td${quiet ? raw(' class="quiet" style="border:1px solid #868d96;border-radius:8px;mso-padding-alt:12px 20px"') : raw(' bgcolor="#ffe14d" style="background-color:#ffe14d;border-radius:8px;mso-padding-alt:12px 20px"')}><a href="${button.url}" style="display:block;border-radius:8px;padding:12px 20px;${raw(FONT)};font-size:16px;line-height:20px;font-weight:600;color:#0d0f12;text-decoration:none">${button.label}</a></td>
</tr></table>`}
${notes.map((part, i) => html`<p class="muted" style="margin:${i ? 12 : 24}px 0 0;font-size:14px;line-height:21px;color:#5f656e">${part.text}${part.url && html` <a class="muted" href="${part.url}" style="color:#5f656e;text-decoration:underline">${part.label}</a>`}</p>`)}
${sections.map(section)}
</td></tr>
</table>
<p class="muted" align="left" style="margin:16px 0 0;text-align:left;${raw(FONT)};font-size:13px;line-height:20px;color:#5f656e">${COMPANY}</p>
</div>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</div>
</body>
</html>`;
    const lines = pairs => pairs.map(([label, value]) => `${label}: ${value}`).join('\n');
    const text = [
        heading, ...paragraphs, code,
        rows.length > 0 && lines(rows),
        button && `${button.label}:\n${button.url}`,
        ...notes.map(part => part.url ? `${part.text} ${part.label}: ${part.url}` : part.text), ...sections.flatMap(part => [part.heading, part.rows && lines(part.rows), ...(part.paragraphs || [])]), `--\n${COMPANY}`
    ].filter(Boolean).join('\n\n');
    return { subject, html: document.toString(), text: `${text}\n` };
}

function money(minor, currency, lang) {
    return new Intl.NumberFormat(lang === 'da' ? 'da-DK' : 'en-GB', { style: 'currency', currency: currency.toUpperCase() }).format(minor / 100);
}

function date(ms, lang) {
    return new Intl.DateTimeFormat(lang === 'da' ? 'da-DK' : 'en-GB', { dateStyle: 'long', timeZone: 'Europe/Copenhagen' }).format(ms);
}

function moment(ms, lang) {
    return new Intl.DateTimeFormat(lang === 'da' ? 'da-DK' : 'en-GB', { dateStyle: 'long', timeStyle: 'long', timeZone: 'Europe/Copenhagen' }).format(ms);
}

// For an address a stranger may have typed: mail programs make links of addresses, and an
// invisible space after each dot and @ stops them. It still reads the same.
const unlinked = address => address.replace(/[.@]/g, '$&\u200b');

function login({ lang, url, config }) {
    const da = lang === 'da';
    return layout({
        lang, config,
        subject: da ? 'Dit link til at logge ind på QR Tool' : 'Your link to log in to QR Tool',
        preheader: da ? 'Linket virker i 15 minutter og kan bruges én gang.' : 'The link works for 15 minutes and can be used once.',
        heading: da ? 'Log ind på QR Tool' : 'Log in to QR Tool',
        paragraphs: [da ? 'Tryk på knappen for at logge ind. Linket virker i 15 minutter og kan bruges én gang.'
            : 'Press the button to log in. The link works for 15 minutes and can be used once.'],
        button: { url, label: da ? 'Log ind' : 'Log in' },
        note: da ? 'Har du ikke bedt om at logge ind, kan du se bort fra mailen. Ingen kan bruge linket uden adgang til din indbakke.'
            : 'If you did not ask to log in, you can ignore this email. Nobody can use the link without access to your inbox.'
    });
}

// The code is for the app. The button is for the browser, so a mail asked for in the
// app by somebody else still lets the owner in on the pages. `adds` is what the code does besides
// logging in. The mail must say it, or a stranger could ask for the code as if it were for something else.
function loginCode({ lang, code, adds = [], url, config }) {
    const da = lang === 'da';
    const connects = name => da ? `Koden forbinder også din konto med ${name}, så der kan logges ind på den måde.` : `The code also connects your account to ${name}, which can then be used to log in.`;
    const also = {
        google: connects('Google'), apple: connects('Apple'),
        password: da ? 'Koden godkender også den adgangskode, der lige er valgt i appen. Er du logget ind andre steder, bliver du logget ud dér.'
            : 'The code also approves the password just chosen in the app. If you are logged in elsewhere, you are logged out there.'
    };
    return layout({
        lang, config, code, quiet: true,
        subject: da ? 'Din kode til QR Tool-appen' : 'Your code for the QR Tool app',
        preheader: da ? 'Koden virker i 15 minutter og kan bruges én gang.' : 'The code works for 15 minutes and can be used once.',
        heading: da ? 'Log ind i appen' : 'Log in to the app',
        paragraphs: [da ? 'Skriv koden i appen. Den virker i 15 minutter og kan bruges én gang.'
            : 'Enter the code in the app. It works for 15 minutes and can be used once.', ...adds.map(way => also[way])],
        button: { url, label: da ? 'Log ind i browseren i stedet' : 'Log in in the browser instead' },
        note: da ? 'Giv aldrig koden til andre. Har du ikke bedt om at logge ind, kan du se bort fra mailen.'
            : 'Never give the code to anyone. If you did not ask to log in, you can ignore this email.'
    });
}

// To the owner of an account that already existed, when it gets another way in.
function loginAdded({ lang, added, config }) {
    const da = lang === 'da';
    const connected = name => da ? { subject: `Din QR Tool-konto er forbundet med ${name}`, text: `Der kan nu logges ind på din konto med ${name}.` }
        : { subject: `Your QR Tool account is connected to ${name}`, text: `Your account can now be opened with ${name}.` };
    const { subject, text } = {
        google: connected('Google'), apple: connected('Apple'),
        password: da ? { subject: 'Ny adgangskode til QR Tool', text: 'Din konto har fået en ny adgangskode, og alle andre telefoner og browsere er logget ud.' }
            : { subject: 'New password for QR Tool', text: 'Your account has a new password, and all other phones and browsers have been logged out.' }
    }[added];
    return layout({
        lang, config, subject, heading: subject, preheader: text,
        paragraphs: [text, da ? 'Var det dig, skal du ikke gøre noget.' : 'If it was you, there is nothing to do.'],
        // A new password alone would leave a stranger's Google or Apple connected.
        note: [
            da ? 'Var det ikke dig, så har nogen måske adgang til din mail. Skift først koden til din mailkonto. Log derefter ind i appen med en kode på mail, og slå "Log alle andre ud" til, før du bruger koden. Så bliver alle andre logget ud, og de gamle måder at logge ind på bliver fjernet.'
                : 'If it was not you, somebody may have access to your email. First change the password of your email account. Then log in to the app with a code by email, and turn on "Log everybody else out" before you use the code. Everybody else is then logged out, and the old ways to log in are removed.',
            (config.passwordLogin || config.loginTest) && (da ? 'Vælg også en ny adgangskode til QR Tool.' : 'Choose a new password for QR Tool too.'),
            da ? 'Skriv til kontakt@mahope.dk, hvis du ikke kan komme ind.' : 'Write to kontakt@mahope.dk if you cannot get in.'
        ].filter(Boolean).join(' ')
    });
}

// Section 13 of the Danish Consumer Contracts Act: the contract in writing, with the request
// the customer made. `bought` is the account, for the first payment only, and `paid` what the invoice says was bought.
function confirmation(lang, bought, paid, config) {
    const da = lang === 'da';
    const asked = bought.start_requested_at && {
        heading: da ? 'Du bad om, at det begyndte med det samme' : 'You asked for it to begin at once',
        paragraphs: [bought.start_request, da ? `Du satte kryds ${moment(bought.start_requested_at, lang)}.` : `You ticked the box on ${moment(bought.start_requested_at, lang)}.`]
    };
    return [...contract({ lang, paid, config }), asked].filter(Boolean);
}

function receipt({ lang, invoice, url, config, bought, paid }) {
    const da = lang === 'da';
    const amount = money(invoice.amount_paid, invoice.currency, lang);
    const tax = (invoice.total_taxes || []).reduce((sum, t) => sum + t.amount, 0);
    const period = invoice.lines?.data?.at(-1)?.period;
    return layout({
        lang, config,
        subject: da ? 'Kvittering for dynamiske QR-koder' : 'Receipt for dynamic QR codes',
        preheader: da ? `Vi har modtaget din betaling på ${amount}.` : `We have received your payment of ${amount}.`,
        heading: da ? 'Tak for din betaling' : 'Thank you for your payment',
        paragraphs: [da ? 'Her er kvitteringen for dit abonnement på dynamiske QR-koder.' : 'Here is the receipt for your subscription to dynamic QR codes.',
            bought && (da ? 'Længere nede står hele aftalen, og hvordan du fortryder. Gem mailen.' : 'Further down is the whole contract and how to withdraw. Keep this email.')].filter(Boolean),
        sections: bought ? confirmation(lang, bought, paid, config) : [],
        rows: [
            [da ? 'Betalt' : 'Paid', amount],
            [da ? 'Heraf moms' : 'Of which VAT', money(tax, invoice.currency, lang)],
            period && [da ? 'Betalt til' : 'Paid until', date(period.end * 1000, lang)],
            invoice.number && [da ? 'Fakturanummer' : 'Invoice number', invoice.number]
        ].filter(Boolean),
        button: { url: invoice.hosted_invoice_url || url, label: da ? 'Se fakturaen' : 'View the invoice' },
        // The withdrawal period only starts when the buyer has this in writing.
        note: [
            da ? { text: 'Abonnementet fornyes automatisk, til du opsiger det.', label: 'Opsig på din konto', url }
                : { text: 'The subscription renews automatically until you cancel it.', label: 'Cancel in your account', url },
            da ? { text: 'Har du købt som forbruger, kan du fortryde aftalen inden 14 dage, efter at du indgik den og fik den på mail.', label: 'Fortryd aftale', url: `${config.baseUrl}/fortryd?lang=da` }
                : { text: 'If you bought as a consumer, you can withdraw from the contract within 14 days of making it and receiving it by email.', label: 'Withdraw from contract here', url: `${config.baseUrl}/fortryd?lang=en` }
        ]
    });
}

function paymentFailed({ lang, invoice, url, config }) {
    const da = lang === 'da';
    const amount = money(invoice.amount_due, invoice.currency, lang);
    return layout({
        lang, config,
        subject: da ? 'Betalingen for dine QR-koder gik ikke igennem' : 'The payment for your QR codes did not go through',
        preheader: da ? 'Opdatér dit kort, så du fortsat kan ændre dine koder og se scanninger.' : 'Update your card so you can keep editing your codes and seeing scans.',
        heading: da ? 'Betalingen gik ikke igennem' : 'The payment did not go through',
        paragraphs: da
            ? [`Vi kunne ikke trække ${amount} for dit abonnement. Dine koder virker stadig, og vi prøver igen de næste dage.`,
                'Lykkes det ikke, stopper abonnementet. De trykte koder virker stadig, men du kan ikke ændre dem eller se scanninger, før du starter det igen.']
            : [`We could not charge ${amount} for your subscription. Your codes still work, and we will try again over the next few days.`,
                'If that does not work, the subscription ends. The printed codes keep working, but you cannot edit them or see scans until you start it again.'],
        button: { url, label: da ? 'Opdatér dit kort' : 'Update your card' }
    });
}

function ended({ lang, count, url, config }) {
    const da = lang === 'da';
    const codes = da ? (count === 1 ? 'Din dynamiske QR-kode' : `Dine ${count} dynamiske QR-koder`)
        : (count === 1 ? 'Your dynamic QR code still works and opens the address it has' : `Your ${count} dynamic QR codes still work and open the addresses they have`);
    return layout({
        lang, config,
        subject: da ? 'Abonnementet er udløbet, men dine QR-koder virker stadig' : 'The subscription has ended, but your QR codes still work',
        preheader: da ? 'Du kan ikke længere ændre koderne eller se scanninger.' : 'You can no longer edit the codes or see scans.',
        heading: da ? 'Dine koder virker stadig' : 'Your codes still work',
        paragraphs: da
            ? [`Dit abonnement er udløbet. ${codes} virker stadig og åbner ${count === 1 ? 'den adresse, den' : 'de adresser, de'} har nu.`,
                'Du kan ikke længere skifte adresse, se scanninger eller lave nye koder. Scanningerne bliver stadig talt, så tallene er der, hvis du starter abonnementet igen.']
            : [`Your subscription has ended. ${codes} now.`,
                'You can no longer change the address, see scans or make new codes. Scans are still counted, so the numbers are there if you start the subscription again.'],
        button: { url, label: da ? 'Start abonnementet igen' : 'Start the subscription again' },
        note: da ? 'Statiske koder fra QR Tool er ikke berørt. De virker uden abonnement.' : 'Static codes from QR Tool are not affected. They work without a subscription.'
    });
}

function codeBlocked({ lang, code, reason, url, config }) {
    const da = lang === 'da';
    return layout({
        lang, config,
        subject: da ? 'En af dine QR-koder er spærret' : 'One of your QR codes is blocked',
        preheader: da ? `Koden "${code.name}" sender ikke længere videre.` : `The code "${code.name}" no longer redirects.`,
        heading: da ? 'En af dine koder er spærret' : 'One of your codes is blocked',
        paragraphs: da
            ? [`Vi har spærret koden "${code.name}", fordi vi vurderer, at den bryder vilkårene. Den, der scanner den, ser en side om, at koden er spærret.`,
                'Mener du, at det er en fejl, så skriv til kontakt@mahope.dk. Så vurderer et menneske sagen igen.']
            : [`We have blocked the code "${code.name}" because we believe it breaks the terms. Anyone who scans it sees a page saying the code is blocked.`,
                'If you think this is a mistake, write to kontakt@mahope.dk. A person will then review the case again.'],
        rows: [[da ? 'Begrundelse' : 'Reason', reason], [da ? 'Destination' : 'Destination', code.target]],
        button: { url, label: da ? 'Se din konto' : 'View your account' }
    });
}

// Internal notice to the operator: a report came in, or the daily check hit.
function abuseNotice({ heading, rows, config }) {
    return layout({
        lang: 'da', config, heading, rows,
        subject: heading,
        preheader: 'Se sagen med admin-værktøjet i containeren.',
        paragraphs: ['Vurdér koden, og spær eller frigiv den med service/admin.js. Åbn ikke destinationen i en almindelig browser.']
    });
}

// Section 20 a of the Danish Consumer Contracts Act: the receipt holds the content of the
// statement and the date and time it was sent. It does not promise a refund: a person decides.
function withdrawalReceipt({ lang, withdrawal, config }) {
    const da = lang === 'da';
    const time = moment(withdrawal.created_at, lang);
    return layout({
        lang, config,
        subject: da ? 'Kvittering: vi har modtaget din fortrydelse' : 'Receipt: we have received your withdrawal',
        preheader: da ? `Du sendte den ${time}.` : `You sent it on ${time}.`,
        heading: da ? 'Vi har modtaget din fortrydelse' : 'We have received your withdrawal',
        paragraphs: da
            ? ['Du har skrevet, at du fortryder aftalen om abonnementet på dynamiske QR-koder, købt på qrtool.dk. Gem mailen som kvittering.',
                'Et menneske behandler den og skriver til dig. Har du fortrydelsesret, betaler vi tilbage efter forbrugeraftalelovens regler, senest 14 dage efter at vi modtog fortrydelsen.']
            : ['You have stated that you withdraw from the contract for the subscription for dynamic QR codes, bought on qrtool.dk. Keep this email as your receipt.',
                'A person handles it and writes to you. If you have a right of withdrawal, we pay you back under the rules of the Danish Consumer Contracts Act, no later than 14 days after we received the withdrawal.'],
        rows: [
            [da ? 'Sendt' : 'Sent', time], [da ? 'Navn' : 'Name', withdrawal.name],
            [da ? 'E-mail på kontoen' : 'Email on the account', withdrawal.email === withdrawal.receipt_to ? withdrawal.email : unlinked(withdrawal.email)], [da ? 'Nummer' : 'Number', String(withdrawal.id)]
        ],
        note: da ? 'Er det ikke dig, der har sendt den, så skriv til kontakt@mahope.dk. Vi ændrer intet, før et menneske har set på det.'
            : 'If you did not send it, write to kontakt@mahope.dk. We change nothing until a person has looked at it.'
    });
}

// Internal. Without the name and the address, so they are only kept in one place.
function withdrawalNotice({ withdrawal, customer, config }) {
    const heading = `Fortrydelse nr. ${withdrawal.id}: behandl den inden 14 dage`;
    return layout({
        lang: 'da', config, heading, subject: heading,
        preheader: 'En kunde har fortrudt aftalen om abonnementet.',
        paragraphs: [`Se navn og e-mail i containeren med: node service/admin.js withdrawal ${withdrawal.id}`,
            'Tjek fristen: 14 dage fra købet, eller fra den dag kunden fik den første kvittering med aftalen, hvis det var senere. Købet står i Stripe.',
            'Afvis ikke, bare fordi der er gået 14 dage. Fik kunden aldrig kvitteringen med aftalen, er fristen op til 12 måneder længere (forbrugeraftalelovens § 19, stk. 3-4).',
            'Opsig så abonnementet med det samme i Stripe, betal tilbage, og svar kunden. Tjenesten gør det ikke selv.',
            `Luk sagen med: node service/admin.js withdrawal-handled ${withdrawal.id}`],
        rows: [['Sendt', moment(withdrawal.created_at, 'da')], ['Kunde i Stripe', customer || 'Ingen konto med den e-mail nu. Søg også i Stripe.']]
    });
}

module.exports = { abuseNotice, codeBlocked, login, loginAdded, loginCode, ended, paymentFailed, receipt, withdrawalNotice, withdrawalReceipt };
