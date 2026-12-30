"""Append completed wx-grid runs to the lighting gallery. See README.md."""
import argparse
import hashlib
import json
from pathlib import Path
import re

from PIL import Image

TIMES = ("dawn", "day", "dusk", "night")
WETNESS = {"dry": 0, "wet": 0.5, "rain": 1, "storm": 1, "overcast": 0, "fog": 0}
KEYS = [f"{t}-{w}" for t in TIMES for w in WETNESS]


def read_run(folder, images):
    run = {"id": folder.name, "views": {}}
    if not re.fullmatch(r"[a-z0-9_-]+", folder.name):
        raise ValueError(f"Invalid run name {folder.name}")
    for turn in (1, 5):
        view = f"T{turn}"
        root = folder / view
        report = json.loads((root / "luminance.json").read_text())
        if (report["tool"] != "wx-grid" or report["turn"] != turn
                or set(report["cells"]) != set(KEYS)):
            raise ValueError(f"Expected a complete wx-grid at {root}")
        for field in ("track", "backend", "tier", "seed", "viewport", "renderScale"):
            if run.setdefault(field, report[field]) != report[field]:
                raise ValueError(f"Mismatched {field} at {root}")
        data = {k: report[k] for k in ("camera", "capturedAt")}
        data["cells"] = {}
        run["views"][view] = data
        for key in KEYS:
            cell = report["cells"][key]
            path = root / (key + ".png")
            if (cell["file"] != path.name or cell["wetness"] != WETNESS[key.split("-")[1]]
                    or cell["evidence"] != "scene-content"):
                raise ValueError(f"Invalid capture evidence at {path}")
            with Image.open(path) as image:
                if image.format != "PNG" or image.size != (run["viewport"]["width"], run["viewport"]["height"]):
                    raise ValueError(f"Unexpected image at {path}")
                image.verify()
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            images[digest] = path
            data["cells"][key] = dict(sha256=digest, **{
                k: cell[k] for k in ("meanL", "saturation", "wetness", "fromBaseline") if k in cell
            })
    return run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folders", nargs="+", type=Path)
    parser.add_argument("--out", type=Path, default=Path("site/lighting"))
    args = parser.parse_args()
    index = args.out / "index.json"
    runs = json.loads(index.read_text()) if index.exists() else []
    by_id = {run["id"]: run for run in runs}
    images = {}
    for folder in args.folders:
        run = read_run(folder, images)
        if by_id.setdefault(run["id"], run) != run:
            raise ValueError(f"Run {run['id']} changed. Use a new folder name to retain the old run.")
    store = args.out / "images"
    store.mkdir(parents=True, exist_ok=True)
    for digest, source in images.items():
        target = store / (digest + ".png")
        data = source.read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Image changed during import at {source}")
        if not target.exists():
            target.write_bytes(data)
        elif target.read_bytes() != data:
            raise ValueError(f"Corrupt image at {target}")
    runs = sorted(by_id.values(), key=lambda r: (r["track"], r["views"]["T1"]["capturedAt"], r["id"]))
    tmp = index.with_suffix(".tmp")
    tmp.write_text(json.dumps(runs, indent=2, allow_nan=False) + "\n")
    tmp.replace(index)
    print(f"{len(runs)} runs, {len(runs) * 48} frames, {len(list(store.glob('*.png')))} images")


if __name__ == "__main__":
    main()
