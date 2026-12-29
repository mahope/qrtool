# Kvalitetsjobbet i CI (axe, vandret overløb og Lighthouse)

Workflowen `.forgejo/workflows/quality.yml` kører på pull requests (og manuelt) i en egen fil, så et rødt budget ikke blokerer de almindelige tests i `ci.yml`. Den springes over, når en pull request kun rører `service/`, `docs/`, `test/` eller Markdown-filer i roden, for de når hverken `dist/` eller målescriptene. Gør derfor ikke Quality til et krævet tjek i branch protection på `master`: en sådan pull request får aldrig statussen og kan så ikke merges. Den bygger `dist/`, serverer den lokalt med samme routing og gzip som nginx og kører tre målinger. Lokalt: `npm run build && npm run quality` (kræver Chrome; sæt `QUALITY_CHROME` til stien, hvis Playwright ikke selv finder en).

## Hvad der måles

| Måling | Sider | Budget |
|---|---|---|
| axe (WCAG 2.2 AA og best practice), 390 og 1440 px, standardtema og skiftet tema | 9 sider og 6 af appens, se `scripts/quality/axe.mjs` | 0 fund med alvorlighed critical eller serious |
| Vandret overløb ved 320 og 390 px (`scrollWidth` mod vinduets bredde) | alle sider i `sitemap.xml` plus 404 | 0 px |
| Lighthouse mobil (én kørsel pr. side) | `/`, `/wifi-qr-kode`, `/scan-qr-kode`, `/guides/qr-koder-til-restauranter` | CLS højst 0,02, tilgængelighed mindst 95, JavaScript overført højst 80 KB på forsiden (0 KB fejler også, for så er målingen gået galt) |

Budgetterne ligger i `scripts/quality/budgets.json`, og logikken i `scripts/quality/budgets.mjs` har enhedstests i `test/quality-budgets.test.js`.

## Tastatur og fokus

axe ser kun den færdige side. Det, der sker undervejs, dækkes af `test/keyboard-browser.test.js`, som kører med `npm test` i `ci.yml`: synligt fokus ved hvert Tab-stop, hvor fokus lander, når noget åbnes, lukkes, slettes eller scannes, og om fejl og resultater bliver meldt til skærmlæsere. Den bygger på WCAG 2.2 A/AA og kan køres mod en anden build med `KEYBOARD_DIST=<mappe>`. Den erstatter ikke en gennemgang med en rigtig skærmlæser.

## Udgangspunkt

Første kørsel (5/11-2026, på `master` før designsystemet) viste, at `master` overskred flere budgetter: tilgængelighed 84 til 92 mod 95, vandret overløb op til 95 px ved 320 px, 354 axe-noder med color-contrast og 123,8 KB JavaScript på forsiden mod budgettet 80 KB. De målte værdier stod dengang i `known` i `budgets.json` som udgangspunkt, der ikke måtte blive værre.

