"""Builds the rider: a MakeHuman body (CC0) made lean, sat on the bike and dressed. Writes app/src/valley/rider.json.

    blender -b --python app/tools/rider.py -- <folder with makehuman/data> [out.json]

`makehuman/data` comes from https://github.com/makehumancommunity/makehuman: base mesh, rig, weights and the targets read below.
Only one half is modeled and stored, x >= 0: the pose of the mesh at rest is symmetric (cranks level) and the app mirrors it.
Axes are the app's: meters, y up, facing -z. Rest = the body standing, as MakeHuman gives it; posed = on the bike.
"""
import base64
import json
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ARGS = sys.argv[sys.argv.index('--') + 1 :]
DATA = Path(ARGS[0])
OUT = Path(ARGS[1]) if len(ARGS) > 1 else Path(__file__).parent.parent / 'src/valley/rider.json'

A = lambda *p: np.array(p, float)
unit = lambda a: a / np.linalg.norm(a, axis=-1, keepdims=True).clip(1e-12)
ease = lambda t: (lambda k: k * k * (3 - 2 * k))(np.clip(t, 0, 1))

# ---------------------------------------------------------------- where the bike holds the body (same points as body.ts)
PELVIS, LUMBAR, CHEST, NAPE, SKULL = A(0, 0.965, 0.215), A(0, 1.045, 0.155), A(0, 1.19, 0.02), A(0, 1.405, -0.208), A(0, 1.478, -0.258)
HIP, SHOULDER, HAND, ANKLE = A(0.09, 0.965, 0.215), A(0.178, 1.328, -0.172), A(0.205, 1.0, -0.435), A(0.112, 0.367, -0.005)
THIGH, CALF, ARM, FOREARM, FOOT_TILT = 0.425, 0.415, 0.27, 0.25, -0.24
BONES = ['pelvis', 'lumbar', 'chest', 'neck', 'head', 'thighL', 'thighR', 'calfL', 'calfR', 'footL', 'footR', 'armL', 'armR', 'forearmL', 'forearmR', 'handL', 'handR']
NB = len(BONES)
B = {n: i for i, n in enumerate(BONES)}
PALETTE = ['jersey', 'dark', 'cream', 'bibShorts', 'skin', 'sock', 'shoeItem', 'sole', 'hull', 'gap', 'glove', 'metal', 'hair', 'lens', 'lip']
K = {n: i for i, n in enumerate(PALETTE)}


def bend(a, b, l1, l2, pole):
    d = b - a
    l = min(l1 + l2 - 0.002, np.linalg.norm(d))
    k = (l1 * l1 - l2 * l2 + l * l) / (2 * l)
    d = unit(d)
    return a + d * k + unit(pole - d * pole.dot(d)) * np.sqrt(max(0, l1 * l1 - k * k))


KNEE = bend(HIP, ANKLE, THIGH, CALF, A(0.04, 0, -1))
ELBOW = bend(SHOULDER, HAND, ARM, FOREARM, A(0.3, -0.85, 0.42))

# ---------------------------------------------------------------- the body of MakeHuman, shaped
V, F, group = [], [], ''
for line in open(DATA / '3dobjs/base.obj'):
    if line.startswith('v '):
        V.append([float(q) for q in line.split()[1:4]])
    elif line.startswith('g '):
        group = line.split()[1]
    elif line.startswith('f ') and group == 'body':
        F.append([int(q.split('/')[0]) - 1 for q in line.split()[1:]])
V = np.array(V)


def target(name, k):
    for line in open(DATA / f'targets/{name}.target'):
        if line[0] != '#' and line.strip():
            i, *d = line.split()
            V[int(i)] += k * np.array([float(q) for q in d])


target('macrodetails/caucasian-male-young', 1)
plain = V.copy()
target('macrodetails/universal-male-young-maxmuscle-minweight', 0.62)
target('macrodetails/universal-male-young-averagemuscle-minweight', 0.38)
# Lean, but not so much in the face.
thinner, face_ = V - plain, ease((V[:, 1] - 6.3) / 0.7)[:, None]
V -= (thinner - thinner[(V[:, 1] > 7.6) & (np.abs(V[:, 0]) < 1) & (np.arange(len(V)) < 13380)].mean(0)) * 0.55 * face_
for side in 'lr':
    target(f'armslegs/{side}-upperleg-muscle-incr', 0.55)
    target(f'armslegs/{side}-lowerleg-muscle-incr', 0.6)
V *= A(-0.1, 0.1, -0.1)
rig = json.load(open(DATA / 'rigs/default.mhskel'))
joint = lambda bone, end='head': V[rig['joints'][rig['bones'][bone][end]]].mean(0)
raw = json.load(open(DATA / 'rigs/default_weights.mhw'))['weights']
R = V[:13380].copy()
F = np.array([f for f in F if R[f][:, 0].min() > -1e-5])

names = sorted(raw)
MH = np.zeros((len(R), len(names)))
for k, n in enumerate(names):
    for i, q in raw[n]:
        if i < len(R):
            MH[i, k] += q
MH /= MH.sum(1, keepdims=True).clip(1e-9)
of = lambda *start, side='': MH[:, [k for k, n in enumerate(names) if n.startswith(start) and n.endswith(side)]].sum(1)

# ---------------------------------------------------------------- posing
rot_x = lambda a: np.array([[1, 0, 0], [0, np.cos(a), -np.sin(a)], [0, np.sin(a), np.cos(a)]])


def about(axis, a):
    x, y, z = unit(axis)
    k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + np.sin(a) * k + (1 - np.cos(a)) * k @ k


def frame(way, side):
    """Columns: side, along the bone and front."""
    y = unit(way)
    x = unit(side - y * side.dot(y))
    return np.stack([x, y, np.cross(x, y)], 1)


# Trunk and neck: the standing axis, bent over a curve. `lean` is how far each point of it is tipped forward.
rest_y = np.array([0.114, 0.208, 0.394, 0.686, 0.783])
rest_z = np.array([0.0, -0.004, -0.012, -0.015, -0.047])
bent = np.stack([PELVIS, LUMBAR, CHEST, NAPE, SKULL])
lean = np.radians([38, 39, 47, 41, 3])


def along(y, values):
    """Smooth interpolation over the knots, straight beyond them."""
    i = np.clip(np.searchsorted(rest_y, y) - 1, 0, len(rest_y) - 2)
    m = np.gradient(values, rest_y, axis=0)
    h = rest_y[i + 1] - rest_y[i]
    t = np.clip((y - rest_y[i]) / h, 0, 1)
    s = (slice(None),) + (None,) * (values.ndim - 1)
    t, h = t[s], h[s]
    return (
        (2 * t**3 - 3 * t**2 + 1) * values[i]
        + (t**3 - 2 * t**2 + t) * h * m[i]
        + (-2 * t**3 + 3 * t**2) * values[i + 1]
        + (t**3 - t**2) * h * m[i + 1]
    )


def trunk(p):
    y = p[:, 1]
    a, c = along(y, lean), along(y, bent)
    up = np.stack([0 * a, np.cos(a), -np.sin(a)], 1)
    out = np.stack([0 * a, np.sin(a), np.cos(a)], 1)
    beyond = y - np.clip(y, rest_y[0], rest_y[-1])
    off = p[:, 2] - along(y, rest_z)
    q = c + up * beyond[:, None] + out * off[:, None]
    q[:, 0] += p[:, 0]
    return q


def limb(p, a, b, to_a, to_b, side, to_side):
    """Takes the segment a-b to its place, stretching it only lengthwise."""
    f, g = frame(b - a, side), frame(to_b - to_a, to_side)
    q = (p - a) @ f
    q[:, 1] *= np.linalg.norm(to_b - to_a) / np.linalg.norm(b - a)
    return to_a + q @ g.T


X = A(1, 0, 0)
hip, knee, ankle = joint('upperleg01.R'), joint('lowerleg01.R'), joint('foot.R')
hip = A(0.09, hip[1], hip[2])
shoulder, elbow, wrist = joint('upperarm01.R'), joint('lowerarm01.R'), joint('wrist.R')
hinge = unit(np.cross(elbow - shoulder, wrist - elbow))
to_hinge = unit(np.cross(ELBOW - SHOULDER, HAND - ELBOW))

