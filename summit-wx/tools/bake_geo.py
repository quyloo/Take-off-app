#!/usr/bin/env python3
"""Bake geo.js and relief PNGs for the White Mountains weather app.

Run:  python3 -I bake_geo.py [cache_dir]
cache_dir defaults to /tmp/claude-0/s/487763243206/scratchpad/dem (tiles/ and vec/ inside).
Outputs go to ../app/ (geo.js, relief_*.png).

Elevation: AWS Terrain Tiles (terrarium). Vectors: Natural Earth (GeoJSON).
Grids are cell-centred: node (i,j) is at lon = west + (i+0.5)*dlon, lat = north - (j+0.5)*dlat.
"""
import base64, json, math, os, ssl, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, "..", "app")
CACHE = sys.argv[1] if len(sys.argv) > 1 else "/tmp/claude-0/s/487763243206/scratchpad/dem"
TILES = os.path.join(CACHE, "tiles")
VEC = os.path.join(CACHE, "vec")
os.makedirs(TILES, exist_ok=True)
os.makedirs(VEC, exist_ok=True)

CA = os.environ.get("SSL_CERT_FILE") or "/root/.ccr/ca-bundle.crt"
CTX = ssl.create_default_context(cafile=CA) if os.path.exists(CA) else ssl.create_default_context()

REGION = dict(west=-76.5, east=-65.5, south=42.0, north=47.5)
LOCAL = dict(west=-71.80, east=-70.90, south=43.95, north=44.60)


# ---------------------------------------------------------------- download
def fetch(url, path):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return
    last = None
    for _ in range(4):
        try:
            with urllib.request.urlopen(url, context=CTX, timeout=60) as r:
                data = r.read()
            with open(path + ".part", "wb") as f:
                f.write(data)
            os.replace(path + ".part", path)
            return
        except Exception as e:  # noqa
            last = e
    raise RuntimeError("download failed %s: %s" % (url, last))


def tile_xy(lon, lat, z):
    n = 2 ** z
    x = (lon + 180.0) / 360.0 * n
    y = (0.5 - math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) / (2 * math.pi)) * n
    return x, y


