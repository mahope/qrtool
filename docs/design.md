# Designsystem

QR Tool er et værktøj, og det skal ligne et: roligt, præcist og venstrestillet.
Hårfine linjer, små kontroller og meget luft. Fælles udseende ligger i `style.css`.

## Farver

| Token | Lys | Mørk | Bruges til |
| --- | --- | --- | --- |
| `--bench` | #ffffff | #0b0d0f | Sidens baggrund og felter |
| `--panel` | #f6f7f8 | #121518 | Fladen bag koden og valgt tilstand |
| `--paper` | #ffffff | #ffffff | Papiret under en kode, altid hvidt |
| `--ink` | #0d0f12 | #f2f3f5 | Overskrifter, valgt tilstand |
| `--ink-2` | #3b4048 | #c3c8cf | Brødtekst |
| `--ink-3` | #5f656e | #979ea8 | Hjælpetekst og labels |
| `--rule` | #e4e7ea | #22272c | Linjer, kun til pynt |
| `--field-edge` | #868d96 | #6d747e | Kanter på felter og knapper (3:1) |
| `--mark` / `--on-mark` | #ffe14d / #0d0f12 | samme | Logoet og sidens ene vigtigste knap |
| `--ok` | #17703f | #5fd08e | |
| `--warn` | #7a4a00 | #f2b24c | |
| `--err` | #b42318 | #ff9d94 | |
| `--link` | #0b4fb3 | #8ab4ff | Links i løbende tekst |

Lys er standard. Uden et gemt valg følger CSS styresystemet, og et gemt valg
overstyrer det. De samme værdier står i `service/static/service.css`
(`test/service-pages.test.js` sammenligner dem).

**Gult** findes kun i logoet og på én `.btn-primary` pr. side. Valgt tilstand
vises med blæk og flade, aldrig med gult.

## Skrift og mål

Schibsted Grotesk 400-700 er selvhostet under SIL OFL, se `fonts/OFL.txt`. Den
variable latinfil dækker æøå, og ingen font hentes eksternt. Med
`font-display: optional` skifter teksten aldrig skrift, mens man læser.

- Grænseflade: 15 px. Læsetekst: 17 px med linjehøjde 1,6 og højst ca. 70 tegn.
- H1: 30 til 40 px. H2: 24 px. Vægt 600.
- CSS bruger rem, så valget under "Visning" skalerer hele siden.
- Kontroller er 34 px høje med mus og mindst 44 px på touch.
- Fokus: 2 px blæk med 2 px luft.

## Værktøjet

Én ramme på forsiden og de seks typesider: typer øverst, felter og udseende til
venstre, koden og download til højre. På 1440 × 900 er alt det synligt uden at
rulle. Under 860 px er der én kolonne: felter, kode, udseende.

- Koden tegnes, mens man skriver. Der er ingen "Generér"-knap.
- Før man skriver, vises en rigtig kode til qrtool.dk, mærket "Eksempel". Den kan
  ikke hentes, kopieres, deles eller printes: knapperne siger, hvad der mangler,
  og sætter fokus i feltet. Det samme gælder links fra en skabelon.
- Det sjældne ligger under "Flere indstillinger", "Lav mange koder på én gang" og
  "Tidligere koder".
- Mangler der noget, vises fejlen under feltet, når man vil hente koden. Er noget
  skrevet forkert, står det ved koden med det samme.

## Fælles dele

Menu, værktøj og bund skrives ind i HTML-filerne af `scripts/site-shell.js`,
mellem `<!-- shell:NAVN -->` og `<!-- /shell:NAVN -->`. Ret dem dér, kør
`node scripts/site-shell.js`, og commit siderne. `test/tool-behaviour.test.js`
fejler, hvis en side er bagud. Siderne selv er stadig færdig, statisk HTML.

## Gør

- Tabeller, lister og linjer frem for kort.
- Tydelige labels over felter, og tekst eller ikon ved status.
- AA-kontrast: tekst 4,5:1, kontrolkanter og fokus 3:1.
- Bevægelse kun på transform og opacity, og ingen ved reduced-motion.

## Gør ikke

- Bokse i bokse, skygger, gradienter eller rækker af ens kort.
- Små overskrifter i versaler, midterpunktummer eller pile på knapper.
- Farve som eneste signal.
- Kald, der sender QR-indhold ud af browseren.
