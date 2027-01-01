"""Circuits that float in space: a closed lap drawn by hand, with no maps and no network. The app draws the world around it."""

import json
from pathlib import Path

import numpy as np
from scipy.interpolate import CubicSpline
from scipy.ndimage import gaussian_filter1d

from . import container
from .package import VERSION, climb

LAYOUTS = Path(__file__).parent / "layouts"
STEP, MARGIN = 2.0, 400.0
FADE = 14  # m: how gently one slope blends into the next
CLEARANCE = 6.0  # m between two levels of the road where they cross: rider, camera and the thickness of the road


class LayoutError(ValueError):
    pass


def _knots(items):
    """Control points, and what each one announces: slope, wave, gate or rail from there on."""
    points, notes = [], []
    for q in items:
        if isinstance(q, list):
            points.append(q)
        elif "helix" in q:
            h = q["helix"]
            n = max(2, round(abs(h["turns"]) * 12))
            a = np.radians(h["from"] + np.linspace(0, 360 * h["turns"], n + 1))
            notes.append((len(points), q))
            points += np.c_[h["center"][0] + h["radius"] * np.cos(a), h["center"][1] + h["radius"] * np.sin(a)].tolist()
            if "then" in q:  # the slope on leaving it
                notes.append((len(points) - 1, {"slope": q["then"]}))
        else:
            notes.append((len(points), q))
            points.append(q["p"])
    return np.array(points, float), notes


def _lap(points):
    """Smooth closed curve every STEP meters, and the meter of each control point."""
    p = np.r_[points, points[:1]]
    u = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T) ** 0.75)]
    v = np.unique(np.r_[np.linspace(0, u[-1], 40000), u])
    f = CubicSpline(u, p, bc_type="periodic")(v)
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(f, axis=0).T))]
    n = round(s[-1] / STEP)
    m = np.arange(n) * s[-1] / n
    return np.c_[np.interp(m, s, f[:, 0]), np.interp(m, s, f[:, 1])], float(s[-1]), np.interp(u[:-1], v, s)


def _slopes(m, length, notes, at):
    """Slope in % at each point. A stretch with `null` takes whatever is needed for the lap to end at the height it started."""
    marks = [(at[i], q) for i, q in notes if "slope" in q]
    if not marks or marks[0][0] > 0:
        raise LayoutError("The first point has to say its slope")
    g, closes = np.zeros(len(m)), np.zeros(len(m), bool)
    for (a, q), b in zip(marks, [*(x for x, _ in marks[1:]), length]):
        r = (m >= a) & (m < b)
        if q["slope"] is None:
            closes |= r
            continue
        g[r] = q["slope"]
        if "wave" in q:
            height, times = q["wave"]
            g[r] += height * np.sin((m[r] - a) / (b - a) * 2 * np.pi * times)
    if not closes.any():
        raise LayoutError("One stretch has to leave its slope as null, to close the lap")
    g[closes] = -g.sum() / closes.sum()
    g = gaussian_filter1d(g, FADE / (length / len(m)), mode="wrap")
    return g - g.mean()


def clearance(p, z, length, near):
    """Smallest height difference between two stretches of road that cross."""
    m, least = np.arange(len(p)) * length / len(p), np.inf
    for i in range(0, len(p), 2):
        d = np.abs(m - m[i])
        c = (np.minimum(d, length - d) > 60) & (np.hypot(*(p - p[i]).T) < near)
        if c.any():
            least = min(least, np.abs(z[c] - z[i]).min())
    return float(least)


def build(layout: dict, name: str = "") -> bytes:
    points, notes = _knots(layout["points"])
    p, length, at = _lap(points)
    n, laps, width = len(p), layout.get("laps", 2), layout["width"]
    if laps < 2:
        raise LayoutError("At least two laps are needed: the seam is drawn with what comes before and after it")
    step = length / n
    m = np.arange(n) * step
    g = _slopes(m, length, notes, at)
    z = np.cumsum(g) * step / 100
    z += layout.get("base", 100) - z.min()
    if (c := clearance(p, z, length, width + 2)) < CLEARANCE:
        raise LayoutError(f"Two stretches cross only {c:.1f} m apart: at least {CLEARANCE:.0f} are needed")
    x0, y0 = p.min(0) - MARGIN
    w, h = np.ceil((np.ptp(p, axis=0) + 2 * MARGIN) / 500) * 500
    place = lambda x, y, high: [round(float(v), 2) for v in (x - x0, high, h - (y - y0))]
    height_at = lambda s: float(np.interp(s, np.r_[m, length], np.r_[z, z[0]]))

    def from_here(key, end=length):
        marks = [(float(at[i]), q[key]) for i, q in notes if key in q]
        return [{"start": round(a, 1), "until": round(b, 1), "kind": k} for (a, k), b in zip(marks, [*(x for x, _ in marks[1:]), end])]

    for b in layout.get("bodies", []):
        if b["kind"] not in ("comet", "star", "neon") or not ("height" in b or "level" in b):
            raise LayoutError(f"A body has to be a comet, a star or a neon sign, with a height or a level: {b}")
    bodies = [
        {"kind": b["kind"], "p": place(*b["p"], b["height"] if "height" in b else height_at(at[b["level"]])), "r": b["r"]}
        | ({"figure": b["figure"]} if "figure" in b else {})
        for b in layout.get("bodies", [])
    ]
    e = np.c_[p[:, 0] - x0, z, h - (p[:, 1] - y0), g, np.full(n, width)]
    e = np.r_[np.tile(e, (laps, 1)), e[:1]]
    data = {
        "version": VERSION,
        "id": layout["id"],
        "name": name or layout["name"],
        "attribution": "",
        "extent": round(length * laps, 1),
        "climbGain": round(climb(e[:, 1])),
        "frame": {"width": float(w), "high": float(h), "side": 500},
        "chunks": [],
        "step": step,
        "background": {"step": 100, "columns": 0, "rows": 0},
        "segments": None,
        "references": [],
        "ride": {"date": "", "ftp": None, "maxHeartRate": None, "weight": None},
        "world": {
            "kind": "space",
            **({"look": layout["look"]} if "look" in layout else {}),
            "lap": round(length, 3),
            "gates": [{"m": round(float(at[i]), 1), "kind": q["gate"]} for i, q in notes if "gate" in q],
            "rails": [r for r in from_here("rail") if r["kind"]],
            "prizes": [round(float(at[i]), 1) for i, q in notes if q.get("prizes")],
            "bodies": bodies,
        },
    }
    return container.write(
        {
            "route.json": json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(),
            "centerline.f32": e.astype("<f4").tobytes(),
        }
    )


def create(source: Path, destination: Path, name: str = "") -> Path:
    layout = json.loads(source.read_text())
    destination.mkdir(parents=True, exist_ok=True)
    f = destination / f"{layout['id']}.route"
    b = build(layout, name)
    if f.exists() and (cover := container.read(f.read_bytes()).get("cover.webp")):
        b = container.write({**container.read(b), "cover.webp": cover})
    f.write_bytes(b)
    return f
