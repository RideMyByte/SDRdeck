"""Tells received text from the random characters that noise gives."""
import re

# Between its reports the German weather service repeats RYRY, its call signs and its frequencies.
LOOP = re.compile(r"(?:RY){4,}|C[A-Z] C[A-Z] C[A-Z]\s+DE\b|\bDE DD[HK]\d|KHZ.*KHZ")
ROW = re.compile(r"\b[A-Z]{2} ?\d{1,2}\. ?\d{2}Z")
GROUP = re.compile(r"(?<!\S)(?:\d{5}|[A-Z]{4}\d{0,2})(?!\S)")


def plausible(t):
    """Language has words of normal length and mostly letters; weather services also send tables and code."""
    words = re.findall(r"[A-Za-z0-9/+.,:-]+", t)
    if len(words) < 4:
        return False
    odd = sum(not (c.isalnum() or c in " .,:-/+()'?=\n\r\"") for c in t) / len(t)
    # Rows of a forecast hardly have vowels: "FR 25. 00Z: SW-W 5 1 M". Noise never gives three of them.
    if odd < 0.15 and (len(ROW.findall(t)) >= 3 or sum(len(g) == 5 and g.isdigit() for g in GROUP.findall(t)) >= max(8, len(words) / 2)):
        return True
    vowels = sum(c in "aeiouAEIOU" for c in t) / max(1, sum(c.isalpha() for c in t))
    mean = sum(map(len, words)) / len(words)
    # Eight letters make up two thirds of English or German, but less than a third of random ones.
    letters = [c for c in t.upper() if "A" <= c <= "Z"]
    common = sum(c in "ETAOINSR" for c in letters) / max(1, len(letters))
    return odd < 0.08 and 2 < mean < 9 and (0.2 < vowels < 0.6 and common > 0.45 or sum(c.isdigit() for c in t) > len(t) / 3)


def without_loop(t):
    """The text without the lines of the loop, and the call signs that were in it."""
    lines = t.split("\n")
    loop = [bool(LOOP.search(l)) for l in lines]
    calls = re.findall(r"\bDD[HK]\d\b", "\n".join(l for l, x in zip(lines, loop) if x)) if sum(loop) >= 3 else []
    return "\n".join(l for l, x in zip(lines, loop) if not x), sorted(set(calls))
