# QR Tool - Professionel QR-Kode Generator

Gratis QR-kode generator og -scanner til alle, der skal lave koder til fx WiFi, visitkort eller print. Selve sitet er statisk: alt genereres og læses i browseren. Dansk i roden, engelsk i `en/`. Hostet på [QRTool.dk](https://qrtool.dk).

Lavet af [Mahoje](https://mahoje.dk)

## ✨ Features

- **Typer på forsiden:** Tekst/URL, WiFi, vCard, Email, SMS, Kalender, Lokation, Betaling, Social, App, Telefon og Anmeldelse. Seks af dem (tekst, WiFi, vCard, email, SMS, kalender) har også en selvstændig side.
- **Design:** farver, transparent baggrund, firkanter/afrundet/prikker, logo, fejlkorrektion L/M/Q/H.
- **Download:** PNG, JPG, SVG, WebP og PDF, 256-2048 px eller en valgfri printstørrelse i mm.
- **Batch:** op til 100 koder som ZIP eller print-ark i PDF, evt. importeret fra CSV.
- **Scanner:** `/scan-qr-kode` læser koder fra kamera eller billede.
- **Dynamiske koder (betalt):** skift linket efter tryk og tæl scanninger. Kører som en selvstændig tjeneste i `service/`, se [docs/dynamic-codes.md](docs/dynamic-codes.md).
- **Historik (tilvalg), lys/mørk tema og PWA** med offline-side.

Brugen er beskrevet i [docs/features.md](docs/features.md).

## 🚀 Kom i gang

Du skal bruge Node.js 24 (den version CI kører med) og npm. `engines` i `package.json` (`>=14`) er ikke retvisende, fordi udviklingsværktøjerne kræver en nyere Node. Testene bruger desuden en installeret Chrome.

```bash
npm ci
npm start   # serverer repo-roden på http://localhost:8080 og prøver at åbne en browser
```

Siderne henviser til filer med absolutte stier (`/lib/...`), så brug en server frem for at åbne `index.html` direkte fra disken.

Sitet har ingen database, ingen migrationer og ingen `.env`-fil, og det læser ingen miljøvariabler (tjenesten i `service/` gør, se [docs/dynamic-codes.md](docs/dynamic-codes.md)). Disse er valgfrie og bruges kun af test- og kvalitetsværktøjerne:

| Variabel | Formål |
|---|---|
| `CHROME_BIN` | Chrome til raster-testen (standard: `google-chrome`) |
| `QUALITY_CHROME` | Chrome til `npm run quality`, CSP-audit og browsertesten af lazy loading |
| `CHROME_PATH` | Bruges, hvis `QUALITY_CHROME` ikke er sat |
| `QUALITY_CONCURRENCY` | Antal samtidige sider i kvalitetsjobbet (standard: 4) |
| `CI` | Gør manglende browser til en fejl i stedet for et spring over, og starter Chrome uden sandbox |

## 🧰 Kommandoer

| Kommando | Hvad den gør |
|---|---|
| `npm start` | Lokal server på port 8080 |
| `npm run build` | Sletter og genopbygger `dist/`, minificerer og stempler cache-busting-token |
| `npm run lint` | oxlint på egen kode (fillisten står i `package.json`; føj nye filer til der) |
| `npm test` | Bygger (`pretest`) og kører `node --test` |
| `npm run quality` | axe, vandret overløb og Lighthouse mod `dist/`. Kør `npm run build` først. Se [docs/quality-ci.md](docs/quality-ci.md) |
| `npm run verify-cmp` | Tester Googles samtykkedialog mod den rigtige Google-kæde. Kør `npm run build` først. Se "Annoncer og samtykke" nedenfor |
| `node scripts/csp-audit.mjs` | Kører sitet i Chromium med begge CSP'er. Se [docs/csp.md](docs/csp.md) |
| `node scripts/update-sitemap-lastmod.js` | Sætter `<lastmod>` i `sitemap.xml` ud fra git-historikken (`--check` tjekker kun) |

Der er intet typecheck; koden er ren JavaScript.

## 📜 Historik

Historik gemmes kun, når brugeren slår det til, og valget nulstilles ved hver sidevisning. De seneste 20 koder gemmes i browserens localStorage (favoritter tæller ikke med i de 20), med indholdet afkortet til 200 tegn. Det kan omfatte fx WiFi-koder.

- Genindlæs tidligere QR-koder med ét klik
- Slet individuelle eller hele historikken

> **Advarsel om tredjepartsscripts:** Historikken ligger i localStorage, og siden viser det, brugeren skriver, i DOM'en. Et script som `adsbygoogle.js` kører på sidens oprindelse og kan læse begge dele. Siderne indlæser AdSense-scriptet (se "Annoncer og samtykke" nedenfor), og sidernes analytics-script (Umami fra `stats.mahoje.dk/s.js`) kører også på sidens oprindelse og kan teknisk læse det samme. Derfor skal analytics fortsat drives af Mahope på egne servere, og privatlivspolitikken skal vurderes igen, før der tilføjes annonceenheder på sider med QR-indhold. Privacy-testen (`test/privacy-claim.test.js`) fanger ikke et nyt eksternt script: den tjekker kun inline-scripts, `app.js`, `sw.js` og `lib/` og springer `<script src=...>` over.

## 📁 Projektstruktur

```
index.html, *-qr-kode.html   Forside og en side pr. QR-type
scan-qr-kode.html            Scanner
priser.html                  Priser og vilkår for dynamiske koder
service/                     Tjenesten bag dynamiske koder: login, betaling, omdirigering
app.js                       Forsidens logik: faner, tegning, logo, batch, historik, tema
style.css, fonts/            Fælles udseende (se docs/design.md)
lib/qr-page.js               Fælles logik for QR-type-undersiderne
lib/qr-scan.js               Scannerens logik
lib/*.js (øvrige)            Kopierede tredjepartsbiblioteker
en/                          Engelsk spejl
guides/                      Danske guider (engelske i en/guides/)
sw.js, manifest.json         Service worker og PWA
build.js, build-version.js   Build til dist/
scripts/, test/              Værktøjer og tests
og-images.js                 Generator til delingsbillederne (kræver rsvg-convert)
nginx.conf, Dockerfile       Produktion
```

Dataflow på sitet (intet sendes til en server):

```
formular ──> app.js / lib/qr-page.js ──> lib/qrcode.js ──> canvas/SVG ──> download
                                                             └─> kontrol med lib/jsQR.min.js
kamera/billede ──> lib/qr-scan.js ──> lib/jsQR.min.js ──> tekst på siden
```

`jsQR` og `JSZip` hentes på forsiden først, når de skal bruges. Bibliotekerne i `lib/` er ikke npm-afhængigheder; version, kilde og licens står i [docs/vendored-libraries.md](docs/vendored-libraries.md).

`build.js` kopierer kun filerne i sin `copyItems`-liste. **En ny side eller fil i roden skal føjes til listen**, ellers kommer den ikke med i produktion. Ændrer du UI-tekst, så ret både den danske side og `en/`-udgaven.

## 🚢 Deploy og drift

Et push til `master` får Dokploy til at bygge `Dockerfile` (Node bygger `dist/`, nginx serverer den på port 80) og udrulle til qrtool.dk. Der er intet health-endepunkt; tjek roden med `curl -fsI https://qrtool.dk/`. Se [DEPLOYMENT.md](DEPLOYMENT.md) for CI, headers, CSP og manuelle trin.

## 📚 Dokumentation

- [docs/features.md](docs/features.md): hvad brugeren kan, type for type
- [DEPLOYMENT.md](DEPLOYMENT.md): build, CI, udrulning og drift
- [docs/dynamic-codes.md](docs/dynamic-codes.md): tjenesten bag dynamiske koder
- [docs/csp.md](docs/csp.md): Content Security Policy og rapportloggen
- [docs/quality-ci.md](docs/quality-ci.md): kvalitetsbudgetter i CI
- [docs/design.md](docs/design.md): designtokens og UI-regler
- [docs/vendored-libraries.md](docs/vendored-libraries.md): biblioteker i `lib/`
- [docs/seo-plan-issue-5.md](docs/seo-plan-issue-5.md): SEO-plan og resterende arbejde
- [docs/plan-arkiv.md](docs/plan-arkiv.md): historik over gennemførte opgaver
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md), [BACKLOG.md](BACKLOG.md) og [PRODUCTION-READY.md](PRODUCTION-READY.md): plan, idéliste og en ældre tjekliste (øjebliksbilleder, ikke nødvendigvis ajour)
- [CLAUDE.md](CLAUDE.md): regler for ændringer i repoet

## 📄 Licens

Open source - brug frit! (`package.json` angiver MIT.)

## 👨‍💻 Udviklet af

[Mahoje](https://mahoje.dk) - Webudvikling og digitale løsninger

---

**QRTool.dk** - Din professionelle QR-kode generator 🚀

## Besøgsstatistik

Alle 28 sider med statistik bruger Umami (selvhostet af Mahope på `stats.mahoje.dk` i EU, ingen cookies, ingen persondata). Hver side har samme lille inline-script, der skærer sidens URL ned til stien plus `utm_*` og `ref` før noget sendes (`data-before-send="umamiBeforeSend"`), og som kun sender to events: `Outbound Link: Click` og `File Download` med `url` (kun oprindelse og sti), samme navne som i den importerede historik. Der sendes aldrig indtastet eller scannet QR-indhold; scannerens handlinger testes mod trackeren. `npm test` bygger sitet og kontrollerer analytics-tags i kilde- og buildfiler, scriptets opførsel og CSP i nginx og Apache.

## Annoncer og samtykke (Google AdSense)

Alle offentlige sider (undtagen `offline.html`) har AdSense-scriptet (`adsbygoogle.js?client=ca-pub-1902871361369866`) i `<head>`. Der er endnu ingen annonceenheder (`ins.adsbygoogle`). `ads.txt` ligger i roden og serveres som `text/plain`.

Samtykke i EØS, Storbritannien og Schweiz leveres af Googles egen certificerede CMP, "Privatliv og meddelelser", som slås til i AdSense (Privatliv og meddelelser) og indlæses gennem det samme script. Sitet har ingen egen samtykkeløsning: det gamle, ubrugte cookiebanner på forsiderne er fjernet. Et ikke-certificeret banner (fx vanilla-cookieconsent) er ikke nok til annoncer.

`nginx.conf` tillader Googles værter i `script-src`, `connect-src`, `img-src` og `frame-src` (både den håndhævede CSP og report-only-politikken). Efter ændringer i AdSense: åbn en side med DevTools og tjek, at ingen Google-anmodninger blokeres, og at `/csp-report` ikke logger nye Google-værter. Allowlisten følger Googles CSP-vejledning (inkl. `*.adtrafficquality.google`, `fonts.googleapis.com` og `fonts.gstatic.com`) og står også i `.htaccess`. `frame-src` omfatter også `pagead2.googlesyndication.com`, fordi `adsbygoogle.js` åbner sine egne frames dér (`zrt_lookup.html` og `pagead/ads`). `scripts/csp-audit.mjs` stubber `pagead2.googlesyndication.com` med et tomt script og tester derfor ikke Googles kæde.

Den rigtige Google-kæde testes med `npm run verify-cmp` (efter `npm run build`). Scriptet serverer den lokale `dist/` som `https://qrtool.dk` i en frisk Chromium-profil med begge CSP-headere fra `nginx.conf`. Alle Google-anmodninger går til det rigtige net, så Google ser sitets rigtige domæne, og der skal ikke deployes først. Scriptet kontrollerer, at dialogen vises, at "Samtykke" gemmes, at valget holder efter genindlæsning, at knappen på politiksiden åbner dialogen igen, at "Giv ikke samtykke" gemmes, og at det ændrede valg holder efter genindlæsning. Håndhævede CSP-blokeringer giver også fejl. `npm run verify-cmp -- --page /en/privacy-policy` tester den engelske side, og `-- --live` tester det rigtige qrtool.dk efter en deploy. Dialogen vises kun for besøgende i EØS, Storbritannien og Schweiz, så kør scriptet derfra. `test/verify-cmp.test.js` kører scriptet mod en falsk CMP, så `npm test` kontrollerer, at trinene både kan bestå og fejle.

Status 20. december 2026, kørt fra Tyskland: Google udleverer ingen samtykkedialog til qrtool.dk. `adsbygoogle.js` indlæses og laver annonceanmodninger, men henter aldrig beskeden fra `fundingchoicesmessages.google.com`, og `__tcfapi` findes ikke. Så længe det er tilfældet, er samtykke og tilbagetrækning ikke verificeret, og AdSense-versionen bør ikke gå i drift. Beskeden skal udgives i AdSense under Privatliv og meddelelser (europæisk forordning) for qrtool.dk, og sitet skal være godkendt dér. Slå "Giv ikke samtykke" til i beskeden, ellers stopper scriptet ved det trin. Kør derefter `npm run verify-cmp` igen, også med `-- --page /en/privacy-policy`.

Tilbagetrækning af samtykke: politiksiderne har en "Privatlivsindstillinger"-knap, der kalder `googlefc.showRevocationMessage()`. Knappen vises først, når Google melder `CONSENT_API_READY`, og funktionen er tilgængelig. Politiksiderne forklarer også, hvordan man sletter cookies, hvis dialogen ikke åbner. Google tilføjer selv et link til at trække samtykke tilbage på godkendte sites, hvor den europæiske samtykkedialog vises. Bemærk, at `adsbygoogle.js` kører i førsteparts-kontekst og teknisk kan læse DOM og localStorage (inkl. QR-historikken). Overvej det, før der tilføjes annonceenheder eller Auto ads på generatorsiderne.

Privatliv: indtastet QR-indhold står aldrig i URL, hash eller query, og `test/privacy-claim.test.js` kontrollerer netværkskald og statistik i QR Tools egen kode. Testen dækker ikke scripts, der leveres af tredjepart. Privatlivs- og cookiepolitikken (DA og EN) nævner AdSense og Googles samtykkedialog og har en dato øverst. Ret datoen på begge sprog, når indholdet ændres.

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