# The hand holds something that comes up through the fist: hood or drop, only its slope changes.
index, middle, little = joint('finger2-1.R'), joint('finger3-1.R'), joint('finger5-1.R')
reach = unit(middle - wrist)
across = index - little
hand_rest = frame(reach, across)
ROLL, DIP, YAW = np.radians(40), np.radians(14), np.radians(-9)
to_reach = unit(A(-np.sin(YAW), -np.sin(DIP), -np.cos(DIP)))
hand_bent = frame(to_reach, A(-np.sin(ROLL), np.cos(ROLL), 0))
PALM_REST = hand_rest[:, 2]
PALM_REST = PALM_REST if PALM_REST[1] < 0 else -PALM_REST


def hand(p):
    return HAND + (p - wrist) @ hand_rest @ hand_bent.T


def fingers():
    """For each bone of the hand, how it moves the points: every phalanx turns over the one before."""
    turn_hand = hand_bent @ hand_rest.T
    palm = turn_hand @ PALM_REST
    out = {}
    curls = {1: (-6, 18, 26), 2: (30, 38, 24), 3: (44, 54, 34), 4: (50, 58, 36), 5: (52, 58, 36)}
    for n, curl in curls.items():
        M, o = turn_hand, None
        shift = HAND - turn_hand @ wrist
        for k, a in enumerate(curl, 1):
            bone = f'finger{n}-{k}.R'
            o = M @ joint(bone) + shift
            way = unit(M @ (joint(bone, 'tail') - joint(bone)))
            axis = np.cross(way, palm if n > 1 else unit(palm + A(0, -0.6, 0)))
            Q = about(axis, np.radians(a))
            shift = Q @ (shift - o) + o
            M = Q @ M
            out[bone] = (M.copy(), shift.copy())
    return out


def forearm(p):
    """The wrist turns over the whole forearm, as radius and ulna do, and not at its end."""
    q = limb(p, elbow, wrist, ELBOW, HAND, hinge, to_hinge)
    way = unit(HAND - ELBOW)
    here = limb(wrist + across[None] * 0.1, elbow, wrist, ELBOW, HAND, hinge, to_hinge)[0] - HAND
    want = hand_bent[:, 0]
    flat = lambda u: unit(u - way * u.dot(way))
    a, b = flat(here), flat(want)
    angle = np.arctan2(np.cross(a, b).dot(way), a.dot(b))
    t = ease((q - ELBOW) @ way / FOREARM) * angle
    d = q - ELBOW
    c, s = np.cos(t)[:, None], np.sin(t)[:, None]
    return ELBOW + d * c + np.cross(way, d) * s + way * (d @ way)[:, None] * (1 - c), angle


foot_turn = rot_x(FOOT_TILT)
P = np.zeros_like(R)
hold = of('clavicle', 'shoulder01', side='R')
torso = trunk(R)
P += (1 - of('clavicle', 'shoulder01', 'upperarm', 'lowerarm', 'wrist', 'metacarpal', 'finger', 'upperleg', 'lowerleg', 'foot', 'toe', side='R'))[:, None] * torso
# The shoulder comes forward with the arm: the farther from the breastbone, the more.
pull = SHOULDER - trunk(shoulder[None])[0]
P += hold[:, None] * (torso + pull * ease((R[:, 0] - 0.03) / (shoulder[0] - 0.03))[:, None])
P += of('upperarm', side='R')[:, None] * limb(R, shoulder, elbow, SHOULDER, ELBOW, hinge, to_hinge)
low, twist = forearm(R)
P += of('lowerarm', side='R')[:, None] * low
P += of('wrist', 'metacarpal', side='R')[:, None] * hand(R)
for bone, (M, shift) in fingers().items():
    P += of(bone)[:, None] * (R @ M.T + shift)
P += of('upperleg', side='R')[:, None] * limb(R, hip, knee, HIP, KNEE, X, X)
P += of('lowerleg', side='R')[:, None] * limb(R, knee, ankle, KNEE, ANKLE, X, X)
P += of('foot', 'toe', side='R')[:, None] * (ANKLE + (R - ankle) @ foot_turn.T)
print('forearm twist', np.degrees(twist).round(), 'pull', pull.round(3))

# ---------------------------------------------------------------- which of the app's bones each point follows
y = R[:, 1]
up_spine = lambda a, r: ease((y - a + r) / (2 * r))
c, n, h = up_spine(rest_y[2], 0.12), up_spine(rest_y[3] + 0.01, 0.05), up_spine(rest_y[4] - 0.005, 0.045)
l = up_spine(rest_y[1], 0.1)
W = np.zeros((len(R), NB))
arm = of('upperarm', side='R') + 0.3 * hold * ease((R[:, 0] - 0.09) / 0.09)
rest = 1 - arm - of('lowerarm', 'wrist', 'metacarpal', 'finger', 'upperleg', 'lowerleg', 'foot', 'toe', side='R')
for name, k in [('pelvis', 1 - l), ('lumbar', l * (1 - c)), ('chest', c * (1 - n)), ('neck', n * (1 - h)), ('head', h)]:
    W[:, B[name]] = rest * k
W[:, B['thighR']], W[:, B['calfR']] = of('upperleg', side='R'), of('lowerleg', side='R')
# Between the legs the cloth is held by both: the thigh pulls less the closer to the middle line.
given = W[:, B['thighR']] * (1 - ease(R[:, 0] / 0.09)) * ease((y + 0.10) / 0.08)
W[:, B['thighR']] -= given
W[:, B['pelvis']] += given
W[:, B['footR']], W[:, B['armR']] = of('foot', 'toe', side='R'), arm
W[:, B['forearmR']], W[:, B['handR']] = of('lowerarm', side='R'), of('wrist', 'metacarpal', 'finger', side='R')

# ---------------------------------------------------------------- meshes as tables: one row per vertex, and every tool treats all columns alike
REST, POS, NOR, WEI, SHADE, TIP = slice(0, 3), slice(3, 6), slice(6, 9), slice(9, 9 + NB), 9 + NB, 10 + NB
COLS = 11 + NB
# How far along its finger each point is, to know where the glove ends.
tip = np.full(len(R), -1.0)
for n in range(1, 6):
    a, b = joint(f'finger{n}-2.R'), joint(f'finger{n}-3.R')
    own = of(f'finger{n}-') > 0.5
    tip[own] = ((R[own] - a) @ unit(b - a)) / np.linalg.norm(b - a)
body = np.zeros((len(R), COLS))
body[:, REST], body[:, POS], body[:, WEI], body[:, TIP] = R, P, W, tip


def compact(M, f):
    u, i = np.unique(f, return_inverse=True)
    return M[u], i.reshape(f.shape)


def neighbors(f):
    e = np.concatenate([np.stack([f[:, i], f[:, (i + 1) % f.shape[1]]], 1) for i in range(f.shape[1])])
    e = np.unique(np.sort(e, 1), axis=0)
    return e


def edge_border(f):
    e = np.sort(np.concatenate([np.stack([f[:, i], f[:, (i + 1) % f.shape[1]]], 1) for i in range(f.shape[1])]), 1)
    u, n = np.unique(e, axis=0, return_counts=True)
    return u[n == 1]


def averaged(X, e, middle):
    """Mean of the neighbors. The other half counts too: along the middle line it is the mirror of this one."""
    s, n = np.zeros_like(X), np.zeros(len(X))
    for a, b in ((0, 1), (1, 0)):
        np.add.at(s, e[:, a], X[e[:, b]])
        np.add.at(n, e[:, a], 1)
    s = s / n.clip(1)[:, None]
    if X.shape[1] == 3:
        s[middle, 0] = X[middle, 0]
    return s


def smooth(M, f, k, times, cols=POS):
    """Relaxes the surface, `k` for each vertex. The rims stay where they are."""
    e, middle = neighbors(f), np.abs(M[:, 0]) < 1e-5
    k = np.broadcast_to(np.asarray(k, float), len(M)).copy()
    rim = np.unique(edge_border(f))
    k[rim[~middle[rim]]] = 0
    for i in range(times):
        M[:, cols] += k[:, None] * (averaged(M[:, cols], e, middle) - M[:, cols])
    return M


