# QR Tool - Professionel QR-Kode Generator

Gratis QR-kode generator og -scanner til alle, der skal lave koder til fx WiFi, visitkort eller print. Selve sitet er statisk: alt genereres og læses i browseren. Dansk i roden, engelsk i `en/`. Hostet på [QRTool.dk](https://qrtool.dk).

Lavet af [Mahoje](https://mahoje.dk)

## ✨ Features

- **Typer på forsiden:** Link/tekst, WiFi, visitkort, e-mail, SMS, kalender, sted, betaling, sociale medier, app, opkald og anmeldelse. De første seks har også en selvstændig side med samme værktøj.
- **Live:** koden tegnes, mens man skriver. Før det vises et eksempel, som ikke kan hentes.
- **Udseende:** farver, transparent baggrund, firkanter/afrundet/prikker, tekst under koden, logo, fejlkorrektion L/M/Q/H.
- **Download:** PNG, JPG, SVG, WebP og PDF, 256-2048 px eller en valgfri printstørrelse i mm.
- **Batch:** op til 100 koder som ZIP eller print-ark i PDF, evt. importeret fra CSV.
- **Scanner:** `/scan-qr-kode` læser koder fra kamera eller billede.
- **Dynamiske koder (betalt):** skift linket efter tryk og tæl scanninger. Kører som en selvstændig tjeneste i `service/`, se [docs/dynamic-codes.md](docs/dynamic-codes.md). Tjenesten kan også tjekke links, som appen scanner, hos Google Web Risk (slukket som udgangspunkt). Sitets egen scanner sender intet.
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
| `QUALITY_CHROME` | Chrome til `npm run quality`, CSP-audit og browsertestene af lazy loading, tastatur og tjenestens tekstombrydning |
| `CHROME_PATH` | Bruges, hvis `QUALITY_CHROME` ikke er sat |
| `QUALITY_CONCURRENCY` | Antal samtidige sider i kvalitetsjobbet (standard: 4) |
| `CI` | Gør manglende browser til en fejl i stedet for et spring over, og starter Chrome uden sandbox |

## 🧰 Kommandoer

| Kommando | Hvad den gør |
|---|---|
| `npm start` | Lokal server på port 8080 |
| `npm run build` | Sletter og genopbygger `dist/`, minificerer og stempler cache-busting-token |
| `npm run lint` | oxlint på egen kode (fillisten står i `package.json`; føj nye filer til der); advarsler får kommandoen til at fejle |
| `npm test` | Bygger (`pretest`) og kører `node --test`. Nogle tests kræver en Chrome, se [Canvas and browser tests](#canvas-and-browser-tests) |
| `node --test test/service-*.test.js` | Kun testene, hvis filnavn begynder med `service-` (kræver ikke build) |
| `node --test $(ls test/*.test.js \| grep -v /service-)` | Resten af testene. Kør `npm run build` først |
| `npm run quality` | axe, vandret overløb og Lighthouse mod `dist/`. Kør `npm run build` først. Se [docs/quality-ci.md](docs/quality-ci.md) |
| `node scripts/site-shell.js` | Skriver menu, værktøj og bund ind i alle HTML-sider (`--check` tjekker kun). Se [docs/design.md](docs/design.md) |
| `node scripts/csp-audit.mjs` | Kører sitet i Chromium med begge CSP'er. Se [docs/csp.md](docs/csp.md) |
| `node scripts/update-sitemap-lastmod.js` | Sætter `<lastmod>` i `sitemap.xml` ud fra git-historikken (`--check` tjekker kun) |

`node --test` uden filnavne tæller også hjælpefilerne i `test/helpers/` med, så de to deltests giver tilsammen færre tests end `npm test`. Skriv den præcise kommando sammen med resultatet, når du angiver testtal i en PR eller rapport.

Der er intet typecheck; koden er ren JavaScript.

## 📜 Historik

Historik gemmes kun, når brugeren slår det til, og valget nulstilles ved hver sidevisning. De seneste 20 koder gemmes i browserens localStorage (favoritter tæller ikke med i de 20), med indholdet afkortet til 200 tegn. Det kan omfatte fx WiFi-koder.

- Genindlæs tidligere QR-koder med ét klik
- Slet individuelle eller hele historikken

> **Advarsel om tredjepartsscripts:** Historikken ligger i localStorage, og siden viser det, brugeren skriver, i DOM'en. Et script som `adsbygoogle.js` kører på sidens oprindelse og kan læse begge dele. I dag indlæser ingen side et annoncescript, men sidernes analytics-script (Umami fra `stats.mahoje.dk/s.js`) kører også på sidens oprindelse og kan teknisk læse det samme. Derfor skal det fortsat drives af Mahope på egne servere. Tilføjes et annoncescript (fx AdSense), skal det ikke køre på sider med QR-indhold, før privatlivspolitikken og påstanden på forsiden om, at det indtastede aldrig forlader browseren (`test/privacy-claim.test.js`), er vurderet igen. `test/adsense.test.js` gør CI rødt, hvis et af Googles annoncescripts eller annonceværter kommer ind på en side eller i en CSP. Privacy-testen springer `<script src=...>` over, så andre nye eksterne scripts fanges kun af CSP-testen, og kun så længe deres vært ikke er tilladt i `nginx.conf`.

## 📁 Projektstruktur

```
index.html, *-qr-kode.html   Forside og en side pr. QR-type
scan-qr-kode.html            Scanner
priser.html                  Priser for dynamiske koder og de vigtigste vilkår
vilkaar.html                 Vilkår for abonnementet (engelsk: en/terms.html)
slet-konto.html              Sådan slettes kontoen uden appen (engelsk: en/delete-account.html)
service/                     Tjenesten bag dynamiske koder: login, betaling, omdirigering
app.js                       Værktøjets logik på forsiden og typesiderne: tegning, logo, batch, historik
style.css, fonts/            Fælles udseende (se docs/design.md)
lib/site.js                  Alle sider: tema, visning (tekststørrelse, kontrast) og mobilmenu
lib/qr-scan.js               Scannerens logik
lib/qr-check.js              Tjekket i guiden om koder, der udløber: går koden gennem en kendt tjeneste?
lib/*.js (øvrige)            Kopierede tredjepartsbiblioteker
en/                          Engelsk spejl
guides/                      Danske guider (engelske i en/guides/)
sw.js, manifest.json         Service worker og PWA
build.js, build-version.js   Build til dist/
app-pages.js                 Laver dist/app/: siderne, som iOS- og Android-appen åbner
scripts/, test/              Værktøjer og tests
og-images.js                 Generator til delingsbillederne (kræver rsvg-convert)
nginx.conf, Dockerfile       Produktion
```

Dataflow på sitet (intet sendes til en server):

```
formular ──> app.js ──> lib/qrcode.js ──> canvas/SVG ──> download
                                              └─> kontrol med lib/jsQR.min.js
kamera/billede ──> lib/qr-scan.js ──> lib/jsQR.min.js ──> tekst på siden
```

`jsQR` og `JSZip` hentes først, når de skal bruges. Bibliotekerne i `lib/` er ikke npm-afhængigheder; version, kilde og licens står i [docs/vendored-libraries.md](docs/vendored-libraries.md).

`build.js` kopierer kun filerne i sin `copyItems`-liste. **En ny side eller fil i roden skal føjes til listen**, ellers kommer den ikke med i produktion. Menu, værktøj og bund rettes i `scripts/site-shell.js`, ikke i HTML-filerne. Ændrer du anden tekst, så ret både den danske side og `en/`-udgaven.

Guider, om-siden, politikker og vilkår bygges også til `/app/...` uden menu, bund, priser og salgslinks, fordi butikkerne ikke tillader, at appen fører til et køb uden om dem. Teksten hentes fra de almindelige sider. Sæt `<!-- web:only -->` og `<!-- /web:only -->` om det, der ikke skal med i appen, fx knapper; byggeriet stopper ved en knap, der mangler det.

## 🚢 Deploy og drift

Automatisk udrulning er slået fra. Efter en merge til `master` udrulles appen `web` manuelt i Dokploy, som bygger `Dockerfile` (Node bygger `dist/`, nginx serverer den på port 80). Der er intet særskilt health-endepunkt; containerens `HEALTHCHECK` henter forsiden. Følg build-loggen til ende, tjek roden med `curl -fsI https://qrtool.dk/`, og se ændringen på den berørte side. Den gamle version svarer også 200, så et 200 alene viser ikke, at ændringen er ude. Se [DEPLOYMENT.md](DEPLOYMENT.md) for CI, headers, CSP og manuelle trin.

## 📚 Dokumentation

- [docs/features.md](docs/features.md): hvad brugeren kan, type for type
- [DEPLOYMENT.md](DEPLOYMENT.md): build, CI, udrulning og drift
- [docs/dynamic-codes.md](docs/dynamic-codes.md): tjenesten bag dynamiske koder, også appens login med adgangskode, Google og Apple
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


## Annoncer

qrtool.dk viser ingen annoncer. Ingen side indlæser et annoncescript, CSP'en tillader ikke Googles annonceværter, og privatlivs- og cookiepolitikken siger det på dansk og engelsk. `test/adsense.test.js` holder de tre ting sammen. `ads.txt` nævner kun Mahopes udgiver-id og viser ikke annoncer.

Det, der skal til for at bruge AdSense med Googles egen samtykkedialog, ligger i `scripts/adsense-prepared.mjs` og er ikke en del af sitet. `npm run verify-cmp` (efter `npm run build`) lægger det på siderne i en frisk Chromium-profil, der får `dist/` serveret som `https://qrtool.dk`, og tester mod den rigtige Google: dialogen vises, valget gemmes og holder efter genindlæsning, og samtykket kan trækkes tilbage. Dialogen vises kun i EØS, Storbritannien og Schweiz. `test/verify-cmp.test.js` kører samme script mod en falsk dialog, så `npm test` viser, at hvert trin kan bestå og fejle.

Før annoncer kan tændes:

- Google skal udlevere en samtykkedialog til qrtool.dk. Den 22. december 2026 gjorde Google det ikke (kørt fra Tyskland). Beskeden udgives i AdSense under Privatliv og meddelelser, med "Giv ikke samtykke" slået til.
- Politikkerne og påstanden om, at det indtastede aldrig forlader browseren, skal skrives om. Et annoncescript kan læse siden og QR-historikken.

## Canvas and browser tests

Run `npm test` to build the site and run the suite. The raster decoding test uses
an installed Chrome (`google-chrome` by default; override with `CHROME_BIN`). It
renders real antialiased circles and rounded cells and decodes raw pixels with the
bundled jsQR, covering four sizes and four payloads on both rendering paths.
No additional npm packages are needed.

The other browser tests (the CSP audit, lazy loading, keyboard and the service's
text wrapping) start a browser through Playwright. They ignore `CHROME_BIN` and
use `QUALITY_CHROME`, then `CHROME_PATH`, then the Chromium revision Playwright
expects. If none is usable, they are skipped locally, and with `CI` set they
fail. To run everything with an installed Chrome:

```bash
QUALITY_CHROME="$(command -v google-chrome)" npm test
```

When you report test results, include the command, the skipped count and which
Chrome was used; the pass and fail counts cannot be reproduced without them.

Canvas cells use rounded integer boundaries, including the four-module quiet
zone. The two `moduleBounds` helpers are checked for equality to avoid adding a
script dependency to every page. Curved canvas styles keep finder and alignment
patterns solid for scanner detection. SVG rendering is unchanged.
