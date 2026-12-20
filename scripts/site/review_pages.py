"""Per-snapshot phone review pages: site/snapshots/<id>/review/index.html.

Each page is a small static shell; the app itself is shared in site/review/ (review.mjs, review-core.mjs,
review.css), so a fix there reaches every snapshot without a rebuild. build-archive-index.py calls
write_review_pages() for every snapshot on each run (publish.py and deploy-pages.yml both run it), which
also backfills snapshots made before this existed. Candidates (site/candidates/<id>/, same layout) get the
same page; ?base=<snapshot id> on any review URL picks the baseline. Standard library only.
"""
import html
from pathlib import Path

REVIEW_DIR = "review/"


# Candidate pages (unreviewed f1-game data, #37): no inline script at all, only the archive's own module.
# Same policy as scripts/capture/candidate-safety.mjs CSP_BASE.
CANDIDATE_CSP = ("default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; "
                 "connect-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; "
                 "frame-src 'none'; script-src 'self'")


def review_shell(sid, csp=False):
    e = lambda v: html.escape(str(v), quote=True)  # noqa: E731
    meta = f'<meta http-equiv="Content-Security-Policy" content="{CANDIDATE_CSP}">\n' if csp else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
{meta}<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>Review {e(sid)} — Apex UI Archive</title>
<link rel="stylesheet" href="../../../review/review.css">
<script type="module" src="../../../review/review.mjs"></script>
</head>
<body>
<header class="top">
<div class="prog"><i id="prog"></i></div>
<div class="row">
<a class="btn" id="home" href="../../../" aria-label="Archive home">&#8962;</a>
<div class="title" id="ttl" aria-live="polite"><b>Loading {e(sid)}&hellip;</b></div>
<span class="badge" id="badge" hidden></span>
<span class="count" id="count">&hellip;</span>
</div>
</header>
<main class="stage" id="stage" aria-label="Screenshot. Tap to toggle, swipe to move, pinch to zoom.">
<img id="img" alt="" decoding="async">
<span class="tag" id="tag" hidden></span>
<span class="hint" id="src"></span>
<div class="msg" id="msg" hidden></div>
</main>
<footer class="bottom">
<div class="chips" role="toolbar" aria-label="Filter">
<button type="button" data-changed="1" aria-pressed="false">Changed</button>
<button type="button" data-changed="0" aria-pressed="true">All</button>
<span class="sep"></span>
<button type="button" data-form="" aria-pressed="true">Any form</button>
</div>
<div class="actions">
<button type="button" id="prev" aria-label="Previous screen">&#8249;</button>
<button type="button" id="mode" class="mode" aria-pressed="false" title="Tap the image to toggle">Default &#8644; Bryce</button>
<button type="button" id="zoom" aria-label="Reset zoom">1&times;</button>
<span class="grow"></span>
<a class="btn flagbtn" id="flag" target="_blank" rel="noopener" aria-label="Flag this screen">&#9873;<span class="lbl"> Flag</span></a>
<a class="btn" id="compare" href="../compare/" aria-label="Open compare site">&#9638;</a>
<button type="button" id="next" aria-label="Next screen">&#8250;</button>
</div>
</footer>
<noscript><p class="msg">The review page needs JavaScript. <a href="../compare/">Open the compare site</a>.</p></noscript>
</body>
</html>
"""


def write_review_pages(site, sids, kind="snapshots"):
    """Write (or refresh) review/index.html for each id under site/<kind>/ that has a compare site.

    kind is "snapshots" or "candidates" (agent design-idea captures, same layout). Returns ids written.
    """
    site = Path(site)
    done = []
    for sid in sids:
        d = site / kind / sid
        if not (d / "compare" / "index.html").is_file():
            continue
        out = d / "review" / "index.html"
        out.parent.mkdir(parents=True, exist_ok=True)
        body = review_shell(sid, csp=kind == "candidates")
        if not out.is_file() or out.read_text(encoding="utf-8") != body:
            out.write_text(body, encoding="utf-8")
        done.append(sid)
    return done