def subdivide(M, f):
    """Catmull-Clark over every column."""
    e_all = np.concatenate([np.stack([f[:, i], f[:, (i + 1) % 4]], 1) for i in range(4)])
    e, inv, count = np.unique(np.sort(e_all, 1), axis=0, return_inverse=True, return_counts=True)
    inv = inv.reshape(4, -1)
    nv, ne = len(M), len(e)
    face = M[f].mean(1)
    s = np.zeros((ne, M.shape[1]))
    for i in range(4):
        np.add.at(s, inv[i], face)
    mid = M[e].mean(1)
    inner = count == 2
    edge = np.where(inner[:, None], (M[e].sum(1) + s) / 4, mid)
    n = np.zeros(nv)
    q, r = np.zeros_like(M), np.zeros_like(M)
    for i in range(4):
        np.add.at(q, f[:, i], face)
        np.add.at(n, f[:, i], 1)
    ne_ = np.zeros(nv)
    for i in (0, 1):
        np.add.at(r, e[:, i], mid)
        np.add.at(ne_, e[:, i], 1)
    n = n.clip(1)[:, None]
    new = (q / n + 2 * r / ne_.clip(1)[:, None] + (n - 3) * M) / n
    rim = e[~inner]
    b, bn = np.zeros_like(M), np.zeros(nv)
    for i in (0, 1):
        np.add.at(b, rim[:, i], M[rim[:, 1 - i]])
        np.add.at(bn, rim[:, i], 1)
    on = bn > 0
    new[on] = np.where((bn[on] == 2)[:, None], 0.75 * M[on] + b[on] / bn[on][:, None] * 0.25, M[on])
    out = np.concatenate([new, edge, face])
    fi = nv + ne + np.arange(len(f))
    quads = [np.stack([f[:, i], nv + inv[i], fi, nv + inv[(i + 3) % 4]], 1) for i in range(4)]
    return out, np.concatenate(quads)


def triangles(f):
    return f if f.shape[1] == 3 else np.concatenate([f[:, [0, 1, 2]], f[:, [0, 2, 3]]])


def set_normals(M, t):
    p = M[:, POS]
    n = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    s = np.zeros_like(p)
    for i in range(3):
        np.add.at(s, t[:, i], n)
    s[np.abs(M[:, 0]) < 1e-5, 0] = 0
    M[:, NOR] = unit(s)
    return M


def hollows(M, f, gain, reach_=3):
    """Darkens what sinks between muscles and folds, and lifts nothing: colors stay as they are chosen."""
    q = M.copy()
    smooth(q, f, 0.6, reach_)
    M[:, SHADE] += np.clip(((q[:, POS] - M[:, POS]) * M[:, NOR]).sum(1) * gain, 0, 0.35)
    return M


def cut(M, t, f):
    """Splits the triangles along f = 0. Returns the mesh and, for each triangle, whether it is on the positive side and which one it comes from."""
    f = f.copy()
    e = neighbors(t)
    a, b = f[e[:, 0]], f[e[:, 1]]
    cross = a * b < 0
    k = np.zeros(len(e))
    k[cross] = a[cross] / (a[cross] - b[cross])
    M = M.copy()
    # A vertex that is almost on the line moves onto it: no slivers.
    for q, w, o in ((k, 0, 1), (1 - k, 1, 0)):
        near = cross & (q < 0.22) & (f[e[:, w]] != 0)
        for i in np.nonzero(near)[0]:
            v, u = e[i, w], e[i, o]
            if f[v] and f[u] and (abs(M[v, 0]) > 1e-5 or abs(M[u, 0]) < 1e-5):
                M[v] += (M[u] - M[v]) * f[v] / (f[v] - f[u])
                f[v] = 0
    new, rows, tris, sides, parent = {}, [], [], [], []

    def at(i, j):
        key = (min(i, j), max(i, j))
        if key not in new:
            q = f[key[0]] / (f[key[0]] - f[key[1]])
            new[key] = len(M) + len(rows)
            rows.append(M[key[0]] * (1 - q) + M[key[1]] * q)
        return new[key]

    for k, q in enumerate(t):
        s = np.sign(f[q])
        if (s >= 0).all() or (s <= 0).all():
            tris.append(tuple(q))
            sides.append(s.sum() > 0)
            parent.append(k)
            continue
        if (s == 0).any():
            i = int(np.nonzero(s == 0)[0][0])
            a, b, c_ = q[i], q[(i + 1) % 3], q[(i + 2) % 3]
            m = at(b, c_)
            tris += [(a, b, m), (a, m, c_)]
            sides += [f[b] > 0, f[c_] > 0]
            parent += [k, k]
            continue
        i = next(i for i in range(3) if s[i] != s[(i + 1) % 3] and s[i] != s[(i + 2) % 3])
        a, b, c_ = q[i], q[(i + 1) % 3], q[(i + 2) % 3]
        m, n_ = at(a, b), at(a, c_)
        tris += [(a, m, n_), (m, b, c_), (m, c_, n_)]
        sides += [f[a] > 0, f[b] > 0, f[b] > 0]
        parent += [k, k, k]
    M = np.concatenate([M, np.array(rows)]) if rows else M
    M[:, NOR] = unit(M[:, NOR])
    return M, np.array(tris), np.array(sides), np.array(parent)


def keep(M, t, *fields):
    """Leaves only what is on the positive side of every field."""
    for f in fields:
        M, t, s, _ = cut(M, t, f(M))
        M, t = compact(M, t[s])
    return M, t


def sample(M, t, tree, points, cols=REST):
    """The rows of the surface closest to some points."""
    rows = np.zeros((len(points), M.shape[1]))
    for i, p in enumerate(points):
        _, _, k, _ = tree.find_nearest(Vector(p))
        rows[i] = blend(M, t[k], p, cols)
    rows[:, NOR] = unit(rows[:, NOR])
    return rows


def blend(M, tri, p, cols):
    a, b, c_ = M[tri][:, cols]
    u, v_, w = b - a, c_ - a, p - a
    uu, uv, vv, wu, wv = u @ u, u @ v_, v_ @ v_, w @ u, w @ v_
    d = max(uu * vv - uv * uv, 1e-18)
    s, r = (vv * wu - uv * wv) / d, (uu * wv - uv * wu) / d
    k = np.clip([1 - s - r, s, r], 0, 1)
    return (k / k.sum()) @ M[tri]


tree_of = lambda M, t, cols=POS: BVHTree.FromPolygons([Vector(q) for q in M[:, cols]], [tuple(map(int, q)) for q in t])


def thin(M, t, count):
    """Simplifies down to `count` triangles; everything else is read again from the dense surface."""
    if len(t) <= count:
        return M, t
    me = bpy.data.meshes.new('q')
    me.from_pydata(M[:, POS].tolist(), [], t.tolist())
    o = bpy.data.objects.new('q', me)
    bpy.context.collection.objects.link(o)
    m = o.modifiers.new('d', 'DECIMATE')
    m.ratio = count / len(t)
    m.use_collapse_triangulate = True
    got = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    p = np.array([v.co[:] for v in got.vertices])
    f = np.array([q.vertices[:] for q in got.polygons])
    bpy.data.objects.remove(o)
    rows = sample(M, t, tree_of(M, t), p, POS)
    middle = np.unique(edge_border(f))
    middle = middle[(np.abs(p[middle, 0]) < 0.006) & (np.abs(rows[middle, 0]) < 0.006)]
    p[middle, 0] = rows[middle, 0] = 0
    rows[:, POS] = p
    rows[middle, 6] = 0
    rows[:, NOR] = unit(rows[:, NOR])
    return rows, f


def ring(M, t, depth, only=None):
    """Turns the open rims inward, so cloth has an edge and is not a sheet of paper."""
    e = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])
    u, inv, n = np.unique(np.sort(e, 1), axis=0, return_inverse=True, return_counts=True)
    e = e[n[inv.reshape(-1)] == 1]
    e = e[~((np.abs(M[e, 0]) < 1e-5).all(1))]
    if only is not None:
        e = e[only(M[e[:, 0]])]
    ids = np.unique(e)
    low, side = M[ids].copy(), M[ids].copy()
    low[:, POS] -= low[:, NOR] * depth
    low[:, SHADE] += 0.45
    at = {q: i for i, q in enumerate(ids)}
    base = len(M)
    a, b = np.array([at[q] for q in e[:, 0]]), np.array([at[q] for q in e[:, 1]])
    k = len(ids)
    return np.concatenate([M, side, low]), np.concatenate([np.stack([base + b, base + a, base + k + a], 1), np.stack([base + b, base + k + a, base + k + b], 1)])


