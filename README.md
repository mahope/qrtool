# QR Tool - Professionel QR-Kode Generator

En moderne, funktionsrig QR-kode generator med avancerede tilpasningsmuligheder. Hostet på [QRTool.dk](https://qrtool.dk)

Lavet af [Mahoje](https://mahoje.dk)

## ✨ Features

### 🎨 Design & Tilpasning
- **Farvetilpasning**: Vælg custom farver for både QR-koden og baggrunden
- **Transparent Baggrund**: Support for transparent baggrund (PNG/SVG)
- **QR-kode Stilarter**: Vælg mellem standard firkanter, afrundede hjørner eller prikker
- **Multiple Størrelser**: 256px, 512px, 1024px, 2048px
- **Fejlkorrektion**: Vælg mellem 4 niveauer (L, M, Q, H)
- **Multiple Formater**: PNG, JPG, SVG, WebP

### 📱 Specialiserede QR-kode Typer
- **📝 Tekst/URL**: Standard QR-koder med tekst eller URLs
- **📶 WiFi**: Generer QR-koder til WiFi login (SSID, password, encryption)
- **👤 vCard**: Digitale visitkort med kontaktinfo
- **✉️ Email**: Forudfyldte email beskeder
- **💬 SMS**: Pre-written SMS beskeder
- **📅 Kalender**: iCalendar events til kalendere

### 🚀 Produktivitet
- **Introduktion på anmodning**: Vælg "Sådan virker det" (engelsk: "How it works") under Generer for at starte turen. Esc lukker og returnerer fokus til knappen. `onboarding-done` gemmer, at turen er set.
- **📦 Batch Generering**: Generer flere QR-koder på én gang og download som ZIP
- **📜 Historik**: Automatisk gem dine seneste 20 QR-koder med localStorage
- **⚡ Live Preview**: Se din QR-kode i real-time
- **🔄 Auto-generering**: QR-koden opdateres automatisk mens du skriver
- **⌨️ Keyboard Shortcuts**: Tryk Enter for at generere
- **🌓 Dark/Light Mode**: Toggle mellem mørk og lys tema

## 🚀 Kom i gang

1. Åben `index.html` i din browser
2. Vælg QR-kode type (Tekst, WiFi, vCard, etc.)
3. Udfyld den nødvendige information
4. Tilpas design efter behov (farver, stil, logo)
5. Klik "Generer QR-kode" eller vent på auto-generering
6. Klik "Download" for at gemme

## 🎨 Indstillinger

### QR-kode Typer

#### WiFi QR-koder
Generer QR-koder som automatisk forbinder til WiFi netværk når de scannes:
- Netværksnavn (SSID)
- Adgangskode
- Krypteringstype (WPA/WPA2, WEP, Åben)
- Skjult netværk support

#### vCard (Digital Visitkort)
Gem kontaktinfo direkte til kontakter ved scanning:
- Navn
- Organisation & titel
- Telefon & email
- Hjemmeside
- Adresse

#### Email & SMS
Pre-written beskeder:
- Email: Modtager, emne, besked
- SMS: Telefonnummer, besked

#### Kalender Events
iCalendar events der kan tilføjes direkte til kalender:
- Begivenhedsnavn
- Lokation
- Start & slut tidspunkt
- Beskrivelse

### Farver & Design
- **QR-kode farve**: Vælg farven på selve QR-koden
- **Baggrundsfarve**: Vælg baggrundsfarven (deaktiveret hvis transparent)
- **Stil**: Standard firkanter, afrundede hjørner eller prikker

### Størrelse
- 256×256px (Lille) - Til web og mobil
- 512×512px (Medium) - Standard størrelse
- 1024×1024px (Stor) - Til print
- 2048×2048px (Meget stor) - Høj opløsning

### Fejlkorrektion
Højere fejlkorrektion betyder at QR-koden kan læses selvom den er delvist beskadiget:
- **Lav (L)**: ~7% fejlkorrektion
- **Medium (M)**: ~15% fejlkorrektion - Anbefalet for de fleste
- **Høj (Q)**: ~25% fejlkorrektion
- **Meget høj (H)**: ~30% fejlkorrektion - Brug til udendørs eller print

### Filformater
- **PNG**: Bedst til web, support for transparent baggrund
- **JPG**: Mindre filstørrelse, ingen transparent baggrund
- **SVG**: Vektorbaseret, perfekt skalering, bedst til print
- **WebP**: Moderne format med god kompression

## 📦 Batch Generering

Generer flere QR-koder på én gang:
1. Klik på "Batch Generering" sektionen
2. Indtast URLs/tekster (én per linje)
3. Maksimalt 100 QR-koder ad gangen
4. Download alle som en ZIP fil
5. Hver QR-kode navngives automatisk (qr-1, qr-2, etc.)

## 📜 Historik

QR Tool husker dine seneste 20 genererede QR-koder:
- Automatisk gem til localStorage
- Se type-ikon for hver QR-kode
- Genindlæs tidligere QR-koder med ét klik
- Slet individuelle eller hele historikken

> **Advarsel om tredjepartsscripts:** Historikken ligger i localStorage, og siden viser det, brugeren skriver, i DOM'en. Et script som `adsbygoogle.js` kører på sidens oprindelse og kan læse begge dele. Siderne indlæser AdSense-scriptet (se "Annoncer og samtykke" nedenfor), og sidernes analytics-scripts (Plausible fra `analytics.holstjensen.eu` og Umami fra `stats.mahoje.dk/s.js`) kører også på sidens oprindelse og kan teknisk læse det samme. Derfor skal analytics forblive selvhostet og betroet af Mahope, og privatlivspolitikken skal vurderes igen, før der tilføjes annonceenheder på sider med QR-indhold.

## 📁 Projektstruktur

```
qr-code-generator/
├── index.html      # Hovedfil med HTML struktur
├── style.css       # Styling og layout
├── app.js          # JavaScript funktionalitet
├── package.json    # NPM dependencies
└── README.md       # Denne fil
```

Bibliotekerne i `lib/` (QR-generator, jsQR og JSZip) er kopieret ind i projektet og er ikke npm-afhængigheder. Version, kilde og licens står i `docs/vendored-libraries.md`.

## 🛠️ Teknologier

- **QRCode.js**: QR-kode generering
- **JSZip**: Batch generation med ZIP download
- **Vanilla JavaScript**: Ingen frameworks påkrævet
- **Modern CSS**: Grid, Flexbox, Custom Properties
- **Responsive Design**: Fungerer på alle skærmstørrelser
- **localStorage**: Historik og tema præferencer

## 💡 Tips

- Brug højere fejlkorrektion hvis QR-koden skal printes eller bruges udendørs
- SVG format er bedst til print da det skalerer perfekt
- PNG med transparent baggrund er ideelt til at placere på forskellige baggrunde
- Større størrelser giver bedre scanbarhed på afstand
- WiFi QR-koder virker på de fleste moderne smartphones
- vCard QR-koder gemmer automatisk til kontakter ved scanning

## 🔍 SEO & Metadata

See [issue #5 SEO plan and remaining work](docs/seo-plan-issue-5.md) for the
implementation audit, measurement procedure and approval boundaries.

Siden er fuldt optimeret til SEO med:
- Comprehensive meta tags (title, description, keywords)
- Open Graph tags til social media
- Twitter Card support
- Schema.org structured data
- Canonical URL
- Responsive meta viewport
- Dansk sprog optimering

## 📱 Browser Support

- Chrome/Edge: ✅ Fuld support
- Firefox: ✅ Fuld support
- Safari: ✅ Fuld support
- Opera: ✅ Fuld support
- Mobile browsers: ✅ Fuld support

WebP format kan have begrænset support i ældre browsere.

## 🚀 Performance

- Lazy loading af QR-kode generering
- Debounced auto-generation (1s delay)
- Efficient canvas rendering
- Optimized SVG generation
- LocalStorage caching

## 📄 Licens

Open source - brug frit!

## 👨‍💻 Udviklet af

[Mahoje](https://mahoje.dk) - Webudvikling og digitale løsninger

---

**QRTool.dk** - Din professionelle QR-kode generator 🚀

## Besøgsstatistik

Plausible og Umami kører side om side på de samme 26 sider. Begge drives af Mahope på egne servere i EU uden cookies eller lagring af persondata. Der sendes ingen brugerdefinerede events eller indtastet/scannet QR-indhold. Scannerens handlinger testes mod begge trackere. `npm test` bygger sitet og kontrollerer også analytics-tags i kilde- og buildfiler samt CSP i nginx og Apache.

## Annoncer og samtykke (Google AdSense)

Alle offentlige sider (undtagen `offline.html`) har AdSense-scriptet (`adsbygoogle.js?client=ca-pub-1902871361369866`) i `<head>`. Der er endnu ingen annonceenheder (`ins.adsbygoogle`). `ads.txt` ligger i roden og serveres som `text/plain`.

Samtykke i EØS, Storbritannien og Schweiz leveres af Googles egen certificerede CMP, "Privatliv og meddelelser", som slås til i AdSense (Privatliv og meddelelser) og indlæses gennem det samme script. Sitet har ingen egen samtykkeløsning: det gamle, ubrugte cookiebanner på forsiderne er fjernet. Et ikke-certificeret banner (fx vanilla-cookieconsent) er ikke nok til annoncer.

`nginx.conf` tillader Googles værter i `script-src`, `connect-src`, `img-src` og `frame-src` (både den håndhævede CSP og report-only-politikken). Efter ændringer i AdSense: åbn en side med DevTools og tjek, at ingen Google-anmodninger blokeres, og at `/csp-report` ikke logger nye Google-værter. Allowlisten følger Googles CSP-vejledning (inkl. `*.adtrafficquality.google`, `fonts.googleapis.com` og `fonts.gstatic.com`) og står også i `.htaccess`. `frame-src` omfatter også `pagead2.googlesyndication.com`, fordi `adsbygoogle.js` åbner sine egne frames dér (`zrt_lookup.html` og `pagead/ads`). `scripts/csp-audit.mjs` stubber `pagead2.googlesyndication.com` med et tomt script og tester derfor ikke Googles kæde.

Den rigtige Google-kæde testes med `npm run verify-cmp` (efter `npm run build`). Scriptet serverer den lokale `dist/` som `https://qrtool.dk` i en frisk Chromium-profil med begge CSP-headere fra `nginx.conf`. Alle Google-anmodninger går til det rigtige net, så Google ser sitets rigtige domæne, og der skal ikke deployes først. Scriptet kontrollerer, at dialogen vises, at "Samtykke" gemmes, at valget holder efter genindlæsning, at knappen på politiksiden åbner dialogen igen, at "Giv ikke samtykke" gemmes, og at det ændrede valg holder efter genindlæsning. Håndhævede CSP-blokeringer giver også fejl. `npm run verify-cmp -- --page /en/privacy-policy` tester den engelske side, og `-- --live` tester det rigtige qrtool.dk efter en deploy. Dialogen vises kun for besøgende i EØS, Storbritannien og Schweiz, så kør scriptet derfra. `test/verify-cmp.test.js` kører scriptet mod en falsk CMP, så `npm test` kontrollerer, at trinene både kan bestå og fejle.

Status 22. december 2026, kørt fra Tyskland på den danske og den engelske politikside: Google udleverer ingen samtykkedialog til qrtool.dk. `adsbygoogle.js` indlæses og laver annonceanmodninger, men henter aldrig beskeden fra `fundingchoicesmessages.google.com`, og `__tcfapi` findes ikke. Så længe det er tilfældet, er samtykke og tilbagetrækning ikke verificeret, og AdSense-versionen bør ikke gå i drift. Beskeden skal udgives i AdSense under Privatliv og meddelelser (europæisk forordning) for qrtool.dk, og sitet skal være godkendt dér. Slå "Giv ikke samtykke" til i beskeden, ellers stopper scriptet ved det trin. Kør derefter `npm run verify-cmp` igen, også med `-- --page /en/privacy-policy`.

Tilbagetrækning af samtykke: politiksiderne har en "Privatlivsindstillinger"-knap, der kalder `googlefc.showRevocationMessage()`. Knappen vises først, når Google melder `CONSENT_API_READY`, og funktionen er tilgængelig. Politiksiderne forklarer også, hvordan man sletter cookies, hvis dialogen ikke åbner. Google tilføjer selv et link til at trække samtykke tilbage på godkendte sites, hvor den europæiske samtykkedialog vises. Bemærk, at `adsbygoogle.js` kører i førsteparts-kontekst og teknisk kan læse DOM og localStorage (inkl. QR-historikken). Overvej det, før der tilføjes annonceenheder eller Auto ads på generatorsiderne.

Privatliv: indtastet QR-indhold står aldrig i URL, hash eller query, og `test/privacy-claim.test.js` kontrollerer netværkskald og statistik i QR Tools egen kode. Testen dækker ikke scripts, der leveres af tredjepart. Privatlivs- og cookiepolitikken (DA og EN) nævner AdSense og Googles samtykkedialog og er dateret 20. november 2026.

## Canvas regression tests

Run `npm test` to build the site and run the suite. The raster decoding test uses
an installed Chrome (`google-chrome` by default; override with `CHROME_BIN`). It
renders real antialiased circles and rounded cells and decodes raw pixels with the
bundled jsQR, covering four sizes and four payloads on both rendering paths.
No additional npm packages are needed.

Canvas cells use rounded integer boundaries, including the four-module quiet
zone. The two `moduleBounds` helpers are checked for equality to avoid adding a
script dependency to every page. Curved canvas styles keep finder and alignment
patterns solid for scanner detection. SVG rendering is unchanged.
