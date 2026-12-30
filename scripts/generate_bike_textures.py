"""
Generates crisp HD procedural PBR textures for the MotoGP 09 bike & rider GLB.
All tintable materials (leather suit, painted fairing) stay bright neutral-grayscale
so Three.js can multiply them cleanly by each rider's exact livery color without
losing micro-grain, seam lines, or panel shading.
"""

import os
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "assets_src", "textures"))
MASK_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "public", "assets", "masks"))
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(MASK_DIR, exist_ok=True)


def make_carbon_weave(size=512):
    y, x = np.mgrid[0:size, 0:size]
    period = 16
    u = (x % period) / period
    v = (y % period) / period
    # 2x2 diagonal twill weave pattern
    diag = ((x // (period // 2)) + (y // (period // 2))) % 4
    horiz = diag < 2
    strand_h = 0.5 + 0.5 * np.sin(v * math.pi)
    strand_v = 0.5 + 0.5 * np.sin(u * math.pi)
    val = np.where(horiz, 0.08 + 0.14 * strand_h, 0.05 + 0.10 * strand_v)
    # Fine fiber gloss modulation
    val += np.where(horiz, np.sin(x * 1.9) * 0.012, np.sin(y * 1.9) * 0.012)
    val = np.clip(val, 0.03, 0.28)
    rgb = np.stack([val * 0.96, val * 0.98, val * 1.05], axis=-1)
    Image.fromarray((rgb * 255).astype(np.uint8)).save(os.path.join(OUT_DIR, "carbon_albedo.png"))
    rough = np.clip(np.where(horiz, 0.22 + 0.12 * (1 - strand_h), 0.34 + 0.12 * (1 - strand_v)), 0.15, 0.55)
    Image.fromarray((rough * 255).astype(np.uint8)).save(os.path.join(OUT_DIR, "carbon_rough.png"))


def make_leather_suit(size=512):
    rng = np.random.default_rng(42)
    # Fine leather micro-pebble grain
    noise = rng.normal(0.0, 0.045, (size, size)).astype(np.float32)
    base = np.clip(0.88 + noise, 0.72, 0.98)

    img = Image.fromarray((base * 255).astype(np.uint8), mode="L")
    img = img.filter(ImageFilter.GaussianBlur(radius=0.55))
    arr = np.array(img, dtype=np.float32) / 255.0

    # Perforated ventilation pinhole grid (signature MotoGP race leather!)
    y, x = np.mgrid[0:size, 0:size]
    cell_x = (x % 12) - 6
    cell_y = (y % 12) - 6
    offset_y = ((y + 6) % 12) - 6
    dots = ((cell_x ** 2 + cell_y ** 2) < 2.1) | (((x + 6) % 12 - 6) ** 2 + offset_y ** 2 < 2.1)
    # Confine perforations to subtle vertical chest/thigh panel zones
    zone = ((x > 72) & (x < 440)) & (((y % 128) > 18) & ((y % 128) < 110))
    arr = np.where(dots & zone, arr * 0.68, arr)

    # Keep leather grain crisp & organic without harsh crossbars that distort on curved UVs
    albedo = Image.fromarray((np.clip(arr, 0, 1) * 255).astype(np.uint8), mode="L").convert("RGB")
    albedo.save(os.path.join(OUT_DIR, "leather_albedo.png"))

    bump = Image.fromarray((np.clip(arr, 0, 1) * 255).astype(np.uint8), mode="L")
    bump.save(os.path.join(OUT_DIR, "leather_bump.png"))

    # Slightly satin shoulders/panels roughness
    rough = np.clip(0.46 + (1.0 - arr) * 0.25, 0.36, 0.72)
    Image.fromarray((rough * 255).astype(np.uint8), mode="L").save(os.path.join(OUT_DIR, "leather_rough.png"))


def make_tire_rubber(size=512):
    rng = np.random.default_rng(7)
    y, x = np.mgrid[0:size, 0:size]
    # Center band is smoother scrubbed racing slick; outer edges show hot scrubbed rubber grain!
    center_dist = np.abs((y / size) - 0.5) * 2.0
    grain = rng.normal(0.0, 0.038, (size, size)).astype(np.float32)
    scrub = np.sin(x * 0.08 + rng.normal(0, 0.4, (size, size))) * 0.015 * np.clip(center_dist * 1.4, 0.2, 1.0)
    val = np.clip(0.075 + grain * 0.35 + scrub * 0.35 - 0.02 * (center_dist < 0.32), 0.035, 0.14)
    rgb = np.stack([val, val, val * 1.04], axis=-1)
    Image.fromarray((rgb * 255).astype(np.uint8)).save(os.path.join(OUT_DIR, "tire_albedo.png"))

    # Subtle sidewall sheen band vs matte contact patch
    rough = np.clip(0.68 + 0.18 * (center_dist < 0.45) - 0.18 * (center_dist > 0.78), 0.48, 0.90)
    Image.fromarray((rough * 255).astype(np.uint8), mode="L").save(os.path.join(OUT_DIR, "tire_rough.png"))


def make_titanium_exhaust(w=256, h=256):
    y, x = np.mgrid[0:h, 0:w]
    u = x / float(w)
    # Brushed longitudinal metal + subtle blue/violet/amber heat-anodized weld tip gradient!
    rng = np.random.default_rng(99)
    brush = np.repeat(rng.normal(0.0, 0.03, (h, 1)), w, axis=1)
    r = np.full((h, w), 0.66) + brush
    g = np.full((h, w), 0.61) + brush
    b = np.full((h, w), 0.55) + brush

    # Heat tint toward the tip (u > 0.72)
    heat = np.clip((u - 0.68) / 0.32, 0.0, 1.0)
    r = r * (1 - heat * 0.55) + 0.25 * (np.sin(heat * 3.14) * 0.9)
    g = g * (1 - heat * 0.60) + 0.22 * (np.sin(heat * 3.14) * 0.4)
    b = b * (1 - heat * 0.15) + 0.45 * (heat ** 1.3)

    # Weld seam ring
    weld = (np.abs(u - 0.66) < 0.015) | (np.abs(u - 0.28) < 0.012)
    r = np.where(weld, r * 0.62, r)
    g = np.where(weld, g * 0.58, g)
    b = np.where(weld, b * 0.78, b)

    rgb = np.clip(np.stack([r, g, b], axis=-1), 0, 1)
    Image.fromarray((rgb * 255).astype(np.uint8)).save(os.path.join(OUT_DIR, "titanium_albedo.png"))


def make_brake_disc(size=256):
    y, x = np.mgrid[0:size, 0:size]
    cx = cy = size * 0.5
    dx = x - cx
    dy = y - cy
    r = np.sqrt(dx * dx + dy * dy) / (size * 0.5)
    ang = np.arctan2(dy, dx)

    # Radial brushed steel rotor rings
    brush = 0.72 + 0.08 * np.sin(r * 130.0)
    val = np.where(r > 0.52, brush, 0.22)  # dark aluminum carrier center
    # Drilled cooling holes
    holes = False
    for ring_r in (0.66, 0.77, 0.88):
        ring_band = np.abs(r - ring_r) < 0.025
        spoke = np.abs(np.sin(ang * 12.0 + ring_r * 9.0)) < 0.16
        holes = holes | (ring_band & spoke)
    val = np.where(holes, 0.06, val)

    # Gold carrier rivets
    rivets = (np.abs(r - 0.53) < 0.036) & (np.abs(np.sin(ang * 5.0)) < 0.22)
    rgb = np.stack([val, val, val * 1.03], axis=-1)
    rgb[rivets] = (0.85, 0.66, 0.24)
    Image.fromarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8)).save(os.path.join(OUT_DIR, "brake_disc.png"))


