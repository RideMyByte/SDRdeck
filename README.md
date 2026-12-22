# SDRdeck

[Deutsch](README.de.md)

A web receiver for radio enthusiasts. Listen with any browser, decode digital signals automatically and see everything you receive in one log and on one map.

> **Status: early development.** Interfaces and the database may still change.

## What it does

- **Two views of the same receiver.** *Easy* asks what you want to hear and takes care of mode, channel grid and gain. *Pro* shows digits, filters, squelch, gain elements and device settings. Switch at any time.
- **Tells you why it is quiet.** Closed squelch, overload, a frequency outside the span or at its edge are explained in plain words.
- **Station names above the spectrum.** FM stations are recognised by their RDS code, and repeaters and radio beacons nearby, short wave broadcasts, bookmarks and CB, PMR and Freenet channels are labelled. A tap on a label tunes to it. The lists are stored, so this also works without internet.
- **Decoders start on their own** when one of their frequencies is inside the received span. All of them feed one log with search and export (CSV, JSON Lines) and one map.
- **Planned recordings.** Record a frequency once, daily or weekly, or every pass of a satellite. Everyone connected is told beforehand and can see what needs the receiver; afterwards the previous settings return.
- **Edge and hub can be separated.** The edge runs next to the antenna and only needs a small computer. The hub demodulates, decodes, stores and serves the web interface. Both also run on one machine.
- **Works without internet.** No external services are needed; the map falls back to built-in outlines. Satellite predictions are optional and need orbit data from time to time.
- **A public entrance if you want one.** A second address offers only the simple view, with broadcasts and amateur radio, and has no way to sign in.
- **Private by default.** Login is required, guests are optional, storage is configurable per category, and there is no telemetry.
- English and German interface, usable on phones.

Modes: AM, NFM with access tone display, WFM stereo, USB, LSB, CW. Bundled decoder definitions: FT8, FT4, WSPR, APRS, RS41 radiosondes, ADS-B, AIS, HFDL and wireless sensors (rtl_433). What has been tested how is listed in [docs/status.md](docs/status.md).

## Quick start with Docker

```sh
cp .env.example .env
sed -i "s/^SDRDECK_EDGE_SECRET=.*/SDRDECK_EDGE_SECRET=$(openssl rand -hex 24)/" .env
docker compose --profile all up -d --build
docker compose --profile all logs hub | grep "setup code"
```

Open <http://127.0.0.1:8080>, enter the setup code and create your account. The default source is a simulator with a few stations, so you can look around without hardware. Set `SDRDECK_SOURCE` in `.env` to use a real receiver, for example `soapy:driver=rtlsdr`.

Without Docker, after building as described in the installation guide: `scripts/run-local.sh`.

More: [installation and separate machines](docs/install.md), [supported hardware](docs/hardware.md), [writing decoder plugins](docs/plugins.md), [architecture](docs/architecture.md).

## Law

Listening rules differ between countries. In many places you may receive only broadcasts, amateur radio and other transmissions meant for the public, and must not record or pass on anything else. Decoders for other services are therefore off until the administrator enables them, and their results are never shown to guests. You are responsible for how you use this software.

## Licence

[AGPL-3.0](LICENSE). Decoders are separate programs with their own licences, see [docs/third-party.md](docs/third-party.md).
