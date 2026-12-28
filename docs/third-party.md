# Third-party components

Linked into the programs: see `Cargo.lock` and `web/package-lock.json` for the complete lists. Notable: SoapySDR (Boost), Opus (BSD), SQLite (public domain), RustFFT, Tokio, axum (MIT/Apache-2.0), Preact (MIT), Leaflet (BSD-2-Clause), opus-decoder (MIT), world-atlas (ISC) with Natural Earth data (public domain).

Started as separate programs, if installed: gr-satellites and GNU Radio (GPL-3.0), Dire Wolf (GPL-2.0), WSJT-X command line tools (GPL-3.0), rtl_433 (GPL-2.0), dump1090 (BSD/GPL depending on the version), dumphfdl (GPL-3.0), the radiosonde decoders of rs1729 (GPL-3.0), csdr-cwskimmer and csdr-rttyskimmer by Marat Fayzullin, SatDump (GPL-3.0), lorarx from dxlAPRS by OE5DXL (the Debian package names no licence; clarify before shipping it), dec406 by F4MLV (MIT, github.com/moricef/dec406).

Countries of call signs come from `cty.dat` by Jim Reisert AD1C, read from the Debian package `hamradio-files` or from WSJT-X if present.

Map images are loaded from OpenStreetMap (© OpenStreetMap contributors, ODbL) unless this is switched off. Their [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) applies.

The rain radar on the map is off until somebody switches it on. The browser then loads it from the German weather service (Deutscher Wetterdienst, [CC BY 4.0](https://www.dwd.de/copyright)), which sees the address of that browser.

Names of public MeshCore channels (`plugins/helpers/meshcore-channels.txt`) come from [meshcore-channels](https://github.com/marcelverdult/meshcore-channels) (CC0). `plugins/helpers/mesh_share.py` speaks the format of [meshcoretomqtt](https://github.com/Cisien/meshcoretomqtt) and sends with [Eclipse Paho](https://github.com/eclipse-paho/paho.mqtt.python) (EPL-2.0 or EDL-1.0), which is installed separately. FreeDV RADE is decoded by [rade_c](https://github.com/freedv/rade_c) (BSD-2-Clause), which contains Opus (BSD-3-Clause); it is installed separately and loaded by `plugins/helpers/rade.py`. DRM is decoded by [Dream](https://sourceforge.net/projects/drm/) (GPL-2.0), started as a separate program.

Frequencies and modulation of the small satellites in `plugins/satellites.json` were checked with the [SatNOGS DB](https://db.satnogs.org/) (CC BY-SA 4.0) and the files of gr-satellites.

FM and DAB transmitters in `plugins/helpers/transmitters.tsv` were taken from articles of the [German Wikipedia](https://de.wikipedia.org/wiki/Vorlage:Infobox_Sendeanlage) with `scripts/make-transmitters.py`. This file is under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), not under the licence of the program. The interface links to the article of each transmitter.

Local clubs on the map come from `clubs.tsv` in the data directory of the hub. `scripts/make-clubs.py` makes it from pages of the [DARC](https://www.darc.de/) and place names of [GeoNames](https://www.geonames.org/) (CC BY 4.0). The list itself is not part of this repository.

Amateur repeaters come from [HearHam](https://hearham.com/), if switched on.

The learning area is made with `scripts/make-course.mjs` from these sources (`web/src/course/q-*.json`, `web/public/exam`, `web/public/aids`):

- Questions, answers and drawings: Prüfungsfragen zum Erwerb von Amateurfunkprüfungsbescheinigungen, Bundesnetzagentur, 4. Auflage, Dezember 2026, (<https://www.bundesnetzagentur.de/amateurfunk>), [Datenlizenz Deutschland – Namensnennung – Version 2.0](https://www.govdata.de/dl-de/by-2-0). The data was changed: converted to HTML and MathML, drawings made smaller, sorted by topic.
- Exam aids: pages of the annex of the same catalogue (formulas, tables, band plans), Annex 1 of the AFuV from the folder of aids of the Bundesnetzagentur, June 2024, and the call sign plan valid from April 2025 (order 15/2025). Cut out and converted to WebP.
- Worked solutions and the order of the questions: 50ohm.de–Autorenteam, koordiniert durch das AJW-Referat des DARC e. V. ([50ohm.de](https://50ohm.de/), [source](https://github.com/DARC-e-V/50ohm-contents-dl)), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changed: converted to HTML, some left out. This content is under CC BY 4.0, not under the licence of the program.

The spoken call `web/public/sound/cq.wav` was made with [Piper](https://github.com/OHF-Voice/piper1-gpl) and the German voice [Thorsten](https://github.com/thorstenMueller/Thorsten-Voice) (CC0).

The lessons (`web/src/course/lessons*.tsx`) were written for this program. [Temml](https://temml.org/) (MIT) converts the formulas when the data is made; it is not part of the program.