def make_dash_tft():
    img = Image.new("RGB", (256, 128), (12, 16, 22))
    d = ImageDraw.Draw(img)
    # Shift-light RPM bar
    for i in range(14):
        x0 = 18 + i * 16
        col = (34, 197, 94) if i < 7 else (250, 204, 21) if i < 11 else (239, 68, 68)
        d.rectangle([x0, 16, x0 + 12, 34], fill=col)
    # Gear box & digital speed blocks
    d.rectangle([16, 48, 86, 112], outline=(56, 189, 248), width=3)
    d.rectangle([38, 62, 64, 98], fill=(248, 250, 252))
    d.rectangle([104, 48, 240, 112], outline=(100, 116, 139), width=2)
    d.rectangle([118, 64, 226, 78], fill=(56, 189, 248))
    d.rectangle([118, 88, 192, 98], fill=(255, 87, 34))
    img.save(os.path.join(OUT_DIR, "dash_tft.png"))


def make_paint_livery_stripe(size=512):
    # Clean glossy metallic clearcoat micro-flake (no distorted wrapping stripes!)
    rng = np.random.default_rng(123)
    flake = rng.normal(0.0, 0.015, (size, size)).astype(np.float32)
    val = np.clip(0.96 + flake, 0.90, 1.0)
    img = Image.fromarray((val * 255).astype(np.uint8), mode="L").convert("RGB")
    img.save(os.path.join(OUT_DIR, "livery_albedo.png"))


