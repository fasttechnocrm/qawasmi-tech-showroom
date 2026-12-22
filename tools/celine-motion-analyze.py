#!/usr/bin/env python3
"""Builds data/celine/video-motion.js from Celine's filmed clips.

For every clip it measures, 12 times per second:
  - where her head, hips and feet are and where the edges of both legs run (so a transition can
    move her body and legs from the pose of one clip into the pose of the next, the way a person
    shifts their weight, instead of dissolving one picture into another), and
  - a compact description of her upper-body pose (so the player can leave one clip and enter the
    next at the two moments where she is in almost the same position).

Usage:  python3 tools/celine-motion-analyze.py <folder with celine-*.mp4> <output .js>
Needs:  ffmpeg, numpy, scipy.  Re-run it whenever a clip is replaced or added.
"""
import json, os, subprocess, sys
import numpy as np
from scipy.ndimage import gaussian_filter, gaussian_filter1d, map_coordinates, median_filter

SRC, OUT = sys.argv[1], sys.argv[2]
W, H, FPS = 180, 320, 12
DW, DH, NPC = 48, 48, 12
LEG0, LEG1, Y0 = 0.63, 0.86, 0.75      # rows used to fit the leg edges; lines are x = a + b * (y - Y0)
YHIP, YANK = 0.585, 0.875              # hip line (legs take over below it) and ankle line (feet move rigidly)


def smooth(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def load(path):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-vf", f"fps={FPS},scale={W}:{H}:flags=area",
         "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    rgb = np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(np.float32) / 255
    dur = float(subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True, check=True).stdout)
    m = np.maximum(rgb[..., 0], rgb[..., 2])
    alpha = 1 - smooth(0.06, 0.2, rgb[..., 1] - m)          # same key as the WebGL shader
    lum = 0.35 * rgb[..., 0] + 0.3 * np.minimum(rgb[..., 1], m + 0.02) + 0.35 * rgb[..., 2]
    return alpha, lum * alpha, dur


def edge(a_row, i, step):
    """sub-pixel position of the 0.5 crossing next to pixel i (inside), going outwards by step."""
    j = i + step
    if j < 0 or j >= len(a_row):
        return i + 0.5 + 0.5 * step
    a0, a1 = a_row[i], a_row[j]
    f = (a0 - 0.5) / max(a0 - a1, 1e-6)
    return i + 0.5 + step * min(max(f, 0.0), 1.0)


def fit(ys, xs):
    if len(ys) < 4:
        return None
    b, a = np.polyfit(np.array(ys) - Y0, np.array(xs), 1)
    return float(a), float(b)


def measure(a):
    """[head x, head top y, feet bottom y, then leg lines: a,b for left edge, inner-left, inner-right, right edge]"""
    xs = (np.arange(W) + 0.5) / W
    rows = np.where((a > 0.5).sum(1) >= 3)[0]
    top, bot = rows[0], rows[-1]
    h = bot - top
    band = a[top:int(top + 0.05 * h) + 1]
    hx = float((band * xs).sum() / max(band.sum(), 1e-6))
    prof = a.max(1)
    topf = (top - min(1.0, float(prof[max(top - 1, 0)])) + 0.5) / H
    botf = (bot + min(1.0, float(prof[min(bot + 1, H - 1)])) + 0.5) / H
    L, R, G1, G2, yy, yg = [], [], [], [], [], []
    for r in range(int(LEG0 * H), int(LEG1 * H)):
        on = np.where(a[r] > 0.5)[0]
        if len(on) < 6:
            continue
        y = (r + 0.5) / H
        l, rr = edge(a[r], on[0], -1) / W, edge(a[r], on[-1], 1) / W
        yy.append(y); L.append(l); R.append(rr)
        inner = np.where(a[r, on[0]:on[-1] + 1] <= 0.5)[0]
        if len(inner) >= 1:
            g1, g2 = on[0] + inner[0] - 1, on[0] + inner[-1] + 1
            yg.append(y); G1.append(edge(a[r], g1, 1) / W); G2.append(edge(a[r], g2, -1) / W)
    fl, fr = fit(yy, L), fit(yy, R)
    if len(yg) >= 0.3 * len(yy):
        f1, f2 = fit(yg, G1), fit(yg, G2)
    else:                                   # legs together: the seam runs down the middle
        f1 = f2 = ((fl[0] + fr[0]) / 2, (fl[1] + fr[1]) / 2)
    return [hx, topf, botf, fl[0], fl[1], f1[0], f1[1], f2[0], f2[1], fr[0], fr[1]]


