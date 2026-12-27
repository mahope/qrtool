# Deploy og drift

Produktionen er `https://qrtool.dk` (`www.qrtool.dk` står også i `dokploy.json` og `nginx.conf`). Sitet er statisk: ingen backend, database eller hemmeligheder. Dynamiske koder kører som en selvstændig app, se [Tjenesten til dynamiske koder](#tjenesten-til-dynamiske-koder).

## Udrulning

Automatisk udrulning er slået fra i Dokploy (tjekket 23/12-2026). Efter en merge til `master` udrulles appen `web` manuelt, og Dokploy bygger da `Dockerfile`. En merge alene ændrer altså ikke produktionen.

Bygger en PR på en branch, der ikke er merget endnu, skal den branch være PR'ens base. Med `master` som base kommer alt det, PR'en bygger på, også med i `master` og dermed i næste udrulning. Merge den underliggende branch først. `git fetch origin && git log --oneline origin/master..HEAD` viser, hvad der kommer med.

1. Kør `npm ci && npm run lint && npm test`.
2. Er sider ændret, så kør `node scripts/update-sitemap-lastmod.js` efter sidste indholdscommit, og commit `sitemap.xml` for sig.
3. Merge til `master`.
4. Start udrulningen af `web` i Dokploy, og følg build-loggen til ende.
5. Verificér med `curl -fsI https://qrtool.dk/` (skal give 200), og se ændringen på den berørte side: den gamle version svarer også 200. Der er intet health-endepunkt.

En fejlet udgivelse rettes med en revert-commit på `master`, som udrulles på samme måde.

`dokploy.json` beskriver appen som `static` uden build, mens udrulningen ifølge `CLAUDE.md` bygger `Dockerfile`. Hvad der gælder, afgøres af indstillingerne i Dokploy og kan ikke ses i repoet.

## Image

| Trin | Basis | Indhold |
|---|---|---|
| build | `node:26-alpine` | `npm ci --omit=dev`, `npm run build` |
| produktion | `nginx:alpine-slim` | `dist/` og `nginx.conf`, port 80 |

`esbuild` er den eneste pakke under `dependencies`, fordi buildet kun bruger den. Test- og kvalitetsværktøjer hører til i `devDependencies` og installeres ikke i imaget.

`nginx:alpine-slim` har samme nginx som `nginx:alpine`, men uden de dynamiske moduler (njs, geoip, xslt, image-filter, acme) og uden `curl`. Et sundhedstjek inde i containeren skal derfor bruge `wget`.

`.dockerignore` holder bl.a. dokumentation, tests, `scripts/`, `.htaccess`, `.git` og `service/` ude af build-konteksten, så en ændring i tjenesten ikke bygger sitet igen. Tjenestens image bruger i stedet `service/Dockerfile.dockerignore`, som kun lukker de filer ind, `service/Dockerfile` kopierer. Det kræver BuildKit (standard i Docker 23 og nyere); den gamle builder læser kun `.dockerignore` og kopierer en tom `service/`, så `service/Dockerfile` stopper buildet, hvis `service/server.js` mangler.

Afprøv lokalt:

```bash
docker build -t qrtool .
docker run --rm -p 127.0.0.1::80 qrtool   # find porten med `docker ps`
```

## Tjenesten til dynamiske koder

En egen Dokploy-app ved siden af sitet: `dynamisk` i samme projekt, på samme server som sitet. Den har været i drift siden 22/12-2026 med Stripe i live-tilstand, og den udrulles manuelt fra `master`. Byggekonteksten skal være `.`, så `service/Dockerfile` kan se `lib/`, `fonts/` og `icon.svg`. Begge domæner går gennem Cloudflares proxy, derfor `CLIENT_IP_HEADER=cf-connecting-ip`, og Cloudflares e-mail-omskrivning er slået fra for de to værter. Ellers vises kundens egen adresse som "[email protected]".

**Rækkefølge.** Sitet linker til `konto.qrtool.dk`. Får tjenesten nye sider, som sitet linker til, så udrul `dynamisk` først og `web` lige efter. En merge udruller ingen af dem.

1. **DNS:** `konto.qrtool.dk` (konto og betaling) og `go.qrtool.dk` (adressen i de trykte koder) peger på Dokploy-serveren. Adressen i trykte koder kan aldrig ændres bagefter.
2. **App:** byg `service/Dockerfile` med repoets rod som kontekst, port 3000, begge domæner, sundhedstjek på `/health` og et volume på `/data`. Kør præcis én instans: SQLite og kald-grænserne hører til én proces.
3. **Stripe:** ét produkt med to priser i DKK, 29 kr. pr. måned og 199 kr. pr. år, begge med `tax_behavior=inclusive`. Slå Stripe Tax til. Tjenesten sørger selv for, at en konto kun har ét abonnement: før en ny betalingsside lukker den kundens åbne sider og spørger Stripe, om der allerede er et. Det kræver ingen nye rettigheder til nøglen (Checkout Sessions: write og Subscriptions: read bruges i forvejen). Står der `STRIPE KEY LACKS A PERMISSION` i loggen, mangler nøglen en af dem: salget fortsætter, men en kunde kan komme til at købe to gange, så ret nøglen med det samme. Får en konto alligevel to, fx et i appen og et på nettet, står der `one account has 2 running subscriptions` i loggen, og så skal et menneske opsige og refundere det ene. Slå først prisen op på begge: hos Stripe for dem, der begynder med `sub_`, og i RevenueCat eller butikken for dem, der begynder med `rc:`. Er det ene et andet produkts abonnement, skal det blive. Slå ikke "Limit customers to 1 subscription" til på en Stripe-konto, der deles med andre produkter: Stripe kan genkende kunden på mailadressen og ville spærre for køb af et andet produkt. Kundeportalen skal tillade kortskift, fakturaer, opsigelse ved periodens udløb og skift mellem de to priser, men ikke pause. Deles Stripe-kontoen med andre produkter, så opret en egen portalkonfiguration (`bpc_...`) og sæt den i `STRIPE_PORTAL_CONFIGURATION`; ellers bruges kontoens standardportal. Appen skal have sin egen uden planskift, se "Portalen til appen" nedenfor. Tjenesten sender selv kvitteringer. På den delte konto er Stripes egne også slået til (22/12-2026), fordi andre produkter har brug for dem, så kunden får to.
4. **Betalingsfejl:** sæt Stripe til at annullere abonnementet, når alle forsøg er brugt. Så kan ejeren ikke længere ændre koder eller se scanninger, og ejeren får besked. De trykte koder virker stadig. Vælg aldrig "leave the subscription past-due": så beholder ejeren adgangen for altid uden betaling.
5. **Webhook:** `https://konto.qrtool.dk/stripe/webhook` med API-version `2026-12-16.endive` og hændelserne `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`, `invoice.paid` og `invoice.payment_failed`.
6. **Variabler:** se tabellen i [docs/dynamic-codes.md](docs/dynamic-codes.md). Start med testnøgler. Live kræver både en live-nøgle og `STRIPE_LIVE_MODE=1`.
7. **Backup:** kopiér databasen dagligt med SQLites egen backup, ikke ved at kopiere filen, mens tjenesten kører. I drift gør en Dokploy-schedule det kl. 03:20 (se "Hver nat" nedenfor), og volumet sendes til Object Storage kl. 03:35 (30 kopier). I hånden:
   `docker exec <container> node -e "const s=require('node:sqlite');s.backup(new s.DatabaseSync('/data/qrtool.db'),'/data/backup.db').then(()=>console.log('ok'))"`
8. **Tjek:** `curl -fsS https://konto.qrtool.dk/health` giver `ok`. Lav et testkøb, opret en kode, scan den, skift destination, og scan igen.
9. **Overvågning:** sundhedstjek på begge domæner. Er tjenesten nede, virker ingen af de trykte koder. Overvåg også `https://konto.qrtool.dk/health/withdrawals`: 503 betyder, at en fortrydelse har ventet over en time på sin mail, eller at en sag har været åben i over 10 dage. Se den med `node service/admin.js withdrawals`. Alarmen må ikke gå via den samme mailserver. Samme adresse svarer også 503, når salget har et problem, se "Når alarmen siger payments" nedenfor. Læs altid hele svaret: er adressen allerede nede, kommer der ingen ny alarm, når der kommer en grund mere. Sælger appen abonnementer, så overvåg også `https://konto.qrtool.dk/health/store-deletions`: 503 betyder, at slettede konti stadig findes hos RevenueCat, og svaret siger hvorfor. Overvåg også `https://konto.qrtool.dk/health/limits`: 503 betyder, at tællerne for login, formularer eller appen har været fulde inden for den sidste time, og svaret siger hvilke. Kunderne kommer stadig ind, men nogen prøver sandsynligvis at omgå grænserne. Overvåg også `https://konto.qrtool.dk/health/logins`, også mens login med adgangskode, Google og Apple er slukket: 503 betyder også, at der er sendt mindst 1.000 loginmails i det seneste døgn, og svaret siger hvor mange. Så prøver nogen sandsynligvis at gætte koder til mange adresser på én gang. Intet lukker af sig selv. Ellers svarer den kun `ok`, for alle kan læse den. Tallet nulstilles, når tjenesten genstarter. Lige efter midnat skriver tjenesten også tallet i loggen, aldrig en adresse: `login mails in the last 24 hours: 12`. Er den startet inden for det seneste døgn, står der, hvor mange timer den har talt. Brug de linjer til at se, hvad der er normalt. Ligger det altid højt, fordi der er kommet flere kunder, så hæv `MANY_MAILS` i `service/logins.js`.

10. **Sletning for en kunde:** skriver en kunde, at kontoen skal slettes, og kan de ikke selv logge ind, så brug `node service/admin.js delete-account`. Sørg først for, at den, der skriver, ejer mailadressen. Fremgangsmåden står i [Deleting an account for a customer](docs/dynamic-codes.md#deleting-an-account-for-a-customer).
11. **Fri adgang til én konto:** se "Fri adgang til en konto" nedenfor.
12. **En gang om året:** ryd op i kunder hos Stripe, hvis konto er slettet. Dem uden faktura og betaling slettes med det samme (tjenesten gør det selv, når den kan), og dem med faktura, når der er gået fem år fra udgangen af det regnskabsår, den sidste hører til. Se [Customers at Stripe](docs/dynamic-codes.md#customers-at-stripe).

### Når alarmen siger payments

`curl -s https://konto.qrtool.dk/health/withdrawals` viser grunden. Står der ikke `payments:`, handler det om fortrydelser (punkt 9).

- **`payments: Stripe refuses the key (403) for …`:** Stripe-nøglen mangler en rettighed. Ret det med det samme. Nøglen skal have Customers: write, Checkout Sessions: write, Subscriptions: read og Customer portal: write (og Invoices: read og PaymentIntents: read til oprydning efter slettede konti). Ret rettighederne på den nøgle, der er i brug, i Stripes dashboard. Laves der en ny nøgle, skal `STRIPE_SECRET_KEY` skiftes og `dynamisk` udrulles. `making a customer` og `making a page` betyder, at kunder ikke kan købe. `reading a subscription` betyder, at de betaler uden at få adgang; Stripe sender beskeden igen af sig selv. `opening the portal` betyder, at kunder ikke kan opsige eller skifte kort hos Stripe. De andre betyder, at en kunde kan komme til at betale to gange: se bagefter efter `one account has 2 running subscriptions` i loggen. **Genstart `dynamisk`, når rettighederne er på plads.** Ellers slutter alarmen først, når det samme kald er lykkedes, og det kan tage uger. Imens er adressen nede, og så giver en ny grund ingen ny besked, heller ikke en fortrydelse med en frist. Mangler rettigheden stadig, kommer alarmen igen ved næste kald, der bruger den.
- **`payments: Stripe does not accept the key (401)`:** nøglen er forkert, lukket eller udløbet. Ingen kan købe, og betalte køb giver ikke adgang. Lav en ny nøgle med rettighederne ovenfor, skift `STRIPE_SECRET_KEY`, og udrul `dynamisk`. Send bagefter de fejlede hændelser igen fra Stripes dashboard, hvis Stripe er holdt op med at prøve. Alarmen slutter, når et kald til Stripe er lykkedes.
- **`payments: no payment page could be opened for an hour or more`:** mindst to forsøg på at købe er fejlet med en time eller mere imellem, og ingen er lykkedes imens. Regn med, at ingen kan købe, til du har set efter; det kan også være én kunde, hvis egen gamle side ikke kan lukkes. Søg efter `payment page not opened` i loggen. Ved 400: se, om priserne i `STRIPE_PRICE_MONTH` og `STRIPE_PRICE_YEAR` stadig er aktive hos Stripe. Ellers som i næste punkt. Alarmen slutter, når en betalingsside er åbnet, en uge efter det seneste fejlede forsøg, eller når `dynamisk` genstartes. Prøv selv med en konto uden abonnement: så længe alarmen står, giver en ny grund på samme adresse ingen besked.
- **`payments: payment pages not opened in the last 24 hours: …`:** mindst tre gange på et døgn har en kunde trykket på køb og fået fejlsiden. Kunder, der allerede har et abonnement og skulle sendes til Stripes kundeportal, tæller med. Den samme kunde tæller højst én gang i hver klokketime. Søg efter `payment page not opened` i loggen: linjen siger, om det var Stripe eller RevenueCat, og hvilken fejl. Ved 429, 5xx og timeout: se https://status.stripe.com, og prøv, om en ny betalingsside kan åbnes. Alarmen slutter, når færre end tre er fra det seneste døgn.

En genstart sletter alle alarmer om `payments` uden at rette noget. En manglende rettighed eller en død nøgle melder sig igen ved næste kald, der bruger den; afvisningerne begynder forfra. Alarmer om fortrydelser ligger i databasen og bliver stående.

Ved hver start står der også ét tal i loggen, lige efter `listening on`: `accounts with more than one running subscription: 0`. Er det ikke 0, kender databasen konti med to løbende abonnementer. Slå dem op hos Stripe og RevenueCat, før noget opsiges eller betales tilbage; tallet beviser ikke, at nogen har betalt dobbelt. Se [Subscriptions](docs/dynamic-codes.md#subscriptions).

### Fri adgang til en konto

En konto kan få varig adgang uden abonnement, udløb og loft over antal koder. Reglerne står i [Free access for one account](docs/dynamic-codes.md#free-access-for-one-account). Det gøres i Dokploy uden ssh eller docker på serveren. Mailadressen skrives kun i en variabel, så den ikke står i en kommando, en procesliste eller en log.

1. Sæt variablen `FREE_ACCESS_EMAIL` på appen `dynamisk` ved siden af de andre, og udrul. Tjenesten bruger den ikke; kun kommandoerne herunder læser den.
2. Opret en schedule på selve appen `dynamisk` med `sh` som shell og denne kommando. Vælg et tidspunkt langt fremme, fx `0 5 1 1 *`, for den skal kun køres i hånden:

   ```sh
   printf '%s\n' "$FREE_ACCESS_EMAIL" | node service/admin.js free-access
   ```

3. Kør den i hånden, og læs loggen. Den siger enten `No account with that address` eller kontoens nummer, antal koder, `Free access: off` og eventuelle abonnementer. Den ændrer intet.
4. Ret kommandoen, så den slutter på `free-access --create`, og kør den i hånden. Loggen skal sige `Free access: on`. Findes kontoen ikke, bliver den oprettet, og ejeren åbner den ved at logge ind med en mail til adressen, eller med Google, hvis det er tændt, og adressen er en, Google selv driver. Læs derfor adressen i variablen en ekstra gang først.
5. Slet schedulen, og fjern variablen. Den forsvinder fra containeren ved næste udrulning. Adgangen ligger i databasen og bliver.

Skal adgangen slukkes, så gør det samme med `free-access --off`. De trykte koder virker stadig. Siger loggen, at et abonnement `still charges`, bliver det ved med at blive opkrævet, til ejeren opsiger det.

### Slettede oplysninger i databasefilen

Fra og med udgaven med `secure_delete` skriver tjenesten nuller over det, der slettes. Det, der blev slettet før, ligger stadig i filen og kommer med i hver backup, til databasen er skrevet om én gang.

**Én gang, når udgaven er udrullet på `dynamisk`:**

1. Tag en backup (punkt 7), og se, at den skriver `ok`.
2. Skriv databasen om. Det må gerne ske, mens tjenesten kører:
   `docker exec <container> node service/admin.js compact`
   Den skal skrive `Nothing deleted is left in the database or its log`. Skriver den, at loggen var i brug, eller `database is locked`, så kør den igen. Går den galt, er databasen uændret.
3. Tjek `/health` og en trykt kode.
4. Tag en ny backup med kommandoen i punkt 7. Den overskriver `/data/backup.db`, som ellers stadig har det slettede.
5. De gamle kopier i Object Storage forsvinder af sig selv efter 30 dage. Kopien fra før en migration og den gamle database efter en gendannelse sletter tjenesten selv kl. 02:30. Slet kopier, der er taget i hånden, også `foer-tilbagerulning.db` med `-shm` og `-wal`, senest 30 dage efter, at de er taget.

**Hver nat:** ret Dokploy-schedulen kl. 03:20, så den skriver databasen om lige før backuppen. SQLite kan efterlade enkelte kopier, når den flytter rækker, og siden lover, at de er ude af sikkerhedskopierne efter 30 dage. Kopien fra før en migration og den gamle database fra en gendannelse sletter tjenesten selv mellem kl. 02:30 og 02:40, og `compact` sletter dem også, så de ikke kommer med i Object Storage kl. 03:35. Det ene afhænger ikke af det andet. Backuppen skal tages, også hvis det første fejler, og så skal schedulen stadig melde fejl:

```sh
node service/admin.js compact; c=$?; node -e "const s=require('node:sqlite');s.backup(new s.DatabaseSync('/data/qrtool.db'),'/data/backup.db').then(()=>console.log('ok'))" && exit $c
```

Schedulen ligger på selve appen i Dokploy med `sh` som shell, så skriv linjen præcis sådan: Dokploy sætter selv `docker exec` og `sh -c` foran. Står `ok` i loggen, er backuppen taget, også når kørslen er rød. Så er det `compact`, der fejlede; kør schedulen igen fra Dokploy samme dag.

**Når `compact` har fejlet en nat:** backuppen kl. 03:20 og volumet i Object Storage kl. 03:35 kan have enkelte rester af det, der blev slettet døgnet før. De 30 dage bliver så én dag længere for hver nat i træk, den fejler. Løftet holder kun, hvis et menneske sletter de nætters kopier i Object Storage senest 30 dage efter sletningen. **Var `dynamisk` stoppet hele natten,** eller kørte en udgave uden denne oprydning (`44c11656`), så kan en `.copy` eller `.aside-…` være kommet med. Slet også den nats kopi i Object Storage inden 30 dage. Filerne på volumet sletter tjenesten selv, når den kører igen.

### Køb i appen (RevenueCat)

Kan slås til senere. Uden `REVENUECAT_`-variablerne svarer webhooket 404, og resten virker som før. API'et til appen (`/api/v1`) kræver ingen opsætning.

1. **Butikkerne:** ét abonnement pr. måned og ét pr. år i App Store Connect (samme subscription group) og i Google Play. Slå henstand ved betalingsfejl (grace period) til begge steder, og lad Family Sharing være slået fra.
2. **RevenueCat:** ét projekt med begge apps, ét entitlement med alle fire produkter og en offering til appen. Vælg ["Transfer if there are no active subscriptions"](https://www.revenuecat.com/docs/projects/restore-behavior#transfer-if-there-are-no-active-subscriptions) under Restore behavior: et aktivt abonnement bliver på den konto, der købte det. Slå server notifications til for både Apple og Google; ellers kommer opsigelser og refunderinger sent. Lad **"Track new purchases from server-to-server notifications"** være slået **fra** for begge. RevenueCat [fraråder den sammen med denne regel](https://www.revenuecat.com/docs/projects/restore-behavior#considerations-for-enabling-track-new-purchases-from-server-to-server-notifications): kommer butikkens besked før appens, kan købet havne på en forkert konto, og så får kunden aldrig adgang. Appen melder selv alle køb, så den er ikke nødvendig.
3. **API-nøgle:** en hemmelig v2-nøgle, der kun kan læse abonnementer (`customer_information:subscriptions:read`). Lav en nøgle mere i det samme projekt til `REVENUECAT_DELETE_KEY`, kun med `customer_information:customers:read_write` (kunder, læs og skriv). Den sletter kunden hos RevenueCat, når en konto bliver slettet. De er delt i to, så nøglen, der bruges hele tiden, stadig kun kan læse: den anden kan også give gratis adgang og flytte køb.
4. **Webhook** (kræver RevenueCats Pro-plan): `https://konto.qrtool.dk/revenuecat/webhook`, både produktion og sandkasse, alle hændelser. Sandkassen skal med, så testkøb kan prøves. Det giver ikke andre adgang: kun konti i `REVENUECAT_SANDBOX_USERS` får noget ud af et testkøb, og `REVENUECAT_SANDBOX=1` må aldrig sættes i produktion. Lav en tilfældig hemmelighed på mindst 32 tegn, og sæt præcis den samme værdi som Authorization-header i RevenueCat og i `REVENUECAT_WEBHOOK_SECRET`.
5. **Variabler:** sæt alle fire på én gang, og `REVENUECAT_DELETE_KEY` med det samme. Uden den kører tjenesten, men slettede konti bliver liggende hos RevenueCat, og det siger loggen ved start. Mangler en af de fire, starter tjenesten ikke, og så virker de trykte koder heller ikke, så tjek `/health` med det samme.
6. **Tjek:** loggen siger `purchases in the app on`. Send en testhændelse fra RevenueCat (skal give 200). Tjek, at `REVENUECAT_PROJECT_ID` og `REVENUECAT_DELETE_KEY` hører sammen, før appen sælger, og hver gang en af dem ændres:
   `docker exec <container> node -e "const e=process.env;fetch('https://api.revenuecat.com/v2/projects/'+e.REVENUECAT_PROJECT_ID+'/customers?limit=1',{headers:{Authorization:'Bearer '+e.REVENUECAT_DELETE_KEY}}).then(r=>console.log(r.status))"`
   Den læser kun og skal skrive 200. 403 er et forkert projekt eller en manglende rettighed, og 404 er et forkert projekt-id. RevenueCat skriver ikke, om et forkert projekt-id altid kan kendes fra en slettet kunde, så spring ikke tjekket over.
   Afprøv køb i sandkassen på en testinstans med `REVENUECAT_SANDBOX=1`, aldrig i produktion: ellers kan enhver med en testkonto få gratis adgang. I produktion bruges `REVENUECAT_SANDBOX_USERS` med de enkelte konti. Prøv også dette i sandkassen: køb, opsig, slet kontoen, vent, til `/health/store-deletions` er `ok`, og kunden er væk i RevenueCat, og køb eller gendan så på en ny konto. Købet skal høre til den nye.
7. **Butikkernes anmeldere:** kør `node service/review.js qrtool.dk`, sæt de fire variabler, og skriv adressen og koden i App Store Connect og Play Console. Fjern dem igen, når appen er godkendt. Lav altid nye med scriptet, når adgangen slås til igen, og brug aldrig de gamle: er det gamle id ved at blive slettet hos RevenueCat, starter tjenesten ikke. Se [Access for the stores' reviewers](docs/dynamic-codes.md#access-for-the-stores-reviewers).

### Tjek af scannede links i appen

Slukket, til `LINK_CHECK=1` er sat på `dynamisk`. Så længe svarer `/api/v1/links/check` 404, og appen skriver "Kunne ikke tjekkes". Reglerne, prisen og Googles vilkår står i [Checking scanned links](docs/dynamic-codes.md#checking-scanned-links).

1. **Først:** udrul `dynamisk` og så `web`, så politikken for appen fortæller om tjekket, før det tændes.
2. **Google:** `WEB_RISK_API_KEY` er den samme som til de dynamiske koder. Kald aldrig `threatLists.computeDiff` på kontoen; det gør hvert opslag 100 gange så dyrt. Sæt kvoten "ComputeThreatListDiff requests per minute" til 0, "SearchUris requests per minute" ned til 300 og en budgetalarm i Google Cloud. Google har ingen kvote pr. døgn for `uris:search`, og tjenestens egen tæller starter forfra ved genstart.
3. **Tænd:** sæt `LINK_CHECK=1`, og genstart. Loggen siger `the app's link check is on, at most 2500 lookups a day`. Siger den `off: WEB_RISK_API_KEY is not set`, mangler nøglen.
4. **Tjek** med Googles egen testadresse. Svaret skal have `"result":"warning"`, `"type":"malware"` og et `expiresAt`:
   `curl -sS https://konto.qrtool.dk/api/v1/links/check -H 'Content-Type: application/json' -d '{"url":"http://testsafebrowsing.appspot.com/s/malware.html"}'`
   Prøv også `https://example.com/` (`none`) og en af dine egne koder (`redirect.pointsTo`), og se, at kodens tal ikke stiger.
5. **Overvåg** `https://konto.qrtool.dk/health/link-check`: 503 betyder, at loftet for timen eller dagen er nået, eller at Google ikke svarer; svaret siger hvilket. Er loftet nået, bruger flere tjekket end ventet, eller også prøver nogen at slukke det. Hæv `LINK_CHECK_DAILY` bevidst; over 100.000 opslag om måneden i alt koster det.

**Sluk:** fjern `LINK_CHECK`, og genstart. Trykte koder, konto og betaling er ikke berørt.

### Login med adgangskode, Google og Apple i appen

Slukket, til variablerne er sat på `dynamisk`. Hver af de tre tændes for sig, og appen viser kun knapper til det, der er tændt (`GET /api/v1/logins`). Siderne på konto.qrtool.dk er uændrede. Reglerne står i [Password, Google and Apple](docs/dynamic-codes.md#password-google-and-apple).

1. **Først:** udrul `dynamisk` og derefter `web` (databasen går til den nyeste version, så tag en backup), og kontrollér en trykt kode. Den dag loginnet tændes: sæt datoerne i privatlivspolitikken, cookiepolitikken og vilkårene (dansk og engelsk) på grenen `feature/app-login-policies` til dagen, kør `node scripts/update-sitemap-lastmod.js` i et eget commit, merge, og udrul `web`. Teksterne skal være ude, før det første login virker.
2. **Google:** klienten er oprettet (25/12-2026): `659363754812-fo1b90tqk0n5btmps3au969hhonuhu8v.apps.googleusercontent.com`. Hemmeligheden ligger i Bitwarden. Den skal være af typen "Web application" med svaradressen `https://konto.qrtool.dk/app/login/google/callback` og ingen JavaScript-adresser. Samtykkeskærmen skal have navn, `https://qrtool.dk`, privatlivspolitikken og vilkårene, være sat til "In production" og kun bede om `openid` og `email`.
   Google skal også have bekræftet navn og logo ("brand verification"), før kunderne ser dem: `qrtool.dk` står under "Authorized domains", domænet er bekræftet i Google Search Console af en ejer af Cloud-projektet, og forsiden ligger på domænet og linker til den samme privatlivspolitik som samtykkeskærmen. Se [kravene](https://support.google.com/cloud/answer/13464321).
3. **Apple:** nøglen er lavet (25/12-2026): team `P7698GU4AV`, nøgle `7GMGR3TWQT`. `.p8`-filen ligger i Bitwarden og kan ikke hentes igen hos Apple. "Sign in with Apple" skal være slået til på appens App ID `dk.mahoje.qrtool`. Ingen Services ID og ingen svaradresse. Afsenderen `no-reply@qrtool.dk` er registreret under "Sign in with Apple for Email Communication". `MAIL_FROM` skal være den adresse, og SPF skal passe, ellers får kunder med skjult adresse ingen mails. Tilbyder iPhone-appen Google, skal den også tilbyde Apple.
4. **Variabler:** `PASSWORD_LOGIN=1`, `GOOGLE_CLIENT_ID` og `GOOGLE_CLIENT_SECRET`, og de fire `APPLE_LOGIN_…`. Genstart. Loggen skal sige `login in the app: mailed code, password, Google, Apple`. Er en værdi forkert, står der hvilken, og kun det login er slukket. Et forkert bundle-id kan tjenesten ikke se ved start: så bliver alle Apple-login afvist, og loggen nævner `APPLE_LOGIN_BUNDLE_ID` højst en gang i timen.
5. **Tjek** `https://konto.qrtool.dk/api/v1/logins`, `/health/logins` og en trykt kode. Log så ind i appen på hver måde, og slet en prøvekonto med Apple: QR Tool skal forsvinde fra "Log ind med Apple" i telefonens indstillinger.
6. **Overvåg** `https://konto.qrtool.dk/health/logins` (se punkt 9 om loginmails): 503 betyder også, at Google eller Apple har fejlet tre gange i træk, eller at en slettet konto har ventet over et døgn på Apple. Svaret siger hvilket.

**Sluk:** fjern variablerne, og genstart. Alle kan stadig logge ind med en kode på mail, og ingen bliver logget ud. Sluk først for Apple, når ingen slettede konti venter; ellers melder `/health/logins` det efter et døgn, og efter 30 dage bliver de opgivet.

### Lukket test af login for én konto

Én konto kan prøve adgangskode og Google i produktion, mens begge er slukket for alle andre. Reglerne, og hvad andre kan se imens, står i [The closed login test](docs/dynamic-codes.md#the-closed-login-test). Ingen migration, og `web` skal ikke udrulles. Appen med knapperne må kun ligge i intern test, for den viser dem til alle, der har den. Lad kun testen stå tændt kort, dage og ikke måneder.

**Tænd:**

1. Udrul `dynamisk` uden de nye variabler, og kontrollér en trykt kode. `https://konto.qrtool.dk/api/v1/logins` skal sige `false` tre gange.
2. Kontoen skal have fri adgang, og du skal kende dens nummer. Begge dele står i loggen fra "Fri adgang til en konto" ovenfor (`Account …` og `Free access: on`). Der skal ikke slås noget nyt op.
3. Lav hashen på din egen maskine i en klon af repoet med Node 24. Kør kommandoen, skriv kontoens mailadresse, og tryk Enter. Så står adressen hverken i kommandoen, i shellens historik eller i en log. Små og store bogstaver er ligegyldige:

   ```sh
   node -e 'process.stdin.once("data", typed => { const email = require("./service/email").parseEmail(String(typed)); console.log(email ? require("node:crypto").hash("sha256", email) : "not an email address"); process.stdin.destroy(); })'
   ```

   Behandl hashen som adressen selv: den, der gætter på en adresse, kan kontrollere gættet med den. Den hører kun til i variablen.
4. Sæt `LOGIN_TEST_ACCOUNT` til kontoens nummer og `LOGIN_TEST_EMAIL_SHA256` til hashen (64 tegn, små bogstaver). `LOGIN_TEST_USERS` bruges ikke mere; findes den, også tom, er testen lukket. Skal Google med, så sæt også `LOGIN_TEST_GOOGLE_CLIENT_ID` og `LOGIN_TEST_GOOGLE_CLIENT_SECRET` (samme klient som i afsnittet ovenfor, og Google-kontoen skal være testbruger, så længe samtykkeskærmen står til "Testing"). `PASSWORD_LOGIN`, `GOOGLE_CLIENT_…` og `APPLE_LOGIN_…` skal være tomme, ellers er testen lukket.
5. Udrul igen, så variablerne kommer med.

**Kontrol:** loggen skal sige `the closed login test is open for 1 account: password` (og `, Google`, hvis Google er med). Står der `is closed`, siger linjen hvorfor: navnet på en variabel, der er forkert, eller `no such account` (nummeret findes ikke), `not the original account` (nummeret hører til en anden adresse end den, hashen er lavet af) eller `no free access` (tænd den, se ovenfor). `/api/v1/logins` skal sige `password` `true`, `google` `true`, hvis Google er med, og `apple` `false`. `/health/logins` og en trykt kode skal svare som før.

**Prøv:** testeren logger ind med en kode på mail og vælger så en adgangskode under Konto. Det kræver en app, der sender sit token med (fra 0.1.5); 0.1.4 får svaret, at det er slukket. Bagefter kan testeren logge ud og ind med adgangskoden. "Glemt adgangskode" uden at være logget ind er ikke med i testen. Alle andre får samme svar, som når det hele er slukket, og ingen mail. Google virker også uden at være logget ind.

**Sluk kun Google:** fjern de to `LOGIN_TEST_GOOGLE_…`, og udrul. **Sluk alt:** fjern alle `LOGIN_TEST_…`, udrul, og kontrollér, at `/api/v1/logins` siger `false` tre gange. Slukkes kontoens fri adgang, eller slettes kontoen, er testen også lukket fra næste kald, men fjern variablerne alligevel. Login, der er begyndt, kan ikke gøres færdige. Koder på mail virker stadig, men tilføjer ingen loginmåde.

**Det bliver gemt efter slukning:** kontoens adgangskode (kun som scrypt-hash) og forbindelsen til Google. De åbner intet, så længe loginmåderne er slukket. Telefoner, der er logget ind, bliver det i op til 90 dage uden brug. Halvfærdige login ryddes efter højst 15 minutter plus næste oprydning, og tællerne i hukommelsen efter højst 24 timer. Fri adgang bliver, til den slukkes for sig.

**Ryd op:** testeren fjerner adgangskode og Google under kontoen i appen, også efter at testen er slukket. Gør det, før loginnet tændes for alle, hvis de ikke skal virke dér. Telefoner, der er logget ind, bliver det, til der logges ud. Tilladelsen hos Google fjernes på Google-kontoen under "Tredjepartsapps og -tjenester". Slettede rækker er ude af sikkerhedskopierne efter 30 dage.

**Tilbagerulning:**

1. Fjern alle `LOGIN_TEST_…`, og udrul. Kontrollér, at `/api/v1/logins` siger `false` tre gange. Det lukker testen og er som regel nok.
2. Skal koden også tilbage, så peg appens gren på `rollback/dynamisk-77099fd8`, og udrul. Den udgave kender ikke `LOGIN_TEST_ACCOUNT`, så testen er lukket i den. Er databasen på version 9 (udgivelsen med advarsler pr. adresse), nægter den at starte: brug så `release/dynamisk-step1` i stedet, se Tilbagerulning. Testen er lukket dér, når variablerne er fjernet. Gå ikke længere tilbage: ældre udgaver kan lave to abonnementer til samme konto.

### Cloudflares adresser

Serveren kan nås uden om Cloudflare, og så kan hvem som helst skrive `cf-connecting-ip` selv. Tjenesten bruger derfor kun headeren, når den, der forbinder (sidste led i `X-Forwarded-For`, som Traefik skriver), har en af Cloudflares adresser. Ellers tæller grænserne den, der forbinder. Listen står i `service/client-ip.js` med dato og kilde.

**Opdatér den**, når Cloudflare ændrer den, og ellers en gang om året: hent https://www.cloudflare.com/ips-v4 og https://www.cloudflare.com/ips-v6, ret `ranges` og `read`, kør `node --test test/service-client-ip.test.js`, og udrul `dynamisk`.

**Er den forældet**, går intet ned, og trykte koder er ikke berørt. Men alle, der kommer gennem et nyt Cloudflare-område, deler grænse for login, anmeldelser, fortrydelser og tjek af links, så nogle kan få "For mange forsøg". Det samme sker, hvis Traefik ser Dockers egen gateway i stedet for Cloudflare. En privat adresse giver aldrig tillid.

**Loggen** siger højst en gang i døgnet `cf-connecting-ip came from outside Cloudflare's addresses and was not used`. En enkelt gang er det en fremmed, der går uden om. Kommer den hver dag, så sammenlign listen med Cloudflares, og se i Traefiks log, hvilke adresser der forbinder, også over IPv6.

**Ved hver udrulning af `dynamisk`:** log ind én gang gennem `https://konto.qrtool.dk/login`, og læs loggen for `came from outside Cloudflare's addresses`. Kommer linjen, mens der kun er almindelige besøg, ser Traefik ikke Cloudflares adresser, og alle kunder deler én grænse på 20 login i timen. Rul tilbage, og find årsagen.

**Kun A-poster.** `konto.qrtool.dk` og `go.qrtool.dk` har kun A-poster til serveren bag Cloudflare. Cloudflare forbinder derfor over IPv4, hvor Traefik ser den rigtige modpart (målt 24/12-2026: 213 forbindelser fra Cloudflare, 1 direkte, ingen fra Dockers adresser). De må først få en AAAA-post, når det er bekræftet i Traefiks log, at den ser rigtige IPv6-modparter og ikke Dockers gateway. Læs loggen som ovenfor bagefter.

Sundhedstjek uden om Cloudflare virker som før.

### Tilbagerulning

Er der ingen ny migration i udgaven, så udrul det forrige image. Er der en, så **ret helst fremad** med en ny udgave, eller brug en gren, der er lavet til at køre på den nye database: ældre kode nægter at starte på en nyere database, og så virker ingen af de trykte koder. En udgave med en ny migration udrulles i to trin, se [Udgivelsen med advarsler pr. adresse](#udgivelsen-med-advarsler-pr-adresse): først et fortrin, der kan køre på både den gamle og den nye database, og så udgaven selv.

**Vejen tilbage fra version 9** (advarsler pr. adresse): peg appens gren på `release/dynamisk-step1`, og udrul. Der skal ikke røres ved databasen. Udgaven er `44c11656`, som tager version 8 og 9, som de er, og aldrig ændrer versionen. Den nye udgave kan starte på databasen igen bagefter: peg grenen på `master`, og udrul. Tjek `/health` og en trykt kode begge gange. Peg ikke på `44c11656` selv, når databasen er på version 9: den nægter at starte, og så virker ingen af de trykte koder.

- `web` skal ikke rulles tilbage: adresserne gemmes stadig, så privatlivspolitikken skal stadig nævne dem.
- Advarsler gælder stadig: skifter ejeren tilbage til en adresse, koden har fået en advarsel for, kommer advarslen igen. `release` glemmer advarslen for adressen, og den slettes også med koden og kontoen.
- Imens siger advarselssiden igen, at siden bag koden er markeret, også når ejeren er skiftet til en anden adresse siden, og Googles forbehold mangler. `show` viser ikke tidligere advarsler, og `flag <slug> <grund>`, `block <slug> <grund>` og `release <slug>` gælder den adresse, koden har i det øjeblik, uden mærke. En side, en person har markeret, kan imens bruges i andre koder, også nye. De bliver ved med at virke, når den nye udgave kører igen. Svarer Web Risk ikke, kan en gammel advarsel fra Google komme igen på en adresse, der er fundet ren ved en ændring; den forsvinder, når Web Risk svarer ved næste scanning eller daglige tjek.
- Grenen må ikke flettes til `master`, og den passer kun til version 8 og 9. Til en migration 10 laves et nyt fortrin fra den udgave, der er i drift. `rollback/dynamisk-44c11656-v9` er afløst: den lavede selv migrationen, så allerede det første trin ændrede databasen.

### Gendan kopien fra før en migration

Kun når selve databasen er gået i stykker ved migrationen, så heller ikke fortrinnet kan køre på den. Er det kun den nye udgave, der fejler, så brug "Vejen tilbage" ovenfor: den taber ingenting. Det gøres med en variabel i Dokploy, uden adgang til containeren. Kræver Mads' ja, for alt siden kopien går tabt.

Kopien ligger ved siden af databasen og hedder fx `qrtool.db.v8-20261228T080000Z-0123456789abcdef.copy`. Navnet står i loggen ved hver start, sammen med, om den udgave, der kører, kan gendanne den.

**Fristen er kl. 02:30 natten efter migrationen.** Så bliver kopien slettet, og bagefter er der ingen vej til version 8 uden adgang til serveren og de daglige backupper. Det er et valg: kopien ville ellers gøre løftet om 30 dage forkert. Fortrinnet kan stadig køre på version 9, så en fejl i den nye udgave kan også rulles tilbage senere.

1. Gem loggen, og skriv kopiens navn ned.
2. Peg appens gren på `release/dynamisk-step1`, og udrul **uden** variablen. Så er det meste bygget, før noget stoppes, og kan fortrinnet køre på databasen, er resten ikke nødvendigt.
3. Stop `dynamisk` i Dokploy. Fra nu af virker ingen trykte koder, til punkt 4 er færdigt. Stoppet skal med: `44c11656` og nattens backup-kommando kender ikke tjenestens låsefil, og en af dem kunne ellers åbne den gamle fil i det øjeblik, den bliver skiftet.
4. Sæt `RESTORE_DATABASE_COPY` til `<navnet>@<tid>`, fx `qrtool.db.v8-20261228T080000Z-0123456789abcdef.copy@2026-12-28T10:30Z`, og udrul. Tiden er, hvor længe det må prøves: vælg en halv time frem og højst to timer. Den er i UTC, altså dansk tid minus en time om vinteren og minus to om sommeren. Loggen skal sige `database: restored from … version 8` og bagefter `database: version 8, this edition runs on 8 and 9`. Tjek `/health` og en trykt kode.
5. Fjern variablen, og udrul igen. Glemmes det, sker der ikke noget: kopien bruges kun én gang, og loggen siger `has been restored once`.
6. Afstem samme dag, se nedenfor.

`master` afviser kopien, for den ville straks lave migrationen igen. Kan fortrinnet heller ikke køre på den gendannede database, så peg grenen på `drift/dynamisk-44c11656` (den uændrede `44c11656`), og udrul: databasen er da på version 8. Vend tilbage til fortrinnet før kl. 02:30, for `44c11656` sletter ikke kopierne. Se ellers "Når `compact` har fejlet en nat".

**Siger loggen `NOT restored`,** er intet ændret, og tjenesten kører videre på den database, den har. Linjen siger hvorfor: kopien er væk, er beskadiget eller passer ikke til udgaven, disken er fuld, eller tiden er gået. **Fjern variablen med det samme.** Afvisningen bliver husket, så samme værdi ikke bliver prøvet igen ved en senere genstart eller udrulning. Et nyt forsøg er en bevidst handling: sæt variablen igen med en ny tid. Siger loggen også `that was not remembered`, kunne afvisningen ikke skrives, fx fordi disken er fuld. Så kan en genstart prøve igen, men kun til tiden i variablen.

**Siger den `not restored yet, another process uses it`,** er tjenesten ikke startet. Swarm starter den igen, og gendannelsen sker af sig selv, når den anden proces er væk, dog kun til tiden i variablen. Fjern variablen, hvis den ikke skal ske. Bliver gendannelsen afbrudt, gør næste start den færdig.

**Den gamle database** flyttes til side som `qrtool.db.aside-…` og slettes kl. 02:30 samme nat. Den må ikke ligge længere: det, kunder sletter efter gendannelsen, står der stadig, og den ville komme med i nattens backup. Afstemningen har altså kun resten af dagen. Skal der bruges mere tid, skal Mads sige ja til at tage en kopi ud af serveren, og den skal slettes senest 30 dage efter gendannelsen.

**Nye trykte koder kan gå tabt for altid.** Koder, der er lavet mellem migrationen og gendannelsen, findes kun i den gamle database. Den slettes kl. 02:30 samme nat, og ingen har i dag adgang til at læse den. Bliver de ikke skrevet ud og oprettet igen inden da, giver de 404 for altid, også når de er trykt. Mads skal vide det, før han siger ja til en gendannelse, og adgangen skal være på plads først.

**Det går tabt** (alt fra migrationen til gendannelsen). Loggen siger, hvor mange konti, koder, abonnementer og fortrydelser der kun er i den gamle database, og hvor mange der kun er i kopien, som `accounts 2/1`:

| Tabt | Følge | Det skal gøres |
|---|---|---|
| Nye koder | Trykte koder fra perioden giver 404 | Opret dem igen med samme slug ud fra den gamle database, før den slettes kl. 02:30. Det er det vigtigste |
| Ændrede destinationer | Koden fører til den gamle adresse | Sammenlign `codes` i de to databaser, og skriv til ejeren |
| Nye konti | Kunden kan logge ind igen med samme mail, men får en ny, tom konto | Flyt koder og Stripe-kunde til den nye konto |
| Køb hos Stripe | Kunden har betalt uden at have adgang og kan komme til at købe igen | Send hændelserne fra perioden igen fra Stripes dashboard. Står der `is active but has no account` i loggen, mangler kontoen sit `stripe_customer_id`: sæt det, eller betal købet tilbage |
| Opsigelser og afviste betalinger hos Stripe | Kunden har adgang, der er slut | Send hændelserne igen |
| Køb i appen | Som hos Stripe | Tjenesten opdager først købet, når appen beder om en opdatering, eller når RevenueCat sender næste hændelse. Send derfor hændelserne igen fra RevenueCat, hvis det kan lade sig gøre, eller bed kunden åbne appen. Er kontoen ny, så find kunden i RevenueCat på `app_user_id` fra den gamle database |
| Slettede konti og koder | De er der igen | Slet dem igen samme dag. Det er tallet efter skråstregen. De 30 dage løber fra den første sletning. Kunden hos Stripe og RevenueCat er allerede slettet |
| Fortrydelser | De er væk, og fristen løber | Find dem i mailen til `ABUSE_EMAIL`, og behandl dem i hånden |
| Advarsler, spærringer og blokerede domæner | En spærret kode virker igen | Sæt dem igen med det samme |
| Scanninger | Tallene for perioden mangler | Kan ikke genskabes fra andre steder end den gamle database |
| Adgangskoder, Google og Apple | Som de var, da kopien blev taget | En kunde, der har skiftet adgangskode, skal gøre det igen |

Alle bliver logget ud, også i appen. Ellers ville en, der er smidt ud siden kopien, komme ind igen.

At læse den gamle database, eller at oprette en kode med et bestemt slug, kræver adgang til containeren eller en schedule på appen, og det skal Mads sige ja til for sig.

**Nødvej, kræver Mads' ja hver gang:** resten af afsnittet sætter versionsnummeret i driftens database med hånden. Det kræver adgang til containeren, og en fejl kan stoppe alle trykte koder. Brug det kun, hvis grenen ovenfor ikke kan bruges.

Migration 3 (appen og RevenueCat), 4 (fortrydelser), 5 (ønsket om straksstart) og 6 (sletning hos RevenueCat) tilføjer kun kolonner og tabeller, så den gamle kode kan køre på databasen, når versionsnummeret sættes tilbage. Prøvet fra 5 til 3 og fra 6 til 5 og frem igen uden datatab. Gendan ikke en backup i stedet: så mangler de koder, køb og fortrydelser, der er kommet til siden, og en kode, der er trykt i mellemtiden, dør.

**Fra version 8 til 7** (fri adgang): følg punkt 3-5 herunder med `= 7` i punkt 4. Før den nye udgave udrulles igen, skal versionen ikke sættes: migration 8 kan køres to gange. Advarslen i punkt 4 er anderledes her: kører `admin.js`, eller genstarter den nye udgave, efter at versionen er sat, fejler intet, men versionen bliver 9 igen, og så nægter den gamle udgave at starte. Sæt den i så fald til 7 igen, aldrig til 5. `web` skal ikke rulles tilbage. Imens er en konto med fri adgang en almindelig konto uden abonnement: de trykte koder virker, men de kan ikke ændres, og siden tilbyder et køb. Køb ikke noget. Adgangen er der igen, når den nye udgave kører.

**Fra version 7 til 6** (adgangskode, Google og Apple): følg punkt 3-5 herunder med `= 6` i punkt 4. Før den nye udgave udrulles igen, skal versionen ikke sættes: migration 7 kan køres to gange. Advarslen i punkt 4 er anderledes her: kører `admin.js`, eller genstarter den nye udgave, efter at versionen er sat, fejler intet, men versionen bliver 9 igen, og så nægter den gamle udgave at starte. Sæt den i så fald til 6 igen, aldrig til 5. `web` behøver kun at blive rullet tilbage, hvis politikkerne allerede fortæller om loginnet. Imens logger alle ind med en kode på mail, og de tre nye måder virker igen bagefter. To ting mangler, for den gamle udgave kender ikke tabellerne:

- Slettes en konto imens, forsvinder adgangskode og forbindelser med den, men Apples adgang bliver ikke afsluttet. Kunden kan selv gøre det i telefonens indstillinger.
- Beviser en ejer imens, at adressen er deres, mister den, der eventuelt lavede kontoen på forhånd, ikke sin adgang. Det sker, næste gang ejeren logger ind i den nye udgave.

**Fra version 6 til 5:** følg punkt 3-6 herunder med `= 5` i punkt 4 og `= 6`, før den nye udgave udrulles igen. `web` behøver ikke at blive rullet tilbage. Den gamle udgave sletter ikke kunder hos RevenueCat. De, der venter, bliver slettet, når den nye kører igen, men id'erne på konti, der bliver slettet imens, gemmes ingen steder og kan ikke findes i databasen bagefter. Gør derfor sådan, hvis appen sælger:

- Gem backuppen fra punkt 3. Den har id'erne på de konti, der fandtes ved tilbagerulningen. Når den nye udgave kører igen, viser denne kommando dem, der er slettet siden:
  `docker exec <container> node -e "const d=new (require('node:sqlite').DatabaseSync)('/data/qrtool.db',{readOnly:true});d.exec('ATTACH \'/data/foer-tilbagerulning.db\' AS f');for(const r of d.prepare('SELECT app_user_id FROM f.accounts WHERE app_used = 1 EXCEPT SELECT app_user_id FROM accounts').all())console.log(r.app_user_id)"`
- Slet de kunder i RevenueCat (nederst på kundens side), undtagen anmeldernes id, og slet så backuppen: `foer-tilbagerulning.db` og, hvis de findes, `foer-tilbagerulning.db-shm` og `foer-tilbagerulning.db-wal`.
- En konto, der er både oprettet og slettet under tilbagerulningen, er ikke i backuppen. Find den i RevenueCat blandt de kunder, der er oprettet i perioden: det er dem, hvis id ikke findes i tabellen `accounts`.

**Fra version 5 til 3**, udgaven fra før fortrydelserne:

1. Rul `web` tilbage først, ellers fører "Fortryd aftale" til en 404-side.
2. Skriv åbne fortrydelser ned: `docker exec <container> node service/admin.js withdrawals`. Den gamle udgave viser dem ikke og sender ikke det, der venter. Fortrydelser skal imens komme på mail.
3. Tag en backup under et andet navn, så den fra før udgivelsen ikke bliver overskrevet: kommandoen i punkt 7 med `/data/foer-tilbagerulning.db` i stedet for `/data/backup.db`.
4. Hav det forrige image klar til udrulning. Sæt så versionen, og udrul straks:
   `docker exec <container> node -e "new (require('node:sqlite').DatabaseSync)('/data/qrtool.db').exec('PRAGMA user_version = 3')"`
   Den nye udgave kører videre, for den læser kun versionen ved start. Kør ikke `admin.js` efter dette punkt, og genstart ikke den nye udgave: begge vil lave migrationerne igen og fejle på tabeller, der findes. Sker det, så sæt versionen til 5 igen.
5. Tjek `/health` og en trykt kode.
6. Før den nye udgave udrulles igen: samme kommando med `= 5`, umiddelbart før. Ellers fejler den med "table withdrawals already exists".

En automatisk løsning, hvor enhver gammel kode accepterer en nyere database, er fravalgt: den ville ikke hjælpe den udgave, der allerede kører, og den kan ikke selv vide, om en senere migration kun tilføjer.

### Udgivelsen med advarsler pr. adresse

Databasen går fra version 8 til 9. Tjenesten begynder at gemme de adresser, en kode har fået advarsler for, så teksten om det skal være ude først. Alt kan styres med grenen, variablerne og loggen i Dokploy. Ingen ssh, ingen root og ingen Docker-kommandoer.

**Før:** nattens schedule skal køre `compact` før backuppen (se "Hver nat"), ellers kommer kopien fra migrationen med i Object Storage. Udrul efter kl. 06 og før middag, så der er længst tid til at opdage en fejl, før kopien slettes kl. 02:30.

**Natten, kl. 02-06 dansk tid:** da laves der hverken migration, generalprøve eller gendannelse. En kopi fra de timer kunne komme med i nattens backup, som gemmes i 30 dage. Tjenesten holder selv reglen, også ved en tilfældig genstart, og loggen siger det:
- Den nye udgave kører videre på version 8 (`not migrated between 02:00 and 06:00`) og migrerer først, når den startes igen efter kl. 06. Alarmen går imens.
- Fortrinnet holder ingen generalprøve (`NOT HELD`). Genstart det efter kl. 06.
- En gendannelse afvises (`nothing is restored between 02:00 and 06:00`). Kopien slettes alligevel kl. 02:30, så en gendannelse skal være i gang inden kl. 02.
- **Kan databasen slet ikke læses i det tidsrum, er de trykte koder nede til kl. 06.** Det kan ikke omgås i Dokploy. Er tjenesten helt nede, bliver kopien liggende, for det er tjenesten, der sletter den. Gendan så efter kl. 06 med en ny tid i variablen.

Vinduet dækker oprydningen kl. 02:30, `compact` kl. 03:20 og backuppen kl. 03:35. Det er langt nok til, at det også holder, hvis de sidste to er sat i UTC, som er kl. 04:20 og 04:35 om vinteren og en time senere om sommeren.

**Hukommelse:** generalprøven er en ekstra proces i under et minut. Den brugte omkring 84 MB ved en database på 32 MB. `dynamisk` har ingen hukommelsesgrænse i Dokploy, så det er serverens fælles hukommelse. Den ledige mængde er ikke målt.

**Swarm er ikke vejen tilbage.** Dokploy bruger efter sin kildekode det samme navn, `:latest`, til alle udgaver og gemmer ikke et image pr. udgave. Swarms egen tilbagerulning kan derfor starte den nye udgave igen. Vejen tilbage er altid, at et menneske peger grenen på den udgave, der skal køre, og udruller. De seneste 11 udrulninger tog 44-47 sekunder. Er tjenesten helt nede, er et rimeligt skøn for nedetiden mindst et minut plus den tid, det tager at opdage fejlen.

| Trin | Gren | Databasen | Går det galt |
|---|---|---|---|
| 1. Fortrin | `release/dynamisk-step1` | Uændret, version 8 | Udrul `drift/dynamisk-44c11656`, som er den udgave, der kører i dag |
| 2. `web` | `master` | Ingen | Udrul den forrige `web` |
| 3. Den nye udgave | `master` | Kopi, kontrol og migration til 9 i én transaktion | Nægtes migrationen, kører den nye udgave selv videre på version 8, og alarmen går. Udrul fortrinnet, både før og efter migrationen |
| 4. Nødsituation | `release/dynamisk-step1` med `RESTORE_DATABASE_COPY` | Tilbage til kopien, version 8 | Udrul `drift/dynamisk-44c11656`, som kører på version 8 |

1. **Fortrin:** peg `dynamisk` på `release/dynamisk-step1`, og udrul. Loggen skal sige `database: version 8, this edition runs on 8 and 9`. Tjek `/health`, en trykt kode og et login. Lad den køre mindst et døgn, også gennem nattens schedule.
   - **Generalprøven:** få sekunder efter starten prøver fortrinnet migrationen på en kopi, som bliver slettet igen. Databasen bliver kun læst, og scanninger venter ikke. Loggen siger størrelse, ledig disk, antal rækker og tid, og til sidst `rehearsal of version 9: PASSED` eller `NOT PASSED`.
   - **Trin 3 må først udrulles, når der står `PASSED`.** Er der gået mere end et døgn siden, så genstart fortrinnet i Dokploy, og læs linjen igen. Står der `NOT PASSED`, siger linjen før hvorfor.
2. **`web`:** udrul, og kontrollér, at `https://qrtool.dk/privatlivspolitik` og `https://qrtool.dk/en/privacy-policy` er opdateret 27. december 2026.
3. **Den nye udgave:** peg `dynamisk` på `master`, og udrul. Loggen skal sige:
   - `database: version 8 to 9 in … ms, … rows before and … after, all checks passed`
   - `database: copy from before it qrtool.db.v8-….copy, … bytes, checked`. Skriv navnet ned.
   - `database: version 9, this edition runs on 9`
4. Tjek `/health`, en trykt kode, et login og en ændring af en kode.
5. Dagen efter: nattens schedule skal være grøn, og loggen ved næste start må ikke nævne en `.copy`.

Siger loggen `Migration 8 to 9 not done, the database is as it was`, er intet sket med databasen, og linjen siger hvorfor. Den nye udgave kører så videre på version 8 med trykte koder, login og salg åbent. Kun det nye om advarsler pr. adresse mangler. `/health` er grøn, men `/health/withdrawals` svarer 503 med `database: still at version 8`, så alarmen går. Udrul fortrinnet samme dag, og find årsagen. En genstart af den nye udgave prøver migrationen igen, dog ikke kl. 02-06.

**Imens dækker alarmen over andre fejl.** Den er allerede rød, så en ny fejl i betaling eller fortrydelser giver sandsynligvis ingen ny besked. Åbn derfor `https://konto.qrtool.dk/health/withdrawals` mindst morgen og aften, til fortrinnet kører, og læs teksten, ikke kun farven. Står der kun `database: still at version 8, …`, er resten i orden. Står der noget foran, fx `payments: …`, er det en ny fejl, som skal ordnes for sig.

Migrationen nægter på forhånd, hvis disken mangler plads, eller hvis den første læsning viser, at det hele vil tage over 20 sekunder. Den nægter også, hvis tiden er gået, når der ses efter mellem trinene. Et enkelt kald til SQLite eller disken kan ikke afbrydes indefra. Hænger det, slår tjenesten sig selv ihjel 25 sekunder efter, at den gik i gang, og databasen er stadig på version 8. Den start, der følger, prøver ikke igen i den første time, men kører på version 8. Imens virker de trykte koder ikke. Kun selve COMMIT er uden grænse.

**PR og CI for fortrinnet:** grenen må ikke flettes til `master`. Opret PR'en mod `drift/dynamisk-44c11656`, så kører CI, eller start CI i hånden på grenen. Dokploy kan udrulle grenen direkte.

**Adgang, der skal bruges:** at skifte gren, sætte variabler, udrulle, stoppe og læse loggen på appen `dynamisk` i Dokploy, og skriveadgang til repoet på Forgejo. Til afstemning efter en gendannelse også Stripes og RevenueCats dashboards.

### Udgivelsen med fortrydelse og appens sider

Én udgivelse med begge apps lige efter hinanden. Databasen går fra version 3 til 5.

1. Sæt "Senest ændret" og "Last changed" i vilkårene til udrulningsdagen, kør sitemap-scriptet, og merge til `master`.
2. Tag en backup (punkt 7), kopiér den ud af serveren, for den daglige backup kl. 03:20 overskriver den, og se, at databasen har version 3:
   `docker exec <container> node -e "console.log(new (require('node:sqlite').DatabaseSync)('/data/qrtool.db').prepare('PRAGMA user_version').get())"`
3. **Variabler:** ingen nye er nødvendige. Lad `STRIPE_PORTAL_CONFIGURATION_APP` være tom, til portalen findes, og de fire til anmelderne være tomme, til appen sendes til godkendelse. `REVENUECAT_SANDBOX` må aldrig sættes i produktion.
4. Udrul `dynamisk`. Tjek `/health`, `/health/withdrawals`, `/fortryd?lang=da` og `/fortryd?lang=en` på `konto.qrtool.dk` (alle 200), en trykt kode, og at databasen har version 5.
5. Udrul `web` straks efter. Indtil da giver tjenestens links til `/app/`-siderne 404. Tjek `/`, `/vilkaar`, `/en/terms`, `/app/vilkaar` og `/app/faerdig`.
6. Sæt overvågning på `/health/withdrawals` (punkt 9).

## CI (Forgejo Actions)

| Workflow | Kører på | Trin |
|---|---|---|
| `.forgejo/workflows/ci.yml` | push til `master`, pull request, manuelt | Node 24, `npm ci`, `npm run lint`, Chromium, `npm test` (kræver fuld git-historik) |
| `.forgejo/workflows/quality.yml` | pull request (ikke når kun `service/`, `docs/`, `test/` eller `*.md` i roden er ændret), manuelt | `npm ci`, Chromium, `npm run build`, `npm run quality` |

Ingen af dem udruller.

**Krævede tjek på `master`:** skal branch protection i Forgejo kræve et tjek, så brug kun `CI / test (pull_request)`, som kommer på alle pull requests. En pull request, der mangler et krævet tjek, kan ikke merges, så kræv ikke disse to:

- `CI / test (push)`: statussen hører til push-kørslen, som kun sker på `master`. På en pull request kører CI som `CI / test (pull_request)`, så push-statussen mangler dér.
- `Quality / quality (pull_request)`: statussen mangler, hvis `paths-ignore` i `quality.yml` springer en pull request over. Se [docs/quality-ci.md](docs/quality-ci.md).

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

DNS, TLS-certifikat, Dokploy-indstillinger, Stripe (produkt, priser, portal, webhook) og indsendelse af `https://qrtool.dk/sitemap.xml` til Google Search Console og Bing Webmaster Tools.

<!-- udgiv-test 3 (5/11-26): harmløs ændring til test af den automatiske udgivelse -->
<!-- udgiv-test 4 (8/11-26): harmløs ændring til test af den automatiske udgivelse -->

## Portalen til appen

Butikkerne tillader ikke, at appen fører til et køb. Derfor skal den portal, appen åbner, ikke vise planer og priser. Opret én ekstra konfiguration. Det ændrer ikke den, der findes. Nøglen skal være den samme slags (test eller live) som i `STRIPE_SECRET_KEY`, og den skal have skriveadgang til kundeportalen.

```bash
read -rsp 'Stripe-nøgle: ' KEY; echo
curl -sS -K <(printf 'user = "%s:"\n' "$KEY") https://api.stripe.com/v1/billing_portal/configurations \
  -H 'Stripe-Version: 2026-12-16.endive' \
  -d 'name=QR Tool, appen' \
  -d 'business_profile[terms_of_service_url]=https://qrtool.dk/app/vilkaar' \
  -d 'business_profile[privacy_policy_url]=https://qrtool.dk/app/privatlivspolitik' \
  -d 'features[payment_method_update][enabled]=true' \
  -d 'features[invoice_history][enabled]=true' \
  -d 'features[customer_update][enabled]=true' \
  -d 'features[customer_update][allowed_updates][]=name' \
  -d 'features[customer_update][allowed_updates][]=address' \
  -d 'features[customer_update][allowed_updates][]=tax_id' \
  -d 'features[subscription_cancel][enabled]=true' \
  -d 'features[subscription_cancel][mode]=at_period_end' \
  -d 'features[subscription_update][enabled]=false' \
  -d 'login_page[enabled]=false'
unset KEY
```

Sæt svarets `id` (`bpc_...`) i `STRIPE_PORTAL_CONFIGURATION_APP`, og genstart `dynamisk`. Links til vilkår og politik skal pege på siderne under `/app/`; er de tomme, bruger Stripe kontoens egne. Åbn portalen fra appen bagefter, og se efter, at der ikke er planer at skifte til.
