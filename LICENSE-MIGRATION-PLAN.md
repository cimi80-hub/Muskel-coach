# Lizenzumstellung – Stand 03.12.2026

## Vereinbarte Regeln
- Verkaufsmodus bleibt bis zur sicheren Migration deaktiviert.
- Bestandsnutzer erhalten 365 Tage Vollzugriff ab 03.12.2026; Ablauf am 03.12.2027 (Europe/Berlin).
- Nutzer, die erst nach dem Aktivierungszeitpunkt des Verkaufsmodus hinzukommen, erhalten 14 Tage Vollzugriff als Testphase.
- Bei deaktiviertem Verkaufsmodus bleibt die App für alle kostenlos.
- Nach Ablauf: Demoversion, sofern kein verifizierter bezahlter Zugang oder gültiger Code vorliegt.
- Bereits bezahlte Lizenzen und zugesagte Tester-Codes dürfen nicht überschrieben werden.

## Sicherheits- und Migrationsvoraussetzungen
1. Vor einer Verkaufsaktivierung vorhandene Nutzer nachweisbar erfassen. Die aktuelle anonyme Statistik und localStorage erlauben keine verlässliche rückwirkende Zuordnung über Geräte hinweg. Frühere Installationen können nicht vollständig rekonstruiert werden.
2. Konto/Identität mit verifizierter E-Mail oder anderem sicheren Login einführen; Berechtigungen serverseitig in D1 hinterlegen. Ein frei übermittelter E-Mail-String ist kein Identitätsnachweis.
3. Nutzerrechte anhand einer authentifizierten Identität ausgeben, nicht anhand einer manipulierbaren lokalen Uhr oder eines localStorage-Flags.
4. Stripe-Zahlungen ausschließlich durch verifizierte Webhooks/Serverbestätigung freischalten. Der vorhandene Stripe-Zahlungslink allein beweist keine Zahlung.
5. Vor Aktivierung: Datenmigration, Gerätewechsel, Alt-Nutzer ohne E-Mail, bestehende Codes, offline Verhalten, 14-Tage-Ablauf und 365-Tage-Ablauf testen.
6. Entwickler-Schalter muss den Verkauf nur dann aktivieren dürfen, wenn die Migration erfolgreich abgeschlossen wurde.

## In diesem Branch umgesetzt
- Testdauer in index.html von 10 auf 14 Tage geändert.
- **Noch nicht umgesetzt:** verifizierte Konten, Bestandsschutz, Stripe-Webhooks, serverseitige Trial-Zeitpunkte, Migrationslogik. Daher nicht auf Produktion übernehmen, bevor diese Bausteine fertig und getestet sind.