clips = {}
for f in sorted(os.listdir(SRC)):
    if not (f.startswith("celine-") and f.endswith(".mp4")):
        continue
    name = f[len("celine-"):-4].replace("-", "_")
    alpha, plum, dur = load(os.path.join(SRC, f))
    tr = np.array([measure(a) for a in alpha])
    tr = gaussian_filter1d(median_filter(tr, size=(5, 1), mode="nearest"), 1.2, axis=0, mode="nearest")
    clips[name] = dict(alpha=alpha, plum=plum, dur=dur, tr=tr)


def hipx(tr):
    k = YHIP - Y0
    return (tr[:, 3] + tr[:, 4] * k + tr[:, 9] + tr[:, 10] * k) / 2


allt = np.concatenate([c["tr"] for c in clips.values()])
REF = dict(hx=float(np.median(allt[:, 0])), hy=float(np.median(allt[:, 1])), px=float(np.median(hipx(allt))))

# upper-body pose descriptors: head top .. hip line, drawn with head and hips moved onto the reference
gy, gx = np.meshgrid(REF["hy"] - 0.02 + (np.arange(DH) + 0.5) / DH * (YHIP - REF["hy"] + 0.02),
                     0.5 + ((np.arange(DW) + 0.5) / DW - 0.5) * 0.9, indexing="ij")
feats = []
for name, c in clips.items():
    px = hipx(c["tr"])
    for i in range(len(c["alpha"])):
        hx, hy = c["tr"][i, 0], c["tr"][i, 1]
        k = np.clip((YHIP - gy) / (YHIP - REF["hy"]), 0, 1.1)             # 0 at hips, 1 at head
        sx = gx - ((REF["px"] - px[i]) * (1 - k) + (REF["hx"] - hx) * k)
        sy = gy - (REF["hy"] - hy) * k
        co = [sy * H - 0.5, sx * W - 0.5]
        a = map_coordinates(gaussian_filter(c["alpha"][i], 1.2), co, order=1, mode="constant")
        l = map_coordinates(gaussian_filter(c["plum"][i], 1.2), co, order=1, mode="constant")
        feats.append(np.concatenate([a.ravel(), 0.7 * l.ravel()]))
X = np.array(feats, np.float64)
X -= X.mean(0)
U, S, _ = np.linalg.svd(X, full_matrices=False)
P = U[:, :NPC] * S[:NPC]
steps, pos = [], 0
for name, c in clips.items():
    n = len(c["alpha"])
    steps += list(np.linalg.norm(P[pos + 1:pos + n] - P[pos:pos + n - 1], axis=1))
    c["p"] = (pos, n)
    pos += n
P /= np.median(steps)      # unit = the typical change between two consecutive samples (natural motion)
print("variance kept by %d components: %.1f%%" % (NPC, 100 * (S[:NPC] ** 2).sum() / (S ** 2).sum()))

data = {"fps": FPS, "y0": Y0, "yhip": YHIP, "yank": YANK, "npc": NPC, "clips": {}}
for name, c in clips.items():
    pos, n = c["p"]
    tr = c["tr"]
    data["clips"][name] = {
        "d": round(c["dur"], 3),
        "a": [int(round(v * 10000)) for v in tr.ravel()],
        "p": [int(round(v * 20)) for v in P[pos:pos + n].ravel()],
    }
    k = YANK - Y0
    gap = (tr[:, 7] + tr[:, 8] * k) - (tr[:, 5] + tr[:, 6] * k)
    wid = (tr[:, 9] + tr[:, 10] * k) - (tr[:, 3] + tr[:, 4] * k)
    print(f"{name:9s} n={n:3d} head x {tr[:,0].min():.3f}-{tr[:,0].max():.3f} top {tr[:,1].min():.3f}-{tr[:,1].max():.3f} "
          f"bottom {tr[:,2].min():.3f}-{tr[:,2].max():.3f} hip x {hipx(tr).min():.3f}-{hipx(tr).max():.3f} "
          f"ankle gap {gap[0]:.3f}>{gap.min():.3f}..{gap.max():.3f}>{gap[-1]:.3f} width {wid[0]:.3f}>{wid[-1]:.3f}")
with open(OUT, "w", encoding="utf-8") as fh:
    fh.write("/* CELINE · motion map of the filmed clips. Generated by tools/celine-motion-analyze.py - do not edit by hand.\n"
             "   Per clip: d = seconds; a = 11 numbers per sample (x10000, y down): head x, head top, feet bottom, then the four\n"
             "   leg edges (outer left, inner left, inner right, outer right) as x = a + b*(y - y0); p = pose description per sample (x20). */\n")
    fh.write("window.CELINE_VIDEO_MOTION=" + json.dumps(data, separators=(",", ":")) + ";\n")
if os.environ.get("CELINE_DEBUG"):
    np.save(os.environ["CELINE_DEBUG"], {"P": P, "clips": {k: v["p"] for k, v in clips.items()}, "tr": {k: v["tr"] for k, v in clips.items()}}, allow_pickle=True)
