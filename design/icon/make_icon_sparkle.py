"""앱 아이콘(2026-12-09 꼴)을 코드로 그려 네 파일에 쓴다. `python design/icon/make_icon_sparkle.py <저장소 뿌리>`.

꼴: 둥근 파란 바탕(왼쪽 위 밝고 오른쪽 아래 짙다)에 흰 둥근 마름모, 오른쪽 위에 흰 네 갈래 반짝이.
반짝이 둘레는 바탕색으로 띄워 마름모와 겹치는 자리를 가른다. Rust 새 판(`atelier-rs/tools/make_icon.py`)에서
만든 아이콘을 사용자가 마음에 들어 해 이 앱으로 가져왔다(같은 그림, 둘레 여백만 이 앱 규격).

내는 것(옛 `make-icons.cjs apply`와 같은 자리·크기·여백):
- `build/icon.png` 1024, 여백 100 (mac·linux)
- `build/icon-win.png` 1024, 여백 24 (Windows 설치 파일·exe)
- `resources/icon.png` 512, 여백 24 (창·작업표시줄)
- `resources/icon-inverted.png` 512, 여백 24, 색 반전(짝수 프로필 구분용: 흰 바탕에 파란 그림)
"""
import math
import sys

import numpy as np
from PIL import Image

ROOT = sys.argv[1]
S = 2048
yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
u = xx / (S - 1)
v = yy / (S - 1)
C = S / 2


def hexc(h):
    h = h.lstrip("#")
    return np.array([int(h[i : i + 2], 16) for i in (0, 2, 4)], np.float32)


def cover(d, w=1.5):
    """부호 거리(안이 음수)를 덮임 0~1로."""
    return np.clip(0.5 - d / w, 0, 1)


def sd_round_box(px, py, hw, hh, r):
    qx = np.abs(px) - (hw - r)
    qy = np.abs(py) - (hh - r)
    return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r


def sd_diamond(cx, cy, half_diag, r):
    c = math.sqrt(0.5)
    rx = (xx - cx) * c + (yy - cy) * c
    ry = -(xx - cx) * c + (yy - cy) * c
    h = half_diag * c
    return sd_round_box(rx, ry, h, h, r)


def sd_star(cx, cy, radius, p=0.55):
    f = (np.abs(xx - cx) / radius) ** p + (np.abs(yy - cy) / radius) ** p
    return (f - 1.0) * radius * 0.45


def grad(c0, c1):
    t = np.clip((u + v) / 2, 0, 1)[..., None]
    return hexc(c0) * (1 - t) + hexc(c1) * t


def master(pad, inverted=False):
    """`pad`는 1024 기준 둘레 여백(px). 원본 그림은 여백 48에서 그렸고, 나머지는 그 비율로 줄이거나 늘린다."""
    half = C - 2 * pad
    k = half / 928.0
    white = np.full((S, S, 3), 255.0, np.float32)
    blue = grad("#5aa0ff", "#1e63dc")
    gap = grad("#4a92fb", "#2b72e8")
    if inverted:
        ground, ink, ring = white, blue, white
    else:
        ground, ink, ring = blue, white, gap
    rgb = ground.copy()
    alpha = cover(sd_round_box(xx - C, yy - C, half, half, 440 * k))

    def paint(color, mask):
        nonlocal rgb
        m = mask[..., None]
        rgb = color * m + rgb * (1 - m)

    paint(ink, cover(sd_diamond(C - 70 * k, C + 70 * k, 520 * k, 100 * k)))
    star = sd_star(C + 400 * k, C - 400 * k, 270 * k)
    paint(ring, cover(star - 50 * k))
    paint(ink, cover(star))
    arr = np.dstack([np.clip(rgb, 0, 255), alpha * 255]).astype(np.uint8)
    return Image.fromarray(arr, "RGBA")


def save(image, size, rel):
    image.resize((size, size), Image.LANCZOS).save(f"{ROOT}/{rel}")
    print("wrote", rel, size)


save(master(100), 1024, "build/icon.png")
win = master(24)
save(win, 1024, "build/icon-win.png")
save(win, 512, "resources/icon.png")
save(master(24, inverted=True), 512, "resources/icon-inverted.png")