def _uv_pt(u, v, s):
    return (u * s, (1.0 - v) * s)


def _save_mask(img, name, final_size=512):
    out = img.resize((final_size, final_size), resample=Image.Resampling.LANCZOS)
    out.save(os.path.join(MASK_DIR, name))
    out.save(os.path.join(OUT_DIR, name))


def _poly(draw, pts_uv, s, color):
    draw.polygon([_uv_pt(u, v, s) for (u, v) in pts_uv], fill=color)


def _line(draw, pts_uv, s, color, width=4):
    draw.line([_uv_pt(u, v, s) for (u, v) in pts_uv], fill=color, width=width, joint="curve")


def make_mask_torso(S=1024):
    """Dainese/Alpinestars-inspired MotoGP leather suit: sleek dorsal spine ridge, curved shoulder yokes, waist gussets."""
    P = (255, 0, 0)     # primary suit color
    A = (0, 255, 0)     # accent trim / dorsal chevron
    D = (0, 0, 255)     # dark leather / carbon stretch panels
    S_DARK = (0, 0, 95) # deep stitched seam / accordion rib

    img = Image.new("RGB", (S, S), P)
    d = ImageDraw.Draw(img)

    # Lower seat / pelvis dark leather wrap (v < 0.22)
    _poly(d, [(0.0, 0.0), (1.0, 0.0), (1.0, 0.19), (0.76, 0.27), (0.50, 0.21), (0.24, 0.27), (0.0, 0.19)], S, D)

    # Athletic tapered side flex gussets wrapping ribs (curved inward toward waist)
    for sign in (1, -1):
        cx = 0.25 if sign > 0 else 0.75
        _poly(d, [
            (cx - 0.11, 0.18), (cx + 0.11, 0.18),
            (cx + 0.075, 0.45), (cx + 0.055, 0.68),
            (cx - 0.055, 0.68), (cx - 0.075, 0.45),
        ], S, D)

    # Lower-back accordion leather stretch panel (classic MotoGP pro suit detail!)
    _poly(d, [(0.38, 0.22), (0.62, 0.22), (0.60, 0.41), (0.40, 0.41)], S, D)
    for rv in (0.25, 0.285, 0.32, 0.355, 0.39):
        _line(d, [(0.40, rv), (0.60, rv)], S, S_DARK, width=5)

    # Sleek tapered racing chevron running seamlessly up the integrated dorsal spine ridge!
    _poly(d, [
        (0.475, 0.41), (0.525, 0.41),
        (0.575, 0.64), (0.555, 0.87),
        (0.50, 0.92),
        (0.445, 0.87), (0.425, 0.64),
    ], S, D)
    # Razor-sharp inner accent racing dart along the spine crest
    _poly(d, [
        (0.49, 0.46), (0.51, 0.46),
        (0.535, 0.66), (0.525, 0.84),
        (0.50, 0.89),
        (0.475, 0.84), (0.465, 0.66),
    ], S, A)

    # Swept curved shoulder blade racing slashes flanking the spine ridge
    for du in (-1, 1):
        _poly(d, [
            (0.5 + du * 0.08, 0.64),
            (0.5 + du * 0.145, 0.56),
            (0.5 + du * 0.185, 0.72),
            (0.5 + du * 0.105, 0.84),
            (0.5 + du * 0.075, 0.80),
        ], S, D)
        _line(d, [
            (0.5 + du * 0.142, 0.58),
            (0.5 + du * 0.180, 0.72),
            (0.5 + du * 0.105, 0.835),
        ], S, A, width=7)
        # Subtle carbon shoulder cap yoke
        _poly(d, [
            (0.5 + du * 0.21, 0.66),
            (0.5 + du * 0.30, 0.69),
            (0.5 + du * 0.29, 0.83),
            (0.5 + du * 0.19, 0.84),
        ], S, D)

    # Snug dark collar trim around neck socket (v > 0.88)
    _poly(d, [(0.0, 0.89), (1.0, 0.89), (1.0, 1.0), (0.0, 1.0)], S, D)
    _line(d, [(0.0, 0.89), (0.5, 0.90), (1.0, 0.89)], S, A, width=6)

    # Crisp dark leather stitch seams outlining chest & shoulders
    _line(d, [(0.38, 0.22), (0.39, 0.42), (0.425, 0.64), (0.445, 0.87)], S, S_DARK, width=4)
    _line(d, [(0.62, 0.22), (0.61, 0.42), (0.575, 0.64), (0.555, 0.87)], S, S_DARK, width=4)

    # Perforated back leather ventilation dots for photorealism at chase cam distance
    for iu in range(34, 67, 2):
        for iv in range(44, 62, 2):
            u = iu / 100.0
            v = iv / 100.0
            if 0.045 < abs(u - 0.5) < 0.125:
                px, py = _uv_pt(u, v, S)
                d.ellipse([px - 2, py - 2, px + 2, py + 2], fill=(170, 0, 0))

    _save_mask(img, "mask_torso.png")


