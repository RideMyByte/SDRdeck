#!/usr/bin/env python3
"""Puts the pictures of a Meteor pass on a map: satmap.py FOLDER_OF_THE_RECORDING...

Reads what SatDump wrote (MSU-MR/product.cbor and one picture per channel), works out for every point which
place on Earth it shows, and writes pictures in the projection of web maps, with nothing where nothing was
received: map-color.webp (daylight), map-clouds.webp (infrared, clouds only) and map.json with their corners.

satmap.py --europe TARGET FOLDER... puts passes together, the newest on top, into europe-color.jpg and
europe-clouds.jpg around the middle of Germany."""
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from sgp4.api import Satrec

A, F = 6378.137, 1 / 298.257223563
E2 = F * (2 - F)
B = A * (1 - F)
LINES = 8  # of one time stamp
# The instrument scans 6.5 lines per second.
PERIOD = 1 / 6.5
STEP = 16  # distance of the points that are worked out exactly
SIZE = 1.3  # km per pixel at the latitude in the middle; the sharpest places have 1 km
MOST = 2600  # pixels on a side


def cbor(b, i=0):
    """The part of CBOR that SatDump uses. Returns the value and where the next one starts."""
    t, a = b[i] >> 5, b[i] & 31
    i += 1
    if t == 7:
        if a in (20, 21, 22, 23):
            return {20: False, 21: True}.get(a), i
        n = {25: 2, 26: 4, 27: 8}[a]
        return struct.unpack({2: ">e", 4: ">f", 8: ">d"}[n], b[i:i + n])[0], i + n
    if a > 27:
        raise ValueError("unexpected data")
    if a >= 24:
        n = 1 << (a - 24)
        a, i = int.from_bytes(b[i:i + n], "big"), i + n
    if t == 0:
        return a, i
    if t == 1:
        return -1 - a, i
    if t in (2, 3):
        s = b[i:i + a]
        return (s if t == 2 else s.decode()), i + a
    if t == 6:
        return cbor(b, i)
    out = [] if t == 4 else {}
    for _ in range(a):
        k, i = cbor(b, i)
        if t == 4:
            out.append(k)
        else:
            out[k], i = cbor(b, i)
    return out, i


def orbit(tle, t):
    """Places and speeds of the satellite in km, turning with the Earth."""
    sat = Satrec.twoline2rv(tle["line1"], tle["line2"])
    jd = np.floor(t / 86400) + 2440587.5
    fr = t % 86400 / 86400
    e, p, v = sat.sgp4_array(jd, fr)
    if e.any():
        raise ValueError("the orbital data do not fit")
    g = np.radians((280.46061837 + 360.98564736629 * (jd - 2451545.0 + fr)) % 360)
    c, s = np.cos(g), np.sin(g)
    turn = lambda q: np.stack([q[:, 0] * c + q[:, 1] * s, q[:, 1] * c - q[:, 0] * s, q[:, 2]], 1)
    return turn(p), turn(v)


def places(tle, t, angle, roll=0.0, pitch=0.0, yaw=0.0):
    """Latitude and longitude seen at the times `t` under the angles `angle` (radians) across the track."""
    p, v = orbit(tle, t)
    unit = lambda q: q / np.linalg.norm(q, axis=-1, keepdims=True)
    # Down is where the ellipsoid lies vertically below, as for the instrument itself.
    lat, lon = ground(p)
    down = -np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], 1)
    side = unit(np.cross(down, v))
    ahead = np.cross(side, down)
    if yaw:
        side, ahead = side * math.cos(yaw) + ahead * math.sin(yaw), ahead * math.cos(yaw) - side * math.sin(yaw)
    a = (angle + roll)[None, :, None]
    d = down[:, None] * np.cos(a) * math.cos(pitch) + side[:, None] * np.sin(a) + ahead[:, None] * math.sin(pitch) * np.cos(a)
    # Where the line of sight meets the ellipsoid.
    k = np.array([1 / A, 1 / A, 1 / B])
    o, d1 = (p * k)[:, None], d * k
    qa, qb, qc = (d1 * d1).sum(-1), (o * d1).sum(-1), (o * o).sum(-1) - 1
    disc = qb * qb - qa * qc
    s = np.where(disc >= 0, (-qb - np.sqrt(np.maximum(disc, 0))) / qa, np.nan)
    x = p[:, None] + d * s[..., None]
    return np.degrees(np.arctan2(x[..., 2], (1 - E2) * np.hypot(x[..., 0], x[..., 1]))), np.degrees(np.arctan2(x[..., 1], x[..., 0]))