def mosaic(bbox, z, pad=1):
    """Decoded elevation mosaic covering bbox at zoom z. Returns (Z, x0px, y0px)."""
    xa, ya = tile_xy(bbox["west"], bbox["north"], z)
    xb, yb = tile_xy(bbox["east"], bbox["south"], z)
    tx0, tx1 = int(math.floor(xa)) - pad, int(math.floor(xb)) + pad
    ty0, ty1 = int(math.floor(ya)) - pad, int(math.floor(yb)) + pad
    jobs = []
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            p = os.path.join(TILES, "%d_%d_%d.png" % (z, tx, ty))
            u = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/%d/%d/%d.png" % (z, tx, ty)
            jobs.append((u, p))
    with ThreadPoolExecutor(12) as ex:
        list(ex.map(lambda j: fetch(*j), jobs))
    W, H = (tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256
    Z = np.zeros((H, W), np.float32)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            im = np.asarray(Image.open(os.path.join(TILES, "%d_%d_%d.png" % (z, tx, ty))).convert("RGB")).astype(np.float32)
            e = im[..., 0] * 256 + im[..., 1] + im[..., 2] / 256 - 32768
            Z[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = e
    return Z, tx0 * 256, ty0 * 256


def sample(mos, z, lons, lats):
    """Bilinear sample of the mercator mosaic at lon/lat vectors -> (len(lats), len(lons))."""
    Z, x0, y0 = mos
    N = 256 * 2 ** z
    px = (lons + 180.0) / 360.0 * N - 0.5 - x0
    py = (0.5 - np.log(np.tan(np.pi / 4 + np.radians(lats) / 2)) / (2 * np.pi)) * N - 0.5 - y0
    ix = np.clip(np.floor(px).astype(int), 0, Z.shape[1] - 2)
    iy = np.clip(np.floor(py).astype(int), 0, Z.shape[0] - 2)
    fx = np.clip(px - ix, 0, 1).astype(np.float32)
    fy = np.clip(py - iy, 0, 1).astype(np.float32)
    top = Z[np.ix_(iy, ix)] * (1 - fx)[None, :] + Z[np.ix_(iy, ix + 1)] * fx[None, :]
    bot = Z[np.ix_(iy + 1, ix)] * (1 - fx)[None, :] + Z[np.ix_(iy + 1, ix + 1)] * fx[None, :]
    return top * (1 - fy)[:, None] + bot * fy[:, None]


def lonlat_axes(bbox, nx, ny, sub=1):
    """Cell-centre coordinate vectors, optionally with sub-sampling inside each cell."""
    dlon = (bbox["east"] - bbox["west"]) / nx
    dlat = (bbox["north"] - bbox["south"]) / ny
    lons = bbox["west"] + (np.arange(nx * sub) + 0.5) / sub * dlon
    lats = bbox["north"] - (np.arange(ny * sub) + 0.5) / sub * dlat
    return lons, lats


def block_mean(a, k):
    h, w = a.shape[0] // k, a.shape[1] // k
    return a[:h * k, :w * k].reshape(h, k, w, k).mean(axis=(1, 3))


def make_grid(bbox, z, nx, ny, sub):
    mos = mosaic(bbox, z)
    lons, lats = lonlat_axes(bbox, nx, ny, sub)
    s = sample(mos, z, lons, lats)
    g = block_mean(s, sub)
    return np.clip(np.round(g), 0, None).astype(np.int16), g


def b64(a):
    return base64.b64encode(a.astype("<i2").tobytes()).decode("ascii")


# ---------------------------------------------------------------- vectors
def load_geojson(name):
    p = os.path.join(VEC, name + ".geojson")
    fetch("https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/%s.geojson" % name, p)
    with open(p) as f:
        return json.load(f)


def clip_seg(a, b, bb):
    x0, y0 = a
    x1, y1 = b
    dx, dy = x1 - x0, y1 - y0
    t0, t1 = 0.0, 1.0
    for p, q in ((-dx, x0 - bb["west"]), (dx, bb["east"] - x0), (-dy, y0 - bb["south"]), (dy, bb["north"] - y0)):
        if p == 0:
            if q < 0:
                return None
        else:
            r = q / p
            if p < 0:
                if r > t1:
                    return None
                t0 = max(t0, r)
            else:
                if r < t0:
                    return None
                t1 = min(t1, r)
    return (x0 + t0 * dx, y0 + t0 * dy), (x0 + t1 * dx, y0 + t1 * dy)


def clip_line(pts, bb):
    out, cur = [], []
    for a, b in zip(pts[:-1], pts[1:]):
        s = clip_seg(a, b, bb)
        if s is None:
            if len(cur) > 1:
                out.append(cur)
            cur = []
            continue
        p, q = s
        if not cur:
            cur = [p, q]
        elif abs(cur[-1][0] - p[0]) < 1e-12 and abs(cur[-1][1] - p[1]) < 1e-12:
            cur.append(q)
        else:
            if len(cur) > 1:
                out.append(cur)
            cur = [p, q]
    if len(cur) > 1:
        out.append(cur)
    return out


def clip_poly(ring, bb):
    """Sutherland-Hodgman against the bbox."""
    def inside(p, e):
        return {"w": p[0] >= bb["west"], "e": p[0] <= bb["east"], "s": p[1] >= bb["south"], "n": p[1] <= bb["north"]}[e]

    def inter(a, b, e):
        if e in "we":
            x = bb["west"] if e == "w" else bb["east"]
            t = (x - a[0]) / (b[0] - a[0])
            return (x, a[1] + t * (b[1] - a[1]))
        y = bb["south"] if e == "s" else bb["north"]
        t = (y - a[1]) / (b[1] - a[1])
        return (a[0] + t * (b[0] - a[0]), y)

    pts = list(ring)
    if pts and pts[0] == pts[-1]:
        pts = pts[:-1]
    for e in "wesn":
        if not pts:
            break
        new = []
        prev = pts[-1]
        for cur in pts:
            if inside(cur, e):
                if not inside(prev, e):
                    new.append(inter(prev, cur, e))
                new.append(cur)
            elif inside(prev, e):
                new.append(inter(prev, cur, e))
            prev = cur
        pts = new
    return pts


def dp(pts, tol):
    """Iterative Douglas-Peucker (planar degrees)."""
    n = len(pts)
    if n < 3:
        return list(pts)
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = pts[i]
        bx, by = pts[j]
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        md, mi = -1, -1
        for k in range(i + 1, j):
            px, py = pts[k]
            if L2 == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L2))
                d = math.hypot(px - ax - t * dx, py - ay - t * dy)
            if d > md:
                md, mi = d, k
        if md > tol:
            keep[mi] = True
            stack.append((i, mi))
            stack.append((mi, j))
    return [p for p, k in zip(pts, keep) if k]


