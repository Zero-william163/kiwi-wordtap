"""Generate a simple original PNG mark using Python stdlib, no image dependencies."""
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'extension/icons'
ROOT.mkdir(parents=True, exist_ok=True)


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)


def icon(size):
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            xx, yy = x / size * 100, y / size * 100
            colour = (40, 91, 196, 255)
            # Two facing book leaves and a small reading dot.
            if (19 <= xx <= 46 and 26 <= yy <= 67) or (52 <= xx <= 79 and 26 <= yy <= 67):
                colour = (244, 248, 255, 255)
            if (24 <= xx <= 41 or 57 <= xx <= 74) and (yy // 8 in [4, 5, 6]):
                colour = (167, 196, 255, 255)
            if (xx - 72) ** 2 + (yy - 76) ** 2 < 6 ** 2:
                colour = (136, 221, 219, 255)
            row.extend(colour)
        rows.append(bytes(row))
    raw = b''.join(rows)
    header = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


for pixels in [48, 128]:
    (ROOT / f'icon{pixels}.png').write_bytes(icon(pixels))
print('Generated original 48px and 128px PNG icons')