def ground(p):
    r, lon = np.hypot(p[:, 0], p[:, 1]), np.arctan2(p[:, 1], p[:, 0])
    lat = np.arctan2(p[:, 2], r * (1 - E2))
    for _ in range(5):
        n = A / np.sqrt(1 - E2 * np.sin(lat) ** 2)
        h = r / np.cos(lat) - n
        lat = np.arctan2(p[:, 2], r * (1 - E2 * n / (n + h)))
    return lat, lon


def read(folder):
    """The channels on common lines: the times of the lines and a picture with 0 where nothing was received."""
    p, _ = cbor((folder / "product.cbor").read_bytes())
    if p.get("instrument") != "msu_mr" or not p.get("tle"):
        raise ValueError("no picture of this kind")
    found, base = {}, None
    for c in p["images"]:
        t = np.array(c["timestamps"], float)
        ok = np.flatnonzero(t > 0)
        a = np.asarray(Image.open(folder / c["file"]).convert("L"))
        if len(ok) < 4 or a.shape[0] < len(t) * LINES:
            continue
        # Blocks of lines that were lost have no time; it follows from the others.
        first = np.median(t[ok] - ok * LINES * PERIOD)
        base = first if base is None else min(base, first)
        found[c["name"]] = (first, a)
    if not found:
        raise ValueError("too little was received")
    at = {k: int(round((v[0] - base) / (LINES * PERIOD))) * LINES for k, v in found.items()}
    h = max(at[k] + v[1].shape[0] for k, v in found.items())
    w = max(v[1].shape[1] for v in found.values())
    out = {}
    for k, (_, a) in found.items():
        x = np.zeros((h, w), "u1")
        x[at[k]:at[k] + a.shape[0], :a.shape[1]] = a
        out[k] = bridge(x)
    return p, base, out


def bridge(a):
    """Fills gaps of a single block of lines from the lines above and below; larger ones stay empty."""
    h = a.shape[0]
    n = LINES
    out = a.copy()
    for y in range(n, h - n, n):
        gap = (a[y:y + n] == 0).all(0) & (a[y - 1] > 0) & (a[y + n] > 0)
        if gap.any():
            f = (np.arange(1, n + 1) / (n + 1))[:, None]
            out[y:y + n, gap] = (a[y - 1, gap] * (1 - f) + a[y + n, gap] * f).round().astype("u1")
    return out


def grid(p, base, h, w):
    """Latitude and longitude of every STEPth point; the last row and column are always there."""
    c = p["projection_cfg"]
    rows = np.unique(np.r_[np.arange(0, h, STEP), h - 1])
    cols = np.unique(np.r_[np.arange(0, w, STEP), w - 1])
    half = math.radians(c["scan_angle"]) / 2
    angle = -((cols + 0.5) / c["image_width"] * 2 - 1) * half
    # A time stamp belongs to the middle of its lines.
    t = base + (rows - LINES / 2) * PERIOD + c.get("timestamp_offset", 0)
    r = lambda k: math.radians(c.get(k, 0))
    lat, lon = places(p["tle"], t, angle, -r("roll_offset"), r("pitch_offset"), r("yaw_offset"))
    return rows, cols, lat, lon


def mercator(lat, lon):
    """Web Mercator with the width of the world as 1."""
    s = np.sin(np.radians(np.clip(lat, -85, 85)))
    return lon / 360 + 0.5, 0.5 - np.log((1 + s) / (1 - s)) / (4 * np.pi)


def geographic(x, y):
    return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y)))), (x - 0.5) * 360


