# SDRdeck

[English](README.md)

Ein Web-Empfänger für Funkbegeisterte. Hören mit jedem Browser, Decoder von selbst laufen lassen, Aufnahmen und Satellitenüberflüge planen und alles Empfangene in einem Protokoll und auf einer Karte sehen.

> **Stand: frühe Entwicklung.** Läuft täglich an einer Station (Raspberry Pi 4 mit SDRplay RSPdx-R2). Schnittstellen und Datenbank können sich noch ändern.

![Die ausführliche Ansicht: Spektrum mit Sendernamen, Wasserfall und Seitenleiste](docs/images/listen.png)

## Worauf es hier ankommt

- **Ehrlich, was geht.** [docs/status.md](docs/status.md) (Englisch) führt jeden Teil auf und wie er geprüft wurde: „funktioniert“ heißt ausprobiert, auf Sendung oder mit Tests. Ungetestete Decoder heißen ungetestet.
- **Für alle, die nur hören wollen, und für alle, die jeden Regler wollen.** *Zuhören* fragt, was du hören möchtest, und kümmert sich um Betriebsart, Kanalraster und Verstärkung. *Entdecken* zeigt Ziffern, Filter, Rauschsperre, Verstärkerstufen und Geräteeinstellungen. Ein Klick schaltet um.
- **Erklärt, statt still zu bleiben.** Geschlossene Rauschsperre, Übersteuerung, eine Frequenz außerhalb oder am Rand des Empfangsbereichs, ein Sender am Boden während eines Satellitenüberflugs: Die Oberfläche sagt es in klaren Worten.
- **Läuft auf einem kleinen Rechner und ohne Internet.** Beide Dienste zusammen auf einem Raspberry Pi 4; keine Cloud, keine Telemetrie, die Karte fällt auf eingebaute Umrisse zurück.
- **Privat von Anfang an.** Anmeldung ist Pflicht, Gäste sind optional, ein eigener öffentlicher Eingang zeigt nur Rundfunk und Amateurfunk, und Decoder für andere Dienste bleiben aus, bis der Administrator sie einschaltet.
- **Deine Station steht in den Einstellungen, nicht im Code.** Name, Antennen, Verstärkung je Band und Kanal, öffentlicher Name: alles im Admin-Bereich.

## Was es kann

| | |
|---|---|
| **Hören** | AM, NFM mit Anzeige des Ruftons, WFM Stereo, USB, LSB, CW; Rauschminderung; automatische Rauschsperre; DAB+ mit Liedtexten; mehrere Hörer gleichzeitig, jeder auf seiner Frequenz im Empfangsbereich |
| **Finden** | Sendernamen über dem Spektrum (RDS, Relais, Funkfeuer, Kurzwellen-Sendeplan, CB/PMR/Freenet-Kanäle, Lesezeichen); Signalliste; Suchlauf über mehrere Bereiche |
| **Dekodieren** | Etwa 60 mitgelieferte Decoder-Beschreibungen, die starten, sobald ihre Frequenz im Empfangsbereich liegt: FT8/FT4/WSPR und die anderen WSJT-Betriebsarten, JS8, APRS und LoRa-APRS, ADS-B, AIS, ACARS/VDL2/HFDL, NAVTEX, SITOR-B, RTTY, PSK31, CW, SSTV, Wetterfax, DRM, DCF77, Radiosonden (selbst gefunden), Meshtastic/MeshCore/MeshCom-Chat, DMR und D-Star mit Sprache, rtl_433-Sensoren und mehr. Welche auf Sendung bestätigt sind, steht in [docs/status.md](docs/status.md) |
| **Planen** | Aufnahmen einmal, täglich oder wöchentlich; jeder Überflug eines Satelliten mit Dopplerkorrektur und Signalkurve; wiederkehrende Pläne haben Vorrang vor Überflügen; Hörer werden vorher informiert, danach kehren die Einstellungen zurück |
| **Aufbewahren** | Ein Protokoll mit Suche und Export als CSV/JSON Lines, eine Karte, empfangene Bilder, ein Rufzeichenbuch, Sicherungen |
| **Wetter** | See- und Wetterberichte aus Funkfernschreiben und NAVTEX, gesammelt auf einer Wetterseite (für den Administrator) |
| **Teilen** | Ein öffentlicher Eingang für Gäste am Telefon und am Rechner, nur einfache Ansicht und freigegebene Frequenzen |
| **Anpassen** | Antennen nach Bereich, Verstärkung je Band und je Kanal; Decoder sind einfache TOML-Dateien, die beliebige Programme starten ([docs/plugins.md](docs/plugins.md)) |

