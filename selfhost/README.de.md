# TestBalloon auf dem eigenen Server

Dieses Paket betreibt TestBalloon auf deinem eigenen Server, alle Daten bleiben dort. Die Open-Source-Ausgabe umfasst eine Domain, einen
Administrator, einen Lauf gleichzeitig und einen wöchentlichen Test. Die [Enterprise-Ausgabe](#enterprise-ausgabe) braucht eine Lizenz.

[English](README.md)

## Voraussetzungen

- ein Linux-Server (x86_64) mit 4 GB Arbeitsspeicher und 20 GB freiem Speicherplatz
- [Docker](https://docs.docker.com/engine/install/) mit dem Compose-Plugin ab Version 2.24
- eine Adresse für das Dashboard, zum Beispiel `tests.example.com`, die auf diesen Server zeigt

## Installieren

Lade das Paket `testballoon-os-<version>.tar.gz` von den [Releases](https://github.com/haubergmbh/testballoon/releases), entpacke es und starte das Skript. Es fragt nach der Adresse, deiner E-Mail-Adresse und dem Weg zum Dashboard.

```bash
tar -xzf testballoon-os-<version>.tar.gz
cd testballoon
./testballoon.sh install
```

Am Ende zeigt es die Adresse und das Kennwort für die erste Anmeldung. Ist etwas schiefgegangen, starte denselben Befehl noch einmal.

**HTTPS:** Mit Antwort 1 nutzt TestBalloon die Ports 80 und 443 und kümmert sich selbst um das Zertifikat. Mit Antwort 2 macht das
dein eigener Webserver auf demselben Server und leitet an den gewählten Port weiter. Ein Beispiel für nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8090;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 300s;
    client_max_body_size 20m;
}
```

## Enterprise-Ausgabe

Enterprise kommt 2027. [Registriere dich](https://app.testballoon.com/login/signup.php), um einen Beta-Zugang zu beantragen. Das Paket installierst du genauso. Das Skript fragt zusätzlich nach deinem
Lizenzschlüssel (`tbl_...`), weil die Images von `registry.testballoon.com` kommen. Den Schlüssel erzeugst du auf
[app.testballoon.com](https://app.testballoon.com) unter „Lizenzen“. Docker merkt ihn sich auf dem Server für spätere Updates. Trage
denselben Schlüssel nach der ersten Anmeldung im Dashboard unter „Einstellungen“ ein, damit die Funktionen frei werden.

- **Wechsel von Open Source:** `./testballoon.sh update` mit dem Enterprise-Paket derselben oder einer neueren Version. Die Daten bleiben.
- **Zurück zu Open Source:** Die Open-Source-Ausgabe umfasst eine Domain. Wähle im Enterprise-Dashboard „Daten exportieren“ und dort
  „Für OS (eine Domain)“. Installiere das Open-Source-Paket auf einem neuen Server und starte dort im Ordner `testballoon`, solange
  das Dashboard noch leer ist: `docker compose exec -T ingest python app.py restore - < export.tar.gz`. Ergebnisse, funktionale Tests
  und die Überwachung dieser Domain kommen mit. Kennwörter, Lasttests und weitere Konten nicht. Trage die Domain danach unter
  „Domains“ neu ein und weise sie mit der neuen Nachweisdatei nach.
- **Umzug zu einem anderen Enterprise-Dashboard:** Wähle „Daten exportieren“ und „Für Enterprise“. Installiere das Enterprise-Paket auf
  dem neuen Server und starte dort, solange das Dashboard noch leer ist:
  `docker compose exec -T ingest python app.py import - < export.tar.gz`. Hast du beim Export die Kennwörter mitgenommen, nimm stattdessen
  `read -rsp 'Export-Kennwort: ' EXPORT_PASSWORD; export EXPORT_PASSWORD; docker compose exec -T -e EXPORT_PASSWORD ingest python app.py import --with-passwords - < export.tar.gz`. Weise die Domains neu
  nach. Zeitpläne und Überwachungen sind pausiert, damit nichts doppelt läuft. Schalte sie ein, sobald das alte Dashboard aus ist.
- **Neuer Schlüssel:** Der alte gilt nicht mehr, auch nicht für die Images. Das Skript fragt beim nächsten Update nach dem neuen.
- **Lizenz abgelaufen:** Die installierte Version läuft mit den Open-Source-Funktionen weiter. Neue Images brauchen eine aktive Lizenz.
- **Firewall:** Der Server braucht HTTPS-Zugriff auf `registry.testballoon.com`, `app.testballoon.com` und den Speicher, auf den die Registry verweist.

### Sicherungen in deinen eigenen S3-Speicher

`./testballoon.sh backup setup` fragt nach dem Speicher und zeigt das Notfallblatt. Bewahre es nicht auf diesem Server auf: Ohne das
Blatt kann niemand die Sicherungen lesen. Ab dann entsteht jeden Tag eine Sicherung, verschlüsselt, bevor sie den Server verlässt.
Die Uhrzeit stellst du im Dashboard unter „Sicherungen“ ein.

| Befehl | Wirkung |
|---|---|
| `./testballoon.sh backup create` | sichert jetzt, mit `--cold` bei gestoppten Diensten |
| `./testballoon.sh backup list` | zeigt die Sicherungen |
| `./testballoon.sh backup verify latest` | prüft die neueste Sicherung, deine Daten bleiben unberührt |
| `./testballoon.sh backup restore <id>` | spielt eine Sicherung zurück, der jetzige Stand wird vorher gesichert |
| `./testballoon.sh backup undo` | zurück zum Stand vor der letzten Rücksicherung |

**Umzug auf einen neuen Server:** Installiere dort dieselbe oder die nächste Version, starte `backup setup` mit dem Backup-Kennwort vom
Notfallblatt und dann `backup restore latest`. Zeitpläne und Überwachungen bleiben pausiert, bis du sie unter „Sicherungen“ einschaltest.
So läuft nichts doppelt, solange der alte Server noch an ist.

## Aktualisieren

Nichts aktualisiert sich von selbst. Hole das neue Paket und starte im Ordner deiner Installation:

```bash
./testballoon.sh update /pfad/zu/testballoon-<ausgabe>-<version>.tar.gz
```

Das Skript lädt die Images, sichert Datenbank und Einstellungen in `backups/` und wechselt auf die neue Version. Startet die neue
Version nicht, kommt die bisherige mit ihren Daten zurück. Starte das Update, wenn gerade kein Test läuft.

## Gut zu wissen

- **Geheimnisse:** `.env` enthält alle Kennwörter und Schlüssel. Bewahre eine Kopie sicher auf: Ohne `DASH_CRED_KEY` lassen sich
  gespeicherte Zugangsdaten für deine Tests und deinen Mailserver nicht mehr lesen.
- **Websites im eigenen Netz:** Die Tests erreichen nur öffentliche Adressen, damit eine getestete Website sie nicht in dein Netz
  führen kann. Willst du eine Website mit privater Adresse testen, trag ihr Netz in `.env` ein, zum Beispiel
  `TEST_NETWORKS=192.168.1.0/24` (mehrere mit Komma), und starte `./testballoon.sh install` noch einmal. Gib nur frei, was du
  brauchst. Die Dienste von TestBalloon und die Adressen, die Cloud-Anbieter für ihre Server reservieren, bleiben gesperrt.
- **Sicherung:** Ergebnisse und Einstellungen liegen im Volume `testballoon_pg`, Screenshots in `testballoon_screenshots`. Nimm
  beide und `.env` in die Sicherung deines Servers auf. Die Kopien in `backups/` enthalten nur die Datenbank, das Skript löscht sie nie.
- **Kennwort vergessen:** `docker compose exec dashboard python server.py reset-admin`
- **Zustand und Protokolle:** `docker compose ps` und `docker compose logs dashboard`
- **Hinweise per E-Mail:** Das Dashboard kann eine Mail schicken, wenn eine überwachte Seite ausfällt oder ihr Zertifikat bald
  abläuft. Trage unter „Einstellungen“, „Hinweise per E-Mail“ deinen Mailserver ein, schick dir eine Testmail und füge die Adressen hinzu.
  Wenn du lieber die `.env` nutzt, setze dort `SMTP_HOST`, `SMTP_FROM`, `SMTP_USER`, `SMTP_PASSWORD='dein Kennwort'` und bei Bedarf
  `SMTP_SECURITY` (`starttls`, `tls` oder `none`) und `SMTP_PORT` und starte `./testballoon.sh install` noch einmal. Was im Dashboard
  gespeichert ist, hat Vorrang. Fällt der ganze Server aus, kann das Dashboard keine Mail schicken. Dafür brauchst du eine Prüfung von außen.
- **News:** Das Dashboard holt einmal pro Stunde kurze News von testballoon.com und sendet keine Daten über deine Installation. Zum
  Abschalten trage `DASH_NEWS_URL=off` in `.env` ein und starte `./testballoon.sh install` noch einmal.
