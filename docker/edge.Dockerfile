# Receiver service. Runs next to the SDR hardware.
FROM rust:1.85-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends libsoapysdr-dev pkg-config && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN cargo build --release --locked -p sdrdeck-edge

FROM debian:bookworm-slim
# Open source drivers only. SDRplay needs its proprietary API, see docs/hardware.md.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libsoapysdr0.8 soapysdr-module-rtlsdr soapysdr-module-airspy soapysdr-module-hackrf soapysdr-module-lms7 soapysdr-module-remote soapysdr-tools \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/sdrdeck-edge /usr/local/bin/
ENV SDRDECK_EDGE_LISTEN=0.0.0.0:7373
EXPOSE 7373
USER nobody
ENTRYPOINT ["sdrdeck-edge"]
