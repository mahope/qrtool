// The site shows no ads. This file holds what the pages and the CSP would need
// for Google AdSense with Google's own consent message, so verify-cmp.mjs can
// test that chain in its own browser before anyone decides to turn ads on.
// Nothing here is used by the site or copied to dist/; test/adsense.test.js
// fails if an ad script or an ad host reaches a page or a CSP header.

const AD_SCRIPT = '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1902871361369866" crossorigin="anonymous"></script>';

// The button stays hidden until Google reports that consent can be withdrawn.
const REVOKE = `<button type="button" id="revoke-consent" hidden>Privatlivsindstillinger</button>
<script>{
    const button = document.getElementById('revoke-consent');
    const consent = window.googlefc = window.googlefc || {};
    consent.callbackQueue = consent.callbackQueue || [];
    consent.callbackQueue.push({
        CONSENT_API_READY: () => {
            if (typeof consent.showRevocationMessage !== 'function') return;
            button.addEventListener('click', () => {
                consent.callbackQueue.push({
                    CONSENT_API_READY: () => consent.showRevocationMessage(),
                });
            });
            button.hidden = false;
        },
    });
}</script>`;

// Google's CSP guide, plus pagead2 in frame-src: adsbygoogle.js opens its own
// frames there (zrt_lookup.html and pagead/ads).
const AD_HOSTS = {
  'script-src': ['https://pagead2.googlesyndication.com', 'https://fundingchoicesmessages.google.com', 'https://partner.googleadservices.com', 'https://tpc.googlesyndication.com', 'https://www.googletagservices.com', 'https://*.adtrafficquality.google'],
  'style-src': ['https://fonts.googleapis.com'],
  'img-src': ['https://pagead2.googlesyndication.com', 'https://googleads.g.doubleclick.net', 'https://*.adtrafficquality.google'],
  'font-src': ['https://fonts.gstatic.com'],
  'connect-src': ['https://pagead2.googlesyndication.com', 'https://fundingchoicesmessages.google.com', 'https://*.adtrafficquality.google'],
  'frame-src': ['https://pagead2.googlesyndication.com', 'https://fundingchoicesmessages.google.com', 'https://googleads.g.doubleclick.net', 'https://tpc.googlesyndication.com', 'https://*.adtrafficquality.google', 'https://www.google.com'],
};

export function withAdsense(html) {
  if (!html.includes('</head>') || !html.includes('</main>')) throw new Error('the page has no </head> or </main>');
  return html.replace('</head>', () => `${AD_SCRIPT}</head>`).replace('</main>', () => `${REVOKE}</main>`);
}

export function withAdHosts(policy) {
  const directives = policy.split(';').map((d) => d.trim()).filter(Boolean);
  for (const [name, hosts] of Object.entries(AD_HOSTS)) {
    const i = directives.findIndex((d) => d.startsWith(`${name} `));
    if (i < 0) directives.push(`${name} ${hosts.join(' ')}`);
    else directives[i] = `${directives[i].replace(/ 'none'$/, '')} ${hosts.join(' ')}`;
  }
  return directives.join('; ');
}
