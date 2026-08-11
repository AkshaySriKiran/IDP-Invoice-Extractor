from __future__ import annotations

import json
import re
from typing import Any


INVOICE_FIELDS = (
    "vendor_name",
    "vendor_address",
    "vendor_country",
    "vendor_id",
    "company_code",
    "business_unit",
    "invoice_number",
    "invoice_date",
    "due_date",
    "posting_date",
    "buyer_name",
    "po_number",
    "lookup_po",
    "grn",
    "grn_total",
    "invoice_type",
    "reference_no",
    "project_context",
    "description",
    "quantity",
    "unit_price",
    "line_amount",
    "currency",
    "vat_amount",
    "grand_total",
    "bank_details",
    "payment_terms",
    "notes",
)


def sanitize_val(val: Any) -> str:
    """Return extracted text, or empty string when missing. Never invent 'NA'."""
    if val is None:
        return ""
    s = str(val).strip()
    if not s or s.lower() in {"null", "undefined", "na", "n/a", "none", "-"}:
        return ""
    return s


def map_invoice_row(item: dict[str, Any], page_num: int) -> dict[str, Any]:
    return {
        "id": 0,
        "vendor_name": sanitize_val(item.get("vendor_name")),
        "vendor_address": sanitize_val(item.get("vendor_address") or item.get("address")),
        "vendor_country": sanitize_val(item.get("vendor_country") or item.get("country")),
        "vendor_id": sanitize_val(item.get("vendor_id") or item.get("vendor_code")),
        "company_code": sanitize_val(item.get("company_code")),
        "business_unit": sanitize_val(item.get("business_unit")),
        "invoice_number": sanitize_val(item.get("invoice_number")),
        "invoice_date": sanitize_val(item.get("invoice_date")),
        "due_date": sanitize_val(item.get("due_date")),
        "posting_date": sanitize_val(item.get("posting_date")),
        "buyer_name": sanitize_val(item.get("buyer_name")),
        "po_number": sanitize_val(item.get("po_number")),
        "lookup_po": sanitize_val(item.get("lookup_po")),
        "grn": sanitize_val(item.get("grn") or item.get("grn_number")),
        "grn_total": sanitize_val(item.get("grn_total")),
        "invoice_type": sanitize_val(item.get("invoice_type")),
        "reference_no": sanitize_val(item.get("reference_no") or item.get("waybill_number")),
        "project_context": sanitize_val(item.get("project_context") or item.get("rig_well_job")),
        "description": sanitize_val(item.get("description") or item.get("line_description")),
        "quantity": sanitize_val(item.get("quantity")),
        "unit_price": sanitize_val(item.get("unit_price")),
        "line_amount": sanitize_val(item.get("line_amount")),
        "currency": sanitize_val(item.get("currency")),
        "vat_amount": sanitize_val(item.get("vat_amount")),
        "grand_total": sanitize_val(item.get("grand_total")),
        "bank_details": sanitize_val(item.get("bank_details")),
        "payment_terms": sanitize_val(item.get("payment_terms")),
        "notes": sanitize_val(item.get("notes")),
        "page": page_num,
    }


def is_clean_invoice_row(row: dict[str, Any]) -> bool:
    keys = ("vendor_name", "invoice_number", "description", "grand_total", "line_amount")
    return any(bool(sanitize_val(row.get(k))) for k in keys)


def extract_content_tokens(text: str) -> list[str]:
    stop = {
        "the", "and", "for", "with", "from", "into", "that", "this", "then", "than",
        "are", "was", "were", "have", "has", "had", "will", "shall", "should", "can",
        "must", "not", "all", "any", "page", "unit", "system", "check", "inspect",
    }
    tokens = re.sub(r"[^a-z0-9\s]", " ", str(text or "").lower()).split()
    out = []
    seen = set()
    for t in tokens:
        if not t or t in stop:
            continue
        if len(t) < 4 and not t.isdigit():
            continue
        if t not in seen:
            seen.add(t)
            out.append(t)
    return out