def inverse(gx, gy, rows, cols, x, y):
    """Line and column of the picture for places on the map: the nearest known point, then two steps closer."""
    fx, fy = gx.ravel().astype("f4"), gy.ravel().astype("f4")
    good = np.flatnonzero(np.isfinite(fx) & np.isfinite(fy))
    near = np.empty(x.size, "i8")
    for i in range(0, x.size, 512):
        q = slice(i, i + 512)
        d = (x.ravel()[q, None] - fx[good]) ** 2 + (y.ravel()[q, None] - fy[good]) ** 2
        near[q] = good[d.argmin(1)]
    r, c = (v.astype(float) for v in np.divmod(near, len(cols)))
    x, y = x.ravel(), y.ravel()
    for _ in range(4):
        i = np.clip(np.floor(r), 0, len(rows) - 2).astype(int)
        j = np.clip(np.floor(c), 0, len(cols) - 2).astype(int)
        u, v = r - i, c - j

        def at(g):
            a, b, e, f = g[i, j], g[i, j + 1], g[i + 1, j], g[i + 1, j + 1]
            top, low = a + (b - a) * v, e + (f - e) * v
            return top + (low - top) * u, low - top, (b - a) * (1 - u) + (f - e) * u
        (px, xr, xc), (py, yr, yc) = at(gx), at(gy)
        det = xr * yc - xc * yr
        det = np.where(np.abs(det) < 1e-30, np.nan, det)
        dx, dy = x - px, y - py
        r = np.clip(np.nan_to_num(r + (dx * yc - dy * xc) / det, nan=-9), -9, len(rows) + 9)
        c = np.clip(np.nan_to_num(c + (dy * xr - dx * yr) / det, nan=-9), -9, len(cols) + 9)
    # From the points of the grid to lines and columns; outside it goes on evenly, so that it can be told apart.
    line = np.interp(r, np.arange(len(rows)), rows) + np.minimum(r, 0) * STEP + np.maximum(r - len(rows) + 1, 0) * STEP
    col = np.interp(c, np.arange(len(cols)), cols) + np.minimum(c, 0) * STEP + np.maximum(c - len(cols) + 1, 0) * STEP
    return line, col


def smooth(v, a, b):
    v = np.clip((v - a) / (b - a), 0, 1)
    return v * v * (3 - 2 * v)


def sun(lat, lon, t):
    """Sine of the height of the sun; good to a fraction of a degree."""
    d = t / 86400 - 10957.5
    g = math.radians(357.529 + 0.98560028 * d)
    l = math.radians(280.459 + 0.98564736 * d + 1.915 * math.sin(g) + 0.02 * math.sin(2 * g))
    e = math.radians(23.439)
    dec, ra = math.asin(math.sin(e) * math.sin(l)), math.atan2(math.cos(e) * math.sin(l), math.cos(l))
    h = np.radians(280.46061837 + 360.98564736629 * d + lon) - ra
    la = np.radians(lat)
    return np.sin(la) * math.sin(dec) + np.cos(la) * math.cos(dec) * np.cos(h)


def sample(a, line, col):
    """Values between the points; nothing where one of the neighbours is missing."""
    h, w = a.shape
    ok = (line >= 0) & (line <= h - 1) & (col >= 0) & (col <= w - 1)
    i, j = np.clip(line, 0, h - 1.001).astype("i4"), np.clip(col, 0, w - 1.001).astype("i4")
    u, v = (line - i).astype("f4"), (col - j).astype("f4")
    q = [a[i, j], a[i, j + 1], a[i + 1, j], a[i + 1, j + 1]]
    for x in q:
        ok &= x > 0
    b, c, d, e = (x.astype("f4") for x in q)
    return (b * (1 - v) + c * v) * (1 - u) + (d * (1 - v) + e * v) * u, ok


def stretch(a, n):
    """Values at every pixel from those at the corners of tiles of n pixels."""
    f = np.arange(n, dtype="f4") / n
    r = a[:-1, None, :] * (1 - f)[None, :, None] + a[1:, None, :] * f[None, :, None]
    r = r.reshape(-1, a.shape[1])
    return (r[:, :-1, None] * (1 - f) + r[:, 1:, None] * f).reshape(r.shape[0], -1)


