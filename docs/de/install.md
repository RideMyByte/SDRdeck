# Installation

[English](../install.md)

## Ein Rechner

Siehe den Schnellstart in der [README](../../README.de.md). Damit andere Geräte die Oberfläche erreichen, setze `SDRDECK_HTTP=0.0.0.0:8080` in `.env`.

## Fertige Programme

Jeder Stand auf GitHub wird für 64-Bit-ARM (Raspberry Pi 4 und 5) und x86-64 gebaut. Lade `sdrdeck-arm64.tar.gz` oder `sdrdeck-amd64.tar.gz` bei den Releases herunter (oder aus dem letzten Lauf des Workflows *Build*), entpacke es und starte im Ordner `sudo sh packaging/install.sh`. Sie brauchen Debian 13 (Raspberry Pi OS „trixie“), Ubuntu 24.04 oder neuer und `sudo apt install libsoapysdr0.8 libopus0` mit dem SoapySDR-Modul deines Empfängers, zum Beispiel `soapysdr0.8-module-rtlsdr`. Die unten genannten Zusatzprogramme werden weiterhin einzeln installiert.

## Empfänger und Server auf getrennten Rechnern

Auf beiden dasselbe `SDRDECK_EDGE_SECRET` verwenden.

Auf dem Empfänger-Rechner, zum Beispiel einem Raspberry Pi:

```sh
# .env: SDRDECK_SOURCE=soapy:driver=rtlsdr   SDRDECK_EDGE_BIND=0.0.0.0:7373
docker compose --profile edge up -d --build
```

Auf dem Server:

```sh
# .env: SDRDECK_EDGE=192.168.1.20:7373   SDRDECK_HTTP=0.0.0.0:8080
docker compose --profile hub up -d --build
```

Port 7373 ist authentifiziert, aber nicht verschlüsselt. Halte ihn im eigenen Netz oder in einem VPN.

## Ohne Docker

Braucht Rust 1.85, Node.js 20, SoapySDR und die Entwicklungsdateien von Opus (`libsoapysdr-dev libopus-dev pkg-config` unter Debian).

```sh
cargo build --release
(cd web && npm ci && npm run build)
scripts/run-local.sh            # Simulator auf http://127.0.0.1:8080
```

`scripts/run-local.sh soapy:driver=rtlsdr 0.0.0.0:8080` nutzt einen echten Empfänger und macht die Oberfläche im Netz erreichbar. `sdrdeck-edge --list` zeigt die Geräte, die SoapySDR findet. Alle Optionen zeigt `--help`.

`sudo packaging/install.sh` installiert die gebauten Programme als systemd-Dienste. Die Quelle steht in `/etc/sdrdeck/edge.env`.

### Programme für weitere Funktionen

Der Hub läuft auch ohne sie; was fehlt, wird als „nicht installiert“ angezeigt. Nicht alle sind in Debian enthalten; die Paketquellen von OpenWebRX und OpenWebRX+ haben die meisten anderen.

| Funktion | Braucht |
|---|---|
| FT8, FT4, WSPR, JT65, JT9, FST4, FST4W, Q65 | `wsjtx` |
| APRS | `direwolf` (ohne Soundkarte) |
| Kleine Satelliten | `gr-satellites`, `gnuradio` und die Position der Station |
| ISM-Sensoren; Pager und Töne | `rtl-433`; `multimon-ng` |
| RDS-Sendernamen | `redsea` |
| DMR, D-Star, YSF, NXDN | `python3-digiham`, `python3-csdr`; für Ton außerdem ein laufender `codecserver` mit einem Treiber für den Sprachcodec, der nicht Teil dieses Projekts ist und eine Lizenz brauchen kann |
| DRM | Dream 2.2, gebaut mit `--status-socket`, `python3-numpy` |
| FreeDV RADE | `librade.so.2` in `/usr/local/lib`, gebaut aus [rade_c](https://github.com/freedv/rade_c) (`cmake -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build && sudo cmake --install build`), `python3-numpy` |
| DAB+ | `dablin`, `python3-csdr-eti`, `python3-csdr`, `python3-numpy` und ein Empfänger mit mehr als 2,048 MS/s |
| NAVTEX, Wetter-RTTY, PSK, DSC, SSTV | `python3-csdr`, `python3-numpy` |
| Wettersatelliten auf der Karte, Europabild | SatDump, `python3-numpy`, `python3-pil`, `python3-sgp4` |
| MeshCore-Pakete mit einem Analyzer teilen | `python3-paho-mqtt`, `python3-cryptography` |
| Wetterfax | `python3-numpy`, `python3-pil` |
| DCF77, EFR | `python3-numpy` |
| ACARS und VDL2 (anfangs aus) | `acarsdec`, `dumpvdl2` |

Der Hub-Dienst darf kein `PrivateTmp` verwenden, weil codecserver seinen Socket in `/tmp` anbietet.

## HTTPS und Reverse Proxy

Für den Zugang aus dem Internet gehört ein Reverse Proxy mit HTTPS davor. Er muss WebSocket-Upgrades, den ursprünglichen `Host`-Header und `X-Forwarded-Proto` weiterreichen. Anmeldeversuche werden pro Absenderadresse begrenzt; hinter einem Proxy teilen sich alle eine Adresse, begrenze sie deshalb auch dort.

Lädt die Seite, meldet aber keine Verbindung zum Server, verwirft der Proxy das WebSocket-Upgrade. Im Nginx Proxy Manager „Websockets Support“ einschalten; in nginx ergänzen:

```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
```

## Öffentlicher Eingang

Damit alle zuhören können, ohne Zugang zu irgendetwas anderem zu bekommen, setze eine zweite Adresse:

```sh
SDRDECK_PUBLIC_LISTEN=0.0.0.0:8081
```

Der dort gezeigte Name steht unter *Betreiben → Station → Name für öffentliche Besucher*; leer heißt: der Name der Station.

Leite den öffentlichen Hostnamen deines Reverse Proxy auf diese Adresse und halte die Hauptadresse im eigenen Netz. Kläre vor dem Öffnen, ob du Rundfunkprogramme über das Internet weitergeben darfst; in vielen Ländern braucht das die Zustimmung der Sender.

## Sicherung

Alles liegt im Datenverzeichnis (`/data` im Container). Den Hub anhalten oder `sqlite3 sdrdeck.db ".backup kopie.db"` verwenden.

## Nächtliche Pflege (optional)

`sudo systemctl enable --now sdrdeck-nightly.timer` führt `/opt/sdrdeck/nightly.py` jede Nacht um 3:00 aus:

- Es wartet eine laufende Aufnahme ab und löscht dann Rohdaten geplanter Aufnahmen, Aufnahmen, die älter als 90 Tage und nicht dauerhaft behalten sind, alte Protokolle und alte Docker-Bauschritte.
- Es installiert die Updates des Systems (Debian und Raspberry Pi OS), ohne noch benötigte Pakete zu entfernen, und startet neu, wenn ein neuer Kernel oder eine Bibliothek es verlangt, aber nie während einer Aufnahme.

Die Einstellungen stehen in `/etc/sdrdeck/nightly.conf`, zum Beispiel Paketquellen, die nie automatisch aktualisiert werden sollen. `sudo python3 /opt/sdrdeck/nightly.py --dry-run` zeigt nur, was passieren würde; `journalctl -u sdrdeck-nightly` zeigt die letzten Nächte.
