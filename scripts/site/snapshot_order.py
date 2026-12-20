"""The one newest-first order of archive snapshots, shared by build-archive-index.py ("latest",
history), build-compare-site.py --pack-site (which snapshots are kept), build-snapshot-diff.py (the
previous snapshot a diff runs against) and prune_snapshots.py (retention)."""
import re

_UTC = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z?$")


def _utc_key(value):
    """An ISO UTC time ("...T20:48:15Z" or "...T20:48:15.123456Z") as a fixed-width sortable string;
    "" when missing or unparsable (sorts first)."""
    m = _UTC.match(str(value or ""))
    return f"{m.group(1)}.{(m.group(2) or '').ljust(6, '0')}" if m else ""


def snapshot_sort_key(dir_name, meta):
    # Dir names start YYYY-MM-DD (capture day, PT); the ISO commit time orders same-day snapshots;
    # two deploys committed in the same second are ordered by when they were captured
    # (captured_at_utc, written by publish.py), so the order never rests on the SHA in the dir
    # name. The dir name only breaks a tie left after that, so the order is total.
    return (dir_name[:10], meta.get("commit_date_utc", ""), _utc_key(meta.get("captured_at_utc")), dir_name)
