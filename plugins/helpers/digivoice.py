#!/usr/bin/env python3
"""Digital voice helper: tries DMR, D-Star, YSF and NXDN at the same time on one channel.

stdin:  complex float 32 at 48 kHz
stdout: one JSON object per line (--json), or frames of type (1 byte), length (4 bytes, little endian)
        and payload: type 1 is audio (16 bit, 8 kHz, mono), type 2 is JSON.

Needs python3-digiham and python3-csdr. Audio also needs a running codecserver with a driver for the
voice codec, which is not part of SDRdeck; without it only the identification works.
"""
import io
import json
import os
import pickle
import struct
import sys
import threading
import time

from digiham.ambe import Modes
from digiham.modules import (DcBlock, DigitalVoiceFilter, DmrDecoder, DstarDecoder, FskDemodulator, GfskDemodulator,
                             MbeSynthesizer, NarrowRrcFilter, NxdnDecoder, WideRrcFilter, YsfDecoder)
from pycsdr.modules import Agc, Buffer, FmDemod
from pycsdr.types import Format

AS_JSON = "--json" in sys.argv
lock = threading.Lock()


def send(kind, payload):
    with lock:
        if AS_JSON:
            if kind == 2:
                sys.stdout.write(payload.decode() + "\n")
                sys.stdout.flush()
        else:
            sys.stdout.buffer.write(struct.pack("<BI", kind, len(payload)) + payload)
            sys.stdout.buffer.flush()


def connect(stages, source):
    """Put a buffer behind every stage and return the last one."""
    for s in stages:
        s.setReader(source.getReader())
        source = Buffer(s.getOutputFormat())
        s.setWriter(source)
    return source


KEEP = []  # the native objects stop when they are collected
heard = {}
spoke = {}  # last time a mode yielded speech


def branch(name, fm, filt, slicer, decoder, mode):
    KEEP.append((filt, slicer, decoder))
    bits = connect([filt, slicer], fm)
    meta = Buffer(Format.CHAR)
    decoder.setMetaWriter(meta)
    voice = connect([decoder], bits)
    KEEP.append((bits, meta, voice))
    if not AS_JSON:
        try:
            agc = Agc(Format.SHORT)
            agc.setMaxGain(30)
            agc.setInitialGain(3)
            chain = [MbeSynthesizer(mode, ""), DigitalVoiceFilter(), agc]
            pcm = connect(chain, voice)
            KEEP.append((chain, pcm))
            threading.Thread(target=audio, args=(name, pcm.getReader()), daemon=True).start()
        except Exception as e:  # no codec server: identification still works
            send(2, json.dumps({"warning": "no voice codec", "detail": str(e)}).encode())
    threading.Thread(target=meta_loop, args=(name, meta.getReader()), daemon=True).start()


def audio(name, reader):
    while True:
        d = reader.read()
        if d is None:
            return
        # A false sync of another mode must not make noise: only modes with fresh metadata start to be heard.
        # Metadata only comes when something changes, so a long talk then goes on as long as speech flows.
        now = time.monotonic()
        if now - heard.get(name, -99) < 3 or now - spoke.get(name, -99) < 0.5:
            spoke[name] = now
            send(1, bytes(d))


def meta_loop(name, reader):
    while True:
        d = reader.read()
        if d is None:
            return
        # The library hands over pickled dictionaries, several at once if they come quickly.
        f = io.BytesIO(bytes(d))
        while f.tell() < len(f.getbuffer()):
            try:
                m = {k: v for k, v in pickle.load(f).items() if v not in (None, "")}
            except Exception:
                break
            if len(m) > 2 or "sync" in m:
                heard[name] = time.monotonic()
            m["system"] = name
            send(2, json.dumps(m).encode())


iq = Buffer(Format.COMPLEX_FLOAT)
demod, dc = FmDemod(), DcBlock()
fm = connect([demod, dc], iq)
branch("DMR", fm, WideRrcFilter(), GfskDemodulator(samplesPerSymbol=10), DmrDecoder(), Modes.DmrMode)
branch("D-Star", fm, WideRrcFilter(), FskDemodulator(samplesPerSymbol=10), DstarDecoder(), Modes.DStarMode)
branch("YSF", fm, WideRrcFilter(), GfskDemodulator(samplesPerSymbol=10), YsfDecoder(), Modes.YsfMode)
branch("NXDN", fm, NarrowRrcFilter(), GfskDemodulator(samplesPerSymbol=20), NxdnDecoder(), Modes.NxdnMode)
rest = b""
while True:
    d = sys.stdin.buffer.read1(65536)
    if not d:
        break
    rest += d
    n = len(rest) // 8 * 8
    iq.write(rest[:n])
    rest = rest[n:]
time.sleep(0.5)
sys.stdout.flush()
os._exit(0)
