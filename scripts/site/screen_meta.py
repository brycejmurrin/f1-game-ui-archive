"""Per-screen facts that are not in a snapshot's images: near-duplicate screens and by-design n/a cells (#74).

  aliases()       config/screen-aliases.json: {screen: {of, kind: alias|variant, why}}
  na_cells(id)    {cell: reason} for the cells a screen is NOT shot in on purpose (not a capture failure):
                    hudmock-*  portrait: f1-game's tools/shot/hud-mock.mjs has no portrait layout
                    archive recipe screens (config/extra-screens.json, #75) with an "only" restriction,
                    e.g. steerphone (only: fine, the door is hidden on touch) and phonepad (only: touch)
                    lane profiles (config/capture.json profiles, light): every cell outside their screens x forms
  PROFILES / PAIR_PROFILES / LANE_PROFILES / PROFILE_LABEL / profile_wants(): config/capture.json `profiles` (#129 W12)

Used by review-digest.py (digest.json), agent_manifest.py (latest/index.json) and gallery.py (badges, notes).
Standard library only. APEX_SCREEN_ALIASES / APEX_EXTRA_SCREENS override the config paths (tests).
"""
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _profiles_cfg(path=None):
    """config/capture.json `profiles` ({name: spec}, "_" notes dropped) and its cells; APEX_CAPTURE_CONFIG overrides."""
    p = path or os.environ.get("APEX_CAPTURE_CONFIG") or ROOT / "config" / "capture.json"
    try:
        doc = json.loads(Path(p).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        doc = {}
    prof = {k: v for k, v in (doc.get("profiles") or {}).items() if not k.startswith("_") and isinstance(v, dict)}
    return prof or {"default": {}, "bryce": {}}, doc.get("cells") or []


_PROF, _CELLS = _profiles_cfg()
# The compare PAIR: every screen x form has a default and a bryce image.
PAIR_PROFILES = ["default", "bryce"]
# Every archive profile, config order (config/capture.json profiles): the pair, then the lane (variant) profiles, e.g.
# light (#129 W12: the light theme on a subset of screens and forms, stored on the pair's entry as img.light).
PROFILES = list(_PROF)
LANE_PROFILES = [p for p, v in _PROF.items() if v.get("lane") is True]
PROFILE_LABEL = {p: (v.get("label") or p) for p, v in _PROF.items()}
# forms a lane profile has cells in
PROFILE_FORMS = {p: [c["form"] for c in _CELLS if c.get("profile") == p] for p in PROFILES}


def profile_wants(profile, screen):
    """Does `profile` shoot `screen` (its config `screens`, exact id or 'prefix*')? A pair profile shoots every screen."""
    spec = _PROF.get(profile) or {}
    pats = spec.get("screens")
    if not isinstance(pats, list):
        return True
    return any(screen.startswith(x[:-1]) if x.endswith("*") else screen == x for x in pats)


def lane_na(screen):
    """{cell: reason} for the lane-profile cells `screen` has none of by design (outside the profile's subset)."""
    out = {}
    for p in LANE_PROFILES:
        why = (f"the {p} profile is a subset by design: only the screens config/capture.json profiles.{p}.screens lists, "
               f"in {' and '.join(PROFILE_FORMS[p]) or 'no form'}")
        if not profile_wants(p, screen):  # only its own forms: it has no cell at all in the others
            for f in PROFILE_FORMS[p]:
                out[f"{p}/{f}"] = why
    return out
# The archive's forms, in display order: the single list every Python builder takes its forms from
# (config/capture.json cells name the same set; tests/forms.test.mjs keeps every hardcoded copy in step).
# ipadportrait / ipadlandscape: f1-game's iPad Pro 11 cells (ios-ipad-*, 834x1194 at DPR 1).
FORMS = ["portrait", "landscape", "desktop", "ipadportrait", "ipadlandscape"]
# Per form: short label, viewport size, and the CSS px x DPR the archive shoots it at.
FORM_LABEL = {"portrait": "Portrait", "landscape": "Landscape", "desktop": "Desktop",
              "ipadportrait": "iPad portrait", "ipadlandscape": "iPad landscape"}
FORM_SIZE = {"portrait": (393, 852), "landscape": (852, 393), "desktop": (1280, 800),
             "ipadportrait": (834, 1194), "ipadlandscape": (1194, 834)}
FORM_DPR = {"portrait": 3, "landscape": 3, "desktop": 1, "ipadportrait": 1, "ipadlandscape": 1}
# A profile shot at its own window instead of the form's: bryce/desktop is Bryce's computer (f1-game #15708 A6).
# The same size as config/capture.json's viewport for that cell; tests/forms.test.mjs keeps them in step.
PROFILE_SIZE = {("bryce", "desktop"): (1728, 1117)}
PHONE_FORMS = ("portrait", "landscape")
TOUCH_FORMS = ("portrait", "landscape", "ipadportrait", "ipadlandscape")
HUD_PREFIX = "hudmock-"


def form_desc(form):
    """'Portrait 393x852 @3x' style label (the compare site's viewport description)."""
    w, h = FORM_SIZE[form]
    own = "".join(f" ({p.capitalize()} {pw}x{ph})" for (p, f), (pw, ph) in PROFILE_SIZE.items() if f == form)
    return f"{FORM_LABEL[form]} {w}x{h} @{FORM_DPR[form]}x{own}"


def form_aspect(form):
    """height / width of one form's screenshots."""
    w, h = FORM_SIZE[form]
    return h / w


HUD_PORTRAIT = ("f1-game's HUD mock (tools/shot/hud-mock.mjs) has no portrait layout: the race HUD is "
                "landscape-only on phones, so hudmock-* is shot in landscape, desktop and the iPad forms only")
# "only" in config/extra-screens.json -> the forms a recipe screen exists in, and why the others are n/a.
# Runtime truth is a media query (extra-screens.mjs ONLY_MEDIA): iPads are coarse pointers.
ONLY = {
    "touch": (TOUCH_FORMS, "the door only exists on touch devices (phones and iPads), so there is no desktop screen"),
    "fine": (("desktop",), "the door is hidden on touch devices (mouse/trackpad only), so there is no phone or iPad screen"),
    "landscape": (("landscape", "desktop", "ipadlandscape"), "landscape-only screen"),
    "portrait": (("portrait", "ipadportrait"), "portrait-only screen"),
    "rotategate": (("portrait",), "only a phone held in portrait shows the race's rotate gate"),
}


def _load(p):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def aliases(path=None):
    """{screen: {"of", "kind", "why"}} for every declared near-duplicate (missing file: {})."""
    p = path or os.environ.get("APEX_SCREEN_ALIASES") or ROOT / "config" / "screen-aliases.json"
    doc = _load(p) or {}
    out = {}
    for sid, a in (doc.get("aliases") or {}).items():
        if isinstance(a, dict) and a.get("of") and a.get("of") != sid:
            out[sid] = {"of": a["of"], "kind": a.get("kind") if a.get("kind") in ("alias", "variant") else "alias",
                        "why": a.get("why") or ""}
    return out


def alias_children(al):
    """{canonical: [screens marked as its alias/variant]}."""
    out = {}
    for sid, a in sorted(al.items()):
        out.setdefault(a["of"], []).append(sid)
    return out


def _recipes(path=None):
    p = path or os.environ.get("APEX_EXTRA_SCREENS") or ROOT / "config" / "extra-screens.json"
    doc = _load(p) or {}
    rs = doc.get("screens") if isinstance(doc, dict) else doc
    if isinstance(doc, dict) and rs is None:
        rs = doc.get("recipes")
    return {r["id"]: r for r in rs or [] if isinstance(r, dict) and r.get("id")}


def na_cells(screen, recipes=None):
    """{cell: reason} for the cells `screen` is not shot in by design."""
    if screen.startswith(HUD_PREFIX):  # the race HUD has its own cells (config hud.cells): no lane profile there
        return {f"{p}/portrait": HUD_PORTRAIT for p in PAIR_PROFILES}
    r = (recipes if recipes is not None else _recipes()).get(screen)
    if not r or r.get("only") not in ONLY:
        return lane_na(screen)
    forms, why = ONLY[r["only"]]
    why = r.get("na_why") or why
    return {**{f"{p}/{f}": why for p in PAIR_PROFILES for f in FORMS if f not in forms}, **lane_na(screen)}


def na_forms(screen, recipes=None):
    """{form: reason} for the forms where every profile is n/a (what the gallery's form filter needs)."""
    cells = na_cells(screen, recipes)
    out = {}
    for f in FORMS:
        rs = [cells.get(f"{p}/{f}") for p in PAIR_PROFILES]
        if all(rs):
            out[f] = rs[0]
    return out


def recipes():
    return _recipes()
