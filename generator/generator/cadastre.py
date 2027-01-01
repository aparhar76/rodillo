"""Catastro buildings (INSPIRE): exact footprint, floors, year and use. The whole file of each municipality is downloaded, never the route area.

Free to use crediting the Dirección General del Catastro as author. Navarre and the Basque Country have their own cadastre and are not included.
"""

import hashlib
import io
import re
import zipfile

import numpy as np

from . import sources

ADDRESSES_URL = "https://www.catastro.hacienda.gob.es/INSPIRE/addresses/ES.SDGC.AD.atom.xml"
INDEX_URL = "https://www.catastro.hacienda.gob.es/INSPIRE/buildings/ES.SDGC.BU.atom.xml"
LAND_USES = {
    "1_residential": "dwelling",
    "2_agriculture": "agricultural",
    "3_industrial": "industrial",
    "4_1_office": "office",
    "4_2_retail": "commerce",
    "4_3_publicServices": "civic",
}
CAP = 600e6  # bytes of an uncompressed municipality: Madrid is around 500 MB


def _entries(xml: bytes, bounds):
    """Addresses in the index whose rectangle touches the area."""
    from pyproj import Transformer

    lon, lat = Transformer.from_crs(25830, 4326, always_xy=True).transform(
        [bounds.x0, bounds.x1, bounds.x0, bounds.x1], [bounds.y0, bounds.y0, bounds.y1, bounds.y1]
    )
    for e in re.split(r"<entry>", xml.decode("latin1"))[1:]:
        g, u = re.search(r"<georss:polygon>([^<]+)<", e), re.search(r'rel="enclosure"\s+href="([^"]+)"', e)
        if not g or not u:
            continue
        p = np.array(g[1].split(), float).reshape(-1, 2)
        if p[:, 0].max() >= min(lat) and p[:, 0].min() <= max(lat) and p[:, 1].max() >= min(lon) and p[:, 1].min() <= max(lon):
            yield u[1].replace("http://", "https://", 1)


def _crs(f):
    """That of the geometry of a house or a door. Each municipality comes in its own UTM zone: 31 in Mallorca, for example."""
    m = re.search(r'srsName="[^"]*EPSG[^"]*?(\d+)"', f)
    return int(m[1]) if m else 25830


def _rings(f):
    """Outer outlines only: an inner courtyard cannot be seen from the road. In EPSG:25830."""
    crs = _crs(f)
    for r in re.findall(r"<gml:exterior>.*?<gml:posList[^>]*>([^<]+)<", f, re.S):
        p = np.array(r.split(), float).reshape(-1, 2)
        if len(p) > 3:
            yield sources.change_crs(p[:-1] if np.allclose(p[0], p[-1]) else p, crs, 25830)


def read(data: bytes, bounds) -> list[dict]:
    """One piece for each volume of the building with a different number of floors."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:

        def text(finale):
            i = next(i for i in z.infolist() if i.filename.endswith(finale))
            if i.file_size > CAP:
                raise sources.NoData("The Catastro file is too large")
            return z.read(i).decode("latin1")

        cards = {}
        for f in text(".building.gml").split("<gml:featureMember>")[1:]:
            ref, usage, a = (re.search(p, f) for p in (r"<base:localId>([^<]+)<", r"currentUse>([^<]+)</", r"beginning>(\d{4})"))
            cards[ref[1]] = (LAND_USES.get(usage[1].strip() if usage else "", "dwelling"), int(a[1]) if a else 0)
        out = []
        for f in text(".buildingpart.gml").split("<gml:featureMember>")[1:]:
            ref, n = re.search(r"<base:localId>([^<]+)<", f), re.search(r"numberOfFloorsAboveGround>(\d+)<", f)
            if not n or n[1] == "0":
                continue  # courtyard, basement or swimming pool
            house = ref[1].split("_part")[0]
            usage, year = cards.get(house, ("dwelling", 0))
            for i, p in enumerate(_rings(f)):
                c = p.mean(0)
                if bounds.x0 <= c[0] < bounds.x1 and bounds.y0 <= c[1] < bounds.y1:
                    # `ref` is only used on the Mac, to request the facade photo. A stable name travels in the route.
                    h = lambda s: hashlib.sha1(s.encode()).hexdigest()
                    out.append(
                        {
                            "ref": house.split(".")[-1][:14],
                            "id": f"house-{h(f'{ref[1]}-{i}')[:10]}",
                            "house": int(h(house)[:7], 16),
                            "footprint": p,
                            "n": min(60, int(n[1])),
                            "usage": usage,
                            "year": year,
                        }
                    )
    return out


def _request(u, ext):
    return sources._with_retries(
        lambda: sources.download(u, extension=ext, valid=lambda b: b[:2] == b"PK" if ext == "zip" else b"<feed" in b[:3000]), "the Catastro"
    )


def read_doorways(gml: str, bounds) -> list[dict]:
    """Street doors with their number: only those Catastro places at the entrance, not those it puts in the middle of the parcel."""
    out = []
    for f in gml.split("<gml:featureMember>")[1:]:
        if "<AD:specification>Entrance<" not in f:
            continue
        q, n = re.search(r"<gml:pos>([^<]+)<", f), re.search(r"<AD:designator>\s*<AD:LocatorDesignator>\s*<AD:designator>\s*(\d+)", f)
        if q and n and int(n[1]):
            x, y = map(float, sources.change_crs([q[1].split()], _crs(f), 25830)[0])
            if bounds.x0 <= x < bounds.x1 and bounds.y0 <= y < bounds.y1:
                out.append({"p": (x, y), "n": str(int(n[1]))})
    return out


def doorways(bounds) -> list[dict]:
    """Those of each municipality in the area. Their index comes without rectangles, so the municipalities are taken from the buildings one."""
    codes = [
        re.search(r"/(\d{5})-", m)[1] for p in _entries(_request(INDEX_URL, "xml"), bounds) for m in _entries(_request(p, "xml"), bounds)
    ]
    total_count = {}
    for prov in {c[:2] for c in codes}:
        u = next(
            (
                u
                for u in re.findall(r'href="([^"]+\.xml)"', _request(ADDRESSES_URL, "xml").decode("latin1"))
                if u.endswith(f"atom_{prov}.xml")
            ),
            None,
        )
        if u:
            for m in re.findall(
                r'rel="enclosure"\s+href="([^"]+\.zip)"', _request(u.replace("http://", "https://", 1), "xml").decode("latin1")
            ):
                total_count[re.search(r"/(\d{5})-", m)[1]] = m.replace("http://", "https://", 1)
    out = []
    for c in codes:
        if c in total_count:
            with zipfile.ZipFile(io.BytesIO(_request(total_count[c], "zip"))) as z:
                i = next(i for i in z.infolist() if i.filename.endswith(".gml"))
                if i.file_size < CAP:
                    out += read_doorways(z.read(i).decode("latin1"), bounds)
    return out


def buildings(bounds, progress=lambda t: None) -> list[dict]:
    ask, out = _request, []
    for province_entry in _entries(ask(INDEX_URL, "xml"), bounds):
        for m in _entries(ask(province_entry, "xml"), bounds):
            progress(re.sub(r"^\d+-", "", m.split("/")[-2]).title())
            out += read(ask(m, "zip"), bounds)
    return out