pieces = []  # (table, triangles, color of each triangle)


def add(M, t, color_):
    color_ = np.broadcast_to(color_, len(t)).copy()
    pieces.append((M, np.asarray(t), color_))


def paint(M, t, color_, fields):
    """Cuts clean lines and colors what is on the positive side of all the fields of each group, in order."""
    c_ = np.full(len(t), color_)
    for fields_, k in fields:
        for f in fields_:
            M, t, _, parent = cut(M, t, f(M))
            c_ = c_[parent]
        middle = M[t].mean(1)
        c_ = np.where(np.all([f(middle) > 0 for f in fields_], 0), k, c_)
    return M, t, c_


# ---------------------------------------------------------------- the pieces
LIGHT = '--light' in ARGS
budget = lambda n: int(n * (0.36 if LIGHT else 1))
quads = lambda pick: compact(body, F[pick(body[F].mean(1))])
arm_way, arm_len = unit(elbow - shoulder), np.linalg.norm(elbow - shoulder)
fore_way, fore_len = unit(wrist - elbow), np.linalg.norm(wrist - elbow)
arm_part = lambda M: M[:, WEI][:, [B['armR'], B['forearmR'], B['handR']]].sum(1)
down_arm = lambda M: np.where(arm_part(M) > 0.55, (M[:, REST] - shoulder) @ arm_way / arm_len, -1)
down_fore = lambda M: np.where(arm_part(M) > 0.55, (M[:, REST] - elbow) @ fore_way / fore_len, -1)
in_trunk = lambda M: M[:, 0] < 0.3
collar = lambda M: M[:, 1] - (0.683 + 0.3 * (M[:, 2] + 0.03))
SLEEVE, SHORTS, SOCK = 0.68, -0.205, -0.575
wave = lambda t: np.sin(t) + 0.35 * np.sin(2.3 * t + 1.1)


def wrinkle(M, high):
    M[:, POS] += M[:, NOR] * high[:, None]


def jersey():
    M, f = quads(lambda q: in_trunk(q) & (q[:, 1] > 0.13) & (collar(q) < 0.045) & (down_arm(q) < 0.95) | (arm_part(q) > 0.3) & (down_arm(q) < 0.95) & (q[:, 1] > 0.3))
    M, f = subdivide(M, f)
    t = triangles(f)
    on_trunk = ease((0.4 - down_arm(M)) / 0.4)
    smooth(M, f, 0.45 * on_trunk + 0.22, 16)
    smooth(M, f, 0.6, 40, WEI)
    set_normals(M, t)
    x, y_, z = M[:, 0], M[:, 1], M[:, 2]
    M[:, POS] += M[:, NOR] * (0.0045 + 0.0045 * ease((0.27 - y_) / 0.08) + 0.002 * ease((down_arm(M) - 0.4) / 0.25))[:, None]
    front, back = ease((-z - 0.02) / 0.06), ease((z + 0.01) / 0.05)
    waist = ease((y_ - 0.17) / 0.05) * ease((0.44 - y_) / 0.14) * (down_arm(M) < 0)
    side = ease((x - 0.05) / 0.06)
    h_ = 0.0032 * waist * (0.35 + front + 0.35 * side * (1 - back)) * wave(y_ * 165 + 16 * x + 2.2 * np.sin(x * 34))
    # From the armpit, folds that open towards the shoulder blade and the chest.
    d = M[:, REST] - A(0.165, 0.515, -0.02)
    r, a = np.hypot(d[:, 0], d[:, 1]), np.arctan2(d[:, 1], d[:, 0])
    h_ += 0.0030 * np.exp(-(((r - 0.075) / 0.045) ** 2)) * wave(a * 8.5 + z * 25)
    # On the sleeve, across the inside of the elbow.
    s = down_arm(M)
    h_ += 0.0011 * ease((s - 0.2) / 0.2) * ease((0.72 - s) / 0.1) * wave(s * 26 + 9 * z)
    # Between the shoulder blades it pulls lengthwise.
    h_ += 0.0012 * back * ease((y_ - 0.45) / 0.08) * ease((0.62 - y_) / 0.08) * np.cos(x * 95)
    wrinkle(M, h_)
    set_normals(M, t)
    hollows(M, f, 85)
    M, t = thin(M, t, budget(1880))
    M, t = keep(M, t, lambda M: M[:, 1] - 0.165, lambda M: 0.022 - collar(M), lambda M: np.where(arm_part(M) > 0.55, SLEEVE - down_arm(M), 1))
    global jersey_top
    jersey_top = (M, t)
    flank = [
        lambda M: 0.034 + 0.05 * (0.5 - M[:, 1]) - (M[:, 2] + 0.022),
        lambda M: 0.034 + 0.05 * (0.5 - M[:, 1]) + (M[:, 2] + 0.022),
        lambda M: 0.47 - 0.06 * M[:, 0] - M[:, 1],
        lambda M: np.minimum(M[:, 0] - 0.06, 0.2 - M[:, 0]),
    ]
    band = [lambda M: 0.026 - (M[:, 1] - 0.512 + 0.06 * M[:, 0]), lambda M: 0.026 + (M[:, 1] - 0.512 + 0.06 * M[:, 0]), lambda M: 0.163 - M[:, 0]]
    M2, t2, c_ = paint(M, t, K['jersey'], [
        (flank, K['dark']),
        (band, K['cream']),
        ([lambda M: down_arm(M) - SLEEVE + 0.13], K['cream']),
        ([lambda M: collar(M) + 0.004], K['dark']),
        ([lambda M: 0.178 - M[:, 1]], K['dark']),
    ])
    add(M2, t2, c_)
    e, et = ring(M2, t2, 0.005)
    add(e, et, K['gap'])


def shorts():
    M, f = quads(lambda q: in_trunk(q) & (q[:, 1] < 0.30) & (q[:, 1] > SHORTS - 0.05))
    M, f = subdivide(M, f)
    t = triangles(f)
    x, y_, z = M[:, 0], M[:, 1], M[:, 2]
    middle = ease((0.075 - x) / 0.06) * ease((y_ + 0.10) / 0.06)
    fold = ease((0.2 - abs(y_ - 0.06)) / 0.12)
    smooth(M, f, 0.6 * middle + 0.25 * fold * (1 - middle) + 0.04, 16)
    smooth(M, f, 0.6, 40, WEI)
    set_normals(M, t)
    pad = np.exp(-(((x - 0.035) / 0.05) ** 2) - ((y_ - 0.0) / 0.05) ** 2) * ease((z + 0.02) / 0.05)
    M[:, POS] += M[:, NOR] * (0.0022 + 0.005 * pad)[:, None]
    # Pulled across the hip crease, and a little gathered at the back of the thigh.
    h_ = 0.0026 * ease((-z + 0.0) / 0.05) * np.exp(-(((y_ - 0.09) / 0.05) ** 2)) * wave(y_ * 150 + x * 40)
    h_ += 0.0016 * ease((z + 0.02) / 0.05) * np.exp(-(((y_ + 0.045) / 0.03) ** 2)) * wave(y_ * 170 - x * 30)
    wrinkle(M, h_)
    set_normals(M, t)
    hollows(M, f, 80)
    M, t = thin(M, t, budget(1300))
    M, t = keep(M, t, lambda M: M[:, 1] - SHORTS, lambda M: 0.197 - M[:, 1])
    M, t, c_ = paint(M, t, K['bibShorts'], [([lambda M: SHORTS + 0.032 - M[:, 1]], K['dark'])])
    add(M, t, c_)
    e, et = ring(M, t, 0.004, lambda q: q[:, 1] < 0)
    add(e, et, K['gap'])


def sharpen(M, f, k, times=5):
    q = M.copy()
    smooth(q, f, 0.6, times)
    M[:, POS] += k * (M[:, POS] - q[:, POS])


def tuck(M, inside):
    """Sinks the skin where it goes under a garment, so it never shows through."""
    M[:, POS] -= M[:, NOR] * (0.0065 * ease(inside / 0.012))[:, None]


