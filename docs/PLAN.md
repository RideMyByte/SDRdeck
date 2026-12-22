# Project plan (working title: SDRdeck)

Status: 2026-12-16. Milestones M0 to M2 and the planner of M3 are implemented; see [status.md](status.md) for what was tested.

## 1. Goal

A modern, self-hosted web receiver for radio enthusiasts. Amateur radio first; broadcast, CB, PMR,
satellites, aviation, marine and sensors are optional modules. Everything received flows into one
timeline, one map and one search. Beginners get a result in minutes; experts keep full control.

Non-goals for v1: transmitting, decrypting anything, trunked public-safety voice, direction finding.

## 2. What already exists (GitHub data read 2026-12-16)

| Project | Licence | Strong at | Gap relative to our goal |
|---|---|---|---|
| OpenWebRX+ (670 stars) | AGPL-3.0 | Mode coverage, multi-user | Organic growth, little history, fixed background frequencies, config needs restarts in places |
| no-sdr (84) | GPL-3.0 | Rust, 31 native decoders, map, SQLite, ARM64, Docker | README states only RTL-SDR is validated on real hardware |
| SDRmm (411) | AGPL-3.0 + CLA | Patch/rack UI, signal ID, pre-roll, phones, MQTT | Node-patching model is expert-oriented |
| UberSDR (40) | GPL-3.0 | Multi-user HF, noise/band statistics | Targets RX888 MkII; README says not for Raspberry Pi |
| ka9q-radio (366) | GPL-3.0 | Very efficient multichannel reception | Deliberately not a beginner UI |
| Intercept (2518) | Apache-2.0 | Many decoders behind one dashboard, offline mode | Dashboard per tool rather than one receiver |
| GopherTrunk (186) | Apache-2.0 | Digital voice and trunking | Not a general receiver |
| SDR++ (6727), SDRangel (4229) | GPL-3.0 | Desktop receivers | Desktop first |
| KiwiSDR (101) | - | HF network | Own hardware |

**Assessment.** no-sdr and SDRmm already cover a large part of the feature list. "Another web SDR with
many decoders" is not a reason to start over. The reason is the combination in section 3.

## 3. What makes this one different