Efter designsystemet (#17), rettelserne #43 til #45 og udskydelsen af jsQR og JSZip (#46) opfylder `master` alle budgetter (forsiden 39,9 KB JavaScript, tilgængelighed 100, CLS 0,000, 0 px overløb, 0 axe-fund), og `known` er tom. `known` kan kun indeholde undtagelser; er en værdi blevet bedre, skal undtagelsen fjernes, så den ikke kan glide tilbage.

Tallene er stabile: tre kørsler i træk gav de samme axe-tal efter at overgange og animationer er slået fra under målingen (uden det svingede color-contrast mellem 354 og 376).

## Når en side bliver bedre

Når en ændring retter noget af ovenstående, skal den samme pull request sænke tallet i `known` (eller fjerne posten, når budgettet er nået). Ellers kan en senere regression op til det gamle tal slippe igennem. For axe gælder det tallet for netop den side og regel. Jobbet kræver ikke, at tallet sænkes, men det er hele pointen med udgangspunktet.

## Dokumentation af at budgetterne kan fejle

Lokalt dry-run 5/11-2026: en `<div style="width:600px">` og en blok, der indsættes 200 ms efter indlæsning, blev lagt midlertidigt på `wifi-qr-kode.html` og bygget. Jobbet gav exit 1 med disse fund, og filen blev derefter rullet tilbage:

- `/wifi-qr-kode`: 292 px vandret overløb ved 320 px og 222 px ved 390 px
- `/wifi-qr-kode`: CLS 0,353 mod budgettet 0,02

Uden bruddet gav samme kørsel exit 0 ("All quality budgets met"). De rene budgetfunktioner testes desuden i `test/quality-budgets.test.js`. Bemærk: for tilgængelighed og JavaScript på forsiden er bruddet kun påvist i enhedstest (budgetfunktionerne), ikke ved at forringe en rigtig side. Det samme gælder at overløb og CLS kun er påvist på `/wifi-qr-kode`.

## Kørselstid

Lokalt på agent-worker (belastet af andre job): 108 til 177 sekunder for `npm run quality` alene (axe og overløb sammen ca. 55 til 70 s, Lighthouse ca. 50 til 80 s). På runneren kommer `npm ci`, `npx playwright install --with-deps --no-shell chromium` (apt-get og download) og `npm run build` oveni. Workflowen har derfor `timeout-minutes: 15`, et bevidst løst loft, som ikke er målt på runneren. Den bruger heller ikke `cache: npm` i setup-node, med vilje: runneren kan ikke nå sin cache-server, og gendannelsen brugte ca. 4,5 minutter på at time ud, før jobbet fejlede (issue #130). `npm ci` henter derfor alle pakker ved hver kørsel.

Installationstrinnene er målt 23/12-2026 på en belastet kø-worker i imaget `ghcr.io/catthehacker/ubuntu:act-24.04`, altså ikke på Forgejo-runneren: `npm ci` 6 s, systempakker 22 s og Chromium 14 s (24 s før `--no-shell`).

Opfølgning (spores i issue #151, som skal blive åbent, til den er udført): aflæs den samlede tid i Forgejos kørselslog for de første kørsler på runneren, ret `timeout-minutes` til et loft over den målte tid, og ret denne sektion til målte tal. Kørselstiden på Forgejo-runneren er endnu ikke målt.

## Chrome

Runner-imaget har ingen Chrome. Workflowen installerer derfor Chromium med `npx playwright install --with-deps --no-shell chromium` (trinnet "Install Chromium"), og trinnet "Locate Chrome" henter stien fra `chromium.executablePath()` i Playwright, tjekker at filen er kørbar, skriver sti og version i loggen og sætter `QUALITY_CHROME`. Findes filen ikke, fejler jobbet. `--no-shell` springer Playwrights separate headless shell over (132 MB), fordi alle målinger bruger den fulde Chromium via `QUALITY_CHROME`. Installationen er en del af kørselstiden ovenfor. Som root starter Lighthouse Chrome med `--no-sandbox`; på agent-worker, hvor scriptet ikke kører som root, bruges sandbox.

## Hvad prøverne kørte på

Lige før `npm test` skriver `ci.yml` én linje i loggen med `scripts/ci-fingerprint.mjs`: git-træet, workflow-filerne, `package-lock.json`, styresystemet, de installerede systempakker, Node, npm og Chromium, som versioner og sha256-summer. Er to linjer forskellige, var noget forskelligt. Er de ens, var netop de ting ens; uret, belastningen, nettet, miljøvariabler, indholdet af `node_modules` og programmer uden for pakkesystemet står der ikke noget om. Runner-imagets digest kan ikke læses inde fra jobbet, så summen af pakkerne bruges i stedet. Kan noget ikke læses, står der `null`, og så kan linjen ikke bruges.

Linjen bruges til at undersøge, om en kørsel på `master` kunne nøjes med svaret fra den pull request, der lige er flettet. Intet springes over i dag. `test/sitemap-lastmod.test.js` skal altid køre på `master`, for den læser git-historikken, og fletningen er en ny commit.

## Kendte bivirkninger

- **`engines.node`:** `package.json` siger `>=14.0.0`, men `lighthouse` kræver Node 22.19 eller nyere. Kvalitetsjobbet kører på Node 24 i workflowen.

## Afhængigheder

Kvalitetsjobbet bruger devDependencies `playwright`, `@axe-core/playwright` og `lighthouse`; versionerne står i `package.json`. Chromium hentes i workflowen med `npx playwright install --with-deps --no-shell chromium`, fordi runneren ikke har en Chrome.