def rnd(pts):
    out = []
    for x, y in pts:
        q = [round(x, 4), round(y, 4)]
        if not out or out[-1] != q:
            out.append(q)
    return out


def area(ring):
    s = 0.0
    for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
        s += x0 * y1 - x1 * y0
    return abs(s) / 2


def lines_from(gj, bb, tol, keep=lambda f: True):
    res = []
    for f in gj["features"]:
        if not keep(f):
            continue
        g = f["geometry"]
        if not g:
            continue
        parts = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
        for part in parts:
            for seg in clip_line([tuple(p[:2]) for p in part], bb):
                s = rnd(dp(seg, tol))
                if len(s) > 1:
                    res.append(s)
    return res


def lake_polys(gj, bb):
    """Clipped exterior rings (+holes) of lakes. Returns list of (name, ring, holes)."""
    out = []
    for f in gj["features"]:
        g = f["geometry"]
        if not g:
            continue
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        for poly in polys:
            ext = clip_poly([tuple(p[:2]) for p in poly[0]], bb)
            if len(ext) < 3:
                continue
            holes = []
            for h in poly[1:]:
                hc = clip_poly([tuple(p[:2]) for p in h], bb)
                if len(hc) >= 3:
                    holes.append(hc)
            out.append((f["properties"].get("name", ""), ext, holes))
    return out


# ---------------------------------------------------------------- relief
def hexrgb(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], np.float32)


def ramp(z, stops):
    xs = np.array([s[0] for s in stops], np.float32)
    cols = np.stack([hexrgb(s[1]) for s in stops])
    return np.stack([np.interp(z, xs, cols[:, c]) for c in range(3)], axis=-1)


def shade(z, dx, dy, exag, alt=40.0):
    gy, gx = np.gradient(z.astype(np.float32))
    dzde = gx / dx * exag
    dzdn = -gy / dy * exag
    inv = 1.0 / np.sqrt(dzde ** 2 + dzdn ** 2 + 1)
    nx_, ny_, nz_ = -dzde * inv, -dzdn * inv, inv
    a = math.radians(alt)
    tot = 0
    for az, w in ((315, 0.62), (270, 0.2), (360, 0.18)):
        r = math.radians(az)
        L = (math.sin(r) * math.cos(a), math.cos(r) * math.cos(a), math.sin(a))
        tot = tot + w * np.clip(nx_ * L[0] + ny_ * L[1] + nz_ * L[2], 0, None)
    slope = np.degrees(np.arctan(np.sqrt(dzde ** 2 + dzdn ** 2) / exag))
    return tot, math.sin(a), slope


