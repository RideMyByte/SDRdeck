# SDRdeck

[Deutsch](README.de.md)

A web receiver for radio enthusiasts. Listen with any browser, let decoders run by themselves, plan recordings and satellite passes, and see everything you receive in one log and on one map.

> **Status: early development.** It runs every day at one station (Raspberry Pi 4 with an SDRplay RSPdx-R2). Interfaces and the database may still change.

![The detailed view: spectrum with station names, waterfall, and the side panel](docs/images/listen.png)

## What matters here

- **Honest about what works.** [docs/status.md](docs/status.md) lists every part and how it was checked: "works" means it was tried, on air or with tests. Untested decoders are called untested.
- **For people who just want to listen, and for people who want every knob.** *Just listen* asks what you want to hear and handles mode, channel grid and gain. *Explore* shows digits, filters, squelch, gain stages and device settings. One click switches.
- **Explains instead of staying silent.** Closed squelch, overload, a frequency outside the span or near its edge, a transmitter on the ground in a satellite pass: the interface says so in plain words.
- **Runs on a small computer and without internet.** Both services together on a Raspberry Pi 4; no cloud, no telemetry, the map falls back to built-in outlines.
- **Private by default.** Login is required, guests are optional, a separate public entrance shows only broadcasts and amateur radio, and decoders for other services stay off until the administrator enables them.
- **Your station lives in the settings, not in the code.** Name, antennas, gain per band and channel, public name: all set in the admin pages.

## What it can do

| | |
|---|---|
| **Listen** | AM, NFM with access tone display, WFM stereo, USB, LSB, CW; noise reduction; automatic squelch; DAB+ with song texts; several listeners at once, each on their own frequency inside the received span |
| **Find** | Station names above the spectrum (RDS, repeaters, beacons, short wave schedule, CB/PMR/Freenet channels, bookmarks); signal list; scanner over several ranges |
| **Decode** | About 60 bundled decoder definitions that start when their frequency is in the span: FT8/FT4/WSPR and the other WSJT modes, JS8, APRS and LoRa APRS, ADS-B, AIS, ACARS/VDL2/HFDL, NAVTEX, SITOR-B, RTTY, PSK31, CW, SSTV, weather fax, DRM, DCF77, radiosondes (found by themselves), Meshtastic/MeshCore/MeshCom chat, DMR and D-Star with voice, rtl_433 sensors and more. See [docs/status.md](docs/status.md) for which were confirmed on air |
| **Plan** | Recordings once, daily or weekly; every pass of a satellite with Doppler correction and a signal curve; repeating plans have priority over passes; listeners are told beforehand and settings return afterwards |
| **Keep** | One log with search and CSV/JSON Lines export, one map, received pictures, a call sign book, backups |
| **Weather** | Sea and weather reports from radio teletype and NAVTEX, collected into a weather page (for the administrator) |
| **Share** | A public entrance for guests on phones and computers, with a simple view and allowed frequencies only |
| **Adapt** | Antennas by range, gain per band and per channel; decoders are plain TOML files that start any program ([docs/plugins.md](docs/plugins.md)) |

<table><tr>
<td width="62%"><img src="docs/images/easy.png" alt="The simple view on a computer"><br><sub>Just listen: choose what you want to hear</sub></td>
<td width="38%"><img src="docs/images/phone.png" alt="The simple view on a phone"><br><sub>The same on a phone</sub></td>
</tr><tr>
<td><img src="docs/images/passes.png" alt="Satellite passes with signal curve"><br><sub>Satellite passes: strength over time; red points came from a transmitter on the ground</sub></td>
<td><img src="docs/images/antennas.png" alt="Antenna settings"><br><sub>Antennas with their ranges, set in the admin pages</sub></td>
</tr></table>

Screenshots from the station it runs at, December 2026.

## Compared with other web receivers

Different tools have a different focus. This is our view as of December 2026, from the projects' own pages; corrections are welcome.

