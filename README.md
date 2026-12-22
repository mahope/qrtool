# QR Tool - Professionel QR-Kode Generator

Gratis QR-kode generator og -scanner til alle, der skal lave koder til fx WiFi, visitkort eller print. Et statisk website uden backend: alt genereres og læses i browseren. Dansk i roden, engelsk i `en/`. Hostet på [QRTool.dk](https://qrtool.dk).

Lavet af [Mahoje](https://mahoje.dk)

## ✨ Features

- **Typer på forsiden:** Tekst/URL, WiFi, vCard, Email, SMS, Kalender, Lokation, Betaling, Social, App, Telefon og Anmeldelse. Seks af dem (tekst, WiFi, vCard, email, SMS, kalender) har også en selvstændig side.
- **Design:** farver, transparent baggrund, firkanter/afrundet/prikker, logo, fejlkorrektion L/M/Q/H.
- **Download:** PNG, JPG, SVG, WebP og PDF, 256-2048 px eller en valgfri printstørrelse i mm.
- **Batch:** op til 100 koder som ZIP eller print-ark i PDF, evt. importeret fra CSV.
- **Scanner:** `/scan-qr-kode` læser koder fra kamera eller billede.
- **Historik (tilvalg), lys/mørk tema og PWA** med offline-side.

Brugen er beskrevet i [docs/features.md](docs/features.md).

## 🚀 Kom i gang

Du skal bruge Node.js 24 (den version CI kører med) og npm. `engines` i `package.json` (`>=14`) er ikke retvisende, fordi udviklingsværktøjerne kræver en nyere Node. Testene bruger desuden en installeret Chrome.

```bash
npm ci
npm start   # serverer repo-roden på http://localhost:8080 og prøver at åbne en browser
```

Siderne henviser til filer med absolutte stier (`/lib/...`), så brug en server frem for at åbne `index.html` direkte fra disken.

Der er ingen database, ingen migrationer og ingen `.env`-fil. Selve sitet læser ingen miljøvariabler. Disse er valgfrie og bruges kun af test- og kvalitetsværktøjerne:

| Variabel | Formål |
|---|---|
| `CHROME_BIN` | Chrome til raster-testen (standard: `google-chrome`) |
| `QUALITY_CHROME` | Chrome til `npm run quality`, CSP-audit og browsertestene af lazy loading (standard: Playwrights egen Chromium) |
| `CHROME_PATH` | Bruges, hvis `QUALITY_CHROME` ikke er sat |
| `QUALITY_CONCURRENCY` | Antal samtidige sider i kvalitetsjobbet (standard: 4) |
| `CI` | Gør manglende browser til en fejl i stedet for et spring over, og starter Chrome uden sandbox |

## 🧰 Kommandoer

| Kommando | Hvad den gør |
|---|---|
| `npm start` | Lokal server på port 8080 |
| `npm run build` | Sletter og genopbygger `dist/`, minificerer og stempler cache-busting-token |
| `npm run lint` | oxlint på egen kode (fillisten står i `package.json`; føj nye filer til der) |
| `npm test` | Bygger (`pretest`) og kører `node --test`. Fire tests kræver en Chrome, se [Canvas and browser tests](#canvas-and-browser-tests) |
| `npm run quality` | axe, vandret overløb og Lighthouse mod `dist/`. Kør `npm run build` først. Se [docs/quality-ci.md](docs/quality-ci.md) |
| `node scripts/csp-audit.mjs` | Kører sitet i Chromium med begge CSP'er. Se [docs/csp.md](docs/csp.md) |
| `node scripts/update-sitemap-lastmod.js` | Sætter `<lastmod>` i `sitemap.xml` ud fra git-historikken (`--check` tjekker kun) |

Der er intet typecheck; koden er ren JavaScript.

## 📜 Historik

Historik gemmes kun, når brugeren slår det til, og valget nulstilles ved hver sidevisning. De seneste 20 koder gemmes i browserens localStorage (favoritter tæller ikke med i de 20), med indholdet afkortet til 200 tegn. Det kan omfatte fx WiFi-koder.

- Genindlæs tidligere QR-koder med ét klik
- Slet individuelle eller hele historikken

> **Advarsel om tredjepartsscripts:** Historikken ligger i localStorage, og siden viser det, brugeren skriver, i DOM'en. Et script som `adsbygoogle.js` kører på sidens oprindelse og kan læse begge dele. I dag indlæser ingen side et annoncescript, men sidernes analytics-script (Umami fra `stats.mahoje.dk/s.js`) kører også på sidens oprindelse og kan teknisk læse det samme. Derfor skal det fortsat drives af Mahope på egne servere. Tilføjes et annoncescript (fx AdSense), skal det ikke køre på sider med QR-indhold, før privatlivspolitikken og påstanden på forsiden om, at det indtastede aldrig forlader browseren (`test/privacy-claim.test.js`), er vurderet igen. Privacy-testen fanger ikke et nyt eksternt script: den tjekker kun inline-scripts, `app.js`, `sw.js` og `lib/` og springer `<script src=...>` over, så et tilføjet `adsbygoogle.js` gør ikke CI rødt af sig selv.

## 📁 Projektstruktur

```
index.html, *-qr-kode.html   Forside og en side pr. QR-type
scan-qr-kode.html            Scanner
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

Dataflow (intet sendes til en server):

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

Alle 26 sider bruger Umami (selvhostet af Mahope på `stats.mahoje.dk` i EU, ingen cookies, ingen persondata). Hver side har samme lille inline-script, der skærer sidens URL ned til stien plus `utm_*` og `ref` før noget sendes (`data-before-send="umamiBeforeSend"`), og som kun sender to events: `Outbound Link: Click` og `File Download` med `url` (kun oprindelse og sti), samme navne som i den importerede historik. Der sendes aldrig indtastet eller scannet QR-indhold; scannerens handlinger testes mod trackeren. `npm test` bygger sitet og kontrollerer analytics-tags i kilde- og buildfiler, scriptets opførsel og CSP i nginx og Apache.


## Canvas and browser tests

Run `npm test` to build the site and run the suite. The raster decoding test uses
an installed Chrome (`google-chrome` by default; override with `CHROME_BIN`). It
renders real antialiased circles and rounded cells and decodes raw pixels with the
bundled jsQR, covering four sizes and four payloads on both rendering paths.
No additional npm packages are needed.

Three more tests start a browser through Playwright: the CSP audit in
`test/csp-report-only.test.js` and the two tests in `test/lazy-libs-browser.test.js`.
They ignore `CHROME_BIN` and use `QUALITY_CHROME`, then `CHROME_PATH`, then the
Chromium revision Playwright expects. If none is usable, they are skipped locally,
but with `CI` set they fail with "Executable doesn't exist". Either way, the CSP
audit's two negative controls are skipped too. To run everything with an installed
Chrome:

```bash
QUALITY_CHROME="$(command -v google-chrome)" npm test
```

When you report test results, include the command, the skipped count and which
Chrome was used; the pass and fail counts cannot be reproduced without them.

Canvas cells use rounded integer boundaries, including the four-module quiet
zone. The two `moduleBounds` helpers are checked for equality to avoid adding a
script dependency to every page. Curved canvas styles keep finder and alignment
patterns solid for scanner detection. SVG rendering is unchanged.
