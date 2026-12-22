# SDRdeck

[English](README.md)

Ein Web-Empfänger für Funkbegeisterte. Hören mit jedem Browser, digitale Signale automatisch dekodieren und alles Empfangene in einem Protokoll und auf einer Karte sehen.

> **Stand: frühe Entwicklung.** Schnittstellen und Datenbank können sich noch ändern.

## Was es kann

- **Zwei Ansichten desselben Empfängers.** *Einfach* fragt, was du hören möchtest, und kümmert sich um Betriebsart, Kanalraster und Verstärkung. *Profi* zeigt Ziffern, Filter, Rauschsperre, Verstärkerstufen und Geräteeinstellungen. Umschalten geht jederzeit.
- **Sagt, warum es still ist.** Geschlossene Rauschsperre, Übersteuerung, eine Frequenz außerhalb des Empfangsbereichs oder an seinem Rand werden in klaren Worten erklärt.
- **Sendernamen über dem Spektrum.** UKW-Sender werden an ihrem RDS-Code erkannt; Relais und Funkfeuer in der Nähe, Kurzwellensender, Lesezeichen sowie CB-, PMR- und Freenet-Kanäle werden beschriftet. Ein Tipp auf eine Beschriftung stimmt dorthin ab. Die Listen werden gespeichert, das geht also auch ohne Internet.
- **Decoder starten von selbst**, sobald eine ihrer Frequenzen im Empfangsbereich liegt. Alle schreiben in ein Protokoll mit Suche und Export (CSV, JSON Lines) und auf eine Karte.
- **Geplante Aufnahmen.** Eine Frequenz einmal, täglich oder wöchentlich aufnehmen, oder jeden Überflug eines Satelliten. Alle Verbundenen werden vorher informiert und sehen, was den Empfänger braucht; danach kehren die vorigen Einstellungen zurück.
- **Antennen, Bänder und Kanäle.** Pro Eingang stehen Antenne, Aufbau und Bereich; Bänder und einzelne Kanäle haben eigene Verstärkung, wenn der Empfänger für sie umgestimmt wird.
- **Edge und Hub lassen sich trennen.** Die Edge läuft neben der Antenne und braucht nur einen kleinen Rechner. Der Hub demoduliert, dekodiert, speichert und liefert die Weboberfläche. Beide laufen auch auf einem Gerät.
- **Funktioniert ohne Internet.** Externe Dienste sind nicht nötig; die Karte fällt auf eingebaute Umrisse zurück. Satellitenvorhersagen sind optional und brauchen ab und zu Bahndaten.
- **Ein öffentlicher Eingang, wenn du willst.** Eine zweite Adresse bietet nur die einfache Ansicht mit Rundfunk und Amateurfunk, ohne Möglichkeit zur Anmeldung.
- **Privat von Anfang an.** Anmeldung ist Pflicht, Gäste sind optional, die Speicherdauer ist pro Kategorie einstellbar, und es gibt keine Telemetrie.
- Oberfläche auf Englisch und Deutsch, auch auf dem Telefon nutzbar.

Betriebsarten: AM, NFM mit Anzeige des Rufton-Subtons, WFM Stereo, USB, LSB, CW. Mitgelieferte Decoder-Beschreibungen unter anderem: FT8, FT4, WSPR, APRS, RS41-Radiosonden, ADS-B, AIS, HFDL, Wetterfax, NAVTEX und Funksensoren (rtl_433). Was wie getestet wurde, steht in [docs/status.md](docs/status.md) (Englisch).

## Schnellstart mit Docker

```sh
cp .env.example .env
sed -i "s/^SDRDECK_EDGE_SECRET=.*/SDRDECK_EDGE_SECRET=$(openssl rand -hex 24)/" .env
docker compose --profile all up -d --build
docker compose --profile all logs hub | grep "setup code"
```

Öffne <http://127.0.0.1:8080>, gib den Einrichtungscode ein und lege dein Konto an. Als Quelle dient zunächst ein Simulator mit einigen Sendern, so kannst du dich ohne Hardware umsehen. Für einen echten Empfänger setze `SDRDECK_SOURCE` in `.env`, zum Beispiel `soapy:driver=rtlsdr`.

Ohne Docker, nach dem Bauen wie in der Installationsanleitung beschrieben: `scripts/run-local.sh`.

Mehr: [Installation und getrennte Rechner](docs/de/install.md), [unterstützte Hardware](docs/de/hardware.md), und auf Englisch: [Decoder-Plugins schreiben](docs/plugins.md), [Aufbau](docs/architecture.md), [Fahrplan](docs/roadmap.md).

## Recht

Was empfangen werden darf, ist von Land zu Land verschieden. Vielerorts darfst du nur Rundfunk, Amateurfunk und andere für die Allgemeinheit bestimmte Aussendungen empfangen und anderes weder aufzeichnen noch weitergeben. Decoder für andere Dienste sind deshalb aus, bis der Administrator sie einschaltet, und ihre Ergebnisse sieht kein Gast. Für die Nutzung bist du selbst verantwortlich.

## Mitmachen und Sicherheit

Code, Kommentare und Dokumentation sind auf Englisch, die Oberfläche auf Englisch und Deutsch; Hinweise dazu in [CONTRIBUTING.md](CONTRIBUTING.md). Sicherheitslücken bitte nicht öffentlich melden, sondern über „Report a vulnerability“ im Repository, siehe [SECURITY.md](SECURITY.md).

## Lizenz

[AGPL-3.0](LICENSE). Decoder sind eigenständige Programme mit eigenen Lizenzen, siehe [docs/third-party.md](docs/third-party.md).
