# Decoder plugins

A decoder is any program that reads samples from standard input and writes one result per line. A TOML file in the plugin directory describes it:

```toml
id = "aprs"                  # letters, digits, - and _
name = "APRS"
category = "aprs"            # aircraft, ship, aprs, spot, sonde, sensor, mesh, pager, satellite, weather, time, other
class = "amateur"            # public, amateur or other
command = ["direwolf", "-c", "{plugins}/direwolf.conf", "-r", "48000", "-b", "16", "-n", "1", "-t", "0", "-"]
parser = "aprs"
frequencies = [144800000]    # Hz; the decoder runs while these are inside the span

[input]
kind = "fm"                  # iq, fm (discriminator), usb (audio), am (magnitude)
rate = 48000                 # a multiple of 200
format = "s16"               # s16 or f32, little endian
low = -8000                  # passband in Hz relative to the frequency
high = 8000
```

Commands are started directly, without a shell. `{freq}`, `{khz}`, `{mhz}`, `{lat}`, `{lon}` and `{plugins}` (the plugin directory) are replaced.

`hours = [["22:50", "00:30"]]` names the times (UTC) at which something is sent. The rounds at night then visit the decoder at those times; it runs at other times as well.

`follow = "am"` starts a decoder wherever somebody listens in this mode, `within = [108000000, 118000000]` limits that to a range.

A decoder without a fixed frequency can look for its signals. It then runs on every signal of a suitable width that is found in its ranges, at most on `most` at a time, the strongest first. What sends nothing readable for three minutes is left alone for ten. See `plugins/sonde.toml`:

```toml
[hunt]
ranges = [[400050000, 406000000]]
width = [1500, 30000]
most = 3
```

`apart` (8000 Hz unless given) says how close two signals may be before they count as one sender, and `patience` (180) how many seconds a signal gets for its first message. Narrow modes need less of both, see `plugins/rtty-hunt.toml`.

`wide = true` marks a decoder that covers a whole range of signals by itself, for example the CW skimmer. `frequencies` then names the dial frequency and `low`/`high` the range.

With `slot = 15` the program is instead called once per UTC time slot with a WAV file; use `{file}` and `{dir}` (a scratch directory) in the command.

For planned recordings the program gets `{out}`, the folder for its results, and has no `frequencies`; `plugins/satellites.json` connects satellites with such a decoder. At the end its input is closed, and after ten seconds it is asked to stop (SIGTERM). Further options of such a decoder: `{satellite}` in the command is the catalogue number, `doppler = true` follows the frequency of the satellite, `[signal]` says where the signal and where only noise is, so that its strength can be shown (with `packets = true` for a signal of short packets with pauses, and `suppressed = true` if its modulation leaves no carrier, so that a satellite sending only a carrier is recognised), and `[[again]]` names commands that decode the stored signal once more. See `plugins/meteor-lrpt.toml` and `plugins/satellite.toml`.

`class = "other"` marks services that are not meant for the general public. Such decoders stay off until the administrator enables them, and only administrators see their results.

## Decoders of your own

Files in the `plugins` folder inside the data directory (for example `/var/lib/sdrdeck/plugins`) are read next to the shipped ones and are left alone by updates. Use this for decoders or frequencies that only make sense at your station. `{plugins}` still points to the shipped helpers, and an id that is already taken is skipped with a warning. Decoders of class `other` stay off until an administrator switches them on. The hub reads the files when it starts.

## Output

Use `parser = "json"` for new decoders and print one JSON object per line. All fields are optional except `text`:

```json
{"source":"DL0ABC","name":"Beacon","lat":51.5,"lon":7.0,"alt":120,"snr":12.5,"valid":true,"text":"Hello","data":{"any":"thing"}}
```

Set `valid` only if the decoder checked a checksum; other results are hidden unless the user asks for them. Parsers for existing programs: `adsb`, `ais`, `aprs`, `wsjt`, `wspr`, `sonde`, `rtl_433`, `aircraft`, `skimmer`.

A program that ends is restarted with growing delays. Its last error is shown next to the decoder in the settings.
