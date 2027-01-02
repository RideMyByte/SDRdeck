# SDRdeck

[Deutsch](README.de.md)

**Your own radio station in the browser.** Connect a software defined radio to a small computer, and listen, decode, record and explore from any phone, tablet or PC. SDRdeck runs on a Raspberry Pi, needs no cloud and explains itself to people who are new to radio.

![Waterfall of the 20 m amateur band with Morse, FT8 and voice, and the list of signals](docs/images/listen.webp)

[**Try it in Docker, without a receiver**](#try-it) · [Install it on a Raspberry Pi](#install-it-on-a-raspberry-pi) · [A look around](docs/tour.md) · [What works, and how it was checked](docs/status.md)

> **Status: early development.** It runs every day at one station (Raspberry Pi 4 with an SDRplay RSPdx-R2). Interfaces and the database may still change.

## Three views for three kinds of days

| **Just listen** | **Explore** | **Operate** |
|---|---|---|
| Choose *FM radio*, *Amateur radio* or *Who is on the air?* and press play. Mode, channel grid and gain are set for you. | Waterfall, stations, map and everything that was received. | Plans, antennas, gain, decoders and accounts. Only for the administrator. |

![The simple view: large buttons for radio, digital radio and people talking](docs/images/easy.webp)

## Know what you are looking at

The band view shows who uses the spectrum from long wave to terahertz: broadcast, amateur radio, mobile networks, air and sea, satellites. It also shows where your receivers and antennas are. The entries follow the rules in Germany.

![Band view: all radio services on one scale](docs/images/bands.webp)

## Everything on one map

Aircraft, ships, weather balloons, APRS and mesh nodes, with a timeline to go back, and on top of them the clouds from the satellite pictures you received yourself. Opacity and layers are adjustable, and the map can be stored for use without internet.

![Map with aircraft, ships, a weather balloon, mesh nodes and clouds from a weather satellite](docs/images/map.webp)

## It collects while you do something else

Decoders start by themselves as soon as their frequency is in range. What they find is sorted into messages, pictures, weather, chat and call signs.

<table><tr>
<td width="50%" valign="top"><img src="docs/images/overview.webp" alt="The day at a glance"><br><b>The day at a glance</b><br>What came in, new call signs, latest messages and pictures.</td>
<td width="50%" valign="top"><img src="docs/images/pictures.webp" alt="Pictures and recordings"><br><b>Pictures and recordings</b><br>Weather satellites, SSTV, weather charts and sound.</td>
</tr></table>

<table><tr>
<td width="50%" valign="top"><img src="docs/images/chat.webp" alt="Mesh networks"><br><b>Mesh networks</b><br>Read along in public MeshCore, Meshtastic and MeshCom channels and in APRS messages. Statistics show how busy the networks are, how far they reach and which ways the packets take. SDRdeck never transmits.</td>
<td width="50%" valign="top"><img src="docs/images/balloon.webp" alt="Weather balloons"><br><b>Weather balloons</b><br>Found by themselves, with height, course and temperature.</td>
</tr></table>

<table><tr>
<td width="50%" valign="top"><img src="docs/images/weather.webp" alt="Weather by radio"><br><b>Weather by radio</b><br>Reports sent on long and short wave become warnings, forecasts and wind on the map. Only for the administrator. The picture shows example values.</td>
<td width="50%" valign="top"><img src="docs/images/stations.webp" alt="Find stations"><br><b>Find stations</b><br>FM, DAB+, short wave schedule, repeaters, data services, beacons and your bookmarks.</td>
</tr></table>

## Learn along the way

What is FT8? Press the small *i* beside a service: one plain sentence for beginners, then how to recognise it, how it works and the technical data. The *Learn* page adds the basics, from wavelength to propagation.

**Preparing for the German amateur radio exam?** The *Learn* page has a whole course for the classes N, E and A (in German, valid for exams from April 2027): 131 short lessons with models to play with, exercises at your own receiver that SDRdeck checks by itself, and all 1744 official questions, each beside its explanation. A map shows what you know, what is shaky and what is due again. The permitted aids and a calculator slide in beside any question.

<table><tr>
<td width="50%" valign="top"><img src="docs/images/course.webp" alt="The course with its map of topics and the progress"><br><b>A way through the topics</b><br>What you know, what is shaky, what comes next. The progress belongs to your account.</td>
<td width="50%" valign="top"><img src="docs/images/lesson.webp" alt="A lesson about the dipole with the formulas of the exam beside it"><br><b>Try it, then answer</b><br>Cut a dipole to length, with the permitted formulas at hand.</td>
</tr><tr>
<td width="50%" valign="top"><img src="docs/images/explain.webp" alt="Explanation of FT8 with technical data"><br><b>Every service explained</b><br>In plain words first, in detail below.</td>
</tr></table>

## Never miss a satellite again

SDRdeck predicts passes, records them with Doppler correction and shows how strong the signal was, so that you can compare antennas. You decide what goes first when two things want the receiver.

<table><tr>
<td width="50%" valign="top"><img src="docs/images/passes.webp" alt="Passes with signal curve"><br><b>Passes with signal curve</b><br>See which antenna and which height bring a picture.</td>
<td width="50%" valign="top"><img src="docs/images/plans.webp" alt="Plans and priorities"><br><b>Plans and priorities</b><br>Once, daily, weekly or every hour; listeners are told beforehand.</td>
</tr></table>

## Set up in the browser, not in files

<table><tr>
<td width="50%" valign="top"><img src="docs/images/receiver.webp" alt="Receiver and antennas"><br><b>Receiver and antennas</b><br>Say once which antenna is for which range; the right one is chosen when you tune.</td>
<td width="50%" valign="top"><img src="docs/images/decoders.webp" alt="Decoders"><br><b>Decoders</b><br>Switch on what you want to receive. Decoders for restricted services are off at first.</td>
</tr></table>

## On the phone too

<table><tr>
<td width="25%" valign="top"><img src="docs/images/phone-easy.webp" alt="Just listen"><br><sub>Just listen</sub></td>
<td width="25%" valign="top"><img src="docs/images/phone-listen.webp" alt="Waterfall"><br><sub>Waterfall</sub></td>
<td width="25%" valign="top"><img src="docs/images/phone-map.webp" alt="Map"><br><sub>Map</sub></td>
<td width="25%" valign="top"><img src="docs/images/phone-overview.webp" alt="Results"><br><sub>Results</sub></td>
</tr></table>

<sub>Pictures from December 2026. The interface is real, the content is made for the pictures: station, call signs, messages, weather reports, positions, signal curves, times and the band recording are examples. Only the satellite pictures themselves are real, received with an SDRplay RSPdx-R2. Screenshots with real reception are in the [tour](docs/tour.md).</sub>

## Try it

You need Docker, but no receiver: a simulator plays a few stations.

```sh
git clone https://github.com/RideMyByte/SDRdeck.git
cd SDRdeck
cp .env.example .env
sed -i "s/^SDRDECK_EDGE_SECRET=.*/SDRDECK_EDGE_SECRET=$(openssl rand -hex 24)/" .env
docker compose --profile all up -d --build
docker compose --profile all logs hub | grep "setup code"
```

Open <http://127.0.0.1:8080>, enter the setup code and create your account. The first build takes a while on a small computer.

**With a real receiver:** set `SDRDECK_SOURCE` in `.env`, for example `soapy:driver=rtlsdr`, and start again. Set `SDRDECK_HTTP=0.0.0.0:8080` to reach it from your phone. RTL-SDR, Airspy, HackRF and LimeSDR should work through SoapySDR, but only the SDRplay RSPdx-R2 is tested so far, and it is not part of the Docker image; reports are welcome.

Docker includes FT8 and its relatives, APRS, ships, wireless sensors, weather fax and DCF77. Weather satellites, balloons, mesh networks, aircraft and DAB+ need the installation below.

## Install it on a Raspberry Pi

For daily use, without Docker. The ready-made programs need a 64-bit Raspberry Pi OS based on Debian 13 “trixie” or newer (on a PC: Debian 13, Ubuntu 24.04 or newer); on older systems build from source.

1. `sudo apt install libsoapysdr0.8 libopus0 soapysdr0.8-module-rtlsdr` (the last one for RTL-SDR; other receivers have their own module)
2. Download `sdrdeck-arm64.tar.gz` from the [releases](https://github.com/RideMyByte/SDRdeck/releases) and unpack it (`sdrdeck-amd64.tar.gz` for a PC).
3. Run `sudo sh packaging/install.sh` in its folder.
4. Enter your receiver in `/etc/sdrdeck/edge.env`, and in `/etc/sdrdeck/hub.env` the address `SDRDECK_LISTEN=0.0.0.0:8080` if other devices should reach it.
5. `sudo systemctl enable --now sdrdeck-edge sdrdeck-hub`
6. `sudo journalctl -u sdrdeck-hub | grep "setup code"`, then open port 8080 of the Pi in the browser.

Many decoders are programs of their own (for example `wsjtx`, `direwolf`, `rtl-433`). Whatever is missing is shown as "not installed", and the rest works without it. The [installation guide](docs/install.md) lists what each function needs, and covers HTTPS, a public entrance, backups and a receiver on another machine.

## What it can do

| | |
|---|---|
| **Listen** | AM, NFM with access tone display, WFM stereo, USB, LSB, CW; noise reduction; automatic squelch; DAB+ with song texts; several listeners at once, each on their own frequency inside the received span |
| **Find** | One search for everything (magnifier or Ctrl+K): “JS8C” shows JS8Call with its frequencies and the way to what was received; station names above the spectrum; stations by service; band view; signal list; scanner over several ranges |
| **Decode** | About 60 bundled decoder definitions: FT8/FT4/WSPR and the other WSJT modes, JS8, APRS and LoRa APRS, ADS-B, AIS, ACARS/VDL2/HFDL, NAVTEX, SITOR-B, RTTY, PSK31, CW, SSTV, weather fax, DRM, DCF77, radiosondes, Meshtastic/MeshCore/MeshCom, DMR and D-Star with voice, rtl_433 sensors and more. [Which were confirmed on air](docs/status.md) |
| **Plan** | Recordings and satellite passes with Doppler correction, in the order of importance you set; settings return afterwards |
| **Keep** | Search and export as CSV/JSON Lines, pictures, call sign book, backups, and a shelf for manuals and saved web pages that is there without internet |
| **Share** | Accounts for listeners; a separate public entrance with the simple view and allowed frequencies only |
| **Extend** | Antennas by range, gain per band and channel; additional receivers that only decode (not tried yet with a second real device); decoders are plain TOML files that start any program ([docs/plugins.md](docs/plugins.md)) |

## What matters here

- **Honest about what works.** [docs/status.md](docs/status.md) lists every part and how it was checked. Untested decoders are called untested.
- **Explains instead of staying silent.** Closed squelch, overload, a frequency near the edge, a transmitter on the ground in a satellite pass: the interface says so in plain words.
- **Private by default.** No cloud, no telemetry. Login is required, guests are optional, and decoders for services that are not meant for everybody stay off until the administrator enables them.
- **Your station lives in the settings, not in the code.**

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

More: [installation](docs/install.md), [what was tested and how](docs/status.md), [supported hardware](docs/hardware.md), [writing decoder plugins](docs/plugins.md), [architecture](docs/architecture.md), [roadmap](docs/roadmap.md).

## Law

Listening rules differ between countries. In many places you may receive only broadcasts, amateur radio and other transmissions meant for the public, and must not record or pass on anything else. Decoders for other services are therefore off until the administrator enables them, and their results are never shown to guests. You are responsible for how you use this software.

## Licence

[AGPL-3.0](LICENSE). Decoders are separate programs with their own licences, see [docs/third-party.md](docs/third-party.md).
