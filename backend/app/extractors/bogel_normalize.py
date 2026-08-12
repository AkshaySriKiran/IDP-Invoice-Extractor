from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any


def _hints() -> dict[str, Any]:
    candidates = [
        Path(__file__).resolve().parents[3] / "bogel_extraction_hints.json",
        Path(__file__).resolve().parents[2] / "bogel_extraction_hints.json",
    ]
    for path in candidates:
        if path.is_file():
            try:
                return json.loads(path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                continue
    return {}


def infer_document_type(filename: str) -> str:
    name = (filename or "").lower()
    hints = _hints()
    type_map = hints.get("filename_type_map") or {}
    for key, label in type_map.items():
        if key in name:
            return str(label)
    return ""


def _blank(val: Any) -> bool:
    s = str(val or "").strip()
    return not s or s.upper() in {"NA", "N/A", "NULL", "NONE", "-"}


def normalize_invoice_rows(rows: list[dict[str, Any]], filename: str = "") -> list[dict[str, Any]]:
    """Merge header fields across lines and apply safe Bogel-derived defaults."""
    if not rows:
        return rows

    hints = _hints()
    merge_fields = hints.get("header_merge_fields") or []
    derived = hints.get("derived_fields") or {}

    for col in merge_fields:
        donor = next((r for r in rows if not _blank(r.get(col))), None)
        if not donor:
            continue
        val = donor.get(col)
        for row in rows:
            if _blank(row.get(col)):
                row[col] = val

    head = rows[0]
    doc_type = infer_document_type(filename)
    if doc_type and _blank(head.get("invoice_type")):
        for row in rows:
            if _blank(row.get("invoice_type")):
                row["invoice_type"] = doc_type

    if derived.get("lookup_po_from_po_number") and _blank(head.get("lookup_po")) and not _blank(head.get("po_number")):
        po = head.get("po_number")
        for row in rows:
            if _blank(row.get("lookup_po")):
                row["lookup_po"] = po

    if derived.get("posting_date_from_invoice_date") and _blank(head.get("posting_date")) and not _blank(head.get("invoice_date")):
        dt = head.get("invoice_date")
        for row in rows:
            if _blank(row.get("posting_date")):
                row["posting_date"] = dt

    # Fuel samples: default currency NGN when amounts look Nigerian and currency missing
    if re.search(r"fuel|ago|pms", (filename or "").lower()):
        for row in rows:
            if _blank(row.get("currency")) and (not _blank(row.get("grand_total")) or not _blank(row.get("line_amount"))):
                row["currency"] = "NGN"

    return rows