class Pass:
    def __init__(self, folder):
        self.info, self.base, self.channels = read(Path(folder) / "MSU-MR")
        h, w = next(iter(self.channels.values())).shape
        self.time = self.base + h / 2 * PERIOD
        self.rows, self.cols, lat, lon = grid(self.info, self.base, h, w)
        # Near the pole a web map is of no use, and a swath may cross the edge of the world there.
        out = (lat > 80) | (lat < -80)
        self.gx, self.gy = mercator(np.where(out, np.nan, lat), np.where(out, np.nan, lon))

    def corners(self):
        return np.nanmin(self.gx), np.nanmin(self.gy), np.nanmax(self.gx), np.nanmax(self.gy)

    def draw(self, x0, y0, x1, y1, width, height):
        """Colour and clouds on a part of the map as RGBA, or None."""
        n = 16
        nx, ny = -(-width // n), -(-height // n)
        xs, ys = x0 + np.arange(nx + 1) * n * (x1 - x0) / width, y0 + np.arange(ny + 1) * n * (y1 - y0) / height
        mx, my = np.meshgrid(xs, ys)
        line, col = (stretch(v.reshape(mx.shape).astype("f4"), n)[:height, :width] for v in inverse(self.gx, self.gy, self.rows, self.cols, mx, my))
        lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * my))))
        high = stretch(sun(lat, (mx - 0.5) * 360, self.time).astype("f4"), n)[:height, :width]
        return self.color(line, col, high), self.clouds(line, col)

    def color(self, line, col, high):
        if "1" not in self.channels:
            return None
        red, ok = sample(self.channels["1"], line, col)
        near = red
        if "2" in self.channels:
            near, also = sample(self.channels["2"], line, col)
            ok &= also
        ok &= high > 0.03
        if ok.sum() < 2000:
            return None
        # As bright as if the sun stood equally high everywhere.
        dark = 12.0
        light = 1 / np.maximum(high, 0.09) ** 0.8
        red, near = (np.maximum(v - dark, 0) * light for v in (red, near))
        top = np.percentile(red[ok], 98.5)
        red, near = (np.clip(v / max(top, 1), 0, 1) ** 0.75 * 255 for v in (red, near))
        a = np.where(ok, smooth(high, 0.03, 0.10) * 255, 0)
        # Plants reflect more in the near infrared, water less, which would turn the sea violet.
        green = red + np.maximum((near - red) * 0.55, -4)
        return np.stack([red, green, red, a], -1).round().clip(0, 255).astype("u1")

    def clouds(self, line, col):
        name = next((k for k in ("5", "4", "6") if k in self.channels), None)
        if not name:
            return None
        v, ok = sample(self.channels[name], line, col)
        self.covered = ok.astype("f4")
        if ok.sum() < 2000:
            return None
        # Cold is dark. What is as warm as the warmest ground stays clear.
        cold, warm = np.percentile(v[ok], [1, 92])
        c = smooth(v, warm, min(cold, warm - 4)) if warm > cold else v * 0
        shade = 175 + 80 * c
        return np.stack([shade, shade, np.minimum(shade + 6, 255), np.where(ok, c * 240, 0)], -1).round().astype("u1")


def one(folder):
    """Writes the pictures of one pass; without any, map.json says so, and nobody tries again."""
    folder, result = Path(folder), {"version": 1, "layers": {}}
    try:
        p = Pass(folder)
        x0, y0, x1, y1 = p.corners()
        lat = geographic(0, (y0 + y1) / 2)[0]
        size = SIZE / (2 * math.pi * A * math.cos(math.radians(lat)))
        size = max(size, (x1 - x0) / MOST, (y1 - y0) / MOST)
        w, h = max(int((x1 - x0) / size), 1), max(int((y1 - y0) / size), 1)
        for name, im in zip(("color", "clouds"), p.draw(x0, y0, x1, y1, w, h)):
            if im is None:
                continue
            # Only the part with something in it.
            r, c = np.flatnonzero(im[..., 3].any(1)), np.flatnonzero(im[..., 3].any(0))
            if not len(r):
                continue
            im = im[r[0]:r[-1] + 1, c[0]:c[-1] + 1]
            north, west = geographic(x0 + c[0] * size, y0 + r[0] * size)
            south, east = geographic(x0 + (c[-1] + 1) * size, y0 + (r[-1] + 1) * size)
            Image.fromarray(im).save(folder / f"map-{name}.webp", quality=80, method=2)
            result["layers"][name] = {"file": f"map-{name}.webp", "bounds": [[round(south, 5), round(west, 5)], [round(north, 5), round(east, 5)]]}
        result["time"] = round(p.time * 1000)
    except Exception as e:  # noqa: BLE001 - a broken picture must not stop the others
        result["error"] = f"{type(e).__name__}: {e}"
    write(folder / "map.json", json.dumps(result).encode())
    return result


