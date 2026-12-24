// Stand-in for adsbygoogle.js + Google's consent message, served by
// test/verify-cmp.test.js in place of pagead2.googlesyndication.com. It mimics
// the parts scripts/verify-cmp.mjs relies on: a .fc-consent-root dialog with
// "Consent" / "Do not consent" buttons, the TCF API (__tcfapi) and
// googlefc.callbackQueue / showRevocationMessage. The choice persists in
// localStorage like Google's cookie. Like a real TCF CMP, a new listener is
// called at once with the latest event status ('tcloaded' after a page load,
// 'useractioncomplete' after a choice).
//
// Broken variants for the negative controls, selected by localStorage keys:
// - "fake-cmp-no-revocation": showRevocationMessage is missing.
// - "fake-cmp-mode" = "no-persist": no choice survives a reload.
// - "fake-cmp-mode" = "consent-as-refusal": "Consent" is saved as a refusal.
// - "fake-cmp-mode" = "forget-refusal": "Do not consent" changes nothing.
// - "fake-cmp-mode" = "refusal-in-memory": "Do not consent" applies to the
//   current page only; after a reload the earlier consent is back.
// - "fake-cmp-mode" = "no-reopen": showRevocationMessage does nothing.
// - "fake-cmp-mode" = "no-refusal-button": the dialog has no "Do not consent".
// Not broken, but harder:
// - "fake-cmp-mode" = "slow-save": the choice is saved 500 ms after the click;
//   until then new listeners still get the old 'tcloaded' data.
// - "fake-cmp-mode" = "event-once": 'useractioncomplete' only reaches listeners
//   that were there before the click; later ones get 'tcloaded'.
// Exported as a function (the test serves its source as a script) so
// node --test can load this file.
module.exports = function fakeCmp() {
    const KEY = 'fake-cmp-choice';
    const mode = localStorage.getItem('fake-cmp-mode');
    const listeners = [];
    let current = mode === 'no-persist' ? null : localStorage.getItem(KEY);
    let lastStatus = current ? 'tcloaded' : null;
    const data = (eventStatus) => ({
        eventStatus, gdprApplies: true, tcString: 'TC-' + current,
        purpose: { consents: { 1: current === 'yes' } },
    });
    function save(choice) {
        const value = mode === 'consent-as-refusal' ? 'no' : choice;
        const refusal = value === 'no';
        if (!(refusal && mode === 'forget-refusal')) current = value;
        const persist = mode !== 'no-persist' && !(refusal && mode === 'refusal-in-memory');
        if (persist) localStorage.setItem(KEY, current);
        lastStatus = 'useractioncomplete';
        listeners.forEach((cb) => cb(data(lastStatus), true));
        if (mode === 'event-once') lastStatus = 'tcloaded';
    }
    function decide(value) {
        document.querySelector('.fc-consent-root').remove();
        if (mode === 'slow-save') setTimeout(() => save(value), 500); else save(value);
    }
    function show() {
        const root = document.createElement('div');
        root.className = 'fc-consent-root';
        root.innerHTML = '<button class="fc-cta-consent">Consent</button><button class="fc-cta-do-not-consent">Do not consent</button>';
        document.body.append(root);
        root.querySelector('.fc-cta-consent').onclick = () => decide('yes');
        const refuse = root.querySelector('.fc-cta-do-not-consent');
        if (mode === 'no-refusal-button') refuse.remove(); else refuse.onclick = () => decide('no');
    }
    window.__tcfapi = (command, version, cb) => {
        if (command !== 'addEventListener') return;
        listeners.push(cb);
        if (lastStatus) cb(data(lastStatus), true);
    };
    const fc = window.googlefc = window.googlefc || {};
    if (!localStorage.getItem('fake-cmp-no-revocation')) fc.showRevocationMessage = mode === 'no-reopen' ? () => {} : show;
    const run = (entry) => entry && typeof entry.CONSENT_API_READY === 'function' && entry.CONSENT_API_READY();
    const queue = fc.callbackQueue || [];
    fc.callbackQueue = { push: run };
    const start = () => {
        if (!current) show();
        queue.forEach(run);
    };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
};
