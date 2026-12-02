"""
Command line for the processing pipeline:

    python -m app.processing.cli labs samples/labs.csv --out samples/labs-report.json
    python -m app.processing.cli appointments samples/appointments.csv --out samples/appointments-report.json

Exit code 0 when every row was accepted, 2 when some rows were quarantined, 1 on unusable input.
"""

import argparse
import csv
import json
import sys
from pathlib import Path

from .pipeline import process_appointments, process_labs

MAX_BYTES = 50 * 1024 * 1024


def read_csv(path: Path) -> list[dict[str, str | None]]:
    if not path.is_file():
        raise SystemExit(f"error: {path} does not exist")
    if path.stat().st_size > MAX_BYTES:
        raise SystemExit("error: file is larger than 50 MB")
    with path.open(newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh)
        if not reader.fieldnames:
            raise SystemExit("error: the file has no header row")
        return [{(k or "").strip(): v for k, v in row.items()} for row in reader]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Validate and report on synthetic clinical datasets")
    ap.add_argument("dataset", choices=["labs", "appointments"])
    ap.add_argument("csv", type=Path)
    ap.add_argument("--out", type=Path, help="write the full JSON report here (default: summary to stdout)")
    args = ap.parse_args(argv)
    try:
        rows = read_csv(args.csv)
    except UnicodeDecodeError:
        print("error: the file is not UTF-8 text", file=sys.stderr)
        return 1
    except csv.Error as exc:
        print(f"error: malformed CSV ({exc})", file=sys.stderr)
        return 1
    result = process_labs(rows) if args.dataset == "labs" else process_appointments(rows)
    if args.out:
        args.out.write_text(json.dumps(result, indent=2), encoding="utf-8")
    summary = {k: v for k, v in result.items() if k not in ("records",)}
    print(json.dumps(summary, indent=2))
    return 0 if result["quarantined"] == 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())