<table><tr>
<td width="62%"><img src="docs/images/easy.png" alt="Die einfache Ansicht am Rechner"><br><sub>Zuhören: auswählen, was du hören möchtest</sub></td>
<td width="38%"><img src="docs/images/phone.png" alt="Die einfache Ansicht am Telefon"><br><sub>Dasselbe am Telefon</sub></td>
</tr><tr>
<td><img src="docs/images/passes.png" alt="Satellitenüberflüge mit Signalkurve"><br><sub>Satellitenüberflüge: Stärke über die Zeit; rote Punkte kamen von einem Sender am Boden</sub></td>
<td><img src="docs/images/antennas.png" alt="Antenneneinstellungen"><br><sub>Antennen mit ihren Bereichen, eingestellt im Admin-Bereich</sub></td>
</tr></table>

Bildschirmfotos von der Station, an der es läuft, Dezember 2026 (Oberfläche auf Englisch).

## Im Vergleich mit anderen Web-Empfängern

Jedes Werkzeug setzt andere Schwerpunkte. Das ist unsere Sicht im Dezember 2026, nach den Seiten der Projekte selbst; Korrekturen sind willkommen.

| | SDRdeck | OpenWebRX / OpenWebRX+ | KiwiSDR | WebSDR (PA3FWM) |
|---|---|---|---|---|
| Hardware | jedes SoapySDR-Gerät; getestet nur mit SDRplay RSPdx-R2 | viele SDRs, mehrere gleichzeitig | eigene Empfängerplatine, 0–30 MHz | verschiedene, vom Betreiber eingerichtet |
| Quellcode | offen, AGPL-3.0 | offen, AGPL-3.0 | offen | nicht öffentlich |
| Reife | jung, eine Station | seit Jahren im Einsatz, große Gemeinschaft | seit Jahren im Einsatz, viele öffentliche Empfänger | seit Jahren im Einsatz |
| Hörer | jeder auf seiner Frequenz im gemeinsamen Empfangsbereich | jeder innerhalb des aktuellen Profils | mehrere unabhängige Kanäle | viele, jeder auf seiner Frequenz |
| Decoder | etwa 60 Beschreibungen, viele noch nicht auf Sendung bestätigt | viele, OpenWebRX+ mit der größten Auswahl (SSTV, Fax, ADS-B, ACARS, HFDL, …) | Erweiterungen (FT8, Fax, …) | — |
| Dekodieren ohne Hörer | ja, sobald eine Decoder-Frequenz im Empfangsbereich liegt | OpenWebRX+: Hintergrund-Dekodierung und Profil-Zeitplan | — | — |
| Geplante Aufnahmen, Satellitenüberflüge | ja, mit Dopplerkorrektur und Stärke des Überflugs | Profil-Zeitplan; Satellitendaten über SatDump | — | — |
| Konten | Hörer können sich anmelden; Rollen, Gäste, eigener öffentlicher Eingang | Administrator-Anmeldung, Hörer anonym | Administrator, Hörer anonym | Hörer anonym |
| Klare Erklärungen, einfache Ansicht | ja | — | — | — |
| Geschrieben in | Rust, Preact | Python, csdr | C++, JavaScript | nicht öffentlich |

Wer heute die größte Auswahl an Decodern braucht, ist mit OpenWebRX+ besser bedient; für viele Hörer auf Kurzwelle mit KiwiSDR oder WebSDR. SDRdeck zielt auf eine einzelne Station, die selbst aufnimmt und dekodiert und sich auch Funk-Neulingen erklärt.

## Getestete Empfänger

| Empfänger | Stand |
|---|---|
| SDRplay RSPdx-R2 | täglich im Einsatz mit 2, 3 und 5 MS/s, alle drei Antenneneingänge, Verstärkung je Band ([Hardware](docs/de/hardware.md)) |
| Simulator und aufgezeichnete Dateien | von den automatischen Tests genutzt |
| RTL-SDR, Airspy, HackRF, LimeSDR und andere SoapySDR-Geräte | sollten über SoapySDR laufen; ungetestet. Erfahrungsberichte sind willkommen |

