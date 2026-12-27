import gzip, importlib.util, struct, tempfile, unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("basemap", Path(__file__).parent.parent / "plugins/helpers/basemap.py")
basemap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(basemap)


def archive(tiles):
    """A small world map: tile number to content, with leaves."""
    data, entries, at = b"", [], {}
    for t, b in sorted(tiles.items()):
        if b not in at:
            at[b] = len(data)
            data += b
        entries.append((t, at[b], len(b), 1))
    leaves, top = b"", []
    for i in range(0, len(entries), 500):
        b = basemap.write_directory(entries[i:i + 500])
        top.append((entries[i][0], len(leaves), len(b), 0))
        leaves += b
    root, meta = basemap.write_directory(top), gzip.compress(b"{}")
    o = 127 + len(root)
    head = b"PMTiles\x03" + struct.pack("<11Q", 127, len(root), o, len(meta), o + len(meta), len(leaves), o + len(meta) + len(leaves), len(data), 0, 0, 0) + bytes([1, 2, 2, 1, 0, 15]) + bytes(25)
    return head + root + meta + leaves + data


def read(b, t):
    root_o, root_n, _, _, leaf_o, _, data_o = struct.unpack("<7Q", b[8:64])
    e = basemap.find(basemap.read_directory(b[root_o:root_o + root_n]), t)
    if e and e[3] == 0:
        e = basemap.find(basemap.read_directory(b[leaf_o + e[1]:leaf_o + e[1] + e[2]]), t)
    return e and b[data_o + e[1]:data_o + e[1] + e[2]]


class Map(unittest.TestCase):
    def test_numbers_of_tiles(self):
        # From the specification of the format.
        for z, x, y, t in ((0, 0, 0, 0), (1, 0, 0, 1), (1, 0, 1, 2), (1, 1, 1, 3), (1, 1, 0, 4), (2, 0, 0, 5), (12, 3423, 1763, 19078479)):
            self.assertEqual(basemap.tile_id(z, x, y), t)
        self.assertEqual(len({basemap.tile_id(5, x, y) for x in range(32) for y in range(32)}), 1024)

    def test_directories(self):
        e = [(0, 0, 10, 1), (1, 10, 300, 5), (9, 5, 7, 1), (70000, 12, 1, 0)]
        self.assertEqual(basemap.read_directory(basemap.write_directory(e)), e)
        self.assertEqual(basemap.find(e, 5), e[1])
        self.assertIsNone(basemap.find(e, 6))

    def test_an_area_is_cut_out(self):
        near = basemap.wanted(51.0, 7.0, 25)
        far = basemap.tile_id(14, *(int(v) for v in basemap.place(14, 48.0, 11.0)))
        self.assertNotIn(far, near)
        # The sea is the same everywhere.
        world = {t: b"sea" if t % 3 else b"tile %d" % t for t in near} | {far: b"far away"}
        b = archive(world)
        with tempfile.TemporaryDirectory() as d:
            f, seen = Path(d) / "map", []
            r = basemap.extract(lambda o, n: b[o:o + n], 51.0, 7.0, 25, f, lambda *a: seen.append(a), spare=0)
            out = f.read_bytes()
            self.assertEqual([p.name for p in Path(d).iterdir()], ["map"])
            with self.assertRaises(basemap.Failed):
                basemap.extract(lambda o, n: b[o:o + n], 51.0, 7.0, 25, f, most=10)
        self.assertEqual((r["detail"], r["bytes"], seen[-1][0]), (14, len(out), seen[-1][1]))
        for t in near[::7] + near[-3:]:
            self.assertEqual(read(out, t), world[t], t)
        self.assertIsNone(read(out, far))
        self.assertEqual(out[100:102], bytes([0, 14]))


if __name__ == "__main__":
    unittest.main()