1. **Mission planner.** One tuner cannot hear everything. Users state goals ("weather satellites, sondes,
   40 m at night"); the planner builds the schedule, shows conflicts and explains every skipped task.
2. **"Why do I hear nothing?"** Live explanation: no carrier / carrier but no voice / overload /
   outside filter / satellite below horizon / decoder missing.
3. **Detect, then decode.** Decoders start on signals actually present, not on a fixed frequency list.
4. **One event model** for all decoders: timeline, map, search, export, with history on page load.
5. **Easy and Pro** as two views of the same state.
6. **Emergency mode** that works with no internet.
7. **Edge/hub split** that still runs standalone when the link fails.

## 4. Evidence for community wishes

Issue trackers, by reactions (sample, not a survey; no representative forum data was found):
- SDR++: CTCSS/DCS (14), retroactive recording (11), notch filter (9), sticky VFOs (7), scanner,
  memory-bank scan, rigctl client (5 each), scanner lockouts (4).
- OpenWebRX: log of talkgroup/radio IDs (4), CTCSS/DCS (3), RDS, ADS-B, band names, easier centre
  frequency change (2 each), Opus audio, keyboard control (1 each).
- Intercept: AIS (8, done), offline capability (7, done), Docker (6, done), Meshtastic/MeshCore stored messages.
- OpenWebRX mailing list: sharing one tuner between users is a recurring topic.

## 5. Lessons from running a station -> requirements

| Experience | Requirement |
|---|---|
| 4 MS/s silently used a 1.536 MHz analog filter | Driver layer reports usable bandwidth; UI marks the rest |
| Sondes on 402.x missed: fixed dial list | Detection-driven decoder start |
| Meteor passes skipped because of a listener | Explicit priority and preemption policy with warning |
| DMR repeater keyed up but carried no voice | Show "data/idle, no voice" state |
| LNA 0 worse than LNA 2 | Guided gain/antenna test that scores SNR, not level |
| Signal centred on DC | Planner keeps channels off the centre |
| Log empty on page load, no export | Persistent events; CSV/JSONL export |
| Sonde rows twice, every second | Dedupe and per-type rate limits |
| LoRa noise shown as packets | Every event carries validity: verified / unchecked |
| UTC schedule mistaken for local time | Store UTC, display local, always label |
| Old JS cached on tablet | Hashed asset names |
| Patches lost on update | Stable plugin interface |
| Restart per setting; stop took over a minute | Live reconfiguration; bounded shutdown |

## 6. Architecture

```
 antenna - SDR - [edge container] ==== versioned protocol ==== [hub container] - browser / PWA
                  device control         control + FFT            demod, decoders
                  FFT, channeliser       + narrow IQ channels    detection, planner
                  short IQ ring buffer                           events DB, API, web UI
```

**Edge** (next to the antenna): SoapySDR devices, FFT, digital down-conversion, short ring buffer,
optional local store. **Hub**: everything else. Same host: run both with one compose file.

Why not send raw IQ: 5 MS/s needs about 320 Mbit/s as CF32, 160 as CS16, 80 as CS8. A 48 kHz channel as
CS16 needs about 1.5 Mbit/s, so narrow channels work over ordinary links. Raw IQ stays a LAN option.
Wide decoders (ADS-B, DAB, LRPT) may run on the edge when the link is too slow.

**If the link fails** the edge keeps its current plan, buffers narrow recordings and serves a minimal page.

### Stack
- Edge and hub: Rust. One language, SIMD-capable DSP on ARM, small images. Cost: slow builds on a Pi 4.
- Web: TypeScript, Vite, small component framework, WebGL waterfall, AudioWorklet, installable PWA.
- Storage: SQLite with retention per category; files for audio, IQ (SigMF) and images. Saving is opt-in.
- Interfaces: REST, WebSocket, MQTT. rigctl and others later.

### Decoder plugins
A manifest declares input (IQ or audio, rate, format), command, output parser, legal class and CPU cost.
Decoders run as separate processes, so a crash cannot stop the receiver. First candidates, already
installed here: rtl_433, dump1090, direwolf, multimon-ng, jt9/wsprd, rs41mod, dumpvdl2, dumphfdl,
acarsdec, lorarx, satdump, dablin. Our own EFR, Orbcomm and MeshCore decoders move over.

### Automatic recognition
1. Occupancy detection against a tracked noise floor.
2. Features: bandwidth, burst timing, symbol rate, FSK levels, carrier.
3. Priors: band plan, bookmarks, broadcast schedule, satellite passes.
4. Trial decode; a valid checksum is the only state shown as "identified". Others show ranked guesses.
Machine learning can come later behind the same interface.

## 7. User interface (EN/DE, mobile first)

- **Easy**: "What do you want to hear?" cards (world radio, ham, CB/PMR, aircraft, satellites, weather,
  sensors), "active right now", one big play button, plain-language explanations.
- **Pro**: waterfall with zoom and rewind, several receivers, filters, notch, CTCSS/DCS, scanner with
  lockouts, gain, planner, decoder health, raw data.
- Shared: timeline, map, station/aircraft/sonde detail pages, recordings, schedule, band conditions.
- First start: find SDR, set location, antenna description, automatic gain test, done.

## 8. Emergency mode

Bundled assets, offline map region, cached orbital data (age shown), stored schedules and frequency
lists, local Wi-Fi access point guide, low-power profile, UPS status, priority watch rotation
(broadcast, weather, mesh, APRS, emergency ham frequencies), large-type summary page.
It is an information aid, not a certified warning system.

## 9. Security, privacy, law

- Private by default; admin password set at first start; roles admin / listener / guest; container runs
  with only the USB access it needs; no telemetry.
- Section 5 TDDDG (Germany) permits listening to transmissions meant for the operator, radio amateurs, the general
  public or an indeterminate group. Each mode gets a class; "other" is off by default, with no storage
  and no sharing. Rules differ by country. This is not legal advice.

## 10. Milestones

- **M0 Foundation**: repository, CI, containers, simulator and IQ-file source, protocol v1.
- **M1 Receive**: RSPdx-R2 and RTL-SDR via SoapySDR, waterfall, AM/NFM/WFM/SSB/CW, audio, mobile UI, EN/DE.
- **M2 Inform**: plugin runner, first decoders, events, timeline, map, export.
- **M3 Plan**: planner, passes, schedules, band conditions, Easy mode cards.
- **M4 Recognise**: detection, features, trial decode, "why do I hear nothing?".
- **M5 Emergency and split**: offline mode, remote edge, store and forward.
- **M6 Release**: docs, security review, multi-arch images, public repository.

First overnight run: M0 and M1, then as much of M2 as passes its tests. Not the whole plan.
Definition of done per milestone: automated tests pass, checked in a mobile and a desktop viewport, and
(M1 on) checked against the real RSPdx-R2 with known signals.

## 11. Constraints and open points

- Development host is the station's Pi 4 (3.7 GB RAM, 74.5 C under load, soft temperature limit has been hit before).
- Only one program can use the SDR. Development uses the simulator; hardware tests run in windows outside
  Meteor passes, with OpenWebRX+ restored afterwards.
- To verify: current SDRplay API licence (plan: user supplies it or accepts it at build, never in a public
  image); EiBi terms for bundling; AMBE+2 patent status (plan: optional external plugin only);
  licences of every bundled decoder; map tile terms.
- Only the RSPdx-R2 is available for testing. Other SDRs are "untested" until someone confirms them.

## Sources

- https://github.com/luarvique/openwebrx , https://github.com/jketterl/openwebrx/issues
- https://github.com/gbozo/no-sdr , https://github.com/Newspicel/sdrmm
- https://github.com/madpsy/ka9q_ubersdr , https://github.com/ka9q/ka9q-radio
- https://github.com/smittix/intercept , https://github.com/MattCheramie/GopherTrunk
- https://github.com/AlexandreRouma/SDRPlusPlus/issues , https://github.com/f4exb/sdrangel
- https://groups.io/g/openwebrx/topic/openwebrx_independent_clients/85896698
- https://dejure.org/gesetze/TDDDG/5.html
- https://forums.radioreference.com/threads/mbelib-imbe-ambe-patent-questions.437024/
