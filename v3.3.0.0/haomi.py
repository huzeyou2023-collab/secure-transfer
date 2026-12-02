"""豪密层 v2：一表一用，按册轮换。与 TypeScript 版 haomi.ts 同构。"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import time

B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
BLOCK = 128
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
    def __init__(self, path):
        self.path = path
        self.data = {"seen": {}}
        try:
            with open(path, "r", encoding="utf-8") as f:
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
        own = self.data.get("own")
        span = own.get("span", 256) if own else 0
        if not own or own["i"] + span / 2 >= span:
            own = {"id": secrets.token_hex(8), "seed": secrets.token_hex(32),
                   "g": 0, "i": 0, "span": 256 + secrets.randbelow(257), "last": time.time()}
            self.data["own"] = own
            self.data["seen"] = {}
            self.save()
        return dict(own)

    def advance(self):
        own = self.data["own"]
        own["i"] += 1
        own["last"] = time.time()
        if own["i"] >= own["span"] / 2:
            own["g"] += 1
            own["i"] = 0
            own["span"] = 256 + secrets.randbelow(257)
        self.save()
        return dict(own)

    def seen(self, book_id, g, i, span):
        s = self.data["seen"].get(book_id) or {}
        s.update({"g": g, "i": i, "span": span, "last": time.time()})
        self.data["seen"][book_id] = s
        self.save()

    def status(self):
        own = self.data.get("own")
        if not own:
            return {"remaining": 0, "span": 0, "stale": False}
        return {"remaining": max(0, own["span"] - own["i"]), "span": own["span"],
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


def encipher(text: str, book: dict, vault: Vault) -> str:
    seed = bytes.fromhex(book["seed"])
    own = vault.data.get("own")
    is_own = bool(own and own["id"] == book["id"])
    span = book.get("span") or 256
    g = book.get("g") or 0
    idx = own["i"] if is_own else int(book.get("i") if book.get("i") is not None else span // 2)
    if not is_own and idx < span // 2:
        idx = span // 2
    key = _table_key(seed, g, idx)
    pad, body = _seal(text, _alpha(key), key[:16].hex())
    if is_own:
        vault.advance()
    else:
        vault.seen(book["id"], g, idx + 1, span)
    return f"H2.{book['id']}.{_b36(g)}.{_b36(idx)}.{_b36(pad)}.{body}"


def decipher(cipher: str, book: dict, vault: Vault) -> str:
    if cipher.startswith("H2."):
        p = cipher.split(".")
        if len(p) != 6:
            raise ValueError("无效的豪密密文")
        key = _table_key(bytes.fromhex(book["seed"]), int(p[2], 36), int(p[3], 36))
        text = _unseal(p[5], int(p[4], 36), _alpha(key), key[:16].hex())
        vault.seen(p[1], int(p[2], 36), int(p[3], 36), book.get("span") or 256)
        return text
    dot = cipher.find(".")
    if dot < 0:
        raise ValueError("无效的豪密密文")
    return _unseal(cipher[dot + 1:], int(cipher[:dot], 36), book["alpha"], book["seed"])