def render_relief(bbox, z, W, lakes, dark, exag, k_light):
    mid = (bbox["south"] + bbox["north"]) / 2
    H = int(round(W * (bbox["north"] - bbox["south"]) / ((bbox["east"] - bbox["west"]) * math.cos(math.radians(mid)))))
    S = 2
    W2, H2 = W * S, H * S
    mos = mosaic(bbox, z)
    lons, lats = lonlat_axes(bbox, W2, H2)
    el = sample(mos, z, lons, lats)
    dx = (bbox["east"] - bbox["west"]) / W2 * 111320 * math.cos(math.radians(mid))
    dy = (bbox["north"] - bbox["south"]) / H2 * 110950
    # light smoothing of the DEM used for shading only (kills tile-noise speckle)
    e = el.copy()
    e = 0.5 * e + 0.125 * (np.roll(e, 1, 0) + np.roll(e, -1, 0) + np.roll(e, 1, 1) + np.roll(e, -1, 1))
    sh, flat, slope = shade(e, dx, dy, exag)
    ez = np.clip(el, 0, None)
    # water mask: sea (<=0) and lake polygons, antialiased through 2x supersampling
    m = Image.new("L", (W2, H2), 0)
    d = ImageDraw.Draw(m)

    def pix(ring):
        return [((x - bbox["west"]) / (bbox["east"] - bbox["west"]) * W2,
                 (bbox["north"] - y) / (bbox["north"] - bbox["south"]) * H2) for x, y in ring]
    for _, ext, holes in lakes:
        d.polygon(pix(ext), fill=255)
        for h in holes:
            d.polygon(pix(h), fill=0)
    water = np.asarray(m).astype(np.float32) / 255.0
    water = np.maximum(water, (el <= 0.5).astype(np.float32))
    if not dark:
        tint = ramp(ez, [(0, "#e6eadf"), (350, "#e3e6d8"), (800, "#d9d6c6"), (1200, "#dedbcd"),
                         (1450, "#eceae4"), (1750, "#f4f3ef"), (3000, "#f4f3ef")])
        # cool the alpine tint slightly
        hi = np.clip((ez - 1450) / 300, 0, 1)[..., None]
        tint = tint * (1 - hi) + hi * (tint * np.array([0.985, 0.995, 1.01], np.float32))
        f = 1 + k_light * (sh - flat)
        f3 = np.stack([1 + (f - 1) * 1.08, f, 1 + (f - 1) * 0.9], axis=-1)
        sl = 1 - 0.10 * np.clip(slope / 45, 0, 1)
        rgb = tint * f3 * sl[..., None]
        wc = hexrgb("#cfe0ea")
    else:
        base = ramp(ez, [(0, "#1b2127"), (600, "#242b31"), (1900, "#3a4148")])
        rgb = base + (sh - flat)[..., None] * k_light * np.array([1.0, 1.0, 1.1], np.float32)
        wc = hexrgb("#121a22")
    rgb = rgb * (1 - water[..., None]) + wc * water[..., None]
    rgb = np.clip(rgb, 0, 255)
    out = rgb.reshape(H, S, W, S, 3).mean(axis=(1, 3))
    im = Image.fromarray(np.clip(np.round(out), 0, 255).astype(np.uint8), "RGB")
    return im, W, H


NCOL = {"relief_local.png": 96, "relief_local_dark.png": 96, "relief_region.png": 128, "relief_region_dark.png": 128}


def quantize(im, n):
    """Median-cut palette (keeps PNGs under ~1.2 MB); light error diffusion hides banding."""
    pal = im.quantize(colors=n, method=Image.Quantize.MEDIANCUT)
    return im.quantize(palette=pal, dither=Image.Dither.FLOYDSTEINBERG)


# ---------------------------------------------------------------- places
def P(name, lat, lon, kind, elev_ft, scale, id=None):
    d = {"name": name, "lat": lat, "lon": lon, "kind": kind, "elev_ft": elev_ft, "scale": scale}
    if id:
        d["id"] = id
    return d


