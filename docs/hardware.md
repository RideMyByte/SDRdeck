# Hardware

[Deutsch](de/hardware.md)

The edge uses [SoapySDR](https://github.com/pothosware/SoapySDR). The container includes the open source modules for RTL-SDR, Airspy, HackRF, LimeSDR and SoapyRemote. `SDRDECK_SOURCE` takes the SoapySDR device arguments, e.g. `soapy:driver=rtlsdr,serial=00000001`.

Only one program can use a receiver at a time. Stop other SDR software first.

## SDRplay

The SDRplay API is proprietary and not part of this project or its images. Install the API and the SoapySDRPlay module on the host and run the edge there without Docker, using `SDRDECK_SOURCE=soapy:driver=sdrplay`.

The analogue filter of these receivers has fixed widths. Between 1.536 and 5 MS/s the widest alias-free filter can be much narrower than the sample rate; the interface shades the part of the span that the filter attenuates.

## Antennas, bands and channels

The settings of the receiver build on each other in three layers. They are used whenever the hub tunes the receiver itself: for a planned recording, a search or a decoder round. Somebody who listens and changes the settings by hand keeps them.

1. **Antennas** (*Settings → Receiver → Antennas*): what is connected to each input, how it is built and mounted, and the range in which it is the first choice. The narrowest range wins.
2. **Bands**: gain, automatic gain, notch filters and sample rate for a range. A band rule only changes what it names; it may also choose another antenna.
3. **Channels**: rules narrower than 100 kHz, for one satellite or a weak service. They add to the band they are in, for example more gain and no automatic gain for a weather satellite.

The receiver has one tuner, so gain always applies to the whole span. A channel rule therefore only takes effect when the receiver is tuned for that channel alone.

## Files

`file:PATH?rate=2000000&center=98000000&format=cf32` plays a recording in a loop. `cs16` is also supported.