def is_text_grounded_in_source(candidate_text: str, source_text: str) -> bool:
    source = str(source_text or "").lower()
    if not source.strip():
        return False
    tokens = extract_content_tokens(candidate_text)
    if not tokens:
        return False

    matched = [t for t in tokens if t in source]
    is_short = len(tokens) <= 8
    threshold = max(3, int(len(tokens) * 0.7 + 0.999)) if is_short else max(2, int(len(tokens) * 0.5 + 0.999))
    token_ok = len(matched) >= threshold

    words = [w for w in re.sub(r"[^a-z0-9\s]", " ", str(candidate_text or "").lower()).split() if len(w) >= 3]
    phrase_ok = False
    if len(words) >= 3:
        for i in range(0, len(words) - 2):
            trigram = f"{words[i]} {words[i + 1]} {words[i + 2]}".strip()
            if len(trigram) >= 10 and trigram in source:
                phrase_ok = True
                break
    if not phrase_ok and len(words) >= 2:
        for i in range(0, len(words) - 1):
            bigram = f"{words[i]} {words[i + 1]}".strip()
            if len(bigram) >= 12 and bigram in source:
                phrase_ok = True
                break
    return token_ok and phrase_ok


def extract_first_json_object(raw_text: str) -> str | None:
    text = str(raw_text or "").strip()
    if not text:
        return None
    # Strip markdown fences
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.I)
    if fence:
        text = fence.group(1).strip()
    start = text.find("{")
    if start < 0:
        return None
    depth = 0
    in_str = False
    escape = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return text[start:]


def repair_truncated_json(raw_json: str) -> str:
    s = str(raw_json or "").strip()
    if not s:
        return s
    # Close open strings / braces heuristically
    quote_count = 0
    escape = False
    for ch in s:
        if escape:
            escape = False
            continue
        if ch == "\\":
            escape = True
            continue
        if ch == '"':
            quote_count += 1
    if quote_count % 2 == 1:
        s += '"'
    opens = s.count("{") - s.count("}")
    opens_arr = s.count("[") - s.count("]")
    s += "]" * max(0, opens_arr)
    s += "}" * max(0, opens)
    return s


def parse_model_json_response(raw_response_text: str) -> dict[str, Any]:
    clean = str(raw_response_text or "").strip()
    candidates: list[str] = []
    first = extract_first_json_object(clean)
    if first:
        candidates.append(first)
    if clean and clean not in candidates:
        candidates.append(clean)
    repaired = []
    for c in list(candidates):
        fixed = repair_truncated_json(c)
        if fixed and fixed not in candidates and fixed not in repaired:
            repaired.append(fixed)
    candidates.extend(repaired)

    last_err: Exception | None = None
    for candidate in candidates:
        try:
            return json.loads(candidate)
        except Exception as err:  # noqa: BLE001
            last_err = err
    raise last_err or ValueError("Unable to parse model JSON response")


def process_raw_model_response(
    raw_response_text: str,
    page_num: int,
    *,
    has_image: bool,
    source_text: str = "",
) -> list[dict[str, Any]]:
    result_json = parse_model_json_response(raw_response_text)
    invoices_raw = result_json.get("invoices") if isinstance(result_json, dict) else None
    if not isinstance(invoices_raw, list):
        return []

    rows = [map_invoice_row(item if isinstance(item, dict) else {}, page_num) for item in invoices_raw]
    rows = [r for r in rows if is_clean_invoice_row(r)]

    if not has_image:
        source = str(source_text or "")
        if source.strip():
            rows = [
                r
                for r in rows
                if is_text_grounded_in_source(
                    f"{r.get('vendor_name')} {r.get('invoice_number')} {r.get('description')} {r.get('grand_total')}",
                    source,
                )
            ]
    return rows
