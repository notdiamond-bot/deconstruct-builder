"""Shared helpers for reading Top Shot's public recipe CDN.

Everything here is a plain HTTPS GET against assets.nbatopshot.com, which
serves recipes, Sindri docs and .glb models publicly (CORS *). A .glb's
JSON header is fetched by byte range, so indexing never downloads a model.
"""
import json
import os
import struct
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
EDITIONS = os.path.join(HERE, 'data', 'editions.json')
CDN = 'https://assets.nbatopshot.com/recipes'
UA = {'User-Agent': 'Mozilla/5.0', 'Referer': 'https://nbatopshot.com/'}


def get(url, rng=None):
    """Bytes at url (optionally a byte range), or None on any failure."""
    h = dict(UA)
    if rng:
        h['Range'] = rng
    try:
        return urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=40).read()
    except (urllib.error.HTTPError, Exception):
        return None


def glb_header(url):
    """The .glb's JSON chunk, fetched by range: the header is the first chunk."""
    head = get(url, 'bytes=0-19')
    if not head or head[:4] != b'glTF':
        return None
    clen = struct.unpack('<I', head[12:16])[0]
    body = get(url, f'bytes=20-{20 + clen - 1}')
    return json.loads(body) if body else None


def folder(slug, sub, play):
    """A play's recipe folder. Parallels (sub ≠ '') have their own folder."""
    return f'{CDN}/{slug}/{sub}/{play}' if sub else f'{CDN}/{slug}/{play}'


def editions():
    """Series 7+ editions that have a play uuid (the ones with Sindri models)."""
    return json.load(open(EDITIONS))['editions']
