# Demodulation, decoding, storage and the web interface.
FROM --platform=$BUILDPLATFORM node:20-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web .
RUN npm run build

FROM rust:1.85-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends libopus-dev pkg-config && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN cargo build --release --locked -p sdrdeck-hub

FROM debian:bookworm-slim
# Decoders that Debian packages. More can be added in an image of your own, see docs/plugins.md.
RUN apt-get update && apt-get install -y --no-install-recommends libopus0 curl direwolf wsjtx rtl-433 multimon-ng hamradio-files \
      python3 python3-numpy python3-pil \
    && rm -rf /var/lib/apt/lists/* && useradd --system --uid 10001 --home /data sdrdeck && install -d -o sdrdeck /data
COPY --from=build /src/target/release/sdrdeck-hub /usr/local/bin/
COPY --from=web /web/dist /usr/share/sdrdeck/web
COPY plugins /usr/share/sdrdeck/plugins
ENV SDRDECK_LISTEN=0.0.0.0:8080 SDRDECK_DATA=/data SDRDECK_WEB=/usr/share/sdrdeck/web SDRDECK_PLUGINS=/usr/share/sdrdeck/plugins
EXPOSE 8080
VOLUME /data
USER sdrdeck
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1
ENTRYPOINT ["sdrdeck-hub"]
