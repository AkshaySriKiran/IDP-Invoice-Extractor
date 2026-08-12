from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field


EngineMode = Literal["gemini", "ollama"]
ParseStrategy = Literal["native", "ocr"]


class InvoiceLine(BaseModel):
    id: int = 0
    vendor_name: str = ""
    vendor_address: str = ""
    vendor_country: str = ""
    vendor_id: str = ""
    company_code: str = ""
    business_unit: str = ""
    invoice_number: str = ""
    invoice_date: str = ""
    due_date: str = ""
    posting_date: str = ""
    buyer_name: str = ""
    po_number: str = ""
    lookup_po: str = ""
    grn: str = ""
    grn_total: str = ""
    invoice_type: str = ""
    reference_no: str = ""
    project_context: str = ""
    description: str = ""
    quantity: str = ""
    unit_price: str = ""
    line_amount: str = ""
    currency: str = ""
    vat_amount: str = ""
    grand_total: str = ""
    bank_details: str = ""
    payment_terms: str = ""
    notes: str = ""
    page: Any = ""


class PageText(BaseModel):
    pageNum: int
    text: str


class ExtractMeta(BaseModel):
    filename: str
    engine: str
    parse_strategy: str
    pages_total: int = 0
    pages_processed: int = 0
    invoice_count: int = 0
    ocr_confidence: Optional[int] = None
    model_accuracy: Optional[int] = None
    warnings: list[str] = Field(default_factory=list)


class ExtractResponse(BaseModel):
    invoices: list[InvoiceLine] = Field(default_factory=list)
    pages: list[PageText] = Field(default_factory=list)
    meta: ExtractMeta


class HealthResponse(BaseModel):
    status: str = "ok"
    service: str = "omniparse-invoice-api"
    version: str = "0.1.0"


class ExtractOptions(BaseModel):
    engine: EngineMode = "gemini"
    parse_strategy: ParseStrategy = "ocr"
    gemini_api_key: Optional[str] = None
    gemini_model: str = "gemini-3.6-flash"
    ollama_url: str = "http://localhost:11434"
    ollama_model: str = ""
    page_start: Optional[int] = None
    page_end: Optional[int] = None
    learned_patterns: list[dict[str, Any]] = Field(default_factory=list)
