"""Reads a FIT or GPX ride, removes stops and trims the ends. No network."""

import struct
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

MOVING_SPEED = 1.0  # m/s: below this counts as stopped
GAP = 10  # s without power that are no longer interpolated
NO_POWER = "No power data: this route will use fixed watts and real slope"
SEMI = 180 / 2**31
FIT_EPOCH = 631065600
SEARCH_RADIUS = 6371008.8


class RideError(Exception):
    """Failure that is shown to the person as is."""


@dataclass
class Ride:
    date: str
    t: np.ndarray  # s moving
    d: np.ndarray  # cumulative m, from 0
    lonlat: np.ndarray  # n x 2
    alt: np.ndarray | None
    watts: np.ndarray | None
    has_times: bool = True
    ftp: int | None = None
    max_heart_rate: int | None = None
    weight: float | None = None
    notices: list[str] = field(default_factory=list)

    @property
    def extent(self) -> float:
        return float(self.d[-1])


# ---------- FIT ----------

_TYPES = {
    0: ("B", 0xFF),
    1: ("b", 0x7F),
    2: ("B", 0xFF),
    0x83: ("h", 0x7FFF),
    0x84: ("H", 0xFFFF),
    0x85: ("i", 0x7FFFFFFF),
    0x86: ("I", 0xFFFFFFFF),
    0x88: ("f", None),
    0x89: ("d", None),
    0x0A: ("B", 0),
    0x8B: ("H", 0),
    0x8C: ("I", 0),
    0x0D: ("B", 0xFF),
    0x8E: ("q", 0x7FFFFFFFFFFFFFFF),
    0x8F: ("Q", 0xFFFFFFFFFFFFFFFF),
    0x90: ("Q", 0),
}
_CRC = (0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400)


def fit_crc(b: bytes) -> int:
    c = 0
    for x in b:
        for n in (x & 15, x >> 4):
            c = (c >> 4) ^ _CRC[c & 15] ^ _CRC[n]
    return c