PLACES = [
    # peaks
    P("Mount Washington", 44.2706, -71.3033, "peak", 6288, "both"),
    P("Mount Adams", 44.3203, -71.2909, "peak", 5799, "local"),
    P("Mount Jefferson", 44.3050, -71.3181, "peak", 5716, "local"),
    P("Mount Monroe", 44.2556, -71.3208, "peak", 5372, "local"),
    P("Mount Madison", 44.3283, -71.2780, "peak", 5367, "local"),
    P("Mount Lafayette", 44.1608, -71.6444, "peak", 5260, "local"),
    P("Mount Lincoln", 44.1494, -71.6458, "peak", 5089, "local"),
    P("Carter Dome", 44.2572, -71.1797, "peak", 4832, "local"),
    P("Mount Moosilauke", 44.0247, -71.8311, "peak", 4802, "region"),
    P("Mount Eisenhower", 44.2392, -71.3508, "peak", 4760, "local"),
    P("Mount Carrigain", 44.0953, -71.4472, "peak", 4700, "local"),
    P("Wildcat Mountain", 44.2625, -71.2058, "peak", 4422, "local"),
    P("Cannon Mountain", 44.1568, -71.6985, "peak", 4080, "local"),
    P("Mount Chocorua", 43.9580, -71.2740, "peak", 3490, "both"),
    P("Mount Katahdin", 45.9044, -68.9214, "peak", 5269, "region"),
    P("Mount Mansfield", 44.5439, -72.8144, "peak", 4393, "region"),
    P("Mount Marcy", 44.1128, -73.9238, "peak", 5344, "region"),
    # ravines
    P("Tuckerman Ravine", 44.2595, -71.2955, "ravine", 4400, "local"),
    P("Huntington Ravine", 44.2700, -71.2860, "ravine", 4000, "local"),
    P("Gulf of Slides", 44.2480, -71.2920, "ravine", 4000, "local"),
    P("Great Gulf", 44.2930, -71.2930, "ravine", 3600, "local"),
    P("King Ravine", 44.3330, -71.2870, "ravine", 3600, "local"),
    # notches
    P("Pinkham Notch", 44.2575, -71.2531, "notch", 2050, "local"),
    P("Crawford Notch", 44.2020, -71.4110, "notch", 1900, "local"),
    P("Franconia Notch", 44.1500, -71.6820, "notch", 1920, "local"),
    P("Jefferson Notch", 44.3000, -71.3900, "notch", 3009, "local"),
    P("Kinsman Notch", 44.0600, -71.8190, "notch", 1870, "region"),
    P("Evans Notch", 44.2800, -71.0400, "notch", 1200, "local"),
    # towns (local)
    P("Gorham", 44.3873, -71.1737, "town", 800, "local"),
    P("Berlin", 44.4687, -71.1851, "town", 930, "both"),
    P("Jackson", 44.1458, -71.1829, "town", 760, "local"),
    P("North Conway", 44.0537, -71.1284, "town", 520, "local"),
    P("Bartlett", 44.0828, -71.2840, "town", 680, "local"),
    P("Lincoln", 44.0412, -71.6700, "town", 800, "local"),
    P("Littleton", 44.3062, -71.7701, "town", 810, "local"),
    P("Twin Mountain", 44.2634, -71.5445, "town", 1450, "local"),
    P("Bretton Woods", 44.2587, -71.4410, "town", 1600, "local"),
    P("Franconia", 44.2273, -71.7479, "town", 930, "local"),
    P("Randolph", 44.3770, -71.2830, "town", 1200, "local"),
    P("Jefferson", 44.4112, -71.4770, "town", 1400, "local"),
    P("Conway", 43.9790, -71.1198, "town", 480, "local"),
    # region cities
    P("Boston", 42.3601, -71.0589, "town", 20, "region"),
    P("Portland", 43.6591, -70.2568, "town", 43, "region"),
    P("Concord", 43.2081, -71.5376, "town", 300, "region"),
    P("Burlington", 44.4759, -73.2121, "town", 200, "region"),
    P("Montreal", 45.5017, -73.5673, "town", 118, "region"),
    P("Quebec City", 46.8139, -71.2080, "town", 98, "region"),
    P("Albany", 42.6526, -73.7562, "town", 150, "region"),
    P("Bangor", 44.8012, -68.7778, "town", 100, "region"),
    P("Augusta", 44.3106, -69.7795, "town", 100, "region"),
    P("Sherbrooke", 45.4042, -71.8929, "town", 600, "region"),
    P("Saint John", 45.2733, -66.0633, "town", 20, "region"),
    P("Hartford", 41.7658, -72.6734, "town", 60, "region"),  # south of region bbox; renderer skips
    P("Worcester", 42.2626, -71.8023, "town", 480, "region"),
    P("Manchester NH", 42.9956, -71.4548, "town", 200, "region"),
    # stations
    P("KMWN Mount Washington Summit", 44.2706, -71.3033, "station", 6288, "both", "KMWN"),
    P("KBML Berlin", 44.5753, -71.1769, "station", 1161, "both", "KBML"),
    P("KHIE Whitefield", 44.3676, -71.5456, "station", 1073, "both", "KHIE"),
    P("KIZG Fryeburg", 43.9911, -70.9478, "station", 454, "both", "KIZG"),
    P("KLCI Laconia", 43.5727, -71.4189, "station", 545, "region", "KLCI"),
    P("KCON Concord", 43.2027, -71.5023, "station", 342, "region", "KCON"),
    P("KPWM Portland", 43.6462, -70.3093, "station", 76, "region", "KPWM"),
]