| Rechner | Stand |
|---|---|
| Raspberry Pi 4, 4 GB, 64-Bit Raspberry Pi OS | Edge und Hub zusammen, täglich im Einsatz; DAB+ und breite Decoder brauchen spürbar Rechenzeit |
| x86-64 Linux | auf GitHub gebaut und getestet; noch nicht mit einem Empfänger betrieben |

## Mit KI anpassen

SDRdeck ist eine gute Grundlage für deine eigene Version. Ein KI-Programmierassistent auf deinem eigenen Rechner (zum Beispiel Claude Code) kann den Code lesen und für deine Station ändern:

- *„Füge einen Decoder für X hinzu, der Programm Y auf 433,92 MHz startet“* – Decoder sind TOML-Dateien ([docs/plugins.md](docs/plugins.md)).
- *„Trage meine Antennen und die Verstärkung fürs 2-m-Band ein“* – dafür braucht es keinen Code, aber der Assistent kann die Einstellungen erklären.
- *„Zeig die Messwerte meiner Wetterstation aus rtl_433 auf einer eigenen Seite“*.

Verweise den Assistenten auf [docs/architecture.md](docs/architecture.md) und [CONTRIBUTING.md](CONTRIBUTING.md), lass ihn die Tests laufen und probiere das Ergebnis auf Sendung aus. Große Teile von SDRdeck sind selbst so entstanden, mit einem KI-Assistenten direkt auf dem Raspberry Pi, an dem der Empfänger hängt.

**Bitte schick zurück, was funktioniert:** Ein neuer Decoder, ein Werkzeug, eine Korrektur oder eine bessere Erklärung hilft allen. Öffne einen Pull Request mit einer Zeile für [docs/status.md](docs/status.md), wie du es geprüft hast. Ziel ist eine gemeinsame Grundlage für eine neue, gute Empfängersoftware.

## Schnellstart mit Docker

```sh
cp .env.example .env
sed -i "s/^SDRDECK_EDGE_SECRET=.*/SDRDECK_EDGE_SECRET=$(openssl rand -hex 24)/" .env
docker compose --profile all up -d --build
docker compose --profile all logs hub | grep "setup code"
```

Öffne <http://127.0.0.1:8080>, gib den Einrichtungscode ein und lege dein Konto an. Als Quelle dient zunächst ein Simulator mit einigen Sendern, so kannst du dich ohne Hardware umsehen. Für einen echten Empfänger setze `SDRDECK_SOURCE` in `.env`, zum Beispiel `soapy:driver=rtlsdr`.

Ohne Docker, nach dem Bauen wie in der Installationsanleitung beschrieben: `scripts/run-local.sh`.

Mehr: [Installation und getrennte Rechner](docs/de/install.md), [was wie getestet wurde](docs/status.md), [unterstützte Hardware](docs/de/hardware.md), und auf Englisch: [Decoder-Plugins schreiben](docs/plugins.md), [Aufbau](docs/architecture.md), [Fahrplan](docs/roadmap.md).

## Recht

Was empfangen werden darf, ist von Land zu Land verschieden. Vielerorts darfst du nur Rundfunk, Amateurfunk und andere für die Allgemeinheit bestimmte Aussendungen empfangen und anderes weder aufzeichnen noch weitergeben. Decoder für andere Dienste sind deshalb aus, bis der Administrator sie einschaltet, und ihre Ergebnisse sieht kein Gast. Für die Nutzung bist du selbst verantwortlich.

## Mitmachen und Sicherheit

Code, Kommentare und Dokumentation sind auf Englisch, die Oberfläche auf Englisch und Deutsch; Hinweise dazu in [CONTRIBUTING.md](CONTRIBUTING.md). Sicherheitslücken bitte nicht öffentlich melden, sondern über „Report a vulnerability“ im Repository, siehe [SECURITY.md](SECURITY.md).

## Lizenz

[AGPL-3.0](LICENSE). Decoder sind eigenständige Programme mit eigenen Lizenzen, siehe [docs/third-party.md](docs/third-party.md).
