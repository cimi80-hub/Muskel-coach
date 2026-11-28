# Release FoodScan (Foto-Scan) – 28.11.2026

- Gesicherter Live-Stand vor dem Release: Branch `backup/live-20261128` (Commit c8d5999).
- Rollback: GitHub → Actions → „Live zurücksetzen (Rollback)“ → Run workflow (Standard: backup/live-20261128).
  Alternativ im Pull Request #10 auf „Revert“ tippen.
- Live-Datenbank: Wiederherstellungspunkt (D1 Time Travel) und Datensatzzahlen im Workflow „Live-Daten sichern & prüfen“.
- Live-Server (worker/muskel-worker.js) wird durch dieses Release nicht verändert.
- Online-KI: normale Nutzer aus; Master nur bei nachgewiesenem Cloudflare-Free-Tarif, harte Grenze 9.500 Neuronen/Tag.
