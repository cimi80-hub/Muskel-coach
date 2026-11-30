# Release FoodScan (Foto-Scan) – 28.11.2026

- Gesicherter Live-Stand vor dem Release: Branch `backup/live-20261128` (Commit c8d5999).
- Rollback: GitHub → Actions → „Live zurücksetzen (Rollback)“ → Run workflow (Standard: backup/live-20261128).
  Alternativ im Pull Request #10 auf „Revert“ tippen.
- Live-Datenbank: Wiederherstellungspunkt (D1 Time Travel) und Datensatzzahlen im Workflow „Live-Daten sichern & prüfen“.
- Live-Server (worker/muskel-worker.js) wird durch dieses Release nicht verändert.
- Online-KI: normale Nutzer aus; Master nur bei nachgewiesenem Cloudflare-Free-Tarif, harte Grenze 9.500 Neuronen/Tag.

# Release Frauen-Training – 30.11.2026 (App-Version 2026-11-30a, Cache muskel-coach-v104)

- Gesicherter Live-Stand vor dem Release: Branch `backup/live-20261130` (Commit 57d8ae3).
- Rollback: GitHub → Actions → „Live zurücksetzen (Rollback)“ → Run workflow → als Ref **backup/live-20261130** eintragen.
- Geändert: index.html (Frauen-Programm, 23 Übungen + 3D-Vorlagen, Profil „Keine Angabe“, Jugendschutz), coach-kb.js (11 Coach-Themen), sw.js (Cache v104).
- Nutzerdaten: bestehende Pläne werden nur auf ausdrücklichen Tipp ersetzt (vorheriger Plan in `mc_plan_prev`, „Vorherigen Plan wiederherstellen“); Verlauf (`mc_log`) wird nie verändert.
- Live-Server (worker/) unverändert.