def leg():
    M, f = quads(lambda q: in_trunk(q) & (q[:, 1] < SHORTS + 0.06) & (q[:, 1] > SOCK - 0.05))
    M, f = subdivide(M, f)
    t = triangles(f)
    sharpen(M, f, 1.3, 8)
    set_normals(M, t)
    # The two heads of the calf, with the furrow between them and the tendon below; the hamstrings at the back of the knee.
    x, y_, z = M[:, 0] - np.interp(M[:, 1], [ankle[1], knee[1], hip[1]], [ankle[0], knee[0], hip[0]]), M[:, 1], M[:, 2]
    behind = ease((z - 0.0) / 0.03)
    belly_ = np.exp(-(((y_ + 0.435) / 0.062) ** 2))
    h_ = behind * belly_ * (0.0045 * np.exp(-(((x + 0.024) / 0.02) ** 2)) + 0.0032 * np.exp(-(((x - 0.024) / 0.02) ** 2)) - 0.0035 * np.exp(-(((x - 0.001) / 0.008) ** 2)))
    h_ += behind * np.exp(-(((y_ + 0.30) / 0.05) ** 2)) * 0.0035 * (np.exp(-(((x - 0.034) / 0.009) ** 2)) + np.exp(-(((x + 0.032) / 0.009) ** 2)) - 0.8 * np.exp(-((x / 0.016) ** 2)))
    M[:, POS] += M[:, NOR] * h_[:, None]
    set_normals(M, t)
    hollows(M, f, 110, 5)
    M, t = thin(M, t, budget(1250))
    tuck(M, np.maximum(SOCK + 0.010 - M[:, 1], M[:, 1] - SHORTS + 0.008))
    M, t = keep(M, t, lambda M: M[:, 1] - SOCK + 0.012, lambda M: SHORTS + 0.018 - M[:, 1])
    add(M, t, K['skin'])


def sock():
    M, f = quads(lambda q: in_trunk(q) & (q[:, 1] < SOCK + 0.06) & (q[:, 1] > -0.79) & (q[:, 2] > -0.07))
    M, f = subdivide(M, f)
    t = triangles(f)
    smooth(M, f, 0.4, 6)
    set_normals(M, t)
    y_ = M[:, 1]
    M[:, POS] += M[:, NOR] * (0.0022 + 0.0008 * np.exp(-(((y_ + 0.70) / 0.03) ** 2)) * wave(y_ * 330))[:, None]
    set_normals(M, t)
    hollows(M, f, 90)
    M, t = thin(M, t, budget(420))
    M, t = keep(M, t, lambda M: SOCK - M[:, 1], lambda M: M[:, 1] + 0.768)
    M, t, c_ = paint(M, t, K['sock'], [([lambda M: M[:, 1] - SOCK + 0.036, lambda M: SOCK - 0.022 - M[:, 1]], K['jersey'])])
    add(M, t, c_)
    add(*ring(M, t, 0.003, lambda q: q[:, 1] > -0.7), K['gap'])


def arm_and_hand():
    M, f = quads(lambda q: (arm_part(q) > 0.55) & (down_arm(q) > SLEEVE - 0.2) & (down_fore(q) < 1.05))
    M, f = subdivide(M, f)
    t = triangles(f)
    sharpen(M, f, 0.6, 6)
    set_normals(M, t)
    hollows(M, f, 100, 4)
    M, t = thin(M, t, budget(860))
    tuck(M, np.maximum((SLEEVE + 0.05 - down_arm(M)) * arm_len, (down_fore(M) - 0.90) * fore_len))
    M, t = keep(M, t, lambda M: down_arm(M) - SLEEVE + 0.07, lambda M: 1.0 - down_fore(M))
    add(M, t, K['skin'])
    # Hand: short-fingered glove, a hair thicker than the skin.
    M, f = quads(lambda q: (arm_part(q) > 0.55) & (down_fore(q) > 0.9))
    t = triangles(f)
    set_normals(M, t)
    M[:, POS] += M[:, NOR] * (0.0018 * ease((0.45 - M[:, TIP]) / 0.2))[:, None]
    smooth(M, f, 0.15, 2)
    set_normals(M, t)
    hollows(M, f, 60)
    M, t = thin(M, t, budget(1080))
    M, t = keep(M, t, lambda M: down_fore(M) - 0.93)
    M, t, c_ = paint(M, t, K['glove'], [([lambda M: M[:, TIP] - 0.35], K['skin'])])
    add(M, t, c_)
    add(*ring(M, t, 0.004), K['gap'])


def head():
    M, f = quads(lambda q: in_trunk(q) & (collar(q) > -0.03) & (q[:, 1] > 0.6) & (q[:, 1] < 0.9))
    # Mouth, nostrils and sockets: what nobody can see from outside goes.
    t = triangles(f)
    set_normals(M, t)
    full, ft = mirrored(M, t)
    tree = tree_of(full, ft)
    rng = np.random.default_rng(5)
    ways = unit(rng.normal(size=(40, 3)))
    seen = []
    for q in f:
        p, n = M[q][:, POS].mean(0), unit(M[q][:, NOR].mean(0))
        seen.append(any(w @ n > 0.05 and tree.ray_cast(Vector(p + n * 0.003), Vector(w))[0] is None for w in ways))
    f = f[np.array(seen)]
    M, f = compact(M, f)
    t = triangles(f)
    set_normals(M, t)
    hollows(M, f, 90)
    M, t = thin(M, t, budget(1250))
    M, t = keep(M, t, lambda M: collar(M) + 0.012)
    lips = (joint('oris01', 'tail')[1] + joint('oris05', 'tail')[1]) / 2
    print('lips at', lips.round(3), joint('oris01', 'tail').round(3), joint('oris05', 'tail').round(3))
    nape = [lambda M: M[:, 1] - 0.782 - 0.9 * np.clip(-M[:, 2], 0, 1), lambda M: M[:, 2] + 0.036 + 0.12 * np.clip(M[:, 0] - 0.075, 0, 1)]
    mouth = [lambda M: 0.0085 - np.abs(M[:, 1] - lips) - 0.25 * M[:, 0], lambda M: -0.12 - M[:, 2]]
    M, t, c_ = paint(M, t, K['skin'], [(nape, K['hair']), (mouth, K['lip'])])
    add(M, t, c_)
    # Behind the lips, which do not quite close.
    G, gt, gc = grid([[[x, lips + d, -0.146 + 14 * x * x] for x in (0, 0.007, 0.014)] for d in (-0.005, 0.005)], K['gap'])
    add(turned(G, gt, A(0, lips, 0)), gt, gc)


def mirrored(M, t):
    q = M.copy()
    q[:, [0, 3, 6]] *= -1
    return np.concatenate([M, q]), np.concatenate([t, t[:, ::-1] + len(M)])


def grid(points, color_, bone=None, close=False):
    """A sheet from a table of points, rows by columns, in standing coordinates, that goes with the head."""
    p = np.asarray(points, float)
    a, b = p.shape[:2]
    M = np.zeros((a * b, COLS))
    M[:, REST] = p.reshape(-1, 3)
    M[:, POS] = trunk(M[:, REST])
    M[:, 9 + B[bone or 'head']] = 1
    i = np.arange(a * b).reshape(a, b)
    q = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
    c_ = np.broadcast_to(np.asarray(color_), (a - 1, b - 1)).reshape(-1)
    return M, triangles(q), np.concatenate([c_, c_])


