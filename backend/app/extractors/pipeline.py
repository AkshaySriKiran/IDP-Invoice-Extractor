from __future__ import annotations

import asyncio
from typing import Any, Callable, Optional

from ..models import ExtractMeta, ExtractOptions, ExtractResponse, InvoiceLine, PageText
from ..pdf_utils import extract_image_page, extract_pdf_pages, extract_txt_chunks
from .bogel_normalize import normalize_invoice_rows
from .gemini import run_gemini_extractor
from .ollama import run_ollama_extractor


def _ext(filename: str) -> str:
    return filename.rsplit(".", 1)[-1].lower() if "." in filename else ""


async def _extract_page(
    page_text: str,
    doc_name: str,
    page_num: int,
    options: ExtractOptions,
    *,
    image_b64: Optional[str] = None,
    mime_type: str = "image/jpeg",
) -> dict[str, Any]:
    if options.engine == "ollama":
        return await run_ollama_extractor(
            page_text,
            doc_name,
            page_num,
            ollama_url=options.ollama_url,
            model=options.ollama_model,
            base64_image=image_b64,
            learned_patterns=options.learned_patterns,
        )
    return await run_gemini_extractor(
        page_text,
        doc_name,
        page_num,
        api_key=options.gemini_api_key or "",
        model=options.gemini_model,
        base64_image=image_b64,
        mime_type=mime_type,
        learned_patterns=options.learned_patterns,
    )


async def extract_document(
    file_bytes: bytes,
    filename: str,
    options: ExtractOptions,
    *,
    on_progress: Optional[Callable[[str, float], None]] = None,
) -> ExtractResponse:
    ext = _ext(filename)
    warnings: list[str] = []
    pages_out: list[PageText] = []
    all_invoices: list[dict[str, Any]] = []

    if ext == "pdf":
        page_payloads = extract_pdf_pages(
            file_bytes,
            parse_strategy=options.parse_strategy,
            page_start=options.page_start,
            page_end=options.page_end,
        )
    elif ext == "txt":
        text = file_bytes.decode("utf-8", errors="replace")
        page_payloads = extract_txt_chunks(text)
    elif ext in {"jpg", "jpeg", "png"}:
        page_payloads = [extract_image_page(file_bytes, filename)]
    else:
        raise ValueError(f"Unsupported file type: .{ext or 'unknown'}")

    if not page_payloads:
        return ExtractResponse(
            invoices=[],
            pages=[],
            meta=ExtractMeta(
                filename=filename,
                engine=options.engine,
                parse_strategy=options.parse_strategy,
                warnings=["No pages found in document."],
            ),
        )

    for p in page_payloads:
        pages_out.append(PageText(pageNum=p.page_num, text=p.text or ""))

    concurrency = 4 if options.engine == "gemini" else 1
    sem = asyncio.Semaphore(concurrency)
    processed = 0
    total = len(page_payloads)

    async def worker(payload):
        nonlocal processed
        text_for_llm = payload.text or ("OCR VISION EXTRACTION" if payload.image_b64 else "")
        if not text_for_llm.strip() and not payload.image_b64:
            return {"rows": [], "metrics": {}}
        async with sem:
            try:
                page_result = await _extract_page(
                    text_for_llm if text_for_llm.strip() else "OCR VISION EXTRACTION",
                    filename,
                    payload.page_num,
                    options,
                    image_b64=payload.image_b64,
                    mime_type=payload.mime_type,
                )
            except Exception as err:  # noqa: BLE001
                warnings.append(f"Page {payload.page_num}: {err}")
                page_result = {"rows": [], "metrics": {}}
            processed += 1
            if on_progress:
                on_progress(f"Processed page {processed}/{total}", processed / total)
            return page_result

    results = await asyncio.gather(*[worker(p) for p in page_payloads])
    ocr_scores: list[int] = []
    accuracy_scores: list[int] = []
    for page_result in results:
        rows = page_result.get("rows") if isinstance(page_result, dict) else page_result
        metrics = page_result.get("metrics") if isinstance(page_result, dict) else {}
        for row in rows or []:
            all_invoices.append(row)
        if isinstance(metrics, dict):
            if metrics.get("ocr_confidence") is not None:
                ocr_scores.append(int(metrics["ocr_confidence"]))
            if metrics.get("model_accuracy") is not None:
                accuracy_scores.append(int(metrics["model_accuracy"]))

    # Stable page order + reindex
    all_invoices = normalize_invoice_rows(all_invoices, filename)

    all_invoices.sort(
        key=lambda r: (
            int(r["page"]) if str(r.get("page", "")).isdigit() else 10**9,
            str(r.get("description") or ""),
            str(r.get("vendor_name") or ""),
        )
    )
    for idx, row in enumerate(all_invoices, start=1):
        row["id"] = idx

    return ExtractResponse(
        invoices=[InvoiceLine(**row) for row in all_invoices],
        pages=pages_out,
        meta=ExtractMeta(
            filename=filename,
            engine=f"{options.engine}:{options.gemini_model if options.engine == 'gemini' else options.ollama_model}",
            parse_strategy=options.parse_strategy,
            pages_total=total,
            pages_processed=processed,
            invoice_count=len(all_invoices),
            ocr_confidence=round(sum(ocr_scores) / len(ocr_scores)) if ocr_scores else None,
            model_accuracy=round(sum(accuracy_scores) / len(accuracy_scores)) if accuracy_scores else None,
            warnings=warnings,
        ),
    )