def make_mask_helmet(S=1024):
    """AGV Pista GP / MotoGP 09 helmet graphics: razor-sharp iridium visor, rear Kamm aero spoiler, swept side chevrons."""
    P = (255, 0, 0)     # primary shell paint
    A = (0, 255, 0)     # accent aero graphics & spoiler
    D = (0, 0, 255)     # carbon / rubber trim / vents
    VIS = (0, 0, 0)     # obsidian glossy mirror visor (roughness=0.04!)

    img = Image.new("RGB", (S, S), P)
    d = ImageDraw.Draw(img)

    # Rear integrated aero Kamm-tail spoiler & racing crown center stripe (v = 0.0 is rear tip!)
    _poly(d, [(0.0, 0.0), (1.0, 0.0), (1.0, 0.17), (0.72, 0.22), (0.50, 0.30), (0.28, 0.22), (0.0, 0.17)], S, A)
    _poly(d, [(0.0, 0.0), (1.0, 0.0), (1.0, 0.08), (0.0, 0.08)], S, D)
    # Sharp top-crown center aero blade stripe running back-to-brow
    _poly(d, [(0.465, 0.22), (0.535, 0.22), (0.525, 0.58), (0.50, 0.63), (0.475, 0.58)], S, A)
    _line(d, [(0.465, 0.22), (0.475, 0.58)], S, D, width=5)
    _line(d, [(0.535, 0.22), (0.525, 0.58)], S, D, width=5)

    # Swept dynamic side temple speed slashes (MotoGP signature look!)
    for du in (-1, 1):
        _poly(d, [
            (0.5 + du * 0.12, 0.26),
            (0.5 + du * 0.25, 0.20),
            (0.5 + du * 0.31, 0.42),
            (0.5 + du * 0.21, 0.52),
            (0.5 + du * 0.14, 0.38),
        ], S, D)
        _poly(d, [
            (0.5 + du * 0.14, 0.30),
            (0.5 + du * 0.24, 0.25),
            (0.5 + du * 0.28, 0.40),
            (0.5 + du * 0.17, 0.42),
        ], S, A)

    # Matte black lower chin / jawline rubber skirt
    _poly(d, [(0.0, 0.0), (0.14, 0.0), (0.14, 1.0), (0.0, 1.0)], S, D)
    _poly(d, [(0.86, 0.0), (1.0, 0.0), (1.0, 1.0), (0.86, 1.0)], S, D)
    _poly(d, [(0.0, 0.88), (1.0, 0.88), (1.0, 1.0), (0.0, 1.0)], S, D)

    # Front razor-sharp recessed curved iridium visor eyeport (v ~ 0.58..0.80, centered on crown/front!)
    visor_pts = [
        (0.23, 0.68), (0.31, 0.59), (0.50, 0.56), (0.69, 0.59), (0.77, 0.68),
        (0.75, 0.78), (0.64, 0.82), (0.50, 0.80), (0.36, 0.82), (0.25, 0.78),
    ]
    # Crisp dark rubber gasket halo around visor
    _poly(d, [(u + (u - 0.5) * 0.05, v + (v - 0.69) * 0.08) for (u, v) in visor_pts], S, D)
    _poly(d, visor_pts, S, VIS)

    # Chin air intake vent
    _poly(d, [(0.42, 0.86), (0.58, 0.86), (0.56, 0.92), (0.44, 0.92)], S, VIS)

    # Paired roughness map so painted dome is glossy (0.18) and visor is mirror-slick (0.04)!
    r_img = Image.new("L", (S, S), int(0.18 * 255))
    rd = ImageDraw.Draw(r_img)
    _poly(rd, visor_pts, S, int(0.035 * 255))
    r_out = r_img.resize((512, 512), resample=Image.Resampling.LANCZOS)
    r_out.save(os.path.join(MASK_DIR, "helmet_rough.png"))
    r_out.save(os.path.join(OUT_DIR, "helmet_rough.png"))

    _save_mask(img, "mask_helmet.png")


