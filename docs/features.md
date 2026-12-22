# Sådan bruges QR Tool

## Fremgangsmåde

1. Vælg QR-kode type.
2. Udfyld oplysningerne.
3. Tilpas design (farver, stil, logo, størrelse, format).
4. Klik "Generer QR-kode".
5. Klik "Download".

"Sådan virker det" (engelsk: "How it works") under Generer starter en introduktion. Esc lukker den og giver knappen fokus igen. `onboarding-done` i localStorage gemmer, at turen er set.

## Typer

- **Tekst/URL**
- **WiFi:** netværksnavn (SSID), adgangskode, kryptering (WPA/WPA2, WEP, åben), skjult netværk.
- **vCard:** navn, organisation og titel, telefon, email, hjemmeside, adresse.
- **Email:** modtager, emne, besked.
- **SMS:** telefonnummer og besked.
- **Kalender:** navn, sted, start, slut og beskrivelse.
- **Lokation, Betaling, Social, App, Telefon og Anmeldelse:** findes som faner på forsiden.

## Design og filer

- **Farver:** kodens farve og baggrundsfarven, eller transparent baggrund.
- **Stil:** firkanter, afrundede hjørner eller prikker.
- **Størrelse:** 256, 512, 1024 eller 2048 px. Udfyldes printstørrelsen i mm, downloades PNG/JPG/WebP i 300 dpi og PDF i præcis den størrelse.
- **Fejlkorrektion:** L (~7 %), M (~15 %), Q (~25 %), H (~30 %). Højere niveau tåler mere skade, fx udendørs eller på print.
- **Formater:** PNG (web, kan være transparent), JPG (mindre fil, ingen transparens), SVG (vektor, god til print), WebP (kan mangle i ældre browsere), PDF.

## Batch

Åbn "Batch Generering", skriv én URL eller tekst pr. linje (højst 100), eller importér en CSV-fil. Resultatet hentes som ZIP eller som et print-ark i PDF.

## Historik

Se [README](../README.md#-historik). Man kan søge, filtrere på type, markere favoritter, genindlæse og slette.

## Tastaturgenveje

Enter i tekstfeltet genererer. Esc lukker oversigten over genveje, QR-koden i fuld størrelse og mobilmenuen (og introduktionen, se ovenfor). Uden for felter: `g` generér, `d` download, `c` kopiér, `t` tema, `?` viser og skjuler oversigten over genveje, og `1`-`9` skifter til en af de første ni QR-typer i fanernes rækkefølge: Tekst/URL, WiFi, vCard, Email, SMS, Kalender, Lokation, Betaling og Social. App, Telefon og Anmeldelse har ingen genvej.

## Tips

- Brug højere fejlkorrektion til print og udendørs brug.
- Større koder kan scannes på længere afstand.
- Test altid en kode med en telefon, før den trykkes.