# ---------------------------------------------------------------- main
def main():
    # ---- numeric grids
    rnx, rny = 220, 110
    r16, _ = make_grid(REGION, 9, rnx, rny, 8)
    mid = (LOCAL["south"] + LOCAL["north"]) / 2
    dlat0 = 0.0045
    dlon0 = dlat0 / math.cos(math.radians(44.275))
    lny = int(round((LOCAL["north"] - LOCAL["south"]) / dlat0))
    lnx = int(round((LOCAL["east"] - LOCAL["west"]) / dlon0))
    l16, _ = make_grid(LOCAL, 12, lnx, lny, 5)
    lat_mid = mid

    def meta(bb, nx, ny):
        return dict(west=bb["west"], east=bb["east"], south=bb["south"], north=bb["north"], nx=nx, ny=ny,
                    dlon=round((bb["east"] - bb["west"]) / nx, 6), dlat=round((bb["north"] - bb["south"]) / ny, 6))
    region = meta(REGION, rnx, rny)
    local = meta(LOCAL, lnx, lny)
    local["dx_m"] = round(local["dlon"] * 111320 * math.cos(math.radians(lat_mid)), 1)
    local["dy_m"] = round(local["dlat"] * 110950, 1)

    # ---- vectors
    states = lines_from(load_geojson("ne_10m_admin_1_states_provinces_lines"), REGION, 0.01)
    # international (US/Canada) boundary in case the admin-1 file omits it; drop near-duplicates by sampling
    intl = lines_from(load_geojson("ne_10m_admin_0_boundary_lines_land"), REGION, 0.01)
    have = set((round(p[0], 2), round(p[1], 2)) for l in states for p in l)
    for l in intl:
        hits = sum(1 for p in l if (round(p[0], 2), round(p[1], 2)) in have)
        if hits < 0.5 * len(l):
            states.append(l)
    coast = lines_from(load_geojson("ne_10m_coastline"), REGION, 0.01)
    lk = lake_polys(load_geojson("ne_10m_lakes"), REGION)
    lakes = []
    for name, ext, holes in lk:
        if area(ext) < 0.0012:
            continue
        s = rnd(dp(ext + [ext[0]], 0.01))
        if len(s) >= 4:
            lakes.append(s)
    print("lines: states %d coast %d lakes %d (of %d polys)" % (len(states), len(coast), len(lakes), len(lk)))

    # ---- relief images (full-resolution lake polygons for the water mask)
    lk_all = [l for l in lk]
    specs = [
        ("relief_region.png", REGION, 9, 1600, False, 3.0, 1.0),
        ("relief_region_dark.png", REGION, 9, 1600, True, 3.0, 95.0),
        ("relief_local.png", LOCAL, 12, 1400, False, 1.5, 0.75),
        ("relief_local_dark.png", LOCAL, 12, 1400, True, 1.5, 70.0),
    ]
    dims = {}
    for fn, bb, z, W, dark, ex, k in specs:
        im, w, h = render_relief(bb, z, W, lk_all, dark, ex, k)
        path = os.path.join(APP, fn)
        im = quantize(im, NCOL.get(fn, 128))
        im.save(path, optimize=True)
        dims[fn] = (w, h)
        print(fn, w, h, os.path.getsize(path))
    region.update(elev_b64=b64(r16), img="relief_region.png", img_dark="relief_region_dark.png",
                  imgW=dims["relief_region.png"][0], imgH=dims["relief_region.png"][1])
    local.update(elev_b64=b64(l16), img="relief_local.png", img_dark="relief_local_dark.png",
                 imgW=dims["relief_local.png"][0], imgH=dims["relief_local.png"][1])

    geo = {"region": region, "local": local,
           "lines": {"states": states, "coast": coast, "lakes": lakes}, "places": PLACES}
    js = HEADER + "const GEO = " + json.dumps(geo, separators=(",", ":")) + ";\n" + FOOTER
    with open(os.path.join(APP, "geo.js"), "w") as f:
        f.write(js)
    print("geo.js", len(js))


