#!/usr/bin/env python3
"""Benchmark Bogel sample invoices against extraction + score metric."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
SAMPLES = Path(
    "/Users/akshayryali/Downloads/Fw_ Bogel's Sample Invoices for ABBY-Implementation "
)

sys.path.insert(0, str(BACKEND))

from app.extractors.bogel_normalize import normalize_invoice_rows  # noqa: E402
from app.extractors.pipeline import extract_document  # noqa: E402
from app.models import ExtractOptions  # noqa: E402

HEADER_OPTIONAL = [
    "invoice_number", "company_code", "business_unit", "invoice_date",
    "vendor_name", "vendor_address", "vendor_country", "vendor_id",
    "grand_total", "currency", "po_number", "lookup_po", "grn", "grn_total",
    "posting_date", "invoice_type", "notes",
    "due_date", "buyer_name", "reference_no", "project_context",
    "vat_amount", "payment_terms", "bank_details",
]
REQUIRED = ["invoice_number", "invoice_date", "grand_total", "vendor_name", "po_number"]
LINE_COLS = ["description", "quantity", "unit_price", "line_amount"]


def blank(s: str) -> bool:
    t = (s or "").strip()
    return not t or t.upper() in {"NA", "N/A"}


def score_rows(rows: list[dict], filename: str) -> dict:
    head = rows[0] if rows else {}
    req = sum(1 for c in REQUIRED if not blank(str(head.get(c, ""))))
    opt = sum(1 for c in HEADER_OPTIONAL if c not in REQUIRED and not blank(str(head.get(c, ""))))
    line_cells = 0
    line_max = 0
    for row in rows:
        for c in LINE_COLS:
            line_max += 1
            if not blank(str(row.get(c, ""))):
                line_cells += 1
    earned = req * 2 + opt + line_cells
    max_pts = len(REQUIRED) * 2 + (len(HEADER_OPTIONAL) - len(REQUIRED)) + line_max
    overall = round((earned / max_pts) * 100) if max_pts else 0
    return {
        "overall": overall,
        "lines": len(rows),
        "required": f"{req}/{len(REQUIRED)}",
        "optional": f"{opt}/{len(HEADER_OPTIONAL) - len(REQUIRED)}",
        "line_cells": f"{line_cells}/{line_max}",
        "filename": filename,
    }


async def run_one(path: Path, api_key: str, model: str) -> dict:
    data = path.read_bytes()
    options = ExtractOptions(
        engine="gemini",
        parse_strategy="ocr",
        gemini_api_key=api_key,
        gemini_model=model,
    )
    result = await extract_document(data, path.name, options)
    rows = [r.model_dump() for r in result.invoices]
    rows = normalize_invoice_rows(rows, path.name)
    s = score_rows(rows, path.name)
    s["warnings"] = len(result.meta.warnings or [])
    return s


async def main() -> None:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model = os.getenv("GEMINI_MODEL", "gemini-3.6-flash").strip()
    if not api_key:
        print("Set GEMINI_API_KEY to run live benchmark.")
        sys.exit(1)
    if not SAMPLES.is_dir():
        print(f"Samples not found: {SAMPLES}")
        sys.exit(1)

    pdfs = sorted(SAMPLES.glob("*.pdf"))
    print(f"Model: {model} | Samples: {len(pdfs)}\n")
    results = []
    for pdf in pdfs:
        try:
            s = await run_one(pdf, api_key, model)
            results.append(s)
            print(f"{s['filename']}: score {s['overall']}% | lines {s['lines']} | req {s['required']} | opt {s['optional']} | cells {s['line_cells']}")
        except Exception as err:  # noqa: BLE001
            print(f"{pdf.name}: ERROR {err}")
    if results:
        avg = round(sum(r["overall"] for r in results) / len(results))
        print(f"\nAverage score: {avg}%")
        out = ROOT / "scripts" / "bogel_benchmark_results.json"
        out.write_text(json.dumps(results, indent=2), encoding="utf-8")
        print(f"Saved {out}")


if __name__ == "__main__":
    asyncio.run(main())
