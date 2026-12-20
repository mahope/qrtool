// Stand-in for adsbygoogle.js + Google's consent message, served by
// test/verify-cmp.test.js in place of pagead2.googlesyndication.com. It mimics
// the parts scripts/verify-cmp.mjs relies on: a .fc-consent-root dialog with
// "Consent" / "Do not consent" buttons, the TCF API (__tcfapi) and
// googlefc.callbackQueue / showRevocationMessage. The choice persists in
// localStorage like Google's cookie. A localStorage key "fake-cmp-no-revocation"
// drops showRevocationMessage for the negative control. Exported as a function
// (the test serves its source as a script) so node --test can load this file.
module.exports = function fakeCmp() {
    const KEY = 'fake-cmp-choice';
    const listeners = [];
    const choice = () => localStorage.getItem(KEY);
    const data = (eventStatus) => ({
        eventStatus, gdprApplies: true, tcString: 'TC-' + choice(),
        purpose: { consents: { 1: choice() === 'yes' } },
    });
    function decide(value) {
        localStorage.setItem(KEY, value);
        document.querySelector('.fc-consent-root').remove();
        listeners.forEach((cb) => cb(data('useractioncomplete'), true));
    }
    function show() {
        const root = document.createElement('div');
        root.className = 'fc-consent-root';
        root.innerHTML = '<button class="fc-cta-consent">Consent</button><button class="fc-cta-do-not-consent">Do not consent</button>';
        document.body.append(root);
        root.querySelector('.fc-cta-consent').onclick = () => decide('yes');
        root.querySelector('.fc-cta-do-not-consent').onclick = () => decide('no');
    }
    window.__tcfapi = (command, version, cb) => {
        if (command !== 'addEventListener') return;
        listeners.push(cb);
        if (choice()) cb(data('tcloaded'), true);
    };
    const fc = window.googlefc = window.googlefc || {};
    if (!localStorage.getItem('fake-cmp-no-revocation')) fc.showRevocationMessage = show;
    const run = (entry) => entry && typeof entry.CONSENT_API_READY === 'function' && entry.CONSENT_API_READY();
    const queue = fc.callbackQueue || [];
    fc.callbackQueue = { push: run };
    const start = () => {
        if (!choice()) show();
        queue.forEach(run);
    };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
};