def make_mask_arm(S=512):
    """Smooth sleeve -> elbow slider -> dark forearm -> molded racing glove cuff."""
    P, A, D = (255, 0, 0), (0, 255, 0), (0, 0, 255)
    img = Image.new("RGB", (S, S), P)
    d = ImageDraw.Draw(img)

    # Dark inner arm stretch panel (u near 0.0/1.0 seam)
    _poly(d, [(0.0, 0.0), (0.18, 0.0), (0.18, 0.80), (0.0, 0.80)], S, D)
    _poly(d, [(0.82, 0.0), (1.0, 0.0), (1.0, 0.80), (0.82, 0.80)], S, D)
    # Shoulder stripe
    _poly(d, [(0.26, 0.04), (0.74, 0.04), (0.74, 0.14), (0.26, 0.14)], S, D)
    _poly(d, [(0.34, 0.07), (0.66, 0.07), (0.66, 0.11), (0.34, 0.11)], S, A)
    # Sculpted elbow slider pad (smooth rounded pill!)
    px, py = _uv_pt(0.50, 0.48, S)
    d.rounded_rectangle([px - 56, py - 42, px + 56, py + 42], radius=26, fill=D)
    d.rounded_rectangle([px - 38, py - 24, px + 38, py + 24], radius=16, fill=A)
    # Forearm gauntlet & dark leather glove (v > 0.68)
    _poly(d, [(0.0, 0.68), (1.0, 0.68), (1.0, 1.0), (0.0, 1.0)], S, D)
    _line(d, [(0.0, 0.68), (1.0, 0.68)], S, A, width=6)
    # Knuckle armor strip
    _poly(d, [(0.30, 0.86), (0.70, 0.86), (0.70, 0.91), (0.30, 0.91)], S, A)
    _save_mask(img, "mask_arm.png", final_size=256)


