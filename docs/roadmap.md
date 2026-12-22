# Roadmap

Written 2026-12-17 after a review of the code and of one station in operation. The plan of the beginning is in [PLAN.md](PLAN.md), what works in [status.md](status.md).

The limit today is the single receiver: it hears one band at a time, so mesh networks, aircraft and short wave exclude each other. Several receivers are worth more than any further decoder.

1. **Reliable**: daily backup and restore, show driver messages, a check list that gives every untested decoder time on air, browser tests with the simulator in CI.
2. **Several receivers**: more than one edge per hub, each with a task ("always 868 MHz", "free for listening").
3. **Tell people**: rules for notifications, MQTT, a start page "today", a documented API.
4. **More signals**: DRM (with dream) and FreeDV RADE (with the C library of the FreeDV team) are built in, RADE still waits for a signal on air; meters of one's own (wM-Bus). Each counts only after real reception.
5. **L band**: Inmarsat STD-C safety messages with an extra antenna; later perhaps Orbcomm and Iridium satellite positions.
6. **Release**: licences of data sources and programs, security review, images for arm64 and amd64.

Not planned: public-safety networks, mobile phones, DECT, satellite calls, pagers with personal data. These messages are not meant for the public, and receiving them is an offence in Germany (section 5 TDDDG).
