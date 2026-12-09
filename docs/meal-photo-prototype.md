# Mahlzeiten-Fotoscanner – isolierter Prototyp

Status: Entwicklung, **nicht** für Nutzer freigeschaltet.

## Ziel (Meilenstein 1)
Ein Tellerfoto wird in getrennte Lebensmittelkomponenten aufgelöst (z. B. gekochter Reis, Hähnchen, Brokkoli). Jede Komponente erhält einen korrigierbaren Namen und einen erkennbaren Unsicherheitsstatus. Keine automatische Übernahme ins Ernährungstagebuch.

## Bestehende Architektur (Bestandsaufnahme)
- `ernaehrung.html` ruft für den Teller-Scan `FoodScan.scan` auf; lokales CLIP-Modell.
- Online-Abgleich ist bislang optional über `window.FOODSCAN_AI`.
- Die Cloudflare-Freigabe `/nutrition-camera?scan=photo` verhindert derzeit die Nutzung.
- Verpackungserkennung ist ein separater Pfad und darf nicht verändert werden.

## Akzeptanztests
1. Reis + Hähnchen + Brokkoli: drei getrennte Komponenten, kein pauschales „Mischgericht“.
2. Gekochter Reis/Nudeln: Zubereitungszustand „gekocht“ statt Trockenware.
3. Soße sichtbar: als eigene Komponente oder unsicherer Zusatz, niemals stillschweigend ignorieren.
4. Unbekanntes Essen: „nicht sicher erkannt“ statt erfundener Gewissheit.
5. Falsche Komponente: korrigieren/entfernen ohne erneuten KI-Aufruf.
6. Barcode-Scan, bestehende Tagebucheinträge und Offline-Nutzung unverändert.

## Messung
Mindestens 30 manuell annotierte Testbilder mit Referenz-Komponenten. Pro Komponente Präzision und Recall dokumentieren; Ziel ≥90 % Erkennung klar sichtbarer Komponenten (noch nicht erreicht). Portionsgewicht und Kalorien getrennt messen, erst in späterem Meilenstein.

## Nächste Implementierung
Cloudflare-Worker-Endpunkt und verfügbare Bildmodelle/Neuron-Kosten prüfen. Danach einen strikt getrennten Entwicklermodus aufbauen. Keine Zugangsdaten in Frontend-Code speichern; kein öffentliches Aktivieren ohne Tests.