def helmet():
    U = np.linspace(0, 1, 19 if LIGHT else 31)
    # Lines from front to back, by their angle over the side. Between them, ribs and channels take turns.
    lines = np.array([-14, 0, 9, 16, 27, 35, 47, 55, 67, 74, 82, 90], float)
    channel = {3: [(0.18, 0.44), (0.52, 0.82)], 5: [(0.12, 0.40), (0.47, 0.90)], 7: [(0.09, 0.34), (0.41, 0.66), (0.72, 0.93)], 10: [(0.10, 0.38), (0.45, 0.70), (0.76, 0.94)]}
    front, rear = A(0, 0.872, -0.186), A(0, 0.846, 0.088)

    def shell(u, deg, sink=0.0):
        a = np.radians(deg)
        s = abs(2 * u - 1)
        r = (1 - s**2.35) ** (1 / 2.35)
        axis = front + (rear - front) * u
        wide, high = 0.097 * (1 - 0.10 * (1 - u)), 0.1 + 0.004 * np.sin(np.pi * u)
        low = np.sin(a) < 0
        q = axis + A(np.cos(a) * wide * r, np.sin(a) * (0.10 if low else high) * r, 0)
        # The rim: higher over the ear, lower on the nape.
        if low:
            q[1] += -0.012 * ease((u - 0.72) / 0.2) + 0.010 * np.exp(-(((u - 0.5) / 0.16) ** 2))
        inward = unit(A(np.cos(a), np.sin(a), 0.75 * np.sign(2 * u - 1) * s**3))
        return q - inward * sink

    def opening(j, u):
        for a, b in channel.get(j, []):
            if a < u < b:
                k = (u - a) / (b - a)
                return min(1, 3.2 * min(k, 1 - k)) ** 0.6
        return 0

    top = len(lines) - 1
    verts, tris, cols = [], [], []

    def quad(ps, c_, sh=(0, 0, 0, 0)):
        b = len(verts)
        verts.extend((p, s) for p, s in zip(ps, sh))
        tris.extend([(b, b + 1, b + 2), (b, b + 2, b + 3)])
        cols.extend([c_, c_])

    # Snaps the ends of the channels to the grid, so each one starts and finishes on a line.
    snap = lambda q: U[np.abs(U - q).argmin()]
    channel = {j: [(snap(a), snap(b)) for a, b in v_] for j, v_ in channel.items()}

    def line(j, i):
        """Angle of a line at a station: next to a channel it closes over it towards its ends."""
        d = lines[j]
        for k, sign in ((j, 1), (j - 1, -1)):
            for a, b in channel.get(k, []):
                if a - 1e-9 <= U[i] <= b + 1e-9:
                    w = (lines[k + 1] - lines[k]) / 2
                    open_ = max(0.25, min(1, 3.4 * min((U[i] - a) / (b - a), (b - U[i]) / (b - a)) + 0.25))
                    if k + 1 == top and sign < 0:
                        continue
                    d = lines[j] + sign * w * (1 - open_) * (1 if k + 1 != top else 2)
        return d

    for i in range(len(U) - 1):
        for j in range(top):
            open_ = any(a - 1e-9 <= U[i] and U[i + 1] <= b + 1e-9 for a, b in channel.get(j, []))
            at = [(i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j)]
            out = [shell(U[a], line(b, a)) for a, b in at]
            if not open_:
                quad(out, K['hull'] if j > 0 else K['gap'])
                continue
            deep = [shell(U[a], line(b, a), 0.017) for a, b in at]
            quad(deep, K['gap'], (0.35,) * 4)
            ends = [(0, 1), (2, 3)] if j + 1 == top else [(0, 1), (2, 3)]
            for a, b in [(3, 0)] + ([] if j + 1 == top else [(1, 2)]):
                quad([out[a], out[b], deep[b], deep[a]], K['hull'], (0.12, 0.12, 0.6, 0.6))
            for q, (a, b) in ((U[i], (0, 1)), (U[i + 1], (2, 3))):
                if any(abs(q - e) < 1e-9 for ab in channel[j] for e in ab):
                    quad([out[a], out[b], deep[b], deep[a]], K['hull'], (0.12, 0.12, 0.6, 0.6))
        # The rim turns inward.
        a, b = shell(U[i], lines[0]), shell(U[i + 1], lines[0])
        lip = lambda q: q * A(0.84, 1, 1) + A(0, 0.004, 0) + (A(0, 0, -0.058) - q) * A(0, 0, 0.08)
        quad([lip(a), a, b, lip(b)], K['gap'], (0.6, 0, 0, 0.6))
    M = np.zeros((len(verts), COLS))
    M[:, REST] = [q for q, _ in verts]
    M[:, SHADE] = [s for _, s in verts]
    M[np.abs(M[:, 0]) < 1e-6, 0] = 0
    M[:, POS] = trunk(M[:, REST])
    M[:, 9 + B['head']] = 1
    t, c_ = np.array(tris), np.array(cols)
    # Ribs are smooth among themselves; the walls of the channels keep their own edge.
    set_normals(M, t)
    wall = np.linalg.norm(M[:, REST] - M[:, REST], axis=1) == 0
    key = {}
    for q, col in zip(t, c_):
        n = np.cross(*(M[q[1:]][:, POS] - M[q[0]][POS]))
        for v_ in q:
            if M[v_, SHADE] == 0:
                k = (tuple(np.round(M[v_, REST], 5)), 0)
                key[k] = key.get(k, 0) + n
    for v_ in range(len(M)):
        if M[v_, SHADE] == 0:
            n = key[(tuple(np.round(M[v_, REST], 5)), 0)].copy()
            if M[v_, 0] == 0:
                n[0] = 0
            M[v_, NOR] = unit(n)
    flip = (np.cross(M[t[:, 1]][:, POS] - M[t[:, 0]][:, POS], M[t[:, 2]][:, POS] - M[t[:, 0]][:, POS]) * M[t][:, :, NOR].mean(1)).sum(1) < 0
    t[flip] = t[flip][:, ::-1]
    add(M, t, c_)


def on_head(points):
    """Points glued to the skin of the head, some millimeters out."""
    q = sample(skin_head[0], skin_head[1], skin_tree, points)
    return q[:, REST], q


def extras():
    global skin_head, skin_tree
    M, f = quads(lambda q: in_trunk(q) & (q[:, 1] > 0.6))
    t = triangles(f)
    # Standing normals: glasses and straps are fitted before sitting down.
    N = M.copy()
    N[:, POS] = N[:, REST]
    set_normals(N, t)
    skin_head, skin_tree = (N, t), tree_of(N, t, REST)
    # Glasses: a single wraparound lens.
    n = 6 if LIGHT else 11
    a = np.radians(np.linspace(0, 82, n))
    rows = []
    for k in np.linspace(0, 1, 4 if LIGHT else 6):
        low = 0.797 + 0.011 * np.exp(-((a / 0.2) ** 2)) + 0.012 * (a / a[-1]) ** 2
        high = 0.845 - 0.004 * (a / a[-1]) ** 2
        y_ = low + (high - low) * k
        belly = 1 + 0.03 * np.sin(np.pi * k)
        rows.append(np.stack([np.sin(a) * 0.077 * belly, y_, -0.062 - np.cos(a) * 0.108 * belly], 1))
    G, gt, gc = grid(rows, K['lens'])
    turned(G, gt, A(0, 0.82, -0.06))
    add(G, gt, gc)
    arms = [[[0.0765, 0.832 + s * 0.004, -0.066], [0.0795, 0.832 + s * 0.003, -0.050], [0.081, 0.833 + s * 0.003, -0.030]] for s in (-1, 1)]
    G, gt, gc = grid(arms, K['lens'])
    turned(G, gt, A(0, 0.82, -0.05))
    add(G, gt, gc)
    # Straps: two from the helmet that meet under the ear and go on below the chin.
    tie = [0.0755, 0.783, -0.066]
    for path in ([[0.078, 0.862, -0.094], [0.078, 0.822, -0.080], tie], [[0.082, 0.862, -0.012], [0.079, 0.815, -0.026], [0.076, 0.793, -0.050], tie], [tie, [0.066, 0.755, -0.085], [0.045, 0.725, -0.105], [0.02, 0.712, -0.115], [0, 0.709, -0.117]]):
        path = np.array(path, float)
        s = np.linspace(0, len(path) - 1, 3 + 2 * len(path))
        line = np.stack([np.interp(s, range(len(path)), path[:, i]) for i in range(3)], 1)
        foot, q = on_head(line)
        far = np.linalg.norm(line - foot, axis=1)
        nor = q[:, NOR]
        line = np.where((far > 0.012)[:, None], line, foot + nor * 0.003)
        way = unit(np.gradient(line, axis=0))
        across_ = unit(np.cross(way, nor)) * 0.0062
        G, gt, gc = grid([line - across_, line + across_], K['gap'])
        G[np.abs(G[:, 0]) < 1e-6, 0] = 0
        turned(G, gt, A(0, 0.8, -0.06))
        add(G, gt, gc)
    # The cradle that adjusts the helmet, with its dial.
    ang = np.radians(np.linspace(0, 100, 5 if LIGHT else 9))
    rows = [np.stack([np.sin(ang) * 0.0835, y_ + 0.03 * (ang / ang[-1]) ** 2, -0.058 + np.cos(ang) * 0.108], 1) for y_ in (0.812, 0.829)]
    G, gt, gc = grid(rows, K['gap'])
    turned(G, gt, A(0, 0.82, -0.06))
    add(G, gt, gc)
    r = np.radians(np.linspace(-90, 90, 7))
    rows = [np.stack([np.cos(r) * w, 0.8205 + np.sin(r) * w, np.full(7, z)], 1) for w, z in ((0.0145, 0.045), (0.0135, 0.0585), (0.0, 0.0585))]
    G, gt, gc = grid(rows, K['glove'])
    turned(G, gt, A(0, 0.82, 0.03))
    add(G, gt, gc)


