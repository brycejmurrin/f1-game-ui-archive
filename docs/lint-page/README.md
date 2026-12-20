# Lint page screenshots (#76 row 11)

The 2026-12-19-78ae42e329 lint page, rebuilt with this branch's `scripts/site/build-lint-page.py` and shot with Playwright (Chromium, deviceScaleFactor 2):

| File | Viewport | Scheme |
|---|---|---|
| `phone-light.jpg`, `phone-dark.jpg` | 390x844 (touch) | light / dark |
| `desktop-light.jpg`, `desktop-dark.jpg` | 1280x800 | light / dark |
| `phone-lightbox.jpg` | 390x844 | the full screenshot opened from a crop, with the finding's box drawn |

These were measured in the same run, at every size and scheme:
- `scrollWidth == clientWidth` (390 and 1280), so there is no horizontal scroll.
- No visible button, chip or summary is under 44x44 px.
- The page loads in about 100 ms from a local server. It is 279 KB of HTML (30 KB gzipped).
- Thumbnails are lazy and sit inside collapsed groups, so 23 of 210 images load on the first phone screen.
- "Copy issue" put paste-ready issue text on the clipboard.
