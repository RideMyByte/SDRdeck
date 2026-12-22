# Contributing

Code, comments and documentation are in English; the interface is in English and German (`web/src/i18n.ts`, both languages are required by the type checker).

Before opening a pull request run:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cd web && npm test && npm run build
```

Use the simulator (`SDRDECK_SOURCE=sim`) for development. Please do not include recordings, positions or call signs of other people in issues or tests; `N0CALL` is the usual placeholder.
