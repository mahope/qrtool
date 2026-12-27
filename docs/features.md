# Sådan bruges QR Tool

## Fremgangsmåde

1. Vælg, hvad koden skal indeholde.
2. Udfyld felterne. Koden tegnes, mens du skriver.
3. Vælg form, farver, tekst under koden, logo og størrelse på tryk.
4. Vælg filformat, og hent koden.

Indtil felterne er udfyldt, vises et eksempel, der åbner qrtool.dk. Det kan ikke hentes: knappen siger i stedet, hvad der mangler.

"Sådan virker det" (engelsk: "How it works") under Flere indstillinger starter en introduktion. Esc lukker den og giver knappen fokus igen. `onboarding-done` i localStorage gemmer, at turen er set.

## Typer

- **Link eller tekst**
- **WiFi:** netværksnavn (SSID), adgangskode, kryptering (WPA/WPA2, WEP, åben), skjult netværk.
- **vCard:** navn, organisation og titel, telefon, email, hjemmeside, adresse.
- **Email:** modtager, emne, besked.
- **SMS:** telefonnummer og besked.
- **Kalender:** navn, sted, start, slut og beskrivelse.
- **Sted, betaling, sociale medier, app, opkald og anmeldelse:** ligger under Flere på forsiden (`/#geo`, `/#payment` osv. åbner dem direkte).

## Design og filer

- **Farver:** kodens farve og baggrundsfarven, eller transparent baggrund.
- **Form:** firkanter, afrundede hjørner eller prikker.
- **Størrelse:** 256, 512, 1024 eller 2048 px. Udfyldes printstørrelsen i mm, downloades PNG/JPG/WebP i 300 dpi og PDF i præcis den størrelse.
- **Fejlkorrektion:** L (~7 %), M (~15 %), Q (~25 %), H (~30 %). Højere niveau tåler mere skade, fx udendørs eller på print.
- **Formater:** PNG (web, kan være transparent), JPG (mindre fil, ingen transparens), SVG (vektor, god til print), WebP (kan mangle i ældre browsere), PDF.

## Batch

Åbn "Lav mange koder på én gang", skriv ét link eller én tekst pr. linje (højst 100), eller importér en CSV-fil. Resultatet hentes som ZIP eller som et print-ark i PDF.

## Historik

Se [README](../README.md#-historik). Historikken ligger under "Tidligere koder". En kode gemmes, når den bliver brugt: hentet, kopieret, delt eller printet. Man kan søge, filtrere på type, markere favoritter, genindlæse og slette.

## Tastaturgenveje

Esc lukker oversigten over genveje, QR-koden i fuld størrelse og mobilmenuen (og introduktionen, se ovenfor). Uden for felter: `g` går til koden, `d` henter den, `c` kopiér, `t` tema, `?` viser og skjuler oversigten over genveje, og `1`-`9` skifter til en af de første ni QR-typer i fanernes rækkefølge: link, WiFi, visitkort, e-mail, SMS, kalender, sted, betaling og sociale medier. App, opkald og anmeldelse har ingen genvej. Genvejene kan slås fra i oversigten ("Brug genveje med én tast", WCAG 2.1.4); valget gælder, til siden forlades eller genindlæses, og gemmes ikke.

## Tips

- Brug højere fejlkorrektion til print og udendørs brug.
- Større koder kan scannes på længere afstand.
- Test altid en kode med en telefon, før den trykkes.
