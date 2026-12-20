"""f1-game commits and PRs between two archived SHAs (#129 W10), from the public GitHub API (read only).

  commit_range("brycejmurrin/f1-game", base_sha, head_sha) -> {
      base_sha, head_sha, compare_url, source, total, truncated, error,
      commits: [{sha, short, subject, author, date, url, pr}],   newest first
      prs:     [{number, title, url, sha}]                         newest first
  }

Only GET requests. GITHUB_TOKEN (else GH_TOKEN, as the capture job sets it) is sent when set, to lift the anonymous 60/hour limit; a 401/403
with the token retries once without it (the public repo needs none). APEX_GH_API overrides the API root
(tests). Never raises: a failure leaves commits/prs empty and says why in `error`, so publishing goes on.

PRs are read from the commit subjects: a merge commit "Merge pull request #N from owner/branch" (title =
the message's first body line) or a squash commit "Title (#N)".
"""
import json
import os
import re
import urllib.error
import urllib.request

PER_PAGE = 100
MAX_PAGES = 3          # 300 commits; the compare API returns at most 250 per request anyway
MERGE_RE = re.compile(r"^Merge pull request #(\d+) from (\S+)")
SQUASH_RE = re.compile(r"^(.*\S)\s+\(#(\d+)\)$")
SID_SHA_RE = re.compile(r"-([0-9a-f]{7,40})(?:-r\d+)?$")


def sha_from_snapshot_id(sid):
    """'2026-12-19-96c29173d3' (or '...-r2') -> '96c29173d3', else None."""
    m = SID_SHA_RE.search(sid or "")
    return m.group(1) if m else None


def _get(url, token, opener):
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "f1-game-ui-archive",
               "X-GitHub-Api-Version": "2022-11-28"}
    if token:
        headers["Authorization"] = "Bearer " + token
    with opener(urllib.request.Request(url, headers=headers), timeout=20) as r:
        return json.loads(r.read().decode("utf-8"))


def pr_of(message):
    """(number, title) of the PR a commit message names, or (None, None)."""
    lines = (message or "").split("\n")
    subject = lines[0].strip()
    m = MERGE_RE.match(subject)
    if m:
        body = next((ln.strip() for ln in lines[1:] if ln.strip()), "")
        return int(m.group(1)), body or m.group(2)
    m = SQUASH_RE.match(subject)
    if m:
        return int(m.group(2)), m.group(1)
    return None, None


def summarize(repo, commits):
    """API commit objects (oldest first, as compare returns them) -> (commits[], prs[]), newest first."""
    out, prs, seen = [], [], set()
    for c in reversed(commits or []):
        msg = (c.get("commit") or {}).get("message") or ""
        num, title = pr_of(msg)
        sha = c.get("sha") or ""
        out.append({"sha": sha, "short": sha[:10], "subject": msg.split("\n", 1)[0],
                    "author": (c.get("author") or {}).get("login") or ((c.get("commit") or {}).get("author") or {}).get("name"),
                    "date": ((c.get("commit") or {}).get("committer") or {}).get("date"),
                    "url": c.get("html_url") or f"https://github.com/{repo}/commit/{sha}", "pr": num})
        if num and num not in seen:
            seen.add(num)
            prs.append({"number": num, "title": title, "url": f"https://github.com/{repo}/pull/{num}", "sha": sha})
    return out, prs


def commit_range(repo, base, head, token=None, opener=urllib.request.urlopen, api=None):
    api = (api or os.environ.get("APEX_GH_API") or "https://api.github.com").rstrip("/")
    token = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "") if token is None else token
    res = {"base_sha": base, "head_sha": head, "compare_url": f"https://github.com/{repo}/compare/{base}...{head}" if base and head else None,
           "source": "github-api", "total": None, "truncated": False, "error": None, "commits": [], "prs": []}
    if not (repo and base and head):
        res["error"] = "no base or head sha"
        return res
    if base == head or head.startswith(base) or base.startswith(head):
        res["total"] = 0
        return res
    raw = []
    try:
        for page in range(1, MAX_PAGES + 1):
            url = f"{api}/repos/{repo}/compare/{base}...{head}?per_page={PER_PAGE}&page={page}"
            try:
                doc = _get(url, token, opener)
            except urllib.error.HTTPError as e:
                if not (token and e.code in (401, 403)):
                    raise
                token = ""          # a token that cannot read this repo: the public API needs none
                doc = _get(url, token, opener)
            if page == 1:
                res["total"] = doc.get("total_commits")
                if doc.get("status") in ("behind", "diverged"):
                    res["direction"] = doc.get("status")
            got = doc.get("commits") or []
            raw.extend(got)
            if len(got) < PER_PAGE or (res["total"] is not None and len(raw) >= res["total"]):
                break
    except (OSError, ValueError, urllib.error.URLError) as e:
        res["error"] = f"{type(e).__name__}: {getattr(e, 'code', '') or ''} {getattr(e, 'reason', '') or e}".strip()
        if not raw:
            return res
    seen, uniq = set(), []
    for c in raw:
        if c.get("sha") not in seen:
            seen.add(c.get("sha"))
            uniq.append(c)
    res["commits"], res["prs"] = summarize(repo, uniq)
    res["truncated"] = res["total"] is not None and len(uniq) < res["total"]
    return res