HEADER = """// Generated by tools/bake_geo.py -- do not edit by hand.
// Elevation: AWS Terrain Tiles (terrarium). Lines: Natural Earth. Grids are cell-centred, row 0 = NORTH, col 0 = WEST:
// node (i,j) at lon = west + (i+0.5)*dlon, lat = north - (j+0.5)*dlat. elev_b64 = Int16 LE metres (sea clamped to 0).
(function (root) {
"""

FOOTER = """
  function decodeB64(s) {
    if (typeof Buffer !== "undefined") { const b = Buffer.from(s, "base64"); return new Uint8Array(b.buffer, b.byteOffset, b.length); }
    const bin = atob(s), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  // grid -> Float32Array of metres (cached on the grid object)
  GEO.decode = function (g) {
    if (g._elev) return g._elev;
    const u = decodeB64(g.elev_b64), n = g.nx * g.ny, out = new Float32Array(n);
    for (let i = 0; i < n; i++) { const v = u[2 * i] | (u[2 * i + 1] << 8); out[i] = v > 32767 ? v - 65536 : v; }
    Object.defineProperty(g, "_elev", { value: out, enumerable: false });
    return out;
  };
  // bilinear elevation (m) at lon/lat, null outside the grid's bbox
  GEO.elevAt = function (g, lon, lat) {
    if (lon < g.west || lon > g.east || lat < g.south || lat > g.north) return null;
    const e = GEO.decode(g);
    const fx = (lon - g.west) / g.dlon - 0.5, fy = (g.north - lat) / g.dlat - 0.5;
    const x0 = Math.max(0, Math.min(g.nx - 2, Math.floor(fx))), y0 = Math.max(0, Math.min(g.ny - 2, Math.floor(fy)));
    const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
    const i = y0 * g.nx + x0;
    return (e[i] * (1 - tx) + e[i + 1] * tx) * (1 - ty) + (e[i + g.nx] * (1 - tx) + e[i + g.nx + 1] * tx) * ty;
  };
  if (typeof module !== "undefined") module.exports = GEO; else root.GEO = GEO;
})(typeof window !== "undefined" ? window : globalThis);
"""

if __name__ == "__main__":
    main()
