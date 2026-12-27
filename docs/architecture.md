# Architecture

```
antenna ─ SDR ─ edge ──(TCP, narrow IQ + spectra)── hub ──(WebSocket, HTTP)── browsers
                                                    ├─ decoder processes
                                                    └─ SQLite
```

| Path | Content |
|---|---|
| `crates/proto` | Wire format between edge and hub |
| `crates/dsp` | Channeliser, spectrum, filters, demodulators |
| `crates/edge` | Device access (SoapySDR, files, simulator) and channel server |
| `crates/hub` | Audio, decoders, accounts, storage, web API |
| `web` | Browser interface (TypeScript, Preact) |
| `plugins` | Decoder manifests |

**One FFT for everything.** The edge transforms each 20 ms of input once. Waterfall views and all narrow channels are cut out of this result, so an additional listener costs little. Bins are 40 Hz apart; channel rates are multiples of 200 Hz.

**Only narrow data leaves the edge.** An AM or SSB channel is 12 kS/s, FM speech 24 kS/s and broadcast FM 240 kS/s at 16 bits per component. That is roughly 0.4, 0.8 and 7.7 Mbit/s, compared with 64 Mbit/s for a raw 2 MS/s stream.

**Connection.** Frames are `u32 length | u8 kind | payload` in little endian. The edge sends a random nonce and the hub answers with an HMAC-SHA256 of it, so the secret never crosses the network. The stream itself is not encrypted: use a VPN such as WireGuard across untrusted networks. After an interruption the hub reconnects and restores tuning, views and channels.

**Who may tune.** Administrators always can. Other accounts can retune the receiver only while no administrator uses it; inside the received span everyone tunes freely. Guests never move the receiver.

**Handing over.** An account keeps the receiver while it listens or searches, and for 10 minutes after it last chose something. Whoever is refused for that reason makes the hub ask those who keep it. One "no" is enough, and then nobody is asked again for 15 minutes or until that page closes. Without an answer within 45 seconds the receiver is handed over and a running search ends; the former owner gets it back by choosing a frequency. If the one who asked leaves, the question disappears. The question tells nothing about who asks. Recordings and measurements of the hub are never handed over.

**The public entrance** (`SDRDECK_PUBLIC_LISTEN`) is a second address with the simple view only. It has its own short list of routes, so signing in, settings, the log, recordings and decoders do not exist there, whatever a browser sends. The hub decides what visitors may hear: broadcasts, time signals, weather and amateur radio, see `crates/hub/src/web/public.rs`. They do not learn the position of the receiver; distances are measured from a point rounded to a tenth of a degree. Since there is only one receiver, it stays where it is while any visitor listens who chose the station less than 15 minutes ago. Everybody can listen to what is inside the same range. While somebody with an account uses it, visitors have to ask as described above, and recordings are never interrupted. Six visitors can listen at the same time, two of them to digital radio.

**Audio** is sent as 20 ms Opus packets or plain PCM. Playback uses the basic Web Audio API because browsers offer newer interfaces only over HTTPS.

**Additional receivers.** Each is an edge of its own with a connection of its own. For a device at the same computer the hub starts the edge itself. They stay on their frequency and only feed decoders; listening, searching, recordings and plans use the main receiver. The main receiver leaves out what an additional one is decoding, and takes over again when that one fails.

**Events.** Decoder output becomes a common record: time, category, decoder, frequency, source, position, signal-to-noise ratio, a flag for verified checksums, text and the original data. Repeats within 15 seconds are dropped and positions are kept at most every 10 seconds per sender.
