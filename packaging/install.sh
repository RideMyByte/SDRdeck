#!/bin/sh
# Installs the programs as systemd services. Run it either from the repository root after
# "cargo build --release" and "npm run build" in web/, or from an unpacked release
# (sdrdeck-arm64.tar.gz or sdrdeck-amd64.tar.gz), where the programs are already built.
set -eu
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
if [ -f target/release/sdrdeck-hub ] && [ -f web/dist/index.html ]; then bin=target/release web=web/dist
elif [ -f sdrdeck-hub ] && [ -f web/index.html ]; then bin=. web=web
else echo "build first, see docs/install.md" >&2; exit 1; fi
id sdrdeck >/dev/null 2>&1 || useradd --system --home /var/lib/sdrdeck --groups plugdev sdrdeck
install -d /opt/sdrdeck /etc/sdrdeck
for p in edge hub; do install -m755 "$bin/sdrdeck-$p" /opt/sdrdeck/sdrdeck-$p.new; mv /opt/sdrdeck/sdrdeck-$p.new /opt/sdrdeck/sdrdeck-$p; done
rm -rf /opt/sdrdeck/web /opt/sdrdeck/plugins
cp -r "$web" /opt/sdrdeck/web
cp -r plugins /opt/sdrdeck/plugins
if [ ! -f /etc/sdrdeck/hub.env ]; then
  secret=$(openssl rand -hex 24)
  umask 077
  printf 'SDRDECK_EDGE_SECRET=%s\nSDRDECK_SOURCE=sim\n' "$secret" > /etc/sdrdeck/edge.env
  printf 'SDRDECK_EDGE_SECRET=%s\nSDRDECK_LISTEN=127.0.0.1:8080\nSDRDECK_DATA=/var/lib/sdrdeck\nSDRDECK_WEB=/opt/sdrdeck/web\nSDRDECK_PLUGINS=/opt/sdrdeck/plugins\n' "$secret" > /etc/sdrdeck/hub.env
fi
install -m755 packaging/nightly.py /opt/sdrdeck/nightly.py
[ -f /etc/sdrdeck/nightly.conf ] || install -m644 packaging/nightly.conf /etc/sdrdeck/nightly.conf
install -m644 packaging/*.service packaging/*.timer /etc/systemd/system/
systemctl daemon-reload
echo "Edit /etc/sdrdeck/*.env, then: systemctl enable --now sdrdeck-edge sdrdeck-hub"