| | SDRdeck | OpenWebRX / OpenWebRX+ | KiwiSDR | WebSDR (PA3FWM) |
|---|---|---|---|---|
| Hardware | any SoapySDR device; tested only with SDRplay RSPdx-R2 | wide range of SDRs, several at once | its own receiver board, 0–30 MHz | various, set up by the operator |
| Source code | open, AGPL-3.0 | open, AGPL-3.0 | open | not public |
| Maturity | young, one station | years in use, large community | years in use, many public receivers | years in use |
| Listeners | each on their own frequency within the shared span | each within the current profile | several independent channels | many, each on their own frequency |
| Decoders | about 60 definitions, many not yet confirmed on air | many, OpenWebRX+ the widest choice (SSTV, fax, ADS-B, ACARS, HFDL, …) | extensions (FT8, fax, …) | — |
| Decoding without listeners | yes, whenever a decoder frequency is in the span | OpenWebRX+: background decoding and a profile scheduler | — | — |
| Planned recordings, satellite passes | yes, with Doppler correction and pass strength | profile scheduler; satellite data via SatDump | — | — |
| Accounts | listeners can log in; roles, guests, separate public entrance | administrator login, listeners anonymous | administrator, listeners anonymous | listeners anonymous |
| Plain explanations, simple view | yes | — | — | — |
| Built with | Rust, Preact | Python, csdr | C++, JavaScript | not public |

If you need the widest decoder choice today, OpenWebRX+ is the better choice; for many listeners on short wave, KiwiSDR or WebSDR. SDRdeck aims at a single station that records and decodes on its own and explains itself to people who are new to radio.

## Tested receivers

| Receiver | State |
|---|---|
| SDRplay RSPdx-R2 | in daily use at 2, 3 and 5 MS/s, all three antenna inputs, gain per band ([hardware](docs/hardware.md)) |
| Simulator and recorded files | used by the automated tests |
| RTL-SDR, Airspy, HackRF, LimeSDR and other SoapySDR devices | should work through SoapySDR; untested. Reports are welcome |

| Computer | State |
|---|---|
| Raspberry Pi 4, 4 GB, 64-bit Raspberry Pi OS | edge and hub together, in daily use; DAB+ and wide decoders take a noticeable share of it |
| x86-64 Linux | built and tested on GitHub; not yet run with a receiver |

## Adapt it with AI

SDRdeck is a good base to make your own. An AI coding assistant on your own computer (for example Claude Code) can read the code and change it for your station:

- *"Add a decoder for X that runs program Y on 433.92 MHz"* — decoders are TOML files ([docs/plugins.md](docs/plugins.md)).
- *"Add my antennas and gain for the 2 m band"* — that needs no code, but the assistant can explain the settings.
- *"Show the readings of my weather station from rtl_433 on its own page"*.

Point the assistant at [docs/architecture.md](docs/architecture.md) and [CONTRIBUTING.md](CONTRIBUTING.md), let it run the tests, and try the result on air. Large parts of SDRdeck itself were written this way, with an AI assistant working on the Raspberry Pi the receiver runs on.

**Please send back what works:** a new decoder, a tool, a fix or a better explanation helps everybody. Open a pull request with a line for [docs/status.md](docs/status.md) that says how you checked it. The aim is a shared base for a new, good receiver software.

## Quick start with Docker

```sh
cp .env.example .env
sed -i "s/^SDRDECK_EDGE_SECRET=.*/SDRDECK_EDGE_SECRET=$(openssl rand -hex 24)/" .env
docker compose --profile all up -d --build
docker compose --profile all logs hub | grep "setup code"
```

Open <http://127.0.0.1:8080>, enter the setup code and create your account. The default source is a simulator with a few stations, so you can look around without hardware. Set `SDRDECK_SOURCE` in `.env` to use a real receiver, for example `soapy:driver=rtlsdr`.

Without Docker, after building as described in the installation guide: `scripts/run-local.sh`.

More: [installation and separate machines](docs/install.md), [what was tested how](docs/status.md), [supported hardware](docs/hardware.md), [writing decoder plugins](docs/plugins.md), [architecture](docs/architecture.md).

## Law

Listening rules differ between countries. In many places you may receive only broadcasts, amateur radio and other transmissions meant for the public, and must not record or pass on anything else. Decoders for other services are therefore off until the administrator enables them, and their results are never shown to guests. You are responsible for how you use this software.

## Licence

[AGPL-3.0](LICENSE). Decoders are separate programs with their own licences, see [docs/third-party.md](docs/third-party.md).
