"""豪密层 v2：一表一用，按册轮换。与 TypeScript 版 haomi.ts 同构。"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time

B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
BLOCK = 128
TABLE_CHARS = BLOCK
PLAIN_PREFIX = "H2P."
LOW = 64
STALE = 7 * 86400


def _b32e(buf: bytes) -> str:
    bits = value = 0
    out = []
    for byte in buf:
        value = (value << 8) | byte
        bits += 8
        while bits >= 5:
            out.append(B32[(value >> (bits - 5)) & 31])
            bits -= 5
        value &= (1 << bits) - 1
    if bits:
        out.append(B32[(value << (5 - bits)) & 31])
    return "".join(out)


def _b32d(s: str) -> bytes:
    bits = value = 0
    out = bytearray()
    for ch in s:
        idx = B32.find(ch)
        if idx < 0:
            continue
        value = (value << 5) | idx
        bits += 5
        if bits >= 8:
            out.append((value >> (bits - 8)) & 255)
            bits -= 8
            value &= (1 << bits) - 1
    return bytes(out)


def _stream(key: bytes):
    buf = key
    off = 0

    def nxt():
        nonlocal buf, off
        if off + 4 > len(buf):
            buf = hashlib.sha256(buf).digest()
            off = 0
        v = int.from_bytes(buf[off:off + 4], "big")
        off += 4
        return v
    return nxt


def _table_key(seed: bytes, g: int, i: int) -> bytes:
    return hmac.new(seed, f"haomi/v2/{g}/{i}".encode(), hashlib.sha256).digest()


def _alpha(key: bytes) -> str:
    arr = list(B32)
    rnd = _stream(key)
    for i in range(len(arr) - 1, 0, -1):
        j = rnd() % (i + 1)
        arr[i], arr[j] = arr[j], arr[i]
    return "".join(arr)


def _prng(seed: str, block: int):
    h = hashlib.sha256((seed + ":" + str(block)).encode()).digest()
    a = int.from_bytes(h[:4], "little")

    def nxt():
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((a ^ (a >> 15)) * (1 | a)) & 0xFFFFFFFF
        t = ((t + ((t ^ (t >> 7)) * (61 | t))) ^ t) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296
    return nxt


def _seal(text: str, alpha: str, shuf: str):
    s = "".join(alpha[B32.index(ch)] for ch in _b32e(text.encode()))
    pad = (BLOCK - len(s) % BLOCK) % BLOCK
    s += B32[0] * pad
    body = []
    for b in range(0, len(s), BLOCK):
        block = list(s[b:b + BLOCK])
        rnd = _prng(shuf, b // BLOCK)
        for i in range(len(block) - 1, 0, -1):
            j = int(rnd() * (i + 1))
            block[i], block[j] = block[j], block[i]
        body.append("".join(block))
    return pad, "".join(body)


def _unseal(body: str, pad: int, alpha: str, shuf: str) -> str:
    out = []
    for b in range(0, len(body), BLOCK):
        block = list(body[b:b + BLOCK])
        rnd = _prng(shuf, b // BLOCK)
        swaps = []
        for i in range(len(block) - 1, 0, -1):
            swaps.append((i, int(rnd() * (i + 1))))
        for i, j in reversed(swaps):
            block[i], block[j] = block[j], block[i]
        out.append("".join(block))
    s = "".join(out)
    if pad:
        s = s[:-pad]
    return _b32d("".join(B32[alpha.index(ch)] for ch in s)).decode("utf-8", "replace")


class Vault:
    _lock = threading.Lock()

    def __init__(self, path):
        self.path = path
        self.data = {"seen": {}}
        self.reload()

    def reload(self):
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                v = json.load(f)
            if isinstance(v.get("seen"), dict):
                self.data = v
        except Exception:
            pass

    def save(self):
        try:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            with open(self.path, "w", encoding="utf-8") as f:
                json.dump(self.data, f)
        except Exception:
            pass

    def own(self):
        with Vault._lock:
            self.reload()
            own = self.data.get("own")
            if not own:
                own = {"id": secrets.token_hex(8), "seed": secrets.token_hex(32),
                       "g": 0, "i": 0, "span": 256 + secrets.randbelow(257), "last": time.time()}
                self.data["own"] = own
                self.save()
            return dict(own)

    def advance(self):
        own = self.data["own"]
        own["i"] += 1
        own["last"] = time.time()
        if own["i"] >= own["span"] // 2:
            own["g"] += 1
            own["i"] = 0
        self.save()
        return dict(own)

    def seen(self, book_id, g, i, span):
        s = self.data["seen"].get(book_id) or {}
        s.update({"g": g, "i": i, "span": span, "last": time.time()})
        self.data["seen"][book_id] = s
        self.save()

    def status(self):
        with Vault._lock:
            self.reload()
            own = self.data.get("own")
            if not own:
                return {"remaining": 0, "span": 0, "stale": False}
            half = own["span"] // 2
            return {"remaining": max(0, half - own["i"]), "span": half,
                    "stale": time.time() - own["last"] > STALE}


def _b36(n: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    if n == 0:
        return "0"
    out = []
    while n:
        n, r = divmod(n, 36)
        out.append(digits[r])
    return "".join(reversed(out))


def fits_table(text: str) -> bool:
    return len(_b32e(text.encode("utf-8"))) <= TABLE_CHARS


def encipher(text: str, book: dict, vault: Vault) -> str:
    if not fits_table(text):
        return PLAIN_PREFIX + text
    with Vault._lock:
        vault.reload()
        return _encipher(text, book, vault)


def _encipher(text: str, book: dict, vault: Vault) -> str:
    seed = bytes.fromhex(book["seed"])
    own = vault.data.get("own")
    is_own = bool(own and own["id"] == book["id"])
    span = book.get("span") or 256
    half = span // 2
    if is_own:
        g = own["g"]
        idx = own["i"]
    else:
        seen = vault.data.get("seen", {}).get(book["id"]) or {}
        g = max(book.get("g") or 0, seen.get("g", 0))
        idx = max(book.get("i") if book.get("i") is not None else half,
                  seen.get("i", half), half)
        if idx >= span:
            g += 1
            idx = half
    key = _table_key(seed, g, idx)
    pad, body = _seal(text, _alpha(key), key[:16].hex())
    if is_own:
        vault.advance()
    else:
        ng, ni = g, idx + 1
        if ni >= span:
            ng += 1
            ni = half
        vault.seen(book["id"], ng, ni, span)
    return f"H2.{book['id']}.{_b36(g)}.{_b36(idx)}.{_b36(pad)}.{body}"


def decipher(cipher: str, book: dict, vault: Vault) -> str:
    if cipher.startswith(PLAIN_PREFIX):
        return cipher[len(PLAIN_PREFIX):]
    if cipher.startswith("H2."):
        p = cipher.split(".")
        if len(p) != 6:
            raise ValueError("无效的豪密密文")
        key = _table_key(bytes.fromhex(book["seed"]), int(p[2], 36), int(p[3], 36))
        return _unseal(p[5], int(p[4], 36), _alpha(key), key[:16].hex())
    dot = cipher.find(".")
    if dot < 0:
        raise ValueError("无效的豪密密文")
    return _unseal(cipher[dot + 1:], int(cipher[:dot], 36), book["alpha"], book["seed"])
