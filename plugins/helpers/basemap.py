#!/usr/bin/env python3
"""Fetches the part of the free Protomaps world map (data of OpenStreetMap) around a place, for use without internet.

basemap.py LAT LON KM TARGET writes one PMTiles file and reports its progress as lines of JSON. Only the wanted
ranges of the large file are asked for, which is what it is published for.
"""
import datetime, gzip, http.client, json, math, os, shutil, struct, sys, time
from pathlib import Path

HOST, WORLD, EUROPE = "build.protomaps.com", 6, 7
BOX = (-25.0, 34.0, 45.0, 72.0)
MOST, SPARE = 4 << 30, 3 << 30


class Failed(Exception):
    pass


class Remote:
    """Byte ranges of one file."""

    def __init__(self, path):
        self.path, self.c = path, None

    def head(self):
        c = http.client.HTTPSConnection(HOST, timeout=30)
        c.request("HEAD", self.path, headers={"User-Agent": "Mozilla/5.0 (X11; Linux) OfflineMap/1.0"})
        s = c.getresponse().status
        c.close()
        return s == 200

    def __call__(self, start, length):
        for attempt in range(5):
            try:
                self.c = self.c or http.client.HTTPSConnection(HOST, timeout=60)
                self.c.request("GET", self.path, headers={"Range": f"bytes={start}-{start + length - 1}", "User-Agent": "Mozilla/5.0 (X11; Linux) OfflineMap/1.0"})
                r = self.c.getresponse()
                if r.status != 206:
                    raise OSError(f"answer {r.status}")
                b = r.read()
                if len(b) != length:
                    raise OSError("cut off")
                return b
            except (OSError, http.client.HTTPException) as e:
                self.c, error = None, e
                time.sleep(2 ** attempt)
        raise Failed(f"the map server does not answer: {error}")


def tile_id(z, x, y):
    """Position on the Hilbert curve, after all tiles of the lower levels."""
    d, s = 0, 1 << z >> 1
    while s:
        rx, ry = int(x & s > 0), int(y & s > 0)
        d += s * s * ((3 * rx) ^ ry)
        if ry == 0:
            if rx:
                x, y = s - 1 - (x & (s - 1)), s - 1 - (y & (s - 1))
            x, y = y, x
        s >>= 1
    return ((1 << 2 * z) - 1) // 3 + d


def varints(b):
    v = shift = 0
    for c in b:
        v |= (c & 127) << shift
        shift += 7
        if c < 128:
            yield v
            v = shift = 0


def varint(v):
    out = bytearray()
    while v > 127:
        out.append(v & 127 | 128)
        v >>= 7
    out.append(v)
    return bytes(out)


def read_directory(b):
    """Entries as (first tile, offset, length, how many tiles); none stands for another directory."""
    it = varints(gzip.decompress(b))
    n = next(it)
    ids, last = [], 0
    for _ in range(n):
        last += next(it)
        ids.append(last)
    runs, sizes, out = [next(it) for _ in range(n)], [next(it) for _ in range(n)], []
    for i in range(n):
        o = next(it)
        out.append((ids[i], out[-1][1] + out[-1][2] if o == 0 and i else o - 1, sizes[i], runs[i]))
    return out


def write_directory(entries):
    b, last = bytearray(varint(len(entries))), 0
    for e in entries:
        b += varint(e[0] - last)
        last = e[0]
    for e in entries:
        b += varint(e[3])
    for e in entries:
        b += varint(e[2])
    for i, e in enumerate(entries):
        b += varint(0 if i and e[1] == entries[i - 1][1] + entries[i - 1][2] else e[1] + 1)
    return gzip.compress(bytes(b), 9, mtime=0)


def find(entries, tile):
    lo, hi = 0, len(entries)
    while lo < hi:
        mid = (lo + hi) // 2
        if entries[mid][0] <= tile:
            lo = mid + 1
        else:
            hi = mid
    e = entries[lo - 1] if lo else None
    return e if e and (e[3] == 0 or tile < e[0] + e[3]) else None


def place(z, lat, lon):
    n, r = 1 << z, math.radians(max(-85.05, min(85.05, lat)))
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(r)) / math.pi) / 2 * n


def detail(km):
    """The finest level; a large area with every house would not fit on a small computer."""
    return 14 if km <= 100 else 13 if km <= 200 else 12


