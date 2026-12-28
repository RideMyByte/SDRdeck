# Installation

[Deutsch](de/install.md)

## One machine

See the quick start in the [README](../README.md). To reach the interface from other devices set `SDRDECK_HTTP=0.0.0.0:8080` in `.env`.

## Ready-made programs

Every change on GitHub is built for 64-bit ARM (Raspberry Pi 4 and 5) and x86-64. Download `sdrdeck-arm64.tar.gz` or `sdrdeck-amd64.tar.gz` from the releases (or from the latest run of the *Build* workflow), unpack it and run `sudo sh packaging/install.sh` inside the folder. They need Debian 13 (Raspberry Pi OS "trixie"), Ubuntu 24.04 or newer, and `sudo apt install libsoapysdr0.8 libopus0` with the SoapySDR module of your receiver, for example `soapysdr0.8-module-rtlsdr`. The optional programs listed below are still installed separately.

## Receiver and server on separate machines

Use the same `SDRDECK_EDGE_SECRET` on both.

On the receiver machine, e.g. a Raspberry Pi:

```sh
# .env: SDRDECK_SOURCE=soapy:driver=rtlsdr   SDRDECK_EDGE_BIND=0.0.0.0:7373
docker compose --profile edge up -d --build
```

On the server:

```sh
# .env: SDRDECK_EDGE=192.168.1.20:7373   SDRDECK_HTTP=0.0.0.0:8080
docker compose --profile hub up -d --build
```

Port 7373 is authenticated but not encrypted. Keep it inside your own network or a VPN.

## Without Docker

Needs Rust 1.85, Node.js 20, SoapySDR and Opus development files (`libsoapysdr-dev libopus-dev pkg-config` on Debian).

```sh
cargo build --release
(cd web && npm ci && npm run build)
scripts/run-local.sh            # simulator on http://127.0.0.1:8080
```

`scripts/run-local.sh soapy:driver=rtlsdr 0.0.0.0:8080` uses a real receiver and makes the interface reachable in your network. `sdrdeck-edge --list` shows the devices that SoapySDR finds. All options are listed by `--help`.

`sudo packaging/install.sh` installs the built programs as systemd services. Set the source in `/etc/sdrdeck/edge.env`.

### Programs for more features

The hub runs without them; whatever is missing is shown as "not installed". Not all of them are packaged by Debian; the repositories of OpenWebRX and OpenWebRX+ have most of the others.

| Feature | Needs |
|---|---|
| FT8, FT4, WSPR, JT65, JT9, FST4, FST4W, Q65 | `wsjtx` |
| APRS | `direwolf` (no sound card needed) |
| Small satellites | `gr-satellites`, `gnuradio`, and the station's position |
| ISM sensors; pagers and tones | `rtl-433`; `multimon-ng` |
| RDS station names | `redsea` |
| DMR, D-Star, YSF, NXDN | `python3-digiham`, `python3-csdr`; for sound also a running `codecserver` with a driver for the voice codec, which is not part of this project and may need a licence |
| DRM | Dream 2.2 built with `--status-socket`, `python3-numpy` |
| FreeDV RADE | `librade.so.2` in `/usr/local/lib`, built from [rade_c](https://github.com/freedv/rade_c) (`cmake -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build && sudo cmake --install build`), `python3-numpy` |
| DAB+ | `dablin`, `python3-csdr-eti`, `python3-csdr`, `python3-numpy`, and a receiver with more than 2.048 MS/s |
| NAVTEX, weather RTTY, PSK, DSC, SSTV | `python3-csdr`, `python3-numpy` |
| Weather satellites on the map, picture of Europe | SatDump, `python3-numpy`, `python3-pil`, `python3-sgp4` |
| Sharing MeshCore packets with an analyzer | `python3-paho-mqtt`, `python3-cryptography` |
| Weather fax | `python3-numpy`, `python3-pil` |
| DCF77, EFR | `python3-numpy` |
| ACARS and VDL2 (off by default) | `acarsdec`, `dumpvdl2` |

The hub service must not use `PrivateTmp`, because codecserver offers its socket in `/tmp`.

## HTTPS and reverse proxies

For access from the internet put a reverse proxy with HTTPS in front. It must pass WebSocket upgrades, the original `Host` header and `X-Forwarded-Proto`. Sign-in attempts are limited per client address; behind a proxy all clients share one address, so add a limit there as well.

If the page loads but says that there is no connection to the server, the proxy drops the WebSocket upgrade. In Nginx Proxy Manager switch on "Websockets Support"; in plain nginx add:

```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
```

## Public entrance

To let everybody listen without giving access to anything else, set a second address:

```sh
SDRDECK_PUBLIC_LISTEN=0.0.0.0:8081
```

The name shown there is set in *Operate → Station → Name for public visitors*; empty means the name of the station.

Point the public host name of your reverse proxy at this address and keep the main one in your own network. Before you open it, find out whether you may pass on radio programmes over the internet; in many countries that needs the consent of the broadcasters.

## Backup

Everything is in the data directory (`/data` in the container). Stop the hub or use `sqlite3 sdrdeck.db ".backup copy.db"`.

## Nightly care (optional)

`sudo systemctl enable --now sdrdeck-nightly.timer` runs `/opt/sdrdeck/nightly.py` every night at 3:00:

- It waits for a running recording, then deletes raw data of planned recordings, recordings older than 90 days that are not marked as kept for good, old logs and old build steps of Docker.
- It installs the updates of the system (Debian and Raspberry Pi OS), without removing packages that are still needed, and reboots if a new kernel or library requires it, but never during a recording.

Settings are in `/etc/sdrdeck/nightly.conf`, for example package sources that must not be updated automatically. `sudo python3 /opt/sdrdeck/nightly.py --dry-run` only shows what would happen; `journalctl -u sdrdeck-nightly` shows the last nights.
