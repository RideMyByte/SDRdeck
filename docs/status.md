# Status

What exists and how it was checked. Please keep this honest: "works" means it was tried.

| Part | State | Checked with |
|---|---|---|
| Edge: SoapySDR | works | SDRplay RSPdx-R2 at 2, 3 and 5 MS/s. Other devices are untested. |
| Edge: file and simulator sources | works | automated tests, generated recordings |
| AM, USB, LSB, CW, NFM, access tones, WFM stereo | works | automated tests with generated signals; WFM stereo also on air |
| Sound in the browser, Opus and PCM | works | tones measured at the output of Chromium, Firefox and WebKit (the engine of Safari) |
| Waterfall, tuning, zoom, English/German | works | Chromium, Firefox and WebKit in phone, tablet and desktop size; real phones and Apple devices are untested |
| Signal detection | works, young | automated tests and on air; may list interference as signals |
| Accounts, guests, settings, event log, export | works | automated tests |
| Messages that are not stored | work | kept in memory until the hub restarts, up to 2,000 of each category, so that aircraft do not push out rarer ones; automated tests |
| Public entrance: simple view only, allowed frequencies, sharing of the receiver | works | automated tests; two visitors in a real browser with a real receiver, FM and digital radio |
| Map, built-in outlines without internet | works | browser test; a locator is drawn as an area, not as a point |
| FT8, FT4, WSPR | work | on air, 40 m and 80 m |
| ADS-B, AIS | works | on air and with published examples |
| APRS | works | on air, 144.8 MHz |
| CW (several at once) | works | generated signals; call signs were stored on air, but nobody has checked yet that they were right |
| Scanner: several ranges, skipping, locked channels, own ranges | works | automated tests, Chromium, and on air on 2 m and 70 cm; leaves channels without speech after about 6 to 16 seconds |
| Interference display (uneven noise floor) | works, young | automated tests; the method was checked with spectra recorded on air, the display itself has not yet been seen during real interference |
| Meshtastic, MeshCore, MeshCom: chat, members, map | works | on air: in 6 minutes on 869.5 MHz 12 packets of Meshtastic and 6 of MeshCore, in 6 minutes on 433 MHz 25 of MeshCom; generated radio signals for messages, own channels and measured values (`tests/test_mesh.py` checks the formats). Messages of people were so far only read from generated signals. Presets read: LongFast and, so far with generated signals only, MediumFast and ShortSlow (Meshtastic), 62.5 kHz SF8 (MeshCore), SF11 (MeshCom) |
| Networks: channel use, reach, hops, paths and reliability of the LoRa networks, paths on the map | works, young | `tests/test_mesh.py` and tests in `meshlog.rs` with made-up packets, Chromium; see [networks.md](networks.md) for what the numbers mean |
| Sharing MeshCore packets with an analyzer (off by default) | works with a broker of our own | packets and signed login checked against a local broker and with `cryptography`; the public server of Let's Mesh accepted the login (nothing was sent), the server of Mesh Rheinland refused a signed login by an unknown station, so ask its operators |
| LoRa APRS | works | on air, 433.775 MHz |
| FANET | works with generated signals | nothing certain on air: four packets in one night at -13 dB without a position, each from another device, are probably noise that passed the checksum |
| RTTY of amateurs | works with generated signals | generated signals; nothing decoded on air yet |
| Weather page: warnings, outlook by day, wind map, situation, coast, measurements | works, young | automated tests; real reports of one night (45 pieces from 147.3 kHz and NAVTEX), compared with their text; browser test on a desktop and a telephone size. It only knows what was received while the receiver was on these frequencies |
| Weather service RTTY, long wave | works | on air, 147.3 kHz: a whole sea forecast without a wrong letter; one filter per tone since 2026-12-27, before that numbers were often wrong; both polarities are tried |
| Weather service RTTY, short wave | works, young | the text filter against noise was too strict: tables with much west wind and the loop between the reports were thrown away. With the corrected filter a recording made on air on 4583 kHz on 2026-12-20 gives the loop with the call signs DDK2, DDH7 and DDK9; a whole report on short wave has not been seen yet |
| NAVTEX | works | on air, 518 kHz; generated signals |
| SITOR-B, PSK31 | works with generated signals | generated signals |
| DCF77 time | works | on air, three minutes in a row; 245 minutes later compared with internet time: 0.1 s late, spread 0.03 s |
| Setting the clock by DCF77 or GPS (chrony) | works, young | generated DCF77 signal (`tests/test_dcf77.py`); chrony takes samples from the decoder; a whole day without internet has not been tried yet, nor a GPS receiver |
| EFR (ripple control, off by default) | works | on air, 139 kHz |
| SSTV | works with generated signals | a generated picture (Martin 1) came back complete; nothing received on air yet, in 150 minutes on short wave. Noise was stored as a picture twice on 2026-12-21; both, and an older one, are rejected since then, while the weak real picture from UmKA-1 passes the same check |
| Weather fax | works, young | own decoder for weak signals, which needs neither the start tone nor the beginning. First chart from the air 2026-12-21 10:45 to 11:05 on 3855 kHz: sea surface temperatures of the North Sea, date and coast lines readable, small print partly. It was decoded from a recording; 14 minutes of steady tone between charts gave no false chart. While it arrives it builds up in a small window on the waterfall, from about 40 s after its beginning (SSTV likewise, tested with a generated picture). The finished chart appears about two minutes after its end, so a planned recording should run a few minutes longer |
| ACARS, VDL2 (off by default) | work | on air |
| JS8 | works | on air on 7.078 MHz. Until 2026-12-27 contacts and free text were marked unverified and stayed hidden; now the pieces of a message are put together and shown. Joining is covered by automated tests |
| JT9, JT65, FST4, Q65, PSK63, DSC, pagers, DAPNET, tones, DFM, M10, M20 | untested | the programs start or are installed separately; no decode seen yet |
| DMR while listening, with voice | works | on air and with a recording; voice needs a separately installed codec server |
| D-Star | works | on air, 145.5875 MHz: three calls with call sign and text, 2026-12-16 and 2026-12-19 |
| YSF, NXDN | untested | needs signals |
| Digital voice found by itself | works, young | automated tests of the choice; on 2 m and 70 cm active channels of the width of digital voice get a decoder for three minutes, also without listeners; not yet seen on air |
| RDS station names and radio text | works | on air, names for 18 of 22 FM frequencies that sent a station code |
| Naming FM stations in range without tuning to them; search over the whole FM band | works | on air; the search took 281 s and up to 72 % of a Raspberry Pi 4. Weak stations stay without a name |
| Labels for repeaters, beacons, bookmarks, short wave stations and licence-free channels | works | repeater data from HearHam: mostly DMR in Germany, few analogue repeaters |
| DAB+ | works | on air: 11 blocks with 7 to 16 stations each, station change in 1 to 3 s, song texts, two listeners on one block (each runs a decoder of its own, about 40 % of a Raspberry Pi 4 core); needs dablin and csdr-eti and a receiver with more than 2.048 MS/s. Old DAB (MP2) plays without texts and is untested |
| Names and places for call signs, broadcast schedule, propagation | works | real downloads: 320,000 operators, 8,900 broadcasts; all three are off by default |
| Radio beacons (NDB) with name and position | works | generated signals, and one beacon from a recording made on air; list of beacons from OurAirports (public domain) |
| Morse on the frequency being heard (CW mode) | works with generated signals | 12 to 18 words per minute at 12 to 20 dB; nothing decoded on air yet |
| Load of both machines (processor, memory, temperature) | works | Raspberry Pi with both services; two separate machines only imitated in the browser |
| Automatic squelch | works, young | automated tests, and on air on nine mostly empty channels from 80 m to 70 cm: closed on eight, two short openings on the ninth; about 2 seconds of noise after a band change |
| Noise reduction | works | 22 s of real speech with added steady noise: "light" (Wiener filter) gains 5.6 dB at 0 dB, 4.7 dB at 5 dB and 3.1 dB at 10 dB for 0.2 % of a core; "strong" (RNNoise) gains 6.2, 4.6 and 2.2 dB for 56 % of a core. Both make speech that is already clean (20 dB) slightly worse. Not judged by ear yet |
| Starting, pausing and adding decoders by hand | works | browser test |
| Permanent call sign book with notes, search and CSV | works | automated tests, browser test, on air |
| rtl_433 | works | generated signals through the whole chain; weather sensors on 433.92 MHz decoded on air (Dec 2026) |
| HFDL | starts | one message counted on air, its content was not checked |
| RS41 | starts, no decode seen yet | needs signals |
| RTTY of radio amateurs, found by itself | works with generated signals | `teletype.py` looks for two tones and tries 45, 50 and 75 Bd in both directions; the share of right stop bits decides, so that noise and other modes stay silent |
| Weather balloons of all types, found by themselves | works with generated signals | the band 400 to 406 MHz is searched for signals, `dft_detect` names the type (an artificial RS41 signal at 12 dB was recognised, noise was not) and the matching decoder is started; list with height, climb and course. Received on air since the night of 2026-12-20. Which antenna hears them changes, so a visit (and a button under Results) tries every suitable one and stays with the one on which most balloons can be read |
| Wireless meters (Wireless M-Bus, C and T) | untested | off by default (`class = other`); needs 1.2 MS/s |
| Planned audio recordings | works | automated tests, browser test, and on air (FM, 49 m, an ISS pass) with antenna and gain per band |
| Satellite passes | works | times agree with Skyfield within 3 seconds |
| Planner of events, stations in groups, gallery of received media | works | browser test on a desktop and a telephone size; gallery only with prepared pictures and one real NAVTEX report. The timetables of the German weather service (charts: edition 09/2023) and NAVTEX are in `web/src/services.ts` and have to be checked when the services change them |
| Map symbols by kind, pop-ups that stay open; side column in tabs | works | browser test with 150 imitated aircraft: one pop-up stayed open through 1,300 updates |
| Notch filters of the receiver per band, shown below the waterfall | works | RSPdx-R2 on air: the FM notch lowers an FM station by 37 dB, the DAB notch a DAB block by 34 dB |
| Strength of every satellite pass, stored signal, decoding again | works | on air: one whole pass of Meteor-M2 (too weak for a picture); on a generated signal the strength agrees with SatDump; stored signals decoded again in a browser test |
| Reception check: a state for every decoder, warnings of the receiver driver | works | automated tests, browser test |
| Comparing antennas | works | simulator with two antennas; on air an FM station was 21 dB apart between the best and the worst antenna. Names no winner when the frequency is empty, because interference looks like good reception |
| Small satellites (gr-satellites), Doppler correction | works, young | a stored pass of UmKA-1 on 2026-12-20 gave one packet with the call sign RS40S, error correction passed; live none so far; with generated signals 9 of 9 packets at 8 dB; the correction agrees with the geometry of an orbit. CubeBug-2 at 69° on 2026-12-20 was not heard at all. On air, 2026-12-19: TEVEL2-1 at 83° heard, 13 short bursts every 11 s at the right Doppler shift; its call sign TLV2-1 was read by hand from the stored signal, gr-satellites found no packet: even the best ones had 1 to 3 wrong places per 1500 bits, and one is enough to break the checksum. By hand, two packets were completed by turning over two uncertain bits each; their checksums are valid and their fixed fields agree. The strength curve now looks for such short packets |
| FST4W | works with generated signals | decoded down to -30 dB; nothing on air yet |
| Pictures that only show noise are recognised and folded away | works | on four recordings of this station: one with clouds, one with strips of a picture and two with nothing but noise were told apart; automated tests |
| Rounds at night for decoders without reception | works, young | first real night 2026-12-19: 19 stops from 23:00 to 06:00 around three satellite recordings and two restarts, afterwards the receiver was back on its frequency and antenna. 13 of the stops brought something certain. Radiosondes were only looked for at 23:40 (one minute), 02:16 and 03:36; since then the rounds visit radiosondes and fax at their times (automated tests) |
| Overview of sea weather forecasts: table by area and time, damaged values left out | works | nine pieces of real reports from long wave, automated tests |
| Keeping recordings for good; recordings without a result go after 7 days | works | automated tests, browser test |
| Pictures from satellites (SSTV over FM with Doppler correction), and a version with less noise | works | generated Robot 36 pictures came back at 25 and at 12 dB, noise gave none. On air, 2026-12-20: UmKA-1 at 83°, a readable picture with the name of the satellite and its call sign; of a second, weaker one only outlines |
| Runs left out of the planner stay left out after a restart | works | automated tests |
| Daily and weekly plans go before satellite passes that overlap them; the planner names the plan | works, young | automated tests; recordings planned once still run in the order of their start |
| MSK144 (meteor scatter) | works with generated signals | nothing on air yet; with directional antennas and shower activity the chances are better |
| Packet radio on short wave, 300 baud | works with generated signals | nothing on air yet |
| Nightly updates and cleaning | works | automated tests, one cleaning run; the first night with updates is still to come |
| Meteor images through the planner | works, weak | on air: 3 of 17 passes were readable; on 2026-12-19 a pass of Meteor-M2-3 at 59° gave 59 s of infrared picture with clearly visible clouds. "done" only says that picture files exist, some contain nothing but noise |
| A satellite that sends only a carrier instead of data is recognised | works, young | on 2026-12-26 Meteor-M2-3 did so for a whole pass, another station saw the same; the stored pass is recognised and a normal one of Meteor-M2-4 is not; tests with generated signals |
| MeshCore channels: 3,200 public ones by name, a note for unknown ones | works | 19 silent messages recorded on air turned out to belong to one public channel and could be read; tests |
| Synchronous AM, noise blanker, automatic notch | work with generated signals | tone with a fading carrier, pulses 40 dB above a signal, a whistle in noise; not judged by ear yet |
| Pages in the background lose their connection and their sound after 5 minutes, so that a forgotten tab does not keep the receiver | works | automated test through real sockets, also for visitors; the browser part with a page that was only told to be hidden and a clock run forward. Not yet tried on a real telephone. A locked screen counts as background too |
| Asking whoever keeps the receiver to hand it over; no answer means yes | works | automated tests through real sockets (kept, handed over, no answer, question withdrawn, running search, measurement of the hub) and in the browser. Not yet tried with real visitors |
| Dragging the waterfall beyond the received range takes the receiver along, with antenna and gain of the new place; the width stays | works | automated test through real sockets and in the browser with a mouse; not yet tried with a finger |
| Recording in the browser, links to a frequency, keyboard shortcuts, colours of the waterfall, peak hold, step size | work | browser test |
| Overview of the day, alerts by rules | work | automated tests, browser test |
| MQTT | works | automated test with an imitated broker; not tried with a real one yet. No encryption |
| Daily copies of the database | work | automated test: a copy opens and is complete. Going back: stop the hub, replace `sdrdeck.db` (remove `sdrdeck.db-wal` and `-shm`), start it |
| VOR (aviation beacons): direction, name | works with generated signals | directions within half a degree; on air no beacon was strong enough at the test station. The FM notch of SDRplay receivers also weakens 108 to 115 MHz |
| DRM | works | on air on 2026-12-17: Radio Romania on 6110 kHz found in 3 s, 14 to 19 dB, continuous sound for 27 s (measured, not judged by ear); on 5955 kHz at 3 to 7 dB only the name, no sound. Quiet stations are raised to a usual level. Needs Dream 2.2 with `--status-socket` |
| View for people who only listen | works | browser check on phone and desktop size against the simulator: no technical pages, stations, search for conversations, details of the transmitter |
| Details of transmitters (site, distance, power, height) | works | FM and DAB from the German Wikipedia, so only what is written there; checked against stations received here. With RDS the programme code decides, otherwise the strongest near site is named |
| Own stations | works | entered by an administrator, replace entries of the same name from the repeater list |
| FreeDV RADE V1 and V2 | works with generated signals | speech encoded with the tools of the library, with noise, in both sidebands: read at 10 and 3 dB, loudness follows the original (correlation about 0.9), silent on noise (`tests/test_rade.py`). The mode starts and stops through hub and browser; waiting for a signal takes about 18 % of a Raspberry Pi 4 core. Nothing on air yet, not judged by ear. Call signs sent as text are not read. Needs librade |
| Containers | work | both images built and run together on arm64 with the simulator; amd64 and USB receivers in the container are untested |