def fit_messages(b: bytes) -> dict[int, list[dict]]:
    """Messages by global number, with the fields present by their number. No scales or text."""
    if len(b) < 14 or b[8:12] != b".FIT":
        raise RideError("The file is damaged")
    head_bytes, extent = b[0], struct.unpack_from("<I", b, 4)[0]
    finale = head_bytes + extent
    if finale + 2 > len(b) or fit_crc(b[:finale]) != struct.unpack_from("<H", b, finale)[0]:
        raise RideError("The file is damaged")
    defs, out, last_timestamp = {}, {}, 0
    i = head_bytes
    try:
        while i < finale:
            c = b[i]
            i += 1
            if c & 0x40 and not c & 0x80:
                e = ">" if b[i + 1] else "<"
                num, k = struct.unpack_from(e + "H", b, i + 2)[0], b[i + 4]
                i += 5
                fields = [tuple(b[i + 3 * j : i + 3 * j + 3]) for j in range(k)]
                i += 3 * k
                extra = 0
                if c & 0x20:
                    k = b[i]
                    extra = sum(b[i + 2 + 3 * j] for j in range(k))
                    i += 1 + 3 * k
                defs[c & 15] = (e, num, fields, extra)
                continue
            e, num, fields, extra = defs[(c >> 5) & 3 if c & 0x80 else c & 15]
            m = {}
            for n, size, kind in fields:
                if kind in _TYPES:
                    f, nil = _TYPES[kind]
                    v = [x for x in struct.unpack_from(e + f * (size // struct.calcsize(f)), b, i) if x != nil]
                    if v:
                        m[n] = v[0] if len(v) == 1 else v
                i += size
            i += extra
            if c & 0x80:  # compressed timestamp header
                last_timestamp += ((c & 31) - (last_timestamp & 31)) & 31
                m[253] = last_timestamp
            last_timestamp = m.get(253, last_timestamp)
            out.setdefault(num, []).append(m)
    except (KeyError, IndexError, struct.error) as x:
        raise RideError("The file is damaged") from x
    return out


def _read_fit(b: bytes):
    m = fit_messages(b)
    r = [x for x in m.get(20, []) if 0 in x and 1 in x and 253 in x]
    if len(r) < 2:
        raise RideError("The ride has no GPS track")
    col = lambda *n: np.array([next((x[k] for k in n if k in x), np.nan) for x in r], float)
    t = col(253)
    lonlat = np.stack([col(1), col(0)], 1) * SEMI
    d, v, alt = col(5) / 100, col(73, 6) / 1000, col(78, 2) / 5 - 500
    if np.isnan(d).any():
        d = _distances(lonlat)
    if np.isnan(v).any():
        v = _speed(t, d)
    w = col(7)
    one = lambda n, c: next((x[c] for x in m.get(n, []) if c in x), None)
    weight = one(3, 4)
    return dict(
        t=t,
        d=d,
        v=v,
        lonlat=lonlat,
        alt=None if np.isnan(alt).any() else alt,
        w=None if np.isnan(w).all() else w,
        date=datetime.fromtimestamp(t[0] + FIT_EPOCH, timezone.utc).date().isoformat(),
        has_times=True,
        ftp=one(7, 3),
        max_heart_rate=one(3, 11),
        weight=weight / 10 if weight else None,
    )


# ---------- GPX ----------


def _read_gpx(b: bytes):
    try:
        if b"<!DOCTYPE" in b or b"<!ENTITY" in b:  # no GPX needs them, and they can blow up the memory
            raise RideError("This GPX has declarations that are not accepted")
        root = ET.fromstring(b)
    except ET.ParseError as x:
        raise RideError("The file is damaged") from x
    points = [e for e in root.iter() if e.tag.rsplit("}", 1)[-1] in ("trkpt", "rtept")]
    if len(points) < 2:
        raise RideError("The ride has no GPS track")

    def datum(e, *names):
        return next((x.text for x in e.iter() if x.tag.rsplit("}", 1)[-1].lower() in names and x.text), None)

    lonlat = np.array([(float(e.get("lon")), float(e.get("lat"))) for e in points])
    d = _distances(lonlat)
    hours = [datum(e, "time") for e in points]
    has_times = all(hours)
    if has_times:
        t = np.array([datetime.fromisoformat(h.strip().replace("Z", "+00:00")).timestamp() for h in hours])
        date = datetime.fromtimestamp(t[0], timezone.utc).date().isoformat()
    else:
        t, date = d / 7.0, ""
    num = lambda *n: np.array([float(x) if (x := datum(e, *n)) else np.nan for e in points])
    alt, w = num("ele"), num("power", "watts", "powerinwatts")
    return dict(
        t=t,
        d=d,
        v=_speed(t, d),
        lonlat=lonlat,
        alt=None if np.isnan(alt).any() else alt,
        w=None if np.isnan(w).all() or not has_times else w,
        date=date,
        has_times=has_times,
        ftp=None,
        max_heart_rate=None,
        weight=None,
    )


# ---------- common ----------


def _distances(lonlat):
    lon, lat = np.radians(lonlat).T
    dx, dy = np.diff(lon) * np.cos((lat[1:] + lat[:-1]) / 2), np.diff(lat)
    return np.r_[0, np.cumsum(np.hypot(dx, dy) * SEARCH_RADIUS)]


def _speed(t, d):
    return np.r_[0, np.diff(d) / np.maximum(np.diff(t), 1e-3)]


def _fill_gaps(w, t, notices):
    """Short dropouts are interpolated. Long ones count as 0 and a warning is given."""
    w, missing = w.copy(), np.isnan(w)
    if not missing.any():
        return w
    i = np.flatnonzero(missing)
    for g in np.split(i, np.flatnonzero(np.diff(i) > 1) + 1):
        a, z = g[0] - 1, g[-1] + 1
        if a >= 0 and z < len(w) and t[z] - t[a] <= GAP:
            w[g] = np.interp(t[g], [t[a], t[z]], [w[a], w[z]])
        else:
            w[g] = 0
            if len(g) > 3:
                notices.append(f"{len(g)} seconds in a row without power: counted as 0 W")
    return w


def read(route: Path, trim: float = 300) -> Ride:
    route = Path(route)
    b = route.read_bytes()
    if route.suffix.lower() == ".fit":
        x = _read_fit(b)
    elif route.suffix.lower() == ".gpx":
        x = _read_gpx(b)
    else:
        raise RideError("Drop a FIT or GPX file")
    notices: list[str] = []
    t, d, v = x["t"], np.maximum.accumulate(x["d"]), x["v"]
    w = None if x["w"] is None else _fill_gaps(x["w"], t, notices)
    # A recording gap longer than the normal step is a stop, not moving time.
    step = max(1.0, float(np.median(np.diff(t)))) if x["has_times"] else np.inf
    dt = np.minimum(np.diff(t), step * 1.5 if step > 1 else 1.0)
    dt = np.r_[0, np.where(v[1:] > MOVING_SPEED, np.maximum(dt, 0), 0)] if x["has_times"] else np.r_[0, np.diff(t)]
    # GPS drifts during a long stop: those meters are not part of the journey unless there was real progress.
    dd = np.r_[0, np.diff(d)]
    if x["has_times"]:
        still = np.r_[False, np.diff(t) > 10 * step] & (dd / np.maximum(np.r_[1, np.diff(t)], 1e-3) < MOVING_SPEED)
        dd[still] = 0
    d = np.cumsum(dd)
    if d[-1] < 2000:
        raise RideError("The ride is too short")
    finale = d[-1] - trim
    valid = (d >= trim) & (d <= finale) & np.r_[True, (dt[1:] > 0) & (dd[1:] > 0)]
    i = np.flatnonzero(valid)
    t2 = np.cumsum(dt)
    if w is None:
        notices.append(NO_POWER)
    return Ride(
        date=x["date"],
        t=t2[i] - t2[i[0]],
        d=d[i] - d[i[0]],
        lonlat=x["lonlat"][i],
        alt=None if x["alt"] is None else x["alt"][i],
        watts=None if w is None else w[i],
        has_times=x["has_times"],
        ftp=x["ftp"],
        max_heart_rate=x["max_heart_rate"],
        weight=x["weight"],
        notices=notices,
    )


def remove(s: Ride, start: float, until: float) -> Ride:
    """Without what was ridden between two meters: a turn back for something that fell. Both points have to be the same place."""
    if not 0 < start < until < s.extent:
        raise RideError(f"The cut {start:.0f}-{until:.0f} runs past the route, which measures {s.extent:.0f} m")
    a, b = int(np.searchsorted(s.d, start, "right")) - 1, int(np.searchsorted(s.d, until))
    jump = float(_distances(s.lonlat[[a, b]])[1])
    if jump > 25:
        raise RideError(f"The cut {start:.0f}-{until:.0f} would leave a gap of {jump:.0f} m: it has to end where it starts")
    step = float(np.median(np.diff(s.t)))
    joint = lambda v, gap: np.r_[v[: a + 1], v[b:] - v[b] + v[a] + gap]
    without = lambda v: None if v is None else np.r_[v[: a + 1], v[b:]]
    return replace(
        s,
        d=joint(s.d, max(jump, 0.5)),
        t=joint(s.t, step),
        lonlat=np.concatenate([s.lonlat[: a + 1], s.lonlat[b:]]),
        alt=without(s.alt),
        watts=without(s.watts),
        notices=[*s.notices, f"Removed {s.d[b] - s.d[a]:.0f} m and {s.t[b] - s.t[a]:.0f} s at km {start / 1000:.1f}".replace(".", ",")],
    )


def reverse(s: Ride) -> Ride:
    """The same road the other way. The watts of one direction mean nothing in the other: a climb is now a descent."""
    flip = lambda v: None if v is None else v[::-1].copy()
    return replace(
        s,
        d=s.d[-1] - s.d[::-1],
        t=s.t[-1] - s.t[::-1],
        lonlat=flip(s.lonlat),
        alt=flip(s.alt),
        watts=None,
        has_times=False,
        notices=[
            *(n for n in s.notices if n != NO_POWER),
            NO_POWER,
            "Reversed: on one-way streets and roundabouts it goes against the traffic. Look at them before riding",
        ],
    )


def only(s: Ride, start: float, until: float) -> Ride:
    """Only what was ridden between two meters, counted from zero: the pass without the flat before it or the descent."""
    if not 0 <= start < until <= s.extent:
        raise RideError(f"The segment {start:.0f}-{until:.0f} runs past the route, which measures {s.extent:.0f} m")
    if until - start < 2000:
        raise RideError("The segment is too short")
    i = np.flatnonzero((s.d >= start) & (s.d <= until))
    total_count = lambda v: None if v is None else v[i]
    return replace(s, d=s.d[i] - s.d[i[0]], t=s.t[i] - s.t[i[0]], lonlat=s.lonlat[i], alt=total_count(s.alt), watts=total_count(s.watts))