def turned(M, t, center):
    """Normals and faces looking away from a point (in standing coordinates)."""
    n = np.cross(M[t[:, 1]][:, REST] - M[t[:, 0]][:, REST], M[t[:, 2]][:, REST] - M[t[:, 0]][:, REST])
    bad = (n * (M[t][:, :, REST].mean(1) - center)).sum(1) < 0
    t[bad] = t[bad][:, ::-1]
    return set_normals(M, t)


def sheet(points, lift, color_, shade=None):
    """A piece sewn on the jersey: a table of standing points taken to its surface and raised by `lift`."""
    M, t = jersey_top
    p = np.asarray(points, float)
    a, b = p.shape[:2]
    q = np.zeros((a * b, COLS))
    for i, o in enumerate(p.reshape(-1, 3)):
        # Straight at the body from in front or from behind, wherever the point says it is.
        where, _, k_, _ = jersey_tree.ray_cast(Vector((max(o[0], 1e-5), o[1], np.sign(o[2]) * 0.4)), Vector((0, 0, -np.sign(o[2]))))
        q[i] = blend(M, t[k_], np.array(where), REST)
    q[:, NOR] = unit(q[:, NOR])
    q[:, POS] += q[:, NOR] * np.asarray(lift).reshape(-1, 1)
    q[:, SHADE] = q[:, SHADE] * 0.4 + (0 if shade is None else np.asarray(shade).reshape(-1))
    q[np.abs(p.reshape(-1, 3)[:, 0]) < 1e-9, 0] = 0
    q[np.abs(p.reshape(-1, 3)[:, 0]) < 1e-9, 3] = 0
    i = np.arange(a * b).reshape(a, b)
    f = triangles(np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4))
    old = q[:, NOR].copy()
    set_normals(q, f)
    if (q[:, NOR] * old).sum() < 0:
        f = f[:, ::-1]
        set_normals(q, f)
    c_ = np.broadcast_to(np.asarray(color_), (a - 1, b - 1)).reshape(-1)
    add(q, f, np.concatenate([c_, c_]))


def pockets():
    global jersey_tree
    jersey_tree = tree_of(*jersey_top, REST)
    xs = np.array([0, 0.012, 0.026, 0.038, 0.0455, 0.049, 0.0525, 0.061, 0.076, 0.092, 0.104, 0.1115]) if not LIGHT else np.array([0, 0.03, 0.049, 0.076, 0.1115])
    ys = np.array([0.182, 0.194, 0.212, 0.235, 0.26, 0.285, 0.305, 0.318, 0.327, 0.3275]) if not LIGHT else np.array([0.182, 0.22, 0.28, 0.318, 0.327, 0.3275])
    points, lift, shade = [], [], []
    for i, y_ in enumerate(ys):
        for x in xs:
            k = x / 0.049 if x < 0.049 else (x - 0.080) / 0.0315
            full = max(0, 1 - abs(k) ** 3.2)
            v_ = (y_ - ys[0]) / (ys[-2] - ys[0])
            load = 0.0165 if x < 0.049 else 0.011
            high = 0.0016 + load * full * (np.sin(np.pi * min(1, v_ * 0.82 + 0.06)) ** 0.8 * 0.85 + 0.15 * v_)
            points.append([x, y_ - 0.35 * max(0, x - 0.05) * 0.4 - (0.006 * full if i >= len(ys) - 2 else 0), 0.09])
            last = i == len(ys) - 1
            lift.append(-0.002 if last else high)
            shade.append(0.55 if last else 0.32 * (1 - ease((1 - abs(k)) / 0.16)) * (0 if x == 0 else 1))
    shape = (len(ys), len(xs))
    col = np.full((shape[0] - 1, shape[1] - 1), K['jersey'])
    col[-2:] = K['dark']
    col[-1] = K['gap']
    sheet(np.array(points).reshape(*shape, 3), np.array(lift).reshape(shape), col, np.array(shade).reshape(shape))
    # Zip, from the collar down.
    zy = np.linspace(0.20, 0.672, 10 if LIGHT else 22)
    sheet([[[x, y_, -0.2] for x in (0, 0.0042)] for y_ in zy], np.full((len(zy), 2), 0.0028), K['gap'])


def shoe():
    """Stiff shoe with the ankle at the origin and the toe towards -z."""
    z = np.array([0.0735, 0.0725, 0.068, 0.055, 0.03, 0.0, -0.03, -0.06, -0.09, -0.118, -0.145, -0.168, -0.184, -0.194, -0.1955])
    out_ = np.array([0.002, 0.012, 0.026, 0.0345, 0.0385, 0.0385, 0.0375, 0.0395, 0.0445, 0.0475, 0.046, 0.041, 0.033, 0.020, 0.002])
    in_ = np.array([0.002, 0.012, 0.026, 0.0345, 0.037, 0.036, 0.034, 0.0345, 0.038, 0.042, 0.042, 0.039, 0.032, 0.020, 0.002])
    high = np.array([-0.037, -0.018, 0.010, 0.022, 0.012, 0.004, -0.004, -0.017, -0.031, -0.041, -0.046, -0.050, -0.054, -0.060, -0.068])
    low = np.array([-0.041, -0.060, -0.070, -0.077, -0.079, -0.078, -0.077, -0.079, -0.083, -0.085, -0.085, -0.084, -0.082, -0.079, -0.072])
    faces = 12 if LIGHT else 20
    step = slice(None, None, 2) if LIGHT else slice(None)
    z, out_, in_, high, low = (q[step] for q in (z, out_, in_, high, low))
    g = np.linspace(0, 2 * np.pi, faces + 1)[:-1] + np.pi / 2
    rows, col = [], []
    for i in range(len(z)):
        mid, half_ = (high[i] + low[i]) / 2, (high[i] - low[i]) / 2
        ca, sa = np.cos(g), np.sin(g)
        px = np.sign(ca) * abs(ca) ** 0.85 * np.where(ca > 0, out_[i], in_[i])
        # Narrow on top, as the laces close it; flat below.
        py = np.where(sa > 0, abs(sa) ** 0.95, -(abs(sa) ** 0.55))
        px = px * np.where(sa > 0, 1 - 0.22 * sa**2, 1)
        rows.append(np.stack([px, mid + py * half_, np.full(faces, z[i])], 1))
    rows = np.array(rows)
    M = np.zeros((rows.shape[0] * faces, COLS))
    M[:, POS] = rows.reshape(-1, 3)
    i = np.arange(len(M)).reshape(len(z), faces)
    n_ = np.roll(i, -1, 1)
    f = np.stack([i[:-1], n_[:-1], n_[1:], i[1:]], -1)
    c_ = np.full(f.shape[:2], K['shoeItem'])
    t = triangles(f.reshape(-1, 4))
    c_ = np.concatenate([c_.reshape(-1)] * 2)
    heel, toe = i[0], i[-1]
    caps = [(toe[0], toe[k + 1], toe[k]) for k in range(1, faces - 1)] + [(heel[0], heel[k], heel[k + 1]) for k in range(1, faces - 1)]
    caps = [c_ if np.cross(M[c_[1], POS] - M[c_[0], POS], M[c_[2], POS] - M[c_[0], POS])[2] * (1 if c_[0] < faces else -1) > 0 else c_[::-1] for c_ in caps]
    t = np.concatenate([t, np.array(caps)])
    c_ = np.concatenate([c_, np.full(len(caps), K['shoeItem'])])
    place_foot(M, t, c_, [
        ([lambda M: -0.066 - 0.10 * np.clip(-M[:, 2] - 0.02, 0, 0.09) - M[:, 1]], K['sole']),
        ([lambda M: 0.0145 - M[:, 0], lambda M: 0.0105 + M[:, 0], lambda M: -0.012 - M[:, 2], lambda M: M[:, 2] + 0.118, lambda M: M[:, 1] + 0.055], K['gap']),
        ([lambda M: 0.0075 - M[:, 0], lambda M: 0.0075 + M[:, 0], lambda M: M[:, 2] - 0.05, lambda M: M[:, 1] + 0.05], K['dark']),
    ])
    # Two dials on the outside, their wires over the tongue and the cleat.
    tree = BVHTree.FromPolygons([Vector(q) for q in rows.reshape(-1, 3)], [tuple(map(int, q)) for q in t])

    def on_shoe(p, way):
        where, nor, _, _ = tree.ray_cast(Vector(p + way * 0.1), Vector(-way))
        nor = np.array(nor)
        return np.array(where), nor * np.sign(nor @ way)

    r = np.linspace(0, 2 * np.pi, 9 if LIGHT else 13)
    for z_ in (-0.050, -0.084):
        at, way = on_shoe(A(0.018, -0.03, z_), unit(A(0.55, 0.83, 0)))
        u = unit(np.cross(way, A(0, 0, 1)))
        w = np.cross(way, u)
        solid([at + way * h_ + np.outer(np.cos(r) * k, u) + np.outer(np.sin(r) * k, w) for h_, k in ((-0.003, 0.0088), (0.0042, 0.0083), (0.0058, 0.0062), (0.0058, 0.0))], at - way * 0.02, K['glove'])
        for s in (-1, 1):
            path = [on_shoe(A(x, -0.02, z_ + s * (0.005 + 0.10 * (0.016 - x))), A(0, 1, 0)) for x in np.linspace(0.016, -0.017, 5)]
            solid([[q + n * 0.0012 + A(0, 0, k) for q, n in path] for k in (-0.0013, 0.0013)], A(0, -0.08, z_), K['glove'])
    solid([[A(x, y_, z_) for x in (-0.026, 0.026)] for y_, z_ in ((-0.083, -0.062), (-0.093, -0.066), (-0.093, -0.128), (-0.083, -0.132))], A(0, -0.07, -0.098), K['sole'], flat=True)