The hub image contains Dire Wolf, the WSJT-X tools, rtl_433 and multimon-ng. dump1090, dumphfdl, rs41mod, SatDump and the CW and RTTY skimmers (csdr-cwskimmer, csdr-rttyskimmer) are not packaged by Debian and have to be added in an image of your own; without them the interface shows "not installed".

Doppler correction of Meteor passes: the same stored pass (Meteor-M2-4, 74°, 6.9 dB) gave no data without it and 44 s of data with it. Of ten further stored passes between 2 and 5 dB none gave data with or without it, so the antenna limits reception at this station, not the shift.

Results of `class = other` decoders are shown to administrators only. An automated test asks every address of the hub as an account, a guest and a visitor, and listens to the live connection.

Not there yet: HD Radio, LoRaWAN, Orbcomm.

Measured load on a Raspberry Pi 4 (four cores = 400 %): edge 38 % at 2 MS/s without decoders, 124 % at 5 MS/s with ADS-B; hub 10 to 20 % with one listener and a few decoders.
| Pages by purpose: just listen, explore (listen, find, map, results, info), operate (plans, receiver, decoders, station, system; administrators only) | works, young | browser test of every page on a telephone size, of the rights of listeners, and of addresses of earlier versions |
| Overview of the results: who was on the air, broadcasts and services received, open bands from FT8 and WSPR | works, young | automated tests of distances and directions; built on 22 December 2026 and not yet looked at during a real outage. A band without stations may simply not have been listened to; the page says when it was last heard |
| All bands on one logarithmic scale, 1 kHz to 3 THz: services, mobile networks, parts of the amateur bands, own receivers and antennas | works, young | Germany only. Ranges compared with the frequency plan of the Bundesnetzagentur (August 2026), the megahertz of each mobile network with a second list; amateur bands from the plans of IARU Region 1; browser test. Shortened by hand, so small users of a range are missing |
| Emergency information points from OpenStreetMap and official GeoJSON files | works with examples | automated tests with OpenStreetMap and GeoJSON examples; the question to OpenStreetMap names only an area rounded to a tenth of a degree. Coverage depends on the towns: some publish files, others only web pages |
| Comparing antennas and gain on a signal, storing the result as a band or channel rule | works | on air on 22 December 2026 at 137, 145, 438 and 869 MHz with three antennas; signals that come and go are judged by their strongest moment |
| Searching all voice ranges at once in the simple view | works | on air: stopped on a 70 cm repeater after a few seconds |
| 406 MHz distress beacons (first generation) through dec406 | works with test signals | decoded a generated burst with the example message of dec406 through a pipe; self-tests are marked. No real beacon heard yet. Off until an administrator switches it on |
| Interference from electronics recognised by its pattern (switching supplies, Fast Ethernet), passed over by the scanner, shown to administrators | works, young | recording of one station at 27 MHz with both patterns, automated tests with generated signals; not yet tried with much real traffic on the lines |
| Timeline of the map: what was heard in any part of the last week, with tracks of aircraft and ships kept at one position a minute | works, young | automated tests; the tracks are off until an administrator sets the days |
| Plans every few minutes, plans that only decode, an order of importance with listeners in it, and lines for groups of satellites from a chosen height on | works, young | automated tests of the times, gaps, heights and the order; of two passes at the same time the more important one is recorded, before it was the one that began first; plans below the listeners only start after a minute without anybody |
| Aircraft messages for feeder programs (Beast format, port 30005 on the same computer), account and program of Flightradar24 in the settings | works, young | automated test with a connection; off until an administrator switches it on. `fr24feed` is not part of SDRdeck and has to be installed on the hub |
| Pictures of Meteor satellites on the map and put together to one picture of Europe | works, young | nine recordings of one station; on one of them the coast lines lie within a pixel or two of those drawn by SatDump |
| Weather reports on the map: wind at sea for any time up to three days ahead, highs and lows, warnings, measurements, with adjustable layers next to the satellite pictures | works, young | tried with all reports one station received in eight days; pressure systems and coasts stand where the text names them, so only roughly |
| Rain radar of the German weather service on the map, up to three days back and 105 minutes ahead | works, young | automated tests; real pictures looked at; from the internet, off at first |
| Live log in the corner of the map | works, young | automated tests |
| Weather by wireless sensors around the station (433/868 MHz) and APRS weather stations: chosen by plausibility, place and how often they are heard, with curves | works, young | automated tests; whether a sensor hangs outside is a guess |
| Temperatures of APRS weather stations on the map, plausible ones up to 36 hours old | works, young | automated tests |
| Range of a frequency on the map: ground wave, dead zone, sky wave, radio horizon | works, rough | model of ITU-R P.1240 with measured ionosondes, compared with distances heard on 40 m and 80 m |
| Map without internet: streets around the station (25 to 400 km) from the free Protomaps map, drawn by the browser | works, young | automated tests, one real area fetched |
| Shelf for saved web pages, screenshots and manuals (PDF), readable without internet by everybody with an account | works, young | automated tests; a page is saved without scripts, so pages built by scripts stay empty and have to be uploaded as a file |
| Explanations of all services | work | browser and unit tests; texts written with an AI assistant from general knowledge, not yet checked by an experienced operator |
| Course for the German exam, classes N, E and A | works, young | 131 lessons with models and exercises at the receiver; a test makes sure that each of the 1744 questions belongs to exactly one step. Texts written with an AI assistant and compared with the official right answers, not yet checked by a teacher |
| Quick start with Docker | works | every change to it is tried on an empty x86-64 machine with the simulator; real receivers in Docker are untested |
| Additional receivers with a fixed frequency that only decode, at the same computer or in the network | works with simulated receivers | automated test with two of them beside the main one; not yet tried with a real stick |
| Own decoders in the data folder | works | automated test; read when the hub starts |
