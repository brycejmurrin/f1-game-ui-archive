"""The one newest-first order of archive snapshots, shared by build-archive-index.py ("latest",
history) and build-compare-site.py --pack-site (which snapshots are kept)."""


def snapshot_sort_key(dir_name, meta):
    # Dir names start YYYY-MM-DD (capture day, PT); the ISO commit time orders same-day snapshots;
    # the dir name breaks any remaining tie so the order is total.
    return (dir_name[:10], meta.get("commit_date_utc", ""), dir_name)