def solid(rows, center, color_, flat=False):
    p = np.asarray(rows, float)
    a, b = p.shape[:2]
    i = np.arange(a * b).reshape(a, b)
    q = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
    t = triangles(q)
    P_ = p.reshape(-1, 3)
    if flat:
        P_, t = P_[t].reshape(-1, 3), np.arange(3 * len(t)).reshape(-1, 3)
    M = np.zeros((len(P_), COLS))
    M[:, POS] = P_
    n = np.cross(P_[t[:, 1]] - P_[t[:, 0]], P_[t[:, 2]] - P_[t[:, 0]])
    bad = (n * (P_[t].mean(1) - center)).sum(1) < 0
    t[bad] = t[bad][:, ::-1]
    place_foot(M, t, np.full(len(t), color_), [])


def place_foot(M, t, c_, fields):
    # Cut and painted in its own space, where the ankle is the origin.
    base_ = c_[0]
    M[:, REST] = M[:, POS]
    set_normals(M, t)
    vol = (M[:, NOR] * (M[:, POS] - M[:, POS].mean(0))).sum()
    if fields:
        if vol < 0:
            t = t[:, ::-1]
        M[:, REST] = M[:, POS] + A(1, 0, 0)  # not on the middle line of the body
        set_normals(M, t)
        g = lambda f: lambda Q: f(Q[:, POS])
        M, t, c_ = paint(M, t, base_, [([g(f) for f in group], k) for group, k in fields])
        M[:, SHADE] = 0.25 * (np.interp(M[:, 4], [-0.09, -0.06], [1, 0]))
    M[:, POS] = ANKLE + M[:, POS] @ foot_turn.T
    M[:, NOR] = M[:, NOR] @ foot_turn.T
    M[:, REST] = A(1, 0, 0)
    M[:, WEI] = 0
    M[:, 9 + B['footR']] = 1
    add(M, t, c_)


jersey()
shorts()
leg()
sock()
arm_and_hand()
head()
helmet()
extras()
pockets()
shoe()

# ---------------------------------------------------------------- shadow of what is close: under the helmet, the hem, between the fingers
every, tri, base_ = [], [], 0
for M, t, _ in pieces:
    m, f = mirrored(M, t)
    every.append(m[:, POS])
    tri.append(f + base_)
    base_ += len(m)
world = BVHTree.FromPolygons([Vector(q) for q in np.concatenate(every)], [tuple(map(int, q)) for q in np.concatenate(tri)])
rng = np.random.default_rng(3)
ways = unit(rng.normal(size=(56, 3)))
FAR = 0.07
rows, faces, index_of = [], [], {}
for M, t, c_ in pieces:
    n = unit(M[:, NOR])
    lost = int((np.linalg.norm(M[:, NOR], axis=1) < 0.5).sum())
    if lost:
        print('without a normal:', lost, PALETTE[c_[0]])
    dark = np.zeros(len(M))
    for i in range(len(M)):
        s = total = 0.0
        for w in ways:
            q = w @ n[i]
            if q > 0.12:
                d = world.ray_cast(Vector(M[i, POS] + n[i] * 0.0025), Vector(w), FAR)[3]
                total += q
                s += q * (1 - d / FAR) if d is not None else 0
        dark[i] = s / max(total, 1e-6)
    # Not behind the knee: that shadow is there only while it is bent.
    knee_ = 4 * M[:, 9 + B['thighR']] * M[:, 9 + B['calfR']]
    M[:, SHADE] = np.clip((M[:, SHADE] + 0.85 * dark) * (1 - 0.75 * knee_), 0, 0.85)
    for q, k in zip(t, c_):
        f = []
        for v_ in q:
            key = (id(M), int(v_), int(k))
            if key not in index_of:
                index_of[key] = len(rows)
                rows.append(np.concatenate([M[v_], [k]]))
            f.append(index_of[key])
        faces.append(f)
rows, faces = np.array(rows), np.array(faces)
area = np.linalg.norm(np.cross(rows[faces[:, 1]][:, POS] - rows[faces[:, 0]][:, POS], rows[faces[:, 2]][:, POS] - rows[faces[:, 0]][:, POS]), axis=1)
faces = faces[area > 1e-9]
for (M, t, c_), name in zip(pieces, range(99)):
    print(name, len(t), PALETTE[c_[0]])

# ---------------------------------------------------------------- packing
w = np.clip(rows[:, WEI], 0, 1)
# The middle line belongs to both halves: the same place and the same pull from each side, or it would open.
middle = np.abs(rows[:, 3]) < 3e-4
rows[middle, 3] = rows[middle, 6] = 0
for a in range(5, NB, 2):
    w[middle, a] = w[middle, a + 1] = (w[middle, a] + w[middle, a + 1]) / 2
order = np.argsort(-w, 1)[:, :4]
k = np.take_along_axis(w, order, 1)
k[k < 0.004] = 0
k /= k.sum(1, keepdims=True)
q = np.round(k * 255).astype(int)
q[:, 0] += 255 - q.sum(1)
order[q == 0] = 0
parts = [
    np.round(rows[:, POS] * 16000).astype('<i2').tobytes(),
    np.round(unit(rows[:, NOR]) * 127).astype('i1').tobytes(),
    order.astype('u1').tobytes(),
    q.astype('u1').tobytes(),
    np.round(rows[:, SHADE] * 255).astype('u1').tobytes(),
    rows[:, -1].astype('u1').tobytes(),
]
if len(parts[1]) % 2:
    parts[1] += b''
blob = b''.join(parts) + faces.astype('<u2').tobytes()
OUT.write_text(json.dumps({'vertices': len(rows), 'triangles': len(faces), 'palette': PALETTE, 'data': base64.b64encode(blob).decode()}, separators=(',', ':')) + '\n')
print('half:', len(rows), 'vertices,', len(faces), 'triangles; file', OUT.stat().st_size // 1024, 'KB')
