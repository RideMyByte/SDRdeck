# Contributing

Code, comments and documentation are in English; the interface is in English and German (`web/src/i18n.ts`, both languages are required by the type checker).

Before opening a pull request run:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd web && npm test && npm run build
cd .. && cargo build && web/e2e/run.sh target/debug   # in a browser, once after: npx playwright install chromium
```

Use the simulator (`SDRDECK_SOURCE=sim`) for development. Please do not include recordings, positions or call signs of other people in issues or tests; `N0CALL` is the usual placeholder.

## Working with an AI assistant

Many changes here were made with an AI coding assistant, and yours may be too. A few things keep the result useful for others:

- Give it [docs/architecture.md](docs/architecture.md) and [docs/plugins.md](docs/plugins.md) to read first, and let it run the checks above.
- Keep anything specific to your station (antennas, gain, names, positions, keys) in the settings or in `/etc/sdrdeck`, never in the code.
- Try a new decoder on air before calling it working, and add a line to [docs/status.md](docs/status.md) that says how it was checked.
- Check the diff yourself before you open the pull request.
