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
                'Du kan bare ikke længere ændre adressen, se scanninger eller lave nye koder. Hele aftalen står i vilkårene.'
            ],
            directTitle: 'Vi fandt intet kendt mellemled',
            directText: [
                'Koden peger på {name}. Er det din egen adresse, virker koden, så længe siden findes.',
                'Kender du ikke {name}, kan det være en tjeneste, vi ikke har på listen. Vi har kun læst adressen, ikke åbnet den, og kan ikke sige, om siden er til at stole på.'
            ],
            wifiTitle: 'Netværket står i selve koden',
            wifiText: [
                'Koden virker, så længe netværkets navn og adgangskode er de samme.',
                'Vi viser ikke indholdet, fordi adgangskoden står i det.'
            ],
            contentTitle: 'Indholdet står i selve koden',
            contentText: ['Det er ikke en webadresse, så der er ikke noget mellemled at finde. Er der et link i teksten, afhænger det af siden bag.'],
            address: 'Adressen i koden: '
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
                'You just can\'t change the address, see scans or make new codes any more. The full agreement is in the terms.'
            ],
            directTitle: 'We found no known service in between',
            directText: [
                'The code points to {name}. If that is your own address, the code works as long as the page exists.',
                'If you do not know {name}, it may be a service that is not on our list. We only read the address, we did not open it, and we cannot say whether the page can be trusted.'
            ],
            wifiTitle: 'The network is in the code itself',
            wifiText: [
                'The code works as long as the name and password of the network stay the same.',
                'We do not show the content, because the password is in it.'
            ],
            contentTitle: 'The content is in the code itself',
            contentText: ['It is not a web address, so there is no service in between to find. If there is a link in the text, it depends on the page behind it.'],
            address: 'The address in the code: '
        }
    };

    // Phones also open an address written without https://, such as "bit.ly/abc".
    function addressOf(text) {
        var value = /^https?:\/\//i.test(text) ? text
            : /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(text) ? 'https://' + text : '';
        if (!value) return null;
        try {
            return new URL(value);
        } catch {
            return null;
        }
    }

    // Returns what the code is: { kind, name?, address? }. Never the content of a
    // network code or of anything else that is not a web address.
    function classify(content) {
        var text = String(content || '').trim();
        if (/^wifi:/i.test(text)) return { kind: 'wifi' };
        var url = addressOf(text);
        if (!url) return { kind: 'content' };
        var host = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
        if (host === OWN) return { kind: 'own', name: 'QR Tool', address: text };
        if (Object.prototype.hasOwnProperty.call(SERVICES, host)) return { kind: 'service', name: SERVICES[host], address: text };
        return { kind: 'direct', name: host, address: text };
    }

    function describe(content, lang) {
        var found = classify(content);
        var words = MESSAGES[lang] || MESSAGES.da;
        var fill = function (line) { return line.split('{name}').join(found.name); };
        return {
            kind: found.kind,
            title: fill(words[found.kind + 'Title']),
            text: words[found.kind + 'Text'].map(fill),
            address: found.address ? words.address + found.address : ''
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
            body.replaceChildren.apply(body, result.text.concat(result.address || []).map(function (line) {
                var p = document.createElement('p');
                p.textContent = line;
                return p;
            }));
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