def wanted(lat, lon, km):
    out = {tile_id(z, x, y) for z in range(WORLD + 1) for x in range(1 << z) for y in range(1 << z)}
    for z in range(WORLD + 1, EUROPE + 1):
        (x0, y0), (x1, y1) = place(z, BOX[3], BOX[0]), place(z, BOX[1], BOX[2])
        out |= {tile_id(z, x, y) for x in range(int(x0), int(x1) + 1) for y in range(int(y0), int(y1) + 1)}
    for z in range(WORLD + 1, detail(km) + 1):
        # The same corners as the browser uses.
        h, n = km / 111.2, 1 << z
        w = h / math.cos(math.radians(lat))
        (x0, y0), (x1, y1) = place(z, lat + h, lon - w), place(z, lat - h, lon + w)
        for tx in range(max(0, int(x0)), min(n - 1, int(x1)) + 1):
            for ty in range(max(0, int(y0)), min(n - 1, int(y1)) + 1):
                out.add(tile_id(z, tx, ty))
    return sorted(out)


def extract(remote, lat, lon, km, target, say=lambda *_: None, most=MOST, spare=SPARE):
    h = remote(0, 127)
    if h[:7] != b"PMTiles" or h[7] != 3 or h[97] != 2 or not h[96]:
        raise Failed("the map has a format this program does not know")
    root_o, root_n, meta_o, meta_n, leaf_o, _, data_o = struct.unpack("<7Q", h[8:64])
    root, leaves, tiles = read_directory(remote(root_o, root_n)), {}, []

    def look(entries, t, depth=0):
        e = find(entries, t)
        if e and e[3] == 0 and depth < 4:
            if e[1] not in leaves:
                leaves[e[1]] = read_directory(remote(leaf_o + e[1], e[2]))
            return look(leaves[e[1]], t, depth + 1)
        return e

    for t in wanted(lat, lon, km):
        e = look(root, t)
        if e:
            tiles.append((t, e[1], e[2]))
    parts = sorted({(o, n) for _, o, n in tiles})
    total, target = sum(n for _, n in parts), Path(target)
    if total > most:
        raise Failed(f"this area would take {total / 1e9:.1f} GB, choose a smaller one")
    if shutil.disk_usage(target.parent).free < 2 * total + spare:
        raise Failed("there is not enough room on the disk")
    say(0, total)
    # Neighbours are fetched together, with small gaps in between.
    groups, data, new, done = [], target.with_suffix(".data"), {}, 0
    for o, n in parts:
        if groups and o - groups[-1][1] < 65536 and o + n - groups[-1][0] < 8 << 20:
            groups[-1][1] = max(groups[-1][1], o + n)
            groups[-1][2].append((o, n))
        else:
            groups.append([o, o + n, [(o, n)]])
    try:
        with open(data, "wb") as f:
            for a, b, inside in groups:
                got = remote(data_o + a, b - a)
                for o, n in inside:
                    new[o] = f.tell()
                    f.write(got[o - a:o - a + n])
                    done += n
                say(done, total)
        entries = []
        for t, o, n in tiles:
            last = entries[-1] if entries else None
            if last and last[1] == new[o] and last[0] + last[3] == t:
                entries[-1] = (*last[:3], last[3] + 1)
            else:
                entries.append((t, new[o], n, 1))
        meta, under, first = remote(meta_o, meta_n), b"", write_directory(entries)
        if len(first) > 16384 - 127:
            top, step = [], 4096
            for i in range(0, len(entries), step):
                b = write_directory(entries[i:i + step])
                top.append((entries[i][0], len(under), len(b), 0))
                under += b
            first = write_directory(top)
        at = [127, len(first), 127 + len(first), len(meta), 127 + len(first) + len(meta), len(under), 127 + len(first) + len(meta) + len(under), data.stat().st_size, len(tiles), len(entries), len(new)]
        # Not every offset grows with the tile number, but nothing reads more into it than that they are close.
        head = h[:8] + struct.pack("<11Q", *at) + h[96:100] + bytes([0, detail(km)]) + h[102:118] + bytes([8]) + struct.pack("<2i", int(lon * 1e7), int(lat * 1e7))
        with open(target, "wb") as f:
            f.write(head + first + meta + under)
            with open(data, "rb") as d:
                shutil.copyfileobj(d, f, 1 << 20)
    finally:
        if data.exists():
            os.unlink(data)
    return {"detail": detail(km), "bytes": target.stat().st_size}


def main(lat, lon, km, target):
    day = datetime.datetime.now(datetime.timezone.utc).date()
    for back in range(7):
        d = f"{day - datetime.timedelta(back):%Y%m%d}"
        remote = Remote(f"/{d}.pmtiles")
        if remote.head():
            break
    else:
        raise Failed("no current map was found")
    last = [0.0]

    def say(done, total):
        if time.monotonic() - last[0] > 1:
            last[0] = time.monotonic()
            print(json.dumps({"done": done, "total": total}), flush=True)

    print(json.dumps(extract(remote, lat, lon, km, target, say) | {"day": d}), flush=True)


if __name__ == "__main__":
    try:
        main(float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3]), sys.argv[4])
    except Exception as e:  # noqa: BLE001 - shown to the administrator
        sys.exit(str(e) if isinstance(e, Failed) else f"the map could not be fetched: {e}")
