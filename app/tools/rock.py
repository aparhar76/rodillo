"""Draws the app's rock face (`public/tex/rock.webp`): fractured limestone, seamless on all four sides.

Red and green carry the slope of the relief (normal map, 0.5 = flat) and blue the tone: dark in the cracks, light on the edges.
Everything comes from code, with no photos or licenses. Usage: uv run app/tools/rock.py [preview.jpg]
"""

# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow", "numpy", "scipy"]
# ///
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

OUTPUT = Path(__file__).resolve().parents[1] / "public/tex/rock.webp"
N = 1024
rng = np.random.default_rng(11)


def noise(beta, low=1, high=N // 2):
    """Seamless noise with a power spectrum 1/f^beta, from 0 mean and unit deviation."""
    f = np.hypot(np.fft.fftfreq(N)[:, None], np.fft.rfftfreq(N)[None]) * N
    keep = (f >= low) & (f <= high)
    spectrum = np.where(keep, 1 / np.maximum(f, 1) ** (beta / 2), 0) * np.exp(2j * np.pi * rng.random(f.shape))
    z = np.fft.irfft2(spectrum, (N, N))
    return (z - z.mean()) / z.std()


def blocks(count, stretch, warp, tilt):
    """Broken blocks: each one is a plane with its own tilt. Returns the height and the distance to the nearest crack, in pixels."""
    p = rng.random((count, 2)) * N
    p9 = np.concatenate([p + [i * N, j * N] for i in (-1, 0, 1) for j in (-1, 0, 1)])
    v, u = np.mgrid[0:N, 0:N].astype("float32")
    wu, wv = noise(3.2, 2, 60) * warp, noise(3.2, 2, 60) * warp
    q = np.stack([v + wv, u + wu], -1).reshape(-1, 2)
    scale = np.array([stretch, 1.0])  # blocks wider than tall, as in bedded limestone
    d, i = cKDTree(p9 * scale).query(q * scale, k=2, workers=-1)
    a, b = i[:, 0], i[:, 1]
    crack = (d[:, 1] ** 2 - d[:, 0] ** 2) / (2 * np.linalg.norm((p9[a] - p9[b]) * scale, axis=1))
    slope, level = rng.normal(0, tilt, (count, 2)), rng.normal(0, 1, count)
    k, r = a % count, q - p9[a]
    size = N / np.sqrt(count)
    height = (slope[k] * r).sum(1) + level[k] * size * 0.10
    return height.reshape(N, N), crack.reshape(N, N)


def draw():
    big, c1 = blocks(38, 1.7, 13, 0.42)
    mid, c2 = blocks(260, 1.5, 6, 0.38)
    small, c3 = blocks(1900, 1.3, 3, 0.30)
    z = big + mid + small * 0.8 + noise(2.4, 8) * 1.6
    for c, depth, width in ((c1, 11, 5.0), (c2, 5, 2.6), (c3, 1.6, 1.4)):
        z -= depth * np.exp(-((c / width) ** 2)) * np.clip(0.45 + 0.65 * noise(2.5, 2, 20), 0, 1.5)
    z = ndi.gaussian_filter(z, 0.7, mode="wrap")
    dx, dy = (np.roll(z, -1, 1) - np.roll(z, 1, 1)) / 2, (np.roll(z, -1, 0) - np.roll(z, 1, 0)) / 2
    length = np.sqrt(dx**2 + dy**2 + 1.0)
    cavity = sum((z - ndi.gaussian_filter(z, s, mode="wrap")) / s for s in (3, 9, 27))
    tone = 0.58 + 0.10 * np.tanh(cavity * 0.9) * 2 + 0.045 * noise(2.2, 3) + 0.03 * noise(1.0, 60)
    tone -= 0.22 * np.exp(-((c1 / 3.0) ** 2)) + 0.12 * np.exp(-((c2 / 1.8) ** 2))
    return np.clip(np.stack([0.5 - 0.5 * dx / length, 0.5 + 0.5 * dy / length, tone], -1), 0, 1)


if __name__ == "__main__":
    t = draw()
    Image.fromarray((t * 255).round().astype("uint8")).save(OUTPUT, quality=88, method=6)
    print(f"{OUTPUT.name}: {OUTPUT.stat().st_size / 1024:.0f} KB")
    if len(sys.argv) > 1:
        n = np.dstack([t[..., 0] * 2 - 1, t[..., 1] * 2 - 1])
        light = np.clip(0.55 * np.sqrt(np.clip(1 - (n**2).sum(-1), 0, 1)) - 0.55 * n[..., 0] + 0.5 * n[..., 1] * 1.0, 0.05, 1.4)
        lit = np.clip((light + 0.2) * t[..., 2] * 1.3, 0, 1) ** (1 / 2.2)
        Image.fromarray((np.tile(lit, (1, 2)) * 255).astype("uint8")).save(sys.argv[1], quality=90)
