# Deploy og drift

Produktionen er `https://qrtool.dk` (`www.qrtool.dk` står også i `dokploy.json` og `nginx.conf`). Sitet er statisk: ingen backend, database eller hemmeligheder. Dynamiske koder kører som en selvstændig app, se [Tjenesten til dynamiske koder](#tjenesten-til-dynamiske-koder).

## Udrulning

Dette afsnit gælder kun sitet, appen `web`. Tjenesten til dynamiske koder udrulles aldrig efter det, se [Udgaver, der må udrulles](#udgaver-der-må-udrulles).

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

En egen Dokploy-app ved siden af sitet: `dynamisk` i samme projekt, på samme server som sitet. Den har været i drift siden 22/12-2026 med Stripe i live-tilstand, og den udrulles manuelt. **Se [Udgaver, der må udrulles](#udgaver-der-må-udrulles) først, og udrul den aldrig bare fra `master`.** Byggekonteksten skal være `.`, så `service/Dockerfile.guarded` kan se `lib/`, `fonts/` og `icon.svg`. Begge domæner går gennem Cloudflares proxy, derfor `CLIENT_IP_HEADER=cf-connecting-ip`, og Cloudflares e-mail-omskrivning er slået fra for de to værter. Ellers vises kundens egen adresse som "[email protected]".

**Rækkefølge.** Sitet linker til `konto.qrtool.dk`. Får tjenesten nye sider, som sitet linker til, så udrul `dynamisk` først og `web` lige efter. En merge udruller ingen af dem.

1. **DNS:** `konto.qrtool.dk` (konto og betaling) og `go.qrtool.dk` (adressen i de trykte koder) peger på Dokploy-serveren. Adressen i trykte koder kan aldrig ændres bagefter.
2. **App:** byg `service/Dockerfile.guarded` med repoets rod som kontekst, `createEnvFile` slået fra, port 3000, begge domæner, tomme felter for `command` og sundhedstjek (det står i Dockerfilen) og et volume på `/data`. Kør præcis én instans: SQLite og kald-grænserne hører til én proces. Se [Skift af udgave uden udfald](#skift-af-udgave-uden-udfald), før rækkefølgen ændres.
3. **Stripe:** ét produkt med to priser i DKK, 29 kr. pr. måned og 199 kr. pr. år, begge med `tax_behavior=inclusive`. Slå Stripe Tax til. Tjenesten sørger selv for, at en konto kun har ét abonnement: før en ny betalingsside lukker den kundens åbne sider og spørger Stripe, om der allerede er et. Det kræver ingen nye rettigheder til nøglen (Checkout Sessions: write og Subscriptions: read bruges i forvejen). Står der `STRIPE KEY LACKS A PERMISSION` i loggen, mangler nøglen en af dem: salget fortsætter, men en kunde kan komme til at købe to gange, så ret nøglen med det samme. Får en konto alligevel to, fx et i appen og et på nettet, står der `one account has 2 running subscriptions` i loggen, og så skal et menneske opsige og refundere det ene. Slå først prisen op på begge: hos Stripe for dem, der begynder med `sub_`, og i RevenueCat eller butikken for dem, der begynder med `rc:`. Er det ene et andet produkts abonnement, skal det blive. Slå ikke "Limit customers to 1 subscription" til på en Stripe-konto, der deles med andre produkter: Stripe kan genkende kunden på mailadressen og ville spærre for køb af et andet produkt. Kundeportalen skal tillade kortskift, fakturaer, opsigelse ved periodens udløb og skift mellem de to priser, men ikke pause. Deles Stripe-kontoen med andre produkter, så opret en egen portalkonfiguration (`bpc_...`) og sæt den i `STRIPE_PORTAL_CONFIGURATION`; ellers bruges kontoens standardportal. Appen skal have sin egen uden planskift, se "Portalen til appen" nedenfor. Tjenesten sender selv kvitteringer. På den delte konto er Stripes egne også slået til (22/12-2026), fordi andre produkter har brug for dem, så kunden får to.
4. **Betalingsfejl:** sæt Stripe til at annullere abonnementet, når alle forsøg er brugt. Så kan ejeren ikke længere ændre koder eller se scanninger, og ejeren får besked. De trykte koder virker stadig. Vælg aldrig "leave the subscription past-due": så beholder ejeren adgangen for altid uden betaling.
5. **Webhook:** `https://konto.qrtool.dk/stripe/webhook` med API-version `2026-12-16.endive` og hændelserne `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`, `invoice.paid` og `invoice.payment_failed`.
6. **Variabler:** se tabellen i [docs/dynamic-codes.md](docs/dynamic-codes.md). Start med testnøgler. Live kræver både en live-nøgle og `STRIPE_LIVE_MODE=1`.
7. **Backup:** kopiér databasen dagligt med SQLites egen backup, ikke ved at kopiere filen, mens tjenesten kører. I drift gør en Dokploy-schedule det kl. 03:20 (se "Hver nat" nedenfor), og volumet sendes til Object Storage kl. 03:35 (30 kopier). I hånden: kør hele linjen fra "Hver nat". Backuppen alene fejler med `database is locked`, for tjenesten giver kun plads til den lige efter `compact`.
   Direkte opslag i `/data/qrtool.db` med `node -e` fejler også med `database is locked`, mens tjenesten kører. Slå op i `/data/backup.db`, eller brug `node service/admin.js`, som går gennem tjenesten.
8. **Tjek:** `curl -fsS https://konto.qrtool.dk/health` giver `ok`. Lav et testkøb, opret en kode, scan den, skift destination, og scan igen.
9. **Overvågning:** sundhedstjek på begge domæner. Er tjenesten nede, virker ingen af de trykte koder. Overvåg også `https://konto.qrtool.dk/health/withdrawals`: 503 betyder, at en fortrydelse har ventet over en time på sin mail, eller at en sag har været åben i over 10 dage. Se den med `node service/admin.js withdrawals`. Overvåg desuden `https://konto.qrtool.dk/health/app-sales` for sig: 503 betyder, at appen ikke kan sælge, fordi Stripe ikke svarer. Sæt den overvågning op, samme dag udgaven udrulles, for den alarm vises ikke andre steder. Alarmen må ikke gå via den samme mailserver. Samme adresse svarer også 503, når salget har et problem, se "Når alarmen siger payments" nedenfor. Læs altid hele svaret: er adressen allerede nede, kommer der ingen ny alarm, når der kommer en grund mere. Sælger appen abonnementer, så overvåg også `https://konto.qrtool.dk/health/store-deletions`: 503 betyder, at slettede konti stadig findes hos RevenueCat, og svaret siger hvorfor. Overvåg også `https://konto.qrtool.dk/health/limits`: 503 betyder, at tællerne for login, formularer eller appen har været fulde inden for den sidste time, og svaret siger hvilke. Kunderne kommer stadig ind, men nogen prøver sandsynligvis at omgå grænserne. Overvåg også `https://konto.qrtool.dk/health/logins`, også mens login med adgangskode, Google og Apple er slukket: 503 betyder også, at der er sendt mindst 1.000 loginmails i det seneste døgn, og svaret siger hvor mange. Så prøver nogen sandsynligvis at gætte koder til mange adresser på én gang. Intet lukker af sig selv. Ellers svarer den kun `ok`, for alle kan læse den. Tallet nulstilles, når tjenesten genstarter. Lige efter midnat skriver tjenesten også tallet i loggen, aldrig en adresse: `login mails in the last 24 hours: 12`. Er den startet inden for det seneste døgn, står der, hvor mange timer den har talt. Brug de linjer til at se, hvad der er normalt. Ligger det altid højt, fordi der er kommet flere kunder, så hæv `MANY_MAILS` i `service/logins.js`.

10. **Sletning for en kunde:** skriver en kunde, at kontoen skal slettes, og kan de ikke selv logge ind, så brug `node service/admin.js delete-account`. Sørg først for, at den, der skriver, ejer mailadressen. Fremgangsmåden står i [Deleting an account for a customer](docs/dynamic-codes.md#deleting-an-account-for-a-customer).
11. **Fri adgang til én konto:** se "Fri adgang til en konto" nedenfor.
12. **En gang om året:** ryd op i kunder hos Stripe, hvis konto er slettet. Dem uden faktura og betaling slettes med det samme (tjenesten gør det selv, når den kan), og dem med faktura, når der er gået fem år fra udgangen af det regnskabsår, den sidste hører til. Se [Customers at Stripe](docs/dynamic-codes.md#customers-at-stripe).

### Når alarmen siger payments

`curl -s https://konto.qrtool.dk/health/withdrawals` viser grunden. Står der ikke `payments:`, handler det om fortrydelser (punkt 9).

- **`payments: Stripe refuses the key (403) for …`:** Stripe-nøglen mangler en rettighed. Ret det med det samme. Nøglen skal have Customers: write, Checkout Sessions: write, Subscriptions: read og Customer portal: write (og Invoices: read og PaymentIntents: read til oprydning efter slettede konti). Ret rettighederne på den nøgle, der er i brug, i Stripes dashboard. Laves der en ny nøgle, skal `STRIPE_SECRET_KEY` skiftes og `dynamisk` udrulles. `making a customer` og `making a page` betyder, at kunder ikke kan købe. `reading a subscription` betyder, at de betaler uden at få adgang; Stripe sender beskeden igen af sig selv. `opening the portal` betyder, at kunder ikke kan opsige eller skifte kort hos Stripe. De andre betyder, at en kunde kan komme til at betale to gange: se bagefter efter `one account has 2 running subscriptions` i loggen. **Genstart `dynamisk`, når rettighederne er på plads.** Ellers slutter alarmen først, når det samme kald er lykkedes, og det kan tage uger. Imens er adressen nede, og så giver en ny grund ingen ny besked, heller ikke en fortrydelse med en frist. Mangler rettigheden stadig, kommer alarmen igen ved næste kald, der bruger den.
- **`payments: Stripe does not accept the key (401)`:** nøglen er forkert, lukket eller udløbet. Ingen kan købe, og betalte køb giver ikke adgang. Lav en ny nøgle med rettighederne ovenfor, skift `STRIPE_SECRET_KEY`, og udrul `dynamisk`. Send bagefter de fejlede hændelser igen fra Stripes dashboard, hvis Stripe er holdt op med at prøve. Alarmen slutter, når et kald til Stripe er lykkedes.
- **`payments: no payment page could be opened for an hour or more`:** mindst to forsøg på at købe er fejlet med en time eller mere imellem, og ingen er lykkedes imens. Regn med, at ingen kan købe, til du har set efter; det kan også være én kunde, hvis egen gamle side ikke kan lukkes. Søg efter `payment page not opened` i loggen. Ved 400: se, om priserne i `STRIPE_PRICE_MONTH` og `STRIPE_PRICE_YEAR` stadig er aktive hos Stripe. Ellers som i næste punkt. Alarmen slutter, når en betalingsside er åbnet, en uge efter det seneste fejlede forsøg, eller når `dynamisk` genstartes. Prøv selv med en konto uden abonnement: så længe alarmen står, giver en ny grund på samme adresse ingen besked.
- **`payments: payment pages not opened in the last 24 hours: …`:** mindst tre gange på et døgn har en kunde trykket på køb og fået fejlsiden. Kunder, der allerede har et abonnement og skulle sendes til Stripes kundeportal, tæller med. Den samme kunde tæller højst én gang i hver klokketime. Søg efter `payment page not opened` i loggen: linjen siger, om det var Stripe eller RevenueCat, og hvilken fejl. Ved 429, 5xx og timeout: se https://status.stripe.com, og prøv, om en ny betalingsside kan åbnes. Alarmen slutter, når færre end tre er fra det seneste døgn.
- **`https://konto.qrtool.dk/health/app-sales`** har sine egne alarmer, så de ikke skjuler en fortrydelse:
  - **`payments: the app could not sell for an hour or more, …`:** kunder, der lige har åbnet en betalingsside på sitet, kan ikke købe i appen, fordi Stripe ikke svarer. Andre kan købe. Tjenesten har selv spurgt Stripe hvert 10. minut i mindst en time, så det er ikke én kundes skyld. Søg efter `Stripe not asked about a payment on the site` i loggen, og følg ellers punkterne ovenfor. Alarmen slutter højst 10 minutter efter, at Stripe svarer igen.
  - **`payments: the app cannot sell to … customers, because Stripe does not close their payment pages`:** Stripe svarer på alt andet. Søg efter det samme i loggen. Alarmen slutter, når siderne er for gamle til at blive betalt, efter cirka en halv time.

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
   Uden `sh` foran giver den ikke plads til en backup bagefter, så ingen kunder venter. Den skal skrive `Nothing deleted is left in the database or its log`. Skriver den, at loggen var i brug, eller `database is locked`, så kør den igen. Går den galt, er databasen uændret.
3. Tjek `/health` og en trykt kode.
4. Tag en ny backup med kommandoen i punkt 7. Den overskriver `/data/backup.db`, som ellers stadig har det slettede.
5. De gamle kopier i Object Storage forsvinder af sig selv efter 30 dage. Slet kopier, der er taget i hånden, også `foer-tilbagerulning.db` med `-shm` og `-wal`, senest 30 dage efter, at de er taget.

**Hver nat:** ret Dokploy-schedulen kl. 03:20, så den skriver databasen om lige før backuppen. SQLite kan efterlade enkelte kopier, når den flytter rækker, og siden lover, at de er ude af sikkerhedskopierne efter 30 dage. Backuppen skal tages, også hvis det første fejler, og så skal schedulen stadig melde fejl:

```sh
node service/admin.js compact; c=$?; node -e "const s=require('node:sqlite');s.backup(new s.DatabaseSync('/data/qrtool.db'),'/data/backup.db').then(()=>console.log('ok'))" && exit $c
```

Schedulen ligger på selve appen i Dokploy med `sh` som shell, så skriv linjen præcis sådan: Dokploy sætter selv `docker exec` og `sh -c` foran. Står `ok` i loggen, er backuppen taget, også når kørslen er rød. Så er det `compact`, der fejlede; kør den igen i hånden.

Mellem de to kommandoer giver tjenesten plads til backuppen. Imens virker de trykte koder, og alt andet venter, normalt under et sekund. Er et køb i gang, venter backuppen på det i op til 15 sekunder. Når det ikke er slut, fejler begge kommandoer med `A request took too long to end`, og linjen skal køres igen, helst før volumet kopieres kl. 03:35. En forespørgsel tæller først, når alt dens indhold er modtaget, så en langsom forbindelse holder ikke backuppen tilbage.

### Udgaver, der må udrulles

Databasen til `dynamisk` er mærket, når en udgave med `service/one-writer.js` har kørt. **En udgave uden låsen og mærket kan ikke starte på den, og så er alt nede, også de trykte koder.** Udrul derfor kun med `scripts/deploy-service.js`, som kun kender de grene, der må bruges:

| Gren | Hvad det er | Kører på databasens version |
|---|---|---|
| `release/dynamisk-step1-no-gap` | Den nye udgave, vejen tilbage og en sidste reserve til de trykte koder i samme image. Kan give databasen videre til en ny container uden udfald. **Den, scriptet udruller** | 8 og 9 |
| `release/dynamisk-step1-starter` | Den samme uden den sidste del: hver senere udrulning lukker koder og køb i nogle sekunder. Scriptet udruller den kun, når den er nævnt | 8 og 9 |
| `release/dynamisk-step1-guard` | En tidligere udgave uden reserve | 8 og 9 |
| `release/dynamisk-step1-guard-413` | Den samme, og appen spørger også Stripe før et køb | 8 og 9 |
| `rollback/dynamisk-44c11656-guard` | Koden i `44c11656` med låsen og mærket. Den ligger som vejen tilbage i den første | Kun 8 alene, 8 og 9 som reserve |

- **Feltet `Dockerfile` i Dokploy skal stå på `service/Dockerfile.guarded`.** Filen findes kun i de to første grene. Peger appen på en anden gren, fejler bygningen, og det, der kører, bliver ikke rørt. De tre andre kan altså ikke bygges mere, og det er meningen.
- **Aldrig `master`,** før starteren er flettet ind i den. Det samme gælder enhver anden gren og ethvert commit, også dem, der har kørt i drift før.
- **`createEnvFile` skal være slået fra, før noget bygges,** også når der skiftes tilbage. Er feltet slået til, skriver Dokploy alle hemmeligheder i en fil ved siden af koden. Scriptet slår det fra, læser det igen og bygger ikke, hvis det ikke er bekræftet. Slå det aldrig til igen. Images fra før kan stadig indeholde nøglerne.
- **Tryk ikke på `Deploy` og `Rebuild` i Dokploy.** `Rebuild` bruger desuden koden, der ligger på disken, ikke den valgte gren.

### Skift af udgave uden udfald

Sådan skiftes der fra `44c11656` til udgaven med starteren. De trykte koder virker hele tiden, og et køb kan vente et par sekunder. Hvorfor felterne er, som de er, står i [One image, two editions](docs/dynamic-codes.md#one-image-two-editions).

1. Se i Dokploy, at der kører **præcis én container**. Kører der to gamle, kan intet hindre dem i at skrive ved siden af hinanden, heller ikke den nye. Se også, at `/health` og `/health/withdrawals` svarer `ok`, og at grenen er grøn i CI.
2. Sæt `DOKPLOY_URL`, `DOKPLOY_API_KEY` og `DOKPLOY_APP` (appens id) som variabler i din egen terminal, og se efter: `node scripts/deploy-service.js check`. Den ændrer intet og skriver, hvad der er i vejen.
3. Kør `node scripts/deploy-service.js first --go`. Scriptet sætter gren, Dockerfile, `Order`, `FailureAction`, `rollbackConfigSwarm` og `createEnvFile` i ét kald, læser dem igen, starter udrulningen og sætter `Order` tilbage til `stop-first`, så snart den er begyndt. Rør intet i Dokploy imens. Luk ikke terminalen, og sluk ikke computeren.
4. **Se, hvad det sidste, scriptet skrev, var.** Står der `Order is stop-first and createEnvFile is off. Both have been read`, er vinduet lukket. Står der `!!!`, eller blev scriptet dræbt, så kør straks `node scripts/deploy-service.js repair`, til den skriver `done`. Gør intet andet først: ét tryk på `Reload` kan ellers give to gamle, der skriver samtidig.
5. Følg loggen fra den nye container. Den skal først sige `another process has it open`, så `marked, so an edition without one-writer.js can no longer start on it` og efter nogle sekunder `this process has it alone and writes`.
6. Se, at der igen kører præcis én container, og tjek `/health`, `/health/withdrawals`, en trykt kode og login.

**Går det galt,** så følg [Når et skift bliver afbrudt](#når-et-skift-bliver-afbrudt).

Regler, der gælder altid:

- **Databasen er mærket.** Lige før en udgave med `one-writer.js` første gang svarer `ok` på `/health`, skriver den versionen som 1008 i stedet for 8. Alle ældre udgaver stopper så ved start med `Database is at version 1008, newer than this code`, uanset hvad `Order` og `FailureAction` står på. 1008 er stadig version 8, og intet andet i databasen er ændret.
- **`Order` er `stop-first` efter skiftet.** Scriptet sætter selv `start-first`, mens `beside` begynder en udrulning. Et tryk på `Reload` lukker derfor koder og køb i nogle sekunder.
- **`FailureAction` er `rollback`, og `rollbackConfigSwarm` er `stop-first` med `pause`.** Går en udrulning galt, henter Swarm de gamle variabler. Imaget er stadig det nye, for alle images hedder `<app>:latest`, men det indeholder også vejen tilbage (læst i kildekoden, ikke prøvet på rigtig Docker). Dokploy viser stadig de nye variabler bagefter. Ret dem, før nogen trykker på noget.
- Lad `command` og `healthCheckSwarm` være tomme. Ellers starter containeren uden om starteren, eller tiderne passer ikke.
- Gør kun én ting ad gangen, og vent, til præcis én container kører, før du gør det næste. Tryk aldrig på `Start` lige efter `Stop`.

### Senere udrulninger

`node scripts/deploy-service.js beside --go`. Det gælder også, når en variabel er ændret. Den nye container starter ved siden af den gamle og overtager databasen, og kunderne venter et øjeblik. Den gamle stopper først, når den nye svarer. Hvordan det går til, står i [Taking over without a gap](docs/dynamic-codes.md#taking-over-without-a-gap). Det er prøvet med rigtige processer, men ikke på rigtig Docker.

1. Følg loggen fra den nye. Den siger `the other container gives the database away` og `this process has it alone and writes`. Den gamle siger `gets what comes here` og efter nogle sekunder `ended`.
2. Siger den gamle `nobody took over the database, so this container goes on`, kunne den nye ikke køre. Den gamle sælger videre. Læs loggen fra den nye, og find årsagen. Den gamle siger nej til den næste i 1 minut, så 5, 15 og 60.
3. **Kun hvis `beside` ikke kan bruges, så kør `later --go`.** Det er, når scriptet skriver `cannot hand over`, eller den gamle ikke svarer. Den stopper den gamle først, så **koder og køb er nede, mens containeren skiftes,** skønnet 8-12 sekunder.

Kør ingen af dem mellem kl. 2 og 4, hvor backuppen tages. Skifter udgaven til en ny databaseversion, kan ingen købe, mens det står på, højst 28 sekunder. De venter først, og efter 10 sekunder får de besked om at prøve igen. Trykte koder åbnes hele tiden.

### Tilbage til den tidligere udgave

**Går den nye udgave i stykker, tager vejen tilbage selv over** inden for sekunder. Det er koden i `44c11656` med låsen. Kører udgaven, men gør den noget forkert, så vælg selv. Det kræver ingen udrulning:

| Kommando | Hvad den gør |
|---|---|
| `docker exec <container> node starter/choose.js way-back` | Vejen tilbage kører inden for få sekunder. Koder og køb venter imens |
| `docker exec <container> node starter/choose.js new` | Den nye udgave bliver prøvet igen inden for få sekunder, også når vejen tilbage har taget over af sig selv. Går den i stykker igen, tager vejen tilbage over igen |
| `docker exec <container> node starter/choose.js` | Siger, om vejen tilbage er valgt. Loggen siger, hvad der kører |

- Valget gælder også efter en genstart. Det ophører af sig selv, når en anden udgave bliver udrullet.
- Kan kommandoen ikke køres på serveren, så læg den uden `docker exec <container>` i en schedule på selve appen, og kør den i hånden.
- Prøv ikke den nye igen, før du har set i loggen, hvorfor den gik i stykker. Hænger den, er koder og køb lukket i op til et halvt minut, hver gang den prøves.
- Er disken fuld, kan `new` kun fjerne et valg, ikke bede om et nyt forsøg. Det skriver kommandoen selv.
- Vejen tilbage kan ikke vælges, hvis den ikke kan læse variablerne. Så skriver kommandoen hvorfor, og intet er ændret.
- **`/health/withdrawals` svarer 503,** så længe noget andet end den nye udgave kører, og fra det andet nedbrud på et døgn. Teksten siger hvorfor. Alarmen skjuler nye alarmer på samme adresse, så ret årsagen snart.
- Vejen tilbage har ikke det ekstra tjek hos Stripe før et køb i appen. Risikoen for et dobbelt køb er dér som før.
- Kan ingen af de to køre, åbnes kun de trykte koder. Salget prøves igen af sig selv.

### Når et skift bliver afbrudt

Følg listen fra toppen, når den nye dør, når udrulningen fejler, eller når scriptet eller du selv stopper undervejs. Gør det også, når alt ser ud til at virke.

1. **Sæt `Order` til `stop-first`, før du gør noget andet:** kør `node scripts/deploy-service.js repair`, til den skriver `done`. Kan den ikke, så sæt feltet i Dokploy, slå `createEnvFile` fra, og læs begge felter igen. Skift ikke gren, ret ingen variabel, og tryk ikke på `Reload` først.
2. **Se, hvor mange containere der kører, og hvilken udgave de har.**
   Skrev scriptet `THE DEPLOYMENT MAY BE UNDER WAY` eller `THE DEPLOYMENT GOES ON`, så vent, til udrulningen står som færdig eller fejlet i Dokploy, før du gør mere.
3. **Læs appens gren i Dokploy.** Den skal være en af de to øverste i tabellen ovenfor, og `Dockerfile` skal være `service/Dockerfile.guarded`. Er de det ikke, så lad dem stå; `first`, `beside` og `later` sætter dem. `44c11656` og `drift/dynamisk-44c11656` må aldrig udrulles igen, heller ikke for at ændre en variabel.
4. **Gør det, der passer:**

| Hvad der kører | Hvad du gør |
|---|---|
| Kun den gamle, og `marked` står **ikke** i loggen fra den nye | Alt virker. Lad den køre, og find årsagen. Prøv skiftet igen fra trin 1 i [Skift af udgave uden udfald](#skift-af-udgave-uden-udfald) |
| Kun den gamle, og `marked` står i loggen fra den nye | Alt virker, men den gamle kan ikke starte igen. Kør straks `first --go` igen. Andre tegn er en rød linje i nattens job og `Database is at version 1008` fra `admin.js` |
| Både den gamle og den nye | De trykte koder virker, men omkring halvdelen af alt andet får besked om at prøve igen. Vent et minut. Er der stadig to, så kør `first --go` igen |
| To gamle | De kan skrive ved siden af hinanden. Vent et minut. Er der stadig to, så kør `later --go`: den nye skriver først, når begge er væk. Siger scriptet `use first`, er appen aldrig skiftet. Så vent med skiftet, og find ud af, hvorfor der er to |
| Ingen, eller en, der bliver ved med at starte | Alt er nede, også de trykte koder. Vent højst to minutter på, at `/health` svarer `ok`, og følg så [Når en udrulning fejler](#når-en-udrulning-fejler) |
| Kun den nye | Skiftet er sket |

5. **Se til sidst, at præcis én container kører,** og at `Order` stadig er `stop-first`. Tjek `/health`, `/health/withdrawals`, en trykt kode og login.

**`first` og `later` efter et afbrudt skift.** Scriptet kan ikke se i Dokploy, hvilken udgave der kører, kun hvad der sidst blev sat. Efter et afbrudt `first` tillader det derfor begge. Kører den gamle endnu, så brug `first`: `later` virker også, men lukker koder og køb, mens containeren skiftes. Kører den nye, så brug `beside` eller `later`: `first` ser ikke efter, om den, der kører, kan overlevere databasen. Kan den ikke, fejler udrulningen, mens den, der kører, fortsætter.

**Filer efter en migration, der blev afbrudt.** Bliver containeren dræbt under en migration, kan der ligge en fil ved siden af databasen, der ender på `.partial` eller `.copy`. Databasen er hel. Filen er en kopi med kundernes data, så flyt og hent den ikke. Den udgave, der kører, sletter den selv efter kl. 2.30, før nattens backup, også når det er vejen tilbage. Ligger den der næste dag, så find årsagen.

**Fjern aldrig mærket i hånden for at få den gamle i gang.** Swarm starter den alligevel ikke igen, og uden mærket kan to gamle skrive samtidig.

### Når en udrulning fejler

- **Bygningen fejlede:** det, der kørte før, kører stadig. Bygningen har prøvet at logge ind, købe og scanne på begge udgaver, så læs den sidste linje i loggen. Var serveren meget langsom, kan en rask udgave blive afvist; kør igen.
- **Containeren bliver ikke sund:** læs loggen. Kan ingen udgave læse variablerne, slutter den én gang, så Swarm kan hente de gamle. Sæt den variabel, du lige har ændret, tilbage i Dokploy, og kør `later --go`.
- **`/health` svarer, men kun de trykte koder virker:** loggen siger `runs codes only`. Årsagen står lige over. Salget prøves igen af sig selv. En fuld disk er en mulighed.
- **`/health` har ikke svaret i to minutter:** kør `later --go` igen. Vent ikke på en rettelse: imaget har vejen tilbage med.
- Siger loggen, at databasen er nyere end udgaven, er den forkerte gren bygget. Sæt aldrig versionen ned for at komme videre.

Se bagefter, at præcis én container kører, og tjek `/health`, `/health/withdrawals`, en trykt kode og login.

**Kommandoer, der selv åbner databasen**, fejler med `database is locked`, når en udgave med `one-writer.js` kører, for den har databasen alene. `docker exec` virker heller ikke i en app, der er stoppet. Skriv dem derfor efter `compact` i samme `sh`. Så giver tjenesten plads, til `sh` er færdig, dog højst 20 sekunder:

`docker exec <container> sh -c "node service/admin.js compact && node -e \"…\""`

Kommandoer med `node service/admin.js` skal ikke have noget foran: dem udfører tjenesten selv.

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

1. **Først:** udrul `dynamisk` og derefter `web` (databasen går fra version 6 til 7, så tag en backup), og kontrollér en trykt kode. Den dag loginnet tændes: sæt datoerne i privatlivspolitikken, cookiepolitikken og vilkårene (dansk og engelsk) på grenen `feature/app-login-policies` til dagen, kør `node scripts/update-sitemap-lastmod.js` i et eget commit, merge, og udrul `web`. Teksterne skal være ude, før det første login virker.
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
2. Skal koden også tilbage, så udrul `rollback/dynamisk-44c11656-guard`. Testen er slukket i den, når variablerne er væk, og databasen er den samme version. Gå aldrig længere tilbage: ældre udgaver kan ikke starte på databasen.

### Cloudflares adresser

Serveren kan nås uden om Cloudflare, og så kan hvem som helst skrive `cf-connecting-ip` selv. Tjenesten bruger derfor kun headeren, når den, der forbinder (sidste led i `X-Forwarded-For`, som Traefik skriver), har en af Cloudflares adresser. Ellers tæller grænserne den, der forbinder. Listen står i `service/client-ip.js` med dato og kilde.

**Opdatér den**, når Cloudflare ændrer den, og ellers en gang om året: hent https://www.cloudflare.com/ips-v4 og https://www.cloudflare.com/ips-v6, ret `ranges` og `read`, kør `node --test test/service-client-ip.test.js`, og udrul `dynamisk`.

**Er den forældet**, går intet ned, og trykte koder er ikke berørt. Men alle, der kommer gennem et nyt Cloudflare-område, deler grænse for login, anmeldelser, fortrydelser og tjek af links, så nogle kan få "For mange forsøg". Det samme sker, hvis Traefik ser Dockers egen gateway i stedet for Cloudflare. En privat adresse giver aldrig tillid.

**Loggen** siger højst en gang i døgnet `cf-connecting-ip came from outside Cloudflare's addresses and was not used`. En enkelt gang er det en fremmed, der går uden om. Kommer den hver dag, så sammenlign listen med Cloudflares, og se i Traefiks log, hvilke adresser der forbinder, også over IPv6.

**Ved hver udrulning af `dynamisk`:** log ind én gang gennem `https://konto.qrtool.dk/login`, og læs loggen for `came from outside Cloudflare's addresses`. Kommer linjen, mens der kun er almindelige besøg, ser Traefik ikke Cloudflares adresser, og alle kunder deler én grænse på 20 login i timen. Gå tilbage til den gren i [Udgaver, der må udrulles](#udgaver-der-må-udrulles), der kørte før, og find årsagen.

**Kun A-poster.** `konto.qrtool.dk` og `go.qrtool.dk` har kun A-poster til serveren bag Cloudflare. Cloudflare forbinder derfor over IPv4, hvor Traefik ser den rigtige modpart (målt 24/12-2026: 213 forbindelser fra Cloudflare, 1 direkte, ingen fra Dockers adresser). De må først få en AAAA-post, når det er bekræftet i Traefiks log, at den ser rigtige IPv6-modparter og ikke Dockers gateway. Læs loggen som ovenfor bagefter.

Sundhedstjek uden om Cloudflare virker som før.

### Tilbagerulning

**Ret helst fremad** med en ny udgave. Skal du tilbage, så vælg en gren i [Udgaver, der må udrulles](#udgaver-der-må-udrulles), og følg [Skift af udgave uden udfald](#skift-af-udgave-uden-udfald). Tag altid en backup (punkt 7) før en udrulning med en ny migration. Gendan den aldrig bare for at komme tilbage: så mangler de koder, køb og fortrydelser, der er kommet til siden, og en kode, der er trykt i mellemtiden, dør.

Udgaverne fra før version 8 har hverken låsen eller mærket og må aldrig udrulles igen. Sæt derfor aldrig versionen ned til 7 eller lavere. De gamle opskrifter til det står kun i historikken (`git show 44c11656:DEPLOYMENT.md`), og de gælder ikke længere.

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
