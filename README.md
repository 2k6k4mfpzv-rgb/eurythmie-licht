# Licht

Web-App (PWA) für die Beleuchtung bei einem Schul-Theaterstück: das Skript als PDF, Licht-Cues genau an der Stelle im Text, Regler am Pult mit Vorher → Nachher, Saallicht und ein Show-Modus mit großem GO-Knopf.

Entwickelt von **Paul Andresen** ([github.com/2k6k4mfpzv-rgb](https://github.com/2k6k4mfpzv-rgb)) für das Eurythmie-Stück „Eine Weihnachtsgeschichte“ (Aufführungen am 15. und 16.12.2026). Gebaut ab dem 28.11.2026, im Einsatz am echten Lichtpult.

## Was sie kann
- Skript als PDF laden, Cues per Tippen an die richtige Stelle im Text setzen.
- Pro Cue die Regler am Pult (Speicher und Kanäle), der Wert davor wird automatisch ausgerechnet.
- Show-Modus: großer nächster Cue, Weiter und Zurück mit Pfeiltasten, Leertaste oder Fußpedal, Rotlicht.
- Verlauf mit früheren Ständen, Sicherung als Datei, Cue-Liste zum Drucken.
- Läuft auf iPad und Mac im Browser, installierbar auf dem Home-Bildschirm, funktioniert offline.
- Optional: Abgleich zwischen Geräten über einen Projekt-Code (Supabase, Bauplan in `schema.sql`).

## Technik
Ohne Build-Schritt: `index.html`, `style.css`, `app.js`, `sw.js`. Daten liegen im Browser (IndexedDB). PDF-Anzeige mit [pdf.js](https://mozilla.github.io/pdf.js/) (Apache-2.0, in `vendor/`).

Den Abgleich schaltet man oben in `app.js` ein oder aus (`SB_URL` und `SB_KEY`). Sind beide leer, läuft die App nur lokal.

## Status
Abgeschlossen. Die Aufführungen sind vorbei, die gehostete Fassung ist seit dem 17.12.2026 offline. Der Code bleibt hier als Archiv.

## Lizenz
MIT, siehe [LICENSE](LICENSE). Nutzen, ändern und weitergeben ist erlaubt, solange der Copyright-Hinweis mit meinem Namen erhalten bleibt.
