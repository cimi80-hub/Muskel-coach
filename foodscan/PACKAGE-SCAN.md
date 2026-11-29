# Verpackungsscan in Dr. Muskel Coach

## Architektur

Die bestehende PWA bedient iOS und Android über denselben Code. In der Ernährung führt **Foto-Scan → Verpackung scannen** zur Rückkamera oder zur Galerie.

1. ZXing liest EAN und UPC aus dem Bild. Die App sucht die Nummer zuerst im lokalen Bestand und dann über den bestehenden Open-Food-Facts-Zugang.
2. Fehlt der Barcode oder fehlen Produktdaten, liest Tesseract.js das Etikett auf dem Gerät. Der Scanner versucht zusätzlich Ausschnitte und gedrehte Ansichten.
3. Die Produktsuche filtert Nährwertzeilen und Zutatenüberschriften heraus und verwendet einen kurzen, bearbeitbaren Suchbegriff. Erkannte Varianten und Geschmacksrichtungen schränken die Treffer ein.
4. Ein gültiger Barcode mit Produktwerten öffnet die Produktansicht zur Mengenbestätigung. Texttreffer werden zur Auswahl angeboten. Fehlt ein Treffer, lässt sich das Produkt mit den Verpackungswerten lokal anlegen.
5. Bestätigte Datenbankprodukte und deren Suchzuordnung werden im vorhandenen IndexedDB-Bestand gespeichert. Barcode und Produktsuche können dadurch bekannte Einträge auch offline finden.

Das Gerät sendet zur Datenbanksuche nur die Barcode-Nummer oder den bereinigten Suchbegriff. Das Verpackungsfoto bleibt im Browser. Die Aufnahme eines Gerichts verwendet weiterhin den vorhandenen Mahlzeitenscan.

## Einbau in die bestehende PWA

- Übernimm die Dateien **ernaehrung.html**, **food-engine.js** und **foodscan/package-scan.js** aus diesem Commit. Die HTML-Datei lädt die Hilfsfunktionen und enthält Kamera, Fehlerzustände, Suche und Produktbestätigung.
- Die vorhandenen Bibliotheken in **foodscan/vendor/barcode/** und **foodscan/vendor/ocr/** bleiben neben dem HTML-Einstieg. ZXing und Tesseract.js werden erst beim Scannen geladen. Es ist keine npm-Installation nötig.
- Hoste die App über HTTPS. Das Kamera-Eingabefeld nutzt **accept="image/*"** und **capture="environment"**. Der Browser beziehungsweise iOS oder Android fragt bei Bedarf nach Zugriff. Die Galerie bleibt als Alternative verfügbar. Für die PWA sind keine iOS-Entitlements oder Android-Manifest-Änderungen nötig.
- Der Food Engine verwendet Open Food Facts über den öffentlichen Suchzugang der App und hat einen direkten Ersatzweg. Für die Basisabfrage ist kein API-Key nötig. Die Open-Food-Facts-Grenzen bleiben gültig.
- Teste je ein Produkt mit bekanntem Barcode, mit lesbarer Vorderseite ohne Barcode sowie mit unbekanntem Namen. Prüfe beim letzten Test die manuelle Eingabe und suche das gespeicherte Produkt nach einem Neustart erneut.

[Open Food Facts API](https://openfoodfacts.github.io/documentation/docs/Product-Opener/api/)
