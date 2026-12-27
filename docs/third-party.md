# Third-party components

Linked into the programs: see `Cargo.lock` and `web/package-lock.json` for the complete lists. Notable: SoapySDR (Boost), Opus (BSD), SQLite (public domain), RustFFT, Tokio, axum (MIT/Apache-2.0), Preact (MIT), Leaflet (BSD-2-Clause), opus-decoder (MIT), world-atlas (ISC) with Natural Earth data (public domain).

Started as separate programs, if installed: gr-satellites and GNU Radio (GPL-3.0), Dire Wolf (GPL-2.0), WSJT-X command line tools (GPL-3.0), rtl_433 (GPL-2.0), dump1090 (BSD/GPL depending on the version), dumphfdl (GPL-3.0), the radiosonde decoders of rs1729 (GPL-3.0), csdr-cwskimmer and csdr-rttyskimmer by Marat Fayzullin, SatDump (GPL-3.0), lorarx from dxlAPRS by OE5DXL (the Debian package names no licence; clarify before shipping it), dec406 by F4MLV (MIT, github.com/moricef/dec406).

Countries of call signs come from `cty.dat` by Jim Reisert AD1C, read from the Debian package `hamradio-files` or from WSJT-X if present.

Map images are loaded from OpenStreetMap (© OpenStreetMap contributors, ODbL) unless this is switched off. Their [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) applies.

Names of public MeshCore channels (`plugins/helpers/meshcore-channels.txt`) come from [meshcore-channels](https://github.com/marcelverdult/meshcore-channels) (CC0). FreeDV RADE is decoded by [rade_c](https://github.com/freedv/rade_c) (BSD-2-Clause), which contains Opus (BSD-3-Clause); it is installed separately and loaded by `plugins/helpers/rade.py`. DRM is decoded by [Dream](https://sourceforge.net/projects/drm/) (GPL-2.0), started as a separate program.

Frequencies and modulation of the small satellites in `plugins/satellites.json` were checked with the [SatNOGS DB](https://db.satnogs.org/) (CC BY-SA 4.0) and the files of gr-satellites.

FM and DAB transmitters in `plugins/helpers/transmitters.tsv` were taken from articles of the [German Wikipedia](https://de.wikipedia.org/wiki/Vorlage:Infobox_Sendeanlage) with `scripts/make-transmitters.py`. This file is under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), not under the licence of the program. The interface links to the article of each transmitter.

Amateur repeaters come from [HearHam](https://hearham.com/), if switched on.

Questions of the German amateur radio exam in `web/src/exam.json` were picked and changed to plain text with `scripts/make-exam.py` from: Prüfungsfragen zum Erwerb von Amateurfunkprüfungsbescheinigungen, Bundesnetzagentur, 4. Auflage, Dezember 2026 (<https://www.bundesnetzagentur.de/amateurfunk>), [Datenlizenz Deutschland – Namensnennung – Version 2.0](https://www.govdata.de/dl-de/by-2-0). The data was changed: a selection without pictures, formulas as text.
