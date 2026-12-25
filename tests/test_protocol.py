"""Unit tests for protocol frame-building primitives."""
from goqii.protocol import (
    crc,
    data_syn,
    get_varint,
    query,
    split_units,
    zigzag,
)


def test_crc():
    assert crc(b"\x55\x04\x02\x00\x02\x00\x00") == 0x5D  # computed by hand
    # sum mod 256 of the preceding bytes
    assert sum(b"\x01\x02\x03") & 0xFF == crc(b"\x01\x02\x03")


def test_query_frame_structure():
    q = query([0x55, 4, 0x02])  # steps query
    assert q[0] == 0x55
    assert q[1] == 4
    assert q[2] == 0x02
    assert q[7] == (sum(q[:7]) & 0xFF)       # trailing checksum of the 7-byte body
    assert (sum(q[:-1]) & 0xFF) == q[-1]      # also holds over the whole frame


def test_data_syn_structure():
    s = data_syn(1)
    assert s[0] == 0x55 and s[1] == 4 and s[2] == 1
    assert s[7] == 1                    # the syn index
    assert (sum(s[:-1]) & 0xFF) == s[-1]


def test_zigzag_roundtrip():
    # standard zigzag: encode(n) = (n<<1) ^ (n>>31); our decode is (v>>1) ^ -(v&1)
    def enc(n):
        return (n << 1) ^ (n >> 31)
    for v in [0, 1, -1, 2, -2, 10, -10, 500, -500, 65535]:
        assert zigzag(enc(v)) == v


def test_split_units():
    # two records separated by the fe marker
    blob = b"\x01\x02" + b"\xfe\xfe\xfe\xfe\xfe" + b"\x03\x04\x05"
    units = split_units(blob)
    assert units == [b"\x01\x02", b"\x03\x04\x05"]


def test_get_varint_single():
    # single byte: value 5 -> zigzag encodes as 10 = 0x0A
    idx, val = get_varint(b"\x0a", 0)
    assert val == 5
    assert idx == 0
