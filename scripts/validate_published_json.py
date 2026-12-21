"""
MITS 360° - Momentum Survival Engine
Validator for Production Published JSON Artifacts (data/published/).
"""

import json
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
PUBLISHED_DIR = ROOT_DIR / "data" / "published"

REQUIRED_FILES = [
    "manifest.json",
    "market_overview.json",
    "momentum_leaders.json",
    "swing_rankings.json",
    "positional_rankings.json",
    "momentum_rising.json",
    "momentum_survival.json",
    "sector_momentum.json",
    "momentum_weakening.json",
    "squeeze_momentum.json",
    "darvas_box.json",
    "vcp_momentum.json",
]


def validate_published_outputs(published_dir: Path = PUBLISHED_DIR) -> dict:
    summary = {}
    eod_dates = set()

    for fname in REQUIRED_FILES:
        fpath = published_dir / fname
        if not fpath.exists() or fpath.stat().st_size == 0:
            raise FileNotFoundError(f"Required published JSON missing or empty: {fpath}")
        with open(fpath, encoding="utf-8") as f:
            data = json.load(f)
        meta = data.get("meta")
        if not isinstance(meta, dict):
            raise ValueError(f"Missing meta block in {fname}")
        if meta.get("isDemoData") is not False:
            raise ValueError(f"Production feed {fname} must have isDemoData=false")
        if meta.get("dataStatus") != "VALID_EOD":
            raise ValueError(f"Unexpected dataStatus in {fname}: {meta.get('dataStatus')}")
        if not meta.get("eodDate") or not meta.get("lastUpdatedUtc") or not meta.get("calculationVersion"):
            raise ValueError(f"Incomplete metadata fields in {fname}")
        eod_dates.add(meta["eodDate"])
        summary[fname] = {
            "eodDate": meta["eodDate"],
            "records": len(data.get("records", data.get("sectors", []))),
        }

    if len(eod_dates) != 1:
        raise ValueError(f"Inconsistent eodDate across published feeds: {eod_dates}")

    manifest = json.loads((published_dir / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("publicationStatus") != "PUBLISHED":
        raise ValueError("manifest.json publicationStatus must be PUBLISHED")

    with open(published_dir / "swing_rankings.json", encoding="utf-8") as f:
        sw = json.load(f)
    eligible_syms = [r["symbol"] for r in sw["records"] if r["eligibilityStatus"] == "Eligible"]
    details_dir = published_dir / "stock_details"
    missing_details = [s for s in eligible_syms if not (details_dir / f"{s}.json").exists()]
    if missing_details:
        raise FileNotFoundError(f"Missing stock_details JSON for eligible symbols: {missing_details[:10]}")

    summary["eligibleCount"] = len(eligible_syms)
    summary["stockDetailsCount"] = len(list(details_dir.glob("*.json")))
    return summary


if __name__ == "__main__":
    res = validate_published_outputs()
    print(json.dumps(res, indent=2))
    sys.exit(0)
