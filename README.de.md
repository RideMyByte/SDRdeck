# SDRdeck

[English](README.md)

**Deine eigene Funkstation im Browser.** Schließ einen SDR-Empfänger an einen kleinen Rechner an und höre, dekodiere, nimm auf und entdecke mit jedem Telefon, Tablet oder PC. SDRdeck läuft auf einem Raspberry Pi, braucht keine Cloud und erklärt sich auch Leuten, für die Funk neu ist.

![Wasserfall des 20-m-Amateurfunkbands mit Morsezeichen, FT8 und Sprache, daneben die Liste der Signale](docs/images/de/listen.webp)

[**Mit Docker ausprobieren, ganz ohne Empfänger**](#ausprobieren) · [Auf einem Raspberry Pi installieren](#auf-einem-raspberry-pi-installieren) · [Rundgang mit Bildern](docs/de/tour.md) · [Was geht und wie es geprüft wurde](docs/status.md)

> **Stand: frühe Entwicklung.** Läuft täglich an einer Station (Raspberry Pi 4 mit SDRplay RSPdx-R2). Schnittstellen und Datenbank können sich noch ändern.

## Drei Ansichten, je nach Lust und Laune

| **Zuhören** | **Entdecken** | **Betreiben** |
|---|---|---|
| *UKW-Radio*, *Amateurfunk* oder *Wer funkt gerade?* wählen und abspielen. Betriebsart, Kanalraster und Verstärkung stellen sich von selbst ein. | Wasserfall, Sender, Karte und alles, was empfangen wurde. | Pläne, Antennen, Verstärkung, Decoder und Konten. Nur für den Administrator. |

![Die einfache Ansicht: große Knöpfe für Radio, Digitalradio und Sprechfunk](docs/images/de/easy.webp)

## Verstehen, was man da sieht

Die Bandansicht zeigt, wer das Spektrum von Langwelle bis Terahertz nutzt: Rundfunk, Amateurfunk, Mobilfunk, Luft- und Seefahrt, Satelliten. Dazu siehst du, wo deine Empfänger und Antennen liegen. Die Einträge folgen den Regeln in Deutschland.

![Bandansicht: alle Funkdienste auf einer Skala](docs/images/de/bands.webp)

## Alles auf einer Karte

Flugzeuge, Schiffe, Wetterballons, APRS und Mesh-Knoten, mit Zeitleiste zum Zurückblättern, und darüber die Wolken aus den selbst empfangenen Satellitenbildern. Deckkraft und Ebenen sind einstellbar, und die Karte lässt sich für den Betrieb ohne Internet speichern.

![Karte mit Flugzeugen, Schiffen, einem Wetterballon, Mesh-Knoten und Wolken von einem Wettersatelliten](docs/images/de/map.webp)

## Sammelt, während du etwas anderes machst

Decoder starten von selbst, sobald ihre Frequenz im Empfangsbereich liegt. Was sie finden, wird nach Meldungen, Bildern, Wetter, Chat und Rufzeichen sortiert.

<table><tr>
<td width="50%" valign="top"><img src="docs/images/de/overview.webp" alt="Der Tag auf einen Blick"><br><b>Der Tag auf einen Blick</b><br>Was hereinkam, neue Rufzeichen, letzte Meldungen und Bilder.</td>
<td width="50%" valign="top"><img src="docs/images/de/pictures.webp" alt="Bilder und Aufnahmen"><br><b>Bilder und Aufnahmen</b><br>Wettersatelliten, SSTV, Wetterkarten und Ton.</td>
</tr></table>

<table><tr>
<td width="50%" valign="top"><img src="docs/images/de/chat.webp" alt="Mesh-Netze"><br><b>Mesh-Netze</b><br>In öffentlichen Kanälen von MeshCore, Meshtastic und MeshCom und in APRS-Nachrichten mitlesen. SDRdeck sendet nie. Statistiken zeigen Auslastung, Reichweite und die Wege der Pakete.</td>
<td width="50%" valign="top"><img src="docs/images/de/balloon.webp" alt="Wetterballons"><br><b>Wetterballons</b><br>Von selbst gefunden, mit Höhe, Kurs und Temperatur.</td>
</tr></table>

<table><tr>
<td width="50%" valign="top"><img src="docs/images/de/weather.webp" alt="Wetter über Funk"><br><b>Wetter über Funk</b><br>Aus Berichten auf Lang- und Kurzwelle werden Warnungen, Vorhersagen und Wind auf der Karte. Nur für den Administrator. Das Bild zeigt Beispielwerte.</td>
<td width="50%" valign="top"><img src="docs/images/de/stations.webp" alt="Sender finden"><br><b>Sender finden</b><br>UKW, DAB+, Kurzwellen-Sendeplan, Relais, Datendienste, Funkfeuer und deine Lesezeichen.</td>
</tr></table>

## Nebenbei lernen

Was ist FT8? Drück auf das kleine *i* neben einem Dienst: erst ein einfacher Satz für den Einstieg, dann woran du ihn erkennst, wie er funktioniert und die technischen Daten. Die Seite *Wissen* ergänzt die Grundlagen, von der Wellenlänge bis zur Ausbreitung.

**Du lernst für die Amateurfunkprüfung?** Unter *Lernen* wartet ein ganzer Kurs für die Klassen N, E und A (für Prüfungen ab April 2027): 131 kurze Lektionen mit Modellen zum Ausprobieren, Aufgaben am eigenen Empfänger, die SDRdeck selbst prüft, und alle 1744 amtlichen Fragen, jede bei ihrer Erklärung. Eine Karte zeigt, was sitzt, was wackelt und was wieder dran ist. Die erlaubten Hilfsmittel und ein Rechner lassen sich neben jeder Frage einblenden.

<table><tr>
<td width="50%" valign="top"><img src="docs/images/de/course.webp" alt="Der Lernweg mit Themen und Fortschritt"><br><b>Dein Weg durch die Themen</b><br>Was sitzt, was wackelt, was kommt als Nächstes. Der Stand gehört zu deinem Konto.</td>
<td width="50%" valign="top"><img src="docs/images/de/lesson.webp" alt="Eine Lektion über den Dipol, daneben die Formeln der Prüfung"><br><b>Ausprobieren, dann antworten</b><br>Einen Dipol zuschneiden, die erlaubten Formeln gleich daneben.</td>
</tr><tr>
<td width="50%" valign="top"><img src="docs/images/de/explain.webp" alt="Erklärung zu FT8 mit technischen Daten"><br><b>Jeder Dienst erklärt</b><br>Zuerst in einfachen Worten, darunter mit allen Einzelheiten.</td>
</tr></table>

## Keinen Satelliten mehr verpassen

SDRdeck sagt Überflüge voraus, nimmt sie mit Dopplerkorrektur auf und zeigt, wie stark das Signal war. So lassen sich Antennen vergleichen. Du legst fest, was vorgeht, wenn zwei Dinge den Empfänger wollen.

<table><tr>
<td width="50%" valign="top"><img src="docs/images/de/passes.webp" alt="Überflüge mit Signalkurve"><br><b>Überflüge mit Signalkurve</b><br>Sehen, welche Antenne und welche Höhe ein Bild bringen.</td>
<td width="50%" valign="top"><img src="docs/images/de/plans.webp" alt="Pläne und Vorrang"><br><b>Pläne und Vorrang</b><br>Einmal, täglich, wöchentlich oder jede Stunde; Hörer werden vorher informiert.</td>
</tr></table>

## Eingerichtet im Browser, nicht in Dateien

<table><tr>
<td width="50%" valign="top"><img src="docs/images/de/receiver.webp" alt="Empfänger und Antennen"><br><b>Empfänger und Antennen</b><br>Einmal sagen, welche Antenne für welchen Bereich da ist; beim Abstimmen wird die passende gewählt.</td>
<td width="50%" valign="top"><img src="docs/images/de/decoders.webp" alt="Decoder"><br><b>Decoder</b><br>Einschalten, was du empfangen möchtest. Decoder für geschützte Dienste sind anfangs aus.</td>
</tr></table>

## Auch am Telefon

<table><tr>
<td width="25%" valign="top"><img src="docs/images/de/phone-easy.webp" alt="Zuhören"><br><sub>Zuhören</sub></td>
<td width="25%" valign="top"><img src="docs/images/de/phone-listen.webp" alt="Wasserfall"><br><sub>Wasserfall</sub></td>
<td width="25%" valign="top"><img src="docs/images/de/phone-map.webp" alt="Karte"><br><sub>Karte</sub></td>
<td width="25%" valign="top"><img src="docs/images/de/phone-overview.webp" alt="Ergebnisse"><br><sub>Ergebnisse</sub></td>
</tr></table>

<sub>Bilder vom Dezember 2026. Die Oberfläche ist echt, der Inhalt ist für die Bilder gemacht: Station, Rufzeichen, Nachrichten, Wetterberichte, Positionen, Signalkurven, Zeiten und die Bandaufnahme sind Beispiele. Echt sind nur die Satellitenbilder selbst, empfangen mit einem SDRplay RSPdx-R2. Bilder mit echtem Empfang zeigt der [Rundgang](docs/de/tour.md).</sub>

## Ausprobieren

Du brauchst Docker, aber keinen Empfänger: Ein Simulator spielt einige Sender.

```sh
git clone https://github.com/RideMyByte/SDRdeck.git
cd SDRdeck
cp .env.example .env
sed -i "s/^SDRDECK_EDGE_SECRET=.*/SDRDECK_EDGE_SECRET=$(openssl rand -hex 24)/" .env
docker compose --profile all up -d --build
docker compose --profile all logs hub | grep "setup code"
```

Öffne <http://127.0.0.1:8080>, gib den Einrichtungscode ein und lege dein Konto an. Der erste Bau dauert auf einem kleinen Rechner eine Weile.

**Mit echtem Empfänger:** Setze `SDRDECK_SOURCE` in `.env`, zum Beispiel `soapy:driver=rtlsdr`, und starte neu. Mit `SDRDECK_HTTP=0.0.0.0:8080` erreichst du die Station auch vom Telefon. RTL-SDR, Airspy, HackRF und LimeSDR sollten über SoapySDR laufen, getestet ist bisher aber nur der SDRplay RSPdx-R2, und der ist im Docker-Abbild nicht enthalten; Erfahrungsberichte sind willkommen.

Mit Docker gehen FT8 und Verwandte, APRS, Schiffe, Funksensoren, Wetterfax und DCF77. Wettersatelliten, Ballons, Mesh-Netze, Flugzeuge und DAB+ brauchen die Installation unten.

## Auf einem Raspberry Pi installieren

Für den täglichen Betrieb, ohne Docker. Die fertigen Programme brauchen ein 64-Bit Raspberry Pi OS auf Basis von Debian 13 „trixie“ oder neuer (am PC: Debian 13, Ubuntu 24.04 oder neuer); auf älteren Systemen baust du aus dem Quellcode.

1. `sudo apt install libsoapysdr0.8 libopus0 soapysdr0.8-module-rtlsdr` (das letzte für RTL-SDR; andere Empfänger haben ihr eigenes Modul)
2. Lade `sdrdeck-arm64.tar.gz` bei den [Releases](https://github.com/RideMyByte/SDRdeck/releases) herunter und entpacke es (`sdrdeck-amd64.tar.gz` für einen PC).
3. Starte in dem Ordner `sudo sh packaging/install.sh`.
4. Trage deinen Empfänger in `/etc/sdrdeck/edge.env` ein, und in `/etc/sdrdeck/hub.env` die Adresse `SDRDECK_LISTEN=0.0.0.0:8080`, wenn andere Geräte die Station erreichen sollen.
5. `sudo systemctl enable --now sdrdeck-edge sdrdeck-hub`
6. `sudo journalctl -u sdrdeck-hub | grep "setup code"`, dann Port 8080 des Pi im Browser öffnen.

Viele Decoder sind eigene Programme (zum Beispiel `wsjtx`, `direwolf`, `rtl-433`). Was fehlt, steht als „nicht installiert“ da, der Rest läuft ohne. Die [Installationsanleitung](docs/de/install.md) nennt, was jede Funktion braucht, und behandelt HTTPS, den öffentlichen Eingang, Sicherungen und einen Empfänger an einem anderen Rechner.

## Was es kann

| | |
|---|---|
| **Hören** | AM, NFM mit Anzeige des Ruftons, WFM Stereo, USB, LSB, CW; Rauschminderung; automatische Rauschsperre; DAB+ mit Liedtexten; mehrere Hörer gleichzeitig, jeder auf seiner Frequenz im Empfangsbereich |
| **Finden** | Eine Suche für alles (Lupe oder Strg+K): „JS8C“ zeigt JS8Call mit seinen Frequenzen und dem Weg zu den empfangenen Meldungen; Sendernamen über dem Spektrum; Sender nach Diensten; Bandansicht; Signalliste; Suchlauf über mehrere Bereiche |
| **Dekodieren** | Etwa 60 mitgelieferte Decoder-Beschreibungen: FT8/FT4/WSPR und die anderen WSJT-Betriebsarten, JS8, APRS und LoRa-APRS, ADS-B, AIS, ACARS/VDL2/HFDL, NAVTEX, SITOR-B, RTTY, PSK31, CW, SSTV, Wetterfax, DRM, DCF77, Radiosonden, Meshtastic/MeshCore/MeshCom, DMR und D-Star mit Sprache, rtl_433-Sensoren und mehr. [Welche auf Sendung bestätigt sind](docs/status.md) |
| **Planen** | Aufnahmen und Satellitenüberflüge mit Dopplerkorrektur, in der Reihenfolge, die du festlegst; danach kehren die Einstellungen zurück |
| **Aufbewahren** | Suche und Export als CSV/JSON Lines, Bilder, Rufzeichenbuch, Sicherungen und eine Ablage für Anleitungen und gespeicherte Webseiten, die auch ohne Internet da ist |
| **Teilen** | Konten für Hörer; ein eigener öffentlicher Eingang mit einfacher Ansicht und nur freigegebenen Frequenzen |
| **Erweitern** | Antennen nach Bereich, Verstärkung je Band und Kanal; weitere Empfänger, die nur dekodieren (noch nicht mit einem zweiten echten Gerät erprobt); Decoder sind einfache TOML-Dateien, die beliebige Programme starten ([docs/plugins.md](docs/plugins.md)) |

## Worauf es hier ankommt

- **Ehrlich, was geht.** [docs/status.md](docs/status.md) (Englisch) führt jeden Teil auf und wie er geprüft wurde. Ungetestete Decoder heißen ungetestet.
- **Erklärt, statt still zu bleiben.** Geschlossene Rauschsperre, Übersteuerung, eine Frequenz am Rand, ein Sender am Boden während eines Satellitenüberflugs: Die Oberfläche sagt es in klaren Worten.
- **Privat von Anfang an.** Keine Cloud, keine Telemetrie. Anmeldung ist Pflicht, Gäste sind optional, und Decoder für Dienste, die nicht für alle bestimmt sind, bleiben aus, bis der Administrator sie einschaltet.
- **Deine Station steht in den Einstellungen, nicht im Code.**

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

Mehr: [Installation](docs/de/install.md), [was wie getestet wurde](docs/status.md), [unterstützte Hardware](docs/de/hardware.md), und auf Englisch: [Decoder-Plugins schreiben](docs/plugins.md), [Aufbau](docs/architecture.md), [Fahrplan](docs/roadmap.md).

## Recht

Was empfangen werden darf, ist von Land zu Land verschieden. Vielerorts darfst du nur Rundfunk, Amateurfunk und andere für die Allgemeinheit bestimmte Aussendungen empfangen und anderes weder aufzeichnen noch weitergeben. Decoder für andere Dienste sind deshalb aus, bis der Administrator sie einschaltet, und ihre Ergebnisse sieht kein Gast. Für die Nutzung bist du selbst verantwortlich.

## Mitmachen und Sicherheit

Code, Kommentare und Dokumentation sind auf Englisch, die Oberfläche auf Englisch und Deutsch; Hinweise dazu in [CONTRIBUTING.md](CONTRIBUTING.md). Sicherheitslücken bitte nicht öffentlich melden, sondern über „Report a vulnerability“ im Repository, siehe [SECURITY.md](SECURITY.md).

## Lizenz

[AGPL-3.0](LICENSE). Decoder sind eigenständige Programme mit eigenen Lizenzen, siehe [docs/third-party.md](docs/third-party.md).
