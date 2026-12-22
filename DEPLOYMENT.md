# Deploy og drift

Produktionen er `https://qrtool.dk` (`www.qrtool.dk` står også i `dokploy.json` og `nginx.conf`). Sitet er statisk: ingen backend, database eller hemmeligheder.

## Udrulning

Et push til `master` får Dokploy til at bygge `Dockerfile` og udrulle automatisk. Hver merge er altså en produktionsudrulning.

Bygger en PR på en branch, der ikke er merget endnu, skal den branch være PR'ens base. Med `master` som base udgiver en merge også alt det, PR'en bygger på. `git fetch origin && git log --oneline origin/master..HEAD` viser, hvad der kommer med.

1. Kør `npm ci && npm run lint && npm test`.
2. Er sider ændret, så kør `node scripts/update-sitemap-lastmod.js` efter sidste indholdscommit, og commit `sitemap.xml` for sig.
3. Merge til `master`.
4. Følg build-loggen i Dokploy.
5. Verificér med `curl -fsI https://qrtool.dk/` (skal give 200). Der er intet health-endepunkt.

En fejlet udgivelse rettes med en revert-commit på `master`, som udrulles på samme måde.

`dokploy.json` beskriver appen som `static` uden build, mens udrulningen ifølge `CLAUDE.md` bygger `Dockerfile`. Hvad der gælder, afgøres af indstillingerne i Dokploy og kan ikke ses i repoet.

## Image

| Trin | Basis | Indhold |
|---|---|---|
| build | `node:26-alpine` | `npm ci --production=false`, `npm run build` |
| produktion | `nginx:alpine` | `dist/` og `nginx.conf`, port 80 |

`.dockerignore` holder bl.a. `README.md`, `.htaccess` og `.git` ude af build-konteksten.

Afprøv lokalt:

```bash
docker build -t qrtool .
docker run --rm -p 127.0.0.1::80 qrtool   # find porten med `docker ps`
```

## CI (Forgejo Actions)

| Workflow | Kører på | Trin |
|---|---|---|
| `.forgejo/workflows/ci.yml` | push, pull request, manuelt | Node 24, `npm ci`, Chromium, `npm run lint`, `npm test` (kræver fuld git-historik) |
| `.forgejo/workflows/quality.yml` | pull request, manuelt | `npm ci`, Chromium, `npm run build`, `npm run quality` |

Ingen af dem udruller.

## nginx

- Adresser uden `.html` (`/wifi-qr-kode`) løses af `try_files`.
- Cache: billeder 30 dage, CSS/JS 7 dage, fonte 1 år, `.html`-adresser 1 time, `sw.js` ingen cache. `build.js` stempler `?v=<hash>` på CSS og JS, så en ny udgave får en ny URL.
- Sikkerhedsheaders: CSP (håndhævet plus en strengere report-only), HSTS, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` m.fl. HTTPS-terminering sker i proxyen foran containeren.
- CSP-rapporter skrives til `/var/log/nginx/csp-report.log` i containeren. Se [docs/csp.md](docs/csp.md).

Ændringer i `nginx.conf`, `Dockerfile`, domæner eller DNS rammer produktion direkte og kræver ejerens ja (se [CLAUDE.md](CLAUDE.md)).

## Apache

`.htaccess` er et alternativ til Apache og bruges ikke af Docker-imaget. Den er ikke identisk med `nginx.conf` (bl.a. tillader `Permissions-Policy` ikke geolokation dér), så tjek headerne, før den tages i brug.

## Nye sider

1. Opret HTML-filen (og `en/`-udgaven).
2. Føj en ny fil i roden til `copyItems` i `build.js`.
3. Føj siden til `sitemap.xml`, og opdatér footer-links.
4. Tjek at adressen virker i `nginx.conf`.

## Manuelle trin uden for repoet

DNS, TLS-certifikat, Dokploy-indstillinger og indsendelse af `https://qrtool.dk/sitemap.xml` til Google Search Console og Bing Webmaster Tools.

<!-- udgiv-test 3 (5/11-26): harmløs ændring til test af den automatiske udgivelse -->
<!-- udgiv-test 4 (8/11-26): harmløs ændring til test af den automatiske udgivelse -->
