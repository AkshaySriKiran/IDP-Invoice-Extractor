from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def _load_bogel_hints() -> dict[str, Any]:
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


def build_extraction_prompt(
    text: str,
    doc_name: str = "",
    learned_patterns: list[dict[str, Any]] | None = None,
) -> str:
    is_ocr_vision = "OCR VISION EXTRACTION" in str(text or "").upper()
    bogel = _load_bogel_hints()
    bogel_section = str(bogel.get("prompt_section") or "").strip()
    prompt = f"""You are an expert AP / commercial invoice parser for oil & gas and industrial operations.
Your task is to analyze the scanned invoice / commercial document below and extract only what is actually printed or written on the document.

Put extracted commercial data in the "invoices" list — one JSON object per line item. Repeat invoice header fields on every line from the same invoice.

CRITICAL EXTRACTION RULES:
- ONLY fill a field when the value is clearly present on the invoice.
- If a field is missing, illegible, or not on the document, use an empty string "" — never invent, guess, or copy from examples.
- Do NOT invent amounts, dates, vendor IDs, company codes, GRNs, or ERP lookup values.
- ERP-only fields (company_code, business_unit, vendor_id, lookup_po, grn, grn_total, posting_date, invoice_type) stay "" unless explicitly printed on the invoice.
"""
    if is_ocr_vision:
        prompt += """
OCR / SCANNED INVOICE RULES (CRITICAL):
- Read EVERY filled line item row. Do not stop after a few sample rows.
- Prefer completeness of real line rows over brevity.
- Capture handwritten amounts, stamps, and FX notes into notes when present.
"""
    prompt += """
Field rules (empty string "" when not on the document):
- vendor_name: supplier / issuer company name
- vendor_address, vendor_country, vendor_id: only if printed
- company_code, business_unit: only if printed (usually ERP — leave "")
- invoice_number: Invoice No. / C/I No. / NO.
- invoice_date: invoice / document date
- due_date, posting_date: only if present
- buyer_name: Bill To / Customer / "To:" party
- po_number: Customer PO / Purchase Order number
- lookup_po, grn, grn_total: only if printed
- invoice_type: only if labeled on the document
- reference_no: Ref no, Waybill no, or similar
- project_context: Rig, Well, Job Number, Field, Diverted To, Requester, billing period — one short string
- description: line-item product/service description
- quantity, unit_price, line_amount: line-level figures; "" when blank
- currency: NGN, USD, etc. Normalize N / Naira → NGN when currency symbol is present
- vat_amount: VAT / tax amount when present
- grand_total: invoice grand / net amount due (repeat on each line when present)
- bank_details: bank name + account number (+ SWIFT if present) in one string
- payment_terms: Net 30, advance %, etc.
- notes: amount in words, handwritten remarks, FX split notes — concise

Document types you may see: Fuel AGO/PMS invoices, handwritten invoices, multi-currency payment requests, PO advance requests, salary / non-Nipex invoices.
Prefer completeness of real line rows. Do NOT invent values.

Response MUST be strictly valid JSON (and only JSON).

CONFIDENCE METRICS (required):
Include a top-level "metrics" object assessing this page:
- ocr_confidence (0-100): How clearly you could read the document — scan quality, blur, handwriting legibility, cropping. Use 90+ for crisp digital text, 70-89 for readable scans, 50-69 for noisy/partial, below 50 for very poor.
- model_accuracy (0-100): Your confidence that extracted field values match what is actually printed — penalize guessed or uncertain values. Empty fields do not reduce this score.

Example Output Structure:
{
  "metrics": {
    "ocr_confidence": 82,
    "model_accuracy": 91
  },
  "invoices": [
    {
      "vendor_name": "EXAMPLE_VENDOR_DO_NOT_COPY",
      "vendor_address": "",
      "vendor_country": "",
      "vendor_id": "",
      "company_code": "",
      "business_unit": "",
      "invoice_number": "EXAMPLE_INV_NO",
      "invoice_date": "EXAMPLE_DATE",
      "due_date": "",
      "posting_date": "",
      "buyer_name": "EXAMPLE_BUYER",
      "po_number": "",
      "lookup_po": "",
      "grn": "",
      "grn_total": "",
      "invoice_type": "",
      "reference_no": "",
      "project_context": "",
      "description": "EXAMPLE_LINE_DESCRIPTION",
      "quantity": "1",
      "unit_price": "1000",
      "line_amount": "1000",
      "currency": "NGN",
      "vat_amount": "",
      "grand_total": "1000",
      "bank_details": "",
      "payment_terms": "",
      "notes": ""
    }
  ]
}
"""
    if bogel_section:
        prompt += f"\n{bogel_section}\n"
    if doc_name:
        prompt += f"\nDocument file name (type hint): {doc_name}\n"

    patterns = learned_patterns or []
    if patterns:
        prompt += (
            "\n\nCRITICAL LEARNING EXAMPLES:\n"
            "The user has manually corrected past invoice extractions. "
            "You MUST strongly weigh these learned patterns when deciding how to extract and format data:\n"
            f"{json.dumps(patterns, indent=2)}"
        )

    prompt += f'\n\nText to parse:\n"""\n{text}\n"""'
    return prompt
