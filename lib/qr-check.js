/*
 * The check in the guide "Do QR codes expire?": does a code hold its address
 * itself, or does it go through a known service?
 *
 * lib/qr-scan.js reads the image in the browser and hands the text over here.
 * The address is only read as text: it is never opened, looked up or made into
 * a link, and nothing is sent anywhere. An address that is not on the list is
 * "no known service found", never "safe".
 */
(function () {
    'use strict';

    // Only addresses a provider names as its own on a public page go on the list.
    // The page is noted for each, read on 27 December 2026.
    var SERVICES = {
        // https://bitly.com/blog/bitly-free-plan/
        'bit.ly': 'Bitly',
        // https://www.qr-code-generator.com/blog/making-short-urls-technical-qr-code-best-practices/
        'qrco.de': 'QR Code Generator',
        // https://docs.uniqode.com/en/articles/6967207-why-does-uniqode-recommend-its-customers-use-custom-domains
        'qrcodes.pro': 'Uniqode',
        'qr.tapnscan.me': 'Uniqode',
        'linkpages.pro': 'Uniqode',
        // https://www.qrcode-tiger.com/how-do-i-set-up-your-own-domain-to-a-dynamic-qr-code-generator-white-label
        'qr1.be': 'QR TIGER',
        // https://www.rebrandly.com/blog/is-rebrand-ly-safe
        'rebrand.ly': 'Rebrandly',
        // https://scanova.io/pricing/
        'scnv.io': 'Scanova',
        // https://tinyurl.com/blog/what-included-tinyurl-free/
        'tinyurl.com': 'TinyURL'
    };
    var OWN = 'go.qrtool.dk';
    var MAX_REST = 80;

    var MESSAGES = {
        da: {
            serviceTitle: 'Koden går gennem {name}',
            serviceText: [
                'Den virker kun, så længe {name} sender videre til siden bag.',
                'Log ind hos {name}, og se, hvad der sker med koden, hvis aftalen stopper. Gør det, før du trykker flere.'
            ],
            ownTitle: 'Koden går gennem QR Tool',
            ownText: [
                'Din trykte kode bliver ved med at virke, også hvis du stopper abonnementet.',
                'Du kan bare ikke længere ændre adressen, se scanninger eller lave nye koder. Det gælder ikke, hvis koden er slettet eller spærret. Hele aftalen står i vilkårene.'
            ],
            directTitle: 'Vi fandt intet kendt mellemled',
            directText: [
                'Koden peger på adressen herunder. Er det din egen, virker koden, så længe siden findes.',
                'Kender du den ikke, kan det være en tjeneste, vi ikke har på listen. Vi har kun læst adressen, ikke åbnet den, og kan ikke sige, om siden er til at stole på.'
            ],
            wifiTitle: 'Netværket står i selve koden',
            wifiText: [
                'Koden virker, så længe netværkets navn og adgangskode er de samme.',
                'Vi viser ikke indholdet, fordi adgangskoden står i det.'
            ],
            contentTitle: 'Indholdet står i selve koden',
            contentText: ['Vi fandt ikke en webadresse, vi kan tjekke. Er der et link i teksten, afhænger det af siden bag.'],
            address: 'Adressen i koden:'
        },
        en: {
            serviceTitle: 'The code goes through {name}',
            serviceText: [
                'It only works as long as {name} sends people on to the page behind it.',
                'Log in to {name} and see what happens to the code if the agreement stops. Do it before you print more.'
            ],
            ownTitle: 'The code goes through QR Tool',
            ownText: [
                'Your printed code keeps working, even if you cancel.',
                'You just can\'t change the address, see scans or make new codes any more. This does not apply if the code is deleted or blocked. The full agreement is in the terms.'
            ],
            directTitle: 'We found no known service in between',
            directText: [
                'The code points to the address below. If it is your own, the code works as long as the page exists.',
                'If you do not know it, it may be a service that is not on our list. We only read the address, we did not open it, and we cannot say whether the page can be trusted.'
            ],
            wifiTitle: 'The network is in the code itself',
            wifiText: [
                'The code works as long as the name and password of the network stay the same.',
                'We do not show the content, because the password is in it.'
            ],
            contentTitle: 'The content is in the code itself',
            contentText: ['We found no web address we can check. If there is a link in the text, it depends on the page behind it.'],
            address: 'The address in the code:'
        }
    };

    // Endings that make "cafe.dk" an address and leave "Some.password" alone.
    var BARE = /^(?:[a-z0-9æøå-]+\.)+(?:[a-z]{2}|com|net|org|info|biz|app|dev|shop|site|online|page|link|pro)(?::\d+)?(?:[/?#]\S*)?$/i;

    // The link inside the bookmark formats some generators use, or the text itself.
    function unwrap(text) {
        var found = /^mebkm:(?:.*;)?url:((?:\\.|[^;\\])*)/i.exec(text) || /^urlto:[^:]*:(.+)$/i.exec(text) || /^url:(.+)$/i.exec(text);
        return found ? found[1].replace(/\\(.)/g, '$1') : text;
    }

    // Phones also open an address written without https://, such as "bit.ly/abc".
    function addressOf(text) {
        var value = /^https?:/i.test(text) ? text : BARE.test(text) ? 'https://' + text : '';
        if (!value) return null;
        try {
            return new URL(value);
        } catch {
            return null;
        }
    }

    // The address as the browser reads it, never the raw text: whoever made the code wrote
    // that, and could add line breaks and a message that looks like ours. In url.href spaces,
    // line breaks and hidden characters are gone or written as %20. The login is left out.
    function shown(url, text) {
        url.username = '';
        url.password = '';
        var origin = url.origin;
        // Names with æ, ø and å read as they are written. Other letters stay as xn--.
        var name = /^(?:https?:[/\\]*)?(?:[^/?#\\]*@)?([a-z0-9æøå.-]+)/i.exec(text);
        if (name && /[æøå]/i.test(name[1])) {
            try {
                if (new URL('https://' + name[1]).hostname === url.hostname) origin = origin.replace(url.hostname, name[1].toLowerCase());
            } catch { /* keep the name the browser uses */ }
        }
        var rest = url.href.slice(url.origin.length);
        return origin + (rest.length > MAX_REST ? rest.slice(0, MAX_REST) + '…' : rest);
    }

    // Returns what the code is: { kind, name?, address? }. Never the content of a
    // network code or of anything else that is not a web address.
    function classify(content) {
        var text = unwrap(String(content || '').replace(/^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu, ''));
        if (/^wifi:/i.test(text)) return { kind: 'wifi' };
        var url = addressOf(text);
        if (!url) return { kind: 'content' };
        var host = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
        var address = shown(url, text);
        if (host === OWN) return { kind: 'own', name: 'QR Tool', address: address };
        if (Object.prototype.hasOwnProperty.call(SERVICES, host)) return { kind: 'service', name: SERVICES[host], address: address };
        return { kind: 'direct', address: address };
    }

    // The title and the text are ours alone. What the code says is only in the address.
    function describe(content, lang) {
        var found = classify(content);
        var words = MESSAGES[lang] || MESSAGES.da;
        var fill = function (line) { return line.split('{name}').join(found.name); };
        return {
            kind: found.kind,
            title: fill(words[found.kind + 'Title']),
            text: words[found.kind + 'Text'].map(fill),
            label: found.address ? words.address : '',
            address: found.address || ''
        };
    }

    function init() {
        var box = document.getElementById('checkResult');
        var input = document.getElementById('scanFileInput');
        if (!box || !input || !window.QRScan) return;
        var title = document.getElementById('checkTitle');
        var body = document.getElementById('checkText');

        // The last answer must not stay on the page while a new image is read, or if it fails.
        input.addEventListener('change', function () { box.hidden = true; });

        window.QRScan.onResult = function (content) {
            var result = describe(content, document.documentElement.lang);
            title.textContent = result.title;
            body.replaceChildren.apply(body, result.text.concat(result.label || []).map(function (line) {
                var p = document.createElement('p');
                p.textContent = line;
                return p;
            }));
            if (result.address) {
                var code = document.createElement('code');
                code.dir = 'ltr';
                code.textContent = result.address;
                body.append(code);
            }
            box.setAttribute('data-kind', result.kind);
            box.hidden = false;
            box.focus();
        };
    }

    if (typeof module === 'object' && module.exports) {
        module.exports = { SERVICES: SERVICES, OWN: OWN, classify: classify, describe: describe };
    } else {
        init();
    }
})();
