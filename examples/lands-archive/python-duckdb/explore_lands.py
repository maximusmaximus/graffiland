"""
Minimal Python script querying the SPRAY.LAND Open-Data Virtual Lands Archive.
Works with the stdlib alone (no heavy deps required); drop into DuckDB or GeoPandas for spatial SQL.
"""
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
index = json.loads((ROOT / "catalog" / "index.json").read_text(encoding="utf-8"))
sculptures = [
    json.loads(line)
    for line in (ROOT / "catalog" / "sculptures.ndjson").read_text(encoding="utf-8").splitlines()
    if line.strip()
]

print(f"Total Virtual Lands: {len(index)}")
print(f"Total Visible 3D Artworks: {len(sculptures)}")

by_source = Counter(s.get("modelSource", "unknown") for s in sculptures)
print("\nArtworks by 3D model source:")
for src, cnt in by_source.most_common():
    print(f"  {src:14s} {cnt}")

top_lands = sorted(index, key=lambda l: (l.get("sculptureCount", 0), l.get("pageViews", 0)), reverse=True)[:10]
print("\nTop 10 Virtual Lands:")
for l in top_lands:
    print(f"  {l['parcelId']}  {l['name']} — {l['sculptureCount']} artworks, {l['pageViews']} views")