def make_mask_leg(S=512):
    """Muscular leather thigh -> smooth oval knee puck slider -> dark shin -> racing boot & heel/toe sliders."""
    P, A, D = (255, 0, 0), (0, 255, 0), (0, 0, 255)
    img = Image.new("RGB", (S, S), P)
    d = ImageDraw.Draw(img)

    # Dark inner thigh tank-grip panel
    _poly(d, [(0.0, 0.0), (0.20, 0.0), (0.20, 0.56), (0.0, 0.56)], S, D)
    _poly(d, [(0.80, 0.0), (1.0, 0.0), (1.0, 0.56), (0.80, 0.56)], S, D)
    # Smooth diagonal thigh racing slash
    _poly(d, [(0.30, 0.14), (0.68, 0.24), (0.68, 0.30), (0.30, 0.20)], S, A)
    # Smooth rounded knee puck slider!
    px, py = _uv_pt(0.50, 0.42, S)
    d.rounded_rectangle([px - 62, py - 48, px + 62, py + 48], radius=32, fill=D)
    d.rounded_rectangle([px - 42, py - 30, px + 42, py + 30], radius=22, fill=A)
    # Calf, ankle & sculpted racing boot (v > 0.55)
    _poly(d, [(0.0, 0.55), (1.0, 0.55), (1.0, 1.0), (0.0, 1.0)], S, D)
    _line(d, [(0.0, 0.55), (1.0, 0.55)], S, A, width=6)
    # Boot heel cup & toe slider highlights
    _poly(d, [(0.22, 0.72), (0.78, 0.72), (0.78, 0.78), (0.22, 0.78)], S, A)
    _poly(d, [(0.28, 0.90), (0.72, 0.90), (0.72, 0.98), (0.28, 0.98)], S, A)
    _save_mask(img, "mask_leg.png", final_size=256)


def make_mask_fairing(S=1024):
    """Crisp MotoGP 09 fairing livery: swept diagonal speed slash, carbon belly keel, shark-gill radiator vents, ram-air intake."""
    P, A, D, VIS = (255, 0, 0), (0, 255, 0), (0, 0, 255), (0, 0, 0)
    img = Image.new("RGB", (S, S), P)
    d = ImageDraw.Draw(img)

    # Lower carbon belly keel (near u=0.0 and u=1.0 bottom seam)
    _poly(d, [(0.0, 0.0), (0.20, 0.0), (0.17, 1.0), (0.0, 1.0)], S, D)
    _poly(d, [(0.80, 0.0), (1.0, 0.0), (1.0, 1.0), (0.83, 1.0)], S, D)

    # Swept aerodynamic racing slashes on both flanks (nose -> rear cutback)
    for cx, sgn in ((0.25, 1), (0.75, -1)):
        # Wide dark contrast lower shoulder sweep
        _poly(d, [
            (cx - sgn * 0.11, 0.08), (cx - sgn * 0.01, 0.18),
            (cx + sgn * 0.09, 0.92), (cx - sgn * 0.04, 0.92),
        ], S, D)
        # Razor-sharp vivid accent speed slash
        _poly(d, [
            (cx - sgn * 0.04, 0.08), (cx + sgn * 0.01, 0.12),
            (cx + sgn * 0.125, 0.88), (cx + sgn * 0.075, 0.88),
        ], S, A)
        # 3 crisp diagonal shark-gill heat extraction vents!
        for k in range(3):
            vy = 0.56 + k * 0.085
            _poly(d, [
                (cx - sgn * 0.08, vy), (cx + sgn * 0.03, vy + 0.045),
                (cx + sgn * 0.03, vy + 0.072), (cx - sgn * 0.08, vy + 0.027),
            ], S, VIS)

    # Front nose number plate / recessed ram-air mouth (v < 0.10, top/front centered at u=0.5)
    _poly(d, [(0.42, 0.0), (0.58, 0.0), (0.56, 0.08), (0.44, 0.08)], S, VIS)
    _line(d, [(0.42, 0.08), (0.58, 0.08)], S, A, width=6)

    # Clean nose center pinstripe running to windscreen base
    _poly(d, [(0.485, 0.08), (0.515, 0.08), (0.515, 0.42), (0.485, 0.42)], S, A)

    _save_mask(img, "mask_fairing.png")