def write(path, data):
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


# Germany in the middle, from Sicily to the middle of Scandinavia.
NORTH, SOUTH, MIDDLE, WIDE = 63.5, 36.5, 10.4, 1500
SHAPES = Path("/usr/share/satdump/resources/maps/ne_10m_admin_0_countries.shp")


def borders(path):
    """Outlines of an ESRI shape file as lists of longitude and latitude."""
    b = path.read_bytes()
    i = 100
    while i + 12 <= len(b):
        n = struct.unpack(">i", b[i + 4:i + 8])[0] * 2
        r = b[i + 8:i + 8 + n]
        i += 8 + n
        if len(r) < 44 or struct.unpack("<i", r[:4])[0] not in (3, 5):
            continue
        parts, points = struct.unpack("<ii", r[36:44])
        at = list(struct.unpack(f"<{parts}i", r[44:44 + 4 * parts])) + [points]
        xy = np.frombuffer(r, "<f8", points * 2, 44 + 4 * parts).reshape(-1, 2)
        for a, e in zip(at, at[1:]):
            yield xy[a:e]


def europe(target, folders):
    from PIL import ImageDraw
    target = Path(target)
    y0, y1 = (float(mercator(np.array(v), np.array(0.0))[1]) for v in (NORTH, SOUTH))
    half = (y1 - y0) * 0.5
    x0, x1 = MIDDLE / 360 + 0.5 - half, MIDDLE / 360 + 0.5 + half
    layers = {"color": None, "clouds": None}
    used = {"color": [], "clouds": []}
    # The oldest first, so that newer ones cover it.
    passes = []
    for f in folders:
        try:
            passes.append(Pass(f))
        except Exception as e:  # noqa: BLE001
            print(f"{f}: {e}", file=sys.stderr)
    for p in sorted(passes, key=lambda p: p.time):
        for name, im in zip(layers, p.draw(x0, y0, x1, y1, WIDE, WIDE)):
            if im is None or not im[..., 3].any():
                continue
            if layers[name] is None:
                layers[name] = np.zeros((WIDE, WIDE, 4), "f4")
            a = im[..., 3:].astype("f4") / 255
            old = layers[name]
            if name == "clouds":
                # Clear sky of the newer picture also replaces older clouds.
                a = p.covered[..., None]
                old[...] = old * (1 - a) + im * a
            else:
                old[..., :3] = old[..., :3] * (1 - a) + im[..., :3] * a
                old[..., 3:] = np.maximum(old[..., 3:], a * 255)
            used[name].append(round(p.time * 1000))
    shapes = []
    if SHAPES.is_file():
        for xy in borders(SHAPES):
            if xy[:, 0].max() < -30 or xy[:, 0].min() > 60 or xy[:, 1].max() < 30:
                continue
            x, y = mercator(xy[:, 1], xy[:, 0])
            shapes.append(np.stack([(x - x0) / (x1 - x0) * WIDE, (y - y0) / (y1 - y0) * WIDE], 1))
    done = {}
    for name, im in layers.items():
        if im is None:
            continue
        back = Image.new("RGB", (WIDE, WIDE), (22, 34, 48))
        d = ImageDraw.Draw(back)
        for s in shapes:
            if len(s) > 2:
                d.polygon([tuple(q) for q in s], fill=(52, 68, 62))
        top = Image.fromarray(im.round().clip(0, 255).astype("u1"))
        back.paste(top, (0, 0), top)
        d = ImageDraw.Draw(back)
        for s in shapes:
            d.line([tuple(q) for q in s], fill=(255, 214, 92), width=1)
        tmp = target / f"europe-{name}.tmp"
        back.save(tmp, "JPEG", quality=88)
        tmp.replace(target / f"europe-{name}.jpg")
        done[name] = {"file": f"europe-{name}.jpg", "times": used[name]}
    write(target / "europe.json", json.dumps(done).encode())
    return done


if __name__ == "__main__":
    if sys.argv[1:2] == ["--europe"]:
        print(json.dumps(europe(sys.argv[2], sys.argv[3:])))
    else:
        for d in sys.argv[1:]:
            r = one(d)
            print(d, r.get("error") or ", ".join(r["layers"]) or "nothing")
