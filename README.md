# Licht

Web-App (PWA) für die Beleuchtung bei einem Schul-Theaterstück: das Skript als PDF, Licht-Cues genau an der Stelle im Text, Regler am Pult mit Vorher → Nachher, Saallicht und ein Show-Modus mit großem GO-Knopf.

- Läuft auf iPad und Mac im Browser, installierbar auf dem Home-Bildschirm, funktioniert offline.
- Daten bleiben auf dem Gerät. Optionaler Abgleich zwischen Geräten über einen Projekt-Code (Supabase, Bauplan in `schema.sql`).
- Ohne Build-Schritt: `index.html`, `style.css`, `app.js`, `sw.js`. PDF-Anzeige mit [pdf.js](https://mozilla.github.io/pdf.js/) (Apache-2.0, in `vendor/`).