def make_mask_tank(S=512):
    """Sculpted fuel tank: matte dark knee-grip pockets, carbon center spine pad, twin pinstripes."""
    P, A, D = (255, 0, 0), (0, 255, 0), (0, 0, 255)
    img = Image.new("RGB", (S, S), P)
    d = ImageDraw.Draw(img)

    # Side dark tank knee-grip pads
    _poly(d, [(0.08, 0.30), (0.28, 0.25), (0.31, 0.85), (0.10, 0.82)], S, D)
    _poly(d, [(0.72, 0.25), (0.92, 0.30), (0.90, 0.82), (0.69, 0.85)], S, D)
    # Center carbon tank protector strip + fuel cap ring
    _poly(d, [(0.455, 0.05), (0.545, 0.05), (0.56, 0.98), (0.44, 0.98)], S, D)
    _line(d, [(0.42, 0.14), (0.42, 0.92)], S, A, width=6)
    _line(d, [(0.58, 0.14), (0.58, 0.92)], S, A, width=6)
    px, py = _uv_pt(0.50, 0.36, S)
    d.ellipse([px - 28, py - 28, px + 28, py + 28], outline=A, width=6)
    _save_mask(img, "mask_tank.png", final_size=256)


def make_mask_tail(S=1024):
    """MotoGP 09 tail cowling: suede saddle pocket, carbon undertail diffuser, twin aero duct stripes."""
    P, A, D, VIS = (255, 0, 0), (0, 255, 0), (0, 0, 255), (0, 0, 0)
    img = Image.new("RGB", (S, S), P)
    d = ImageDraw.Draw(img)

    # Undertail recessed carbon diffuser (bottom edges near u=0 and u=1)
    _poly(d, [(0.0, 0.0), (0.25, 0.0), (0.28, 1.0), (0.0, 1.0)], S, D)
    _poly(d, [(0.75, 0.0), (1.0, 0.0), (1.0, 1.0), (0.72, 1.0)], S, D)

    # Front dark suede rider seat saddle (v < 0.28)
    _poly(d, [(0.0, 0.0), (1.0, 0.0), (1.0, 0.24), (0.72, 0.31), (0.50, 0.26), (0.28, 0.31), (0.0, 0.24)], S, D)

    # Swept twin outer tail buttress racing stripes & recessed aero vent slit
    for du in (-1, 1):
        _poly(d, [
            (0.5 + du * 0.09, 0.32), (0.5 + du * 0.145, 0.32),
            (0.5 + du * 0.195, 0.92), (0.5 + du * 0.14, 0.92),
        ], S, A)
        _poly(d, [
            (0.5 + du * 0.19, 0.50), (0.5 + du * 0.23, 0.52),
            (0.5 + du * 0.23, 0.72), (0.5 + du * 0.19, 0.70),
        ], S, VIS)

    # Clean dark center spine vent slot on tail hump
    _poly(d, [(0.46, 0.42), (0.54, 0.42), (0.525, 0.86), (0.475, 0.86)], S, D)

    _save_mask(img, "mask_tail.png")


if __name__ == "__main__":
    make_carbon_weave()
    make_leather_suit()
    make_tire_rubber()
    make_titanium_exhaust()
    make_brake_disc()
    make_dash_tft()
    make_paint_livery_stripe()
    make_mask_torso()
    make_mask_helmet()
    make_mask_arm()
    make_mask_leg()
    make_mask_fairing()
    make_mask_tank()
    make_mask_tail()
    print("GENERATED_TEXTURES_OK:", sorted(os.listdir(OUT_DIR)))
    print("GENERATED_MASKS_OK:", sorted(os.listdir(MASK_DIR)))
