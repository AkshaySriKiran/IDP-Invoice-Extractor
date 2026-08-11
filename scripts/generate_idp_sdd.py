#!/usr/bin/env python3
"""Generate OmniParse IDP Manual Extraction BRS/SDD (no invoice framing)."""

from __future__ import annotations

from datetime import date
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


OUT_PATHS = [
    Path("/Users/akshayryali/Downloads/BRS_SDD_v3_3.docx"),
    Path("/Users/akshayryali/2/docs/IDP_Manual_Extraction_BRS_SDD_v3_3.docx"),
]


def set_narrow_margins(doc: Document) -> None:
    for section in doc.sections:
        section.top_margin = Inches(0.8)
        section.bottom_margin = Inches(0.8)
        section.left_margin = Inches(0.9)
        section.right_margin = Inches(0.9)


def style_normal(doc: Document) -> None:
    style = doc.styles["Normal"]
    style.font.name = "Calibri"
    style.font.size = Pt(11)
    style._element.rPr.rFonts.set(qn("w:eastAsia"), "Calibri")


def add_heading(doc: Document, text: str, level: int = 1) -> None:
    doc.add_heading(text, level=level)


def add_para(doc: Document, text: str, *, bold: bool = False) -> None:
    p = doc.add_paragraph()
    run = p.add_run(text)
    run.bold = bold
    run.font.size = Pt(11)


def add_bullets(doc: Document, items: list[str]) -> None:
    for item in items:
        doc.add_paragraph(item, style="List Bullet")


def add_table(doc: Document, headers: list[str], rows: list[list[str]]) -> None:
    table = doc.add_table(rows=1 + len(rows), cols=len(headers))
    table.style = "Table Grid"
    hdr = table.rows[0].cells
    for i, h in enumerate(headers):
        hdr[i].text = h
        for p in hdr[i].paragraphs:
            for r in p.runs:
                r.bold = True
    for r_i, row in enumerate(rows):
        cells = table.rows[r_i + 1].cells
        for c_i, val in enumerate(row):
            cells[c_i].text = val
    doc.add_paragraph()


def build() -> Document:
    doc = Document()
    set_narrow_margins(doc)
    style_normal(doc)

    # Cover
    t = doc.add_paragraph()
    t.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = t.add_run("SOLUTION DESIGN DOCUMENT")
    r.bold = True
    r.font.size = Pt(22)

    t2 = doc.add_paragraph()
    t2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r2 = t2.add_run("IDP – Manual Extraction & Manual Review")
    r2.bold = True
    r2.font.size = Pt(16)

    t3 = doc.add_paragraph()
    t3.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r3 = t3.add_run("OmniParse Intelligent Document Processing")
    r3.font.size = Pt(12)
    r3.font.color.rgb = RGBColor(0x55, 0x55, 0x55)

    doc.add_paragraph()
    add_table(
        doc,
        ["Attribute", "Value"],
        [
            ["Document Version", "3.3"],
            ["Status", "Draft"],
            ["Date", date.today().strftime("%B %Y")],
            ["Reference BRD", "IDP Manual Extraction BRD v1.0"],
            ["Prepared By", "Automation / IDP Team"],
            ["Product", "OmniParse IDP – Manual Extraction"],
            ["Codebase", "/Users/akshayryali/2"],
            ["Scope", "Manual extraction and human verification only"],
        ],
    )

    conf = doc.add_paragraph()
    conf.alignment = WD_ALIGN_PARAGRAPH.CENTER
    rc = conf.add_run("CONFIDENTIAL – Internal Use Only")
    rc.bold = True
    doc.add_page_break()

    # 1
    add_heading(doc, "1. Document Control", 1)
    add_heading(doc, "1.1 Purpose", 2)
    add_para(
        doc,
        "This Solution Design Document (SDD) describes the technical and functional design of the "
        "OmniParse IDP Manual Extraction & Manual Review solution. It defines how source documents are "
        "uploaded, how structured fields are proposed by the extraction engine, and how a human reviewer "
        "verifies, corrects, and finalises those fields in a side-by-side Manual Review workspace.",
    )
    add_para(
        doc,
        "This document is intentionally limited to manual extraction and review behaviour. It does not "
        "define downstream posting, ERP integration, or domain-specific business workflows beyond "
        "human verification of extracted data.",
    )
    add_para(
        doc,
        "Audience: automation developers, solution architects, business analysts, and reviewers who "
        "perform Manual Review / UAT.",
    )

    add_heading(doc, "1.2 Revision History", 2)
    add_table(
        doc,
        ["Version", "Date", "Author", "Description"],
        [
            ["1.0", "June 2026", "Automation Team", "Earlier draft template."],
            [
                "3.3",
                date.today().strftime("%B %Y"),
                "IDP Team",
                "Rewritten for OmniParse Manual Extraction & Manual Review only.",
            ],
        ],
    )

    add_heading(doc, "1.3 Referenced Documents", 2)
    add_table(
        doc,
        ["Document Title", "Version", "Description"],
        [
            ["IDP Manual Extraction BRD", "v1.0", "Business requirements for manual extraction and review."],
            ["OmniParse README", "current", "How to run the UI and extraction API."],
            ["LLM provider docs (Gemini / Ollama)", "N/A", "Engines used to propose field values."],
        ],
    )

    add_heading(doc, "1.4 Glossary", 2)
    add_table(
        doc,
        ["Term", "Definition"],
        [
            ["IDP", "Intelligent Document Processing – proposing structured data from documents."],
            ["Manual Extraction", "Human-supervised capture: machine proposes fields; reviewer confirms or corrects."],
            ["Manual Review", "Side-by-side UI where the source page and extracted fields are verified together."],
            ["Extracted Data panel", "Right-hand form listing fields for the reviewer to check and edit."],
            ["OCR Vision", "Parse mode that uses page images with a vision model for scanned or handwritten pages."],
            ["Native Text", "Parse mode that uses embedded digital text when available."],
            ["Empty-when-missing", "Rule: if a value is not on the document, the field stays blank for the reviewer."],
            ["Review Decision", "Reviewer outcome inside the UI: Approved or Reject, plus optional comment."],
        ],
    )
    doc.add_page_break()

    # 2
    add_heading(doc, "2. Solution Overview", 1)
    add_heading(doc, "2.1 Problem Statement", 2)
    add_para(
        doc,
        "Operators receive documents that must be digitised into structured fields. Fully automated capture "
        "without review is unreliable for scans, handwriting, stamps, and layout variation. Leaving every "
        "field blank forces full re-keying. The needed pattern is Manual Extraction: the system proposes "
        "only what it can read from the page; the reviewer completes blanks, corrects errors, and confirms "
        "the result before export.",
    )

    add_heading(doc, "2.2 Proposed Solution", 2)
    add_para(doc, "OmniParse provides a Manual Review workspace for manual extraction:")
    add_bullets(
        doc,
        [
            "Upload a source document (PDF, image, or text).",
            "Show page thumbnails and a full-page viewer beside an Extracted Data form.",
            "Run an extraction engine to propose field values and line/table rows.",
            "Leave fields empty when the value is not found on the document.",
            "Allow the reviewer to edit any field, track required blanks as errors, set Approved/Reject, and export the reviewed data.",
        ],
    )

    add_heading(doc, "2.3 Key Design Principles", 2)
    add_table(
        doc,
        ["Principle", "Application"],
        [
            ["Human-in-the-loop", "Reviewer always verifies before export; no silent finalisation."],
            ["Document-grounded values", "Engine fills only what is visible on the page."],
            ["Empty when missing", "Missing values stay blank so the reviewer sees unfinished work."],
            ["Side-by-side review", "Thumbnails + page viewer + Extracted Data panel."],
            ["Correctable proposals", "Every proposed value is editable."],
            ["Graceful fallback", "If the API is unavailable, the UI can still run an in-browser extractor."],
            ["Scope discipline", "This SDD covers manual extraction/review only—not downstream systems."],
        ],
    )
    doc.add_page_break()

    # 3
    add_heading(doc, "3. Architecture & Technology Stack", 1)
    add_heading(doc, "3.1 Technology Components", 2)
    add_table(
        doc,
        ["Component", "Tool / Platform", "Role"],
        [
            ["Manual Review UI", "HTML / CSS / JavaScript (:8080)", "Upload, preview, edit extracted fields, export."],
            ["Extraction API", "Python FastAPI (:8001)", "Document parse + model extraction."],
            ["Page preview", "PDF.js", "Centre viewer and left-rail page thumbnails."],
            ["Cloud engine", "Gemini Flash (default)", "Propose structured fields from text/vision."],
            ["Local engine", "Ollama-compatible API", "Optional on-prem extraction."],
            ["Export", "SheetJS (XLSX)", "Download reviewed extraction results."],
        ],
    )

    add_heading(doc, "3.2 High-Level Flow", 2)
    add_para(
        doc,
        "[ Reviewer ]\n"
        "Opens Manual Review UI\n"
        "|\n"
        "[ Upload document ]\n"
        "|\n"
        "[ Extraction API or browser fallback ]\n"
        "Propose field values (empty if not found)\n"
        "|\n"
        "[ Manual Review workspace ]\n"
        "Left: page thumbnails | Centre: document | Right: Extracted Data\n"
        "|\n"
        "[ Reviewer corrects → Review Decision → Export ]",
    )

    add_heading(doc, "3.3 Ports", 2)
    add_table(
        doc,
        ["Service", "Port", "URL"],
        [
            ["Manual Review UI", "8080", "http://localhost:8080"],
            ["Extraction API", "8001", "http://127.0.0.1:8001"],
            ["API health", "8001", "http://127.0.0.1:8001/api/health"],
            ["API docs", "8001", "http://127.0.0.1:8001/docs"],
        ],
    )

    add_heading(doc, "3.4 Code Layout", 2)
    add_para(
        doc,
        "/Users/akshayryali/2/\n"
        "├── index.html, app.js, styles.css   # Manual Review UI\n"
        "├── start.sh                        # UI :8080\n"
        "├── start-api.sh                    # API :8001\n"
        "└── backend/\n"
        "    ├── app/main.py                 # /api/health, /api/extract\n"
        "    ├── app/extractors/             # engines, prompts, parse\n"
        "    └── app/models.py               # extracted field schema",
    )
    doc.add_page_break()

    # 4
    add_heading(doc, "4. Document Handling for Manual Extraction", 1)
    add_heading(doc, "4.1 Supported Inputs", 2)
    add_table(
        doc,
        ["Format", "Notes"],
        [
            ["PDF", "Multi-page; optional page range; thumbnail per page."],
            ["JPG / JPEG / PNG", "Image documents / scans."],
            ["TXT", "Plain-text source documents."],
            ["Size limit", "50 MB per upload."],
        ],
    )

    add_heading(doc, "4.2 Extracted Data Panel (Manual Review)", 2)
    add_para(
        doc,
        "The right panel is a scrollable Manual Extraction form. Fields are proposed by the engine when "
        "present on the page; otherwise they remain empty for the reviewer to complete.",
    )
    add_table(
        doc,
        ["UI area", "Purpose in manual extraction"],
        [
            ["Header fields", "Primary identifiers and dates for the document."],
            ["Party / counterparty group", "Name, address, country, ID — lookup icons where useful."],
            ["Amounts / currency", "Totals and related numeric fields when visible."],
            ["Reference groups", "Collapsible groups for related references (order numbers, receipts, etc.)."],
            ["Line / table section", "Editable rows for multi-line extracted content."],
            ["Review Decision", "Approved or Reject, plus Comment."],
            ["More Fields", "Secondary optional fields kept out of the first viewport."],
            ["Errors counter", "Count of required fields still empty after extraction/edit."],
        ],
    )

    add_heading(doc, "4.3 Line / Table Rows", 2)
    add_para(
        doc,
        "The line table supports description, quantity, price, amount, and source page. Reviewers can "
        "double-click cells to edit, add rows, delete rows, and filter. Export includes both header and line data.",
    )
    doc.add_page_break()

    # 5
    add_heading(doc, "5. End-to-End Manual Extraction Process", 1)
    add_table(
        doc,
        ["Step", "Action", "Component", "Outcome"],
        [
            ["1", "Open Manual Review UI; confirm API status.", "UI", "Ready for upload."],
            ["2", "Choose engine and parse strategy (OCR Vision or Native Text).", "Settings drawer", "Engine verified."],
            ["3", "Upload document; optional PDF page range.", "UI", "File accepted."],
            ["4", "Show thumbnails + page preview immediately.", "PDF.js", "Visual review context."],
            ["5", "Send document to /api/extract (or browser fallback).", "API / UI", "Extraction runs."],
            ["6", "Map response into Extracted Data + line table.", "UI", "Filled where found; empty otherwise."],
            ["7", "Flag required blanks as Errors.", "UI", "Reviewer focus list."],
            ["8", "Reviewer edits fields against the page image.", "Manual Review", "Corrected dataset."],
            ["9", "Set Approved or Reject + Comment.", "Review Decision", "Human decision recorded."],
            ["10", "Export reviewed data to Excel.", "Export", "Manual extraction complete."],
            ["11", "Optional Copilot questions on loaded page text.", "Copilot drawer", "Assistive lookup only."],
        ],
    )
    doc.add_page_break()

    # 6
    add_heading(doc, "6. Manual Extraction Logic", 1)
    add_heading(doc, "6.1 Core Rule", 2)
    add_para(
        doc,
        "Fill a field only when the value is clearly present on the document. If missing, illegible, or not "
        "on the page, leave the field empty. Do not invent values. The reviewer’s job is to complete blanks "
        "and correct mistakes—not to clean up fabricated data.",
    )

    add_heading(doc, "6.2 Parse Strategies", 2)
    add_table(
        doc,
        ["Strategy", "When to use"],
        [
            ["OCR Vision (default)", "Scans, photos, handwriting, weak text layers."],
            ["Native Text", "Clean digital PDFs with reliable embedded text."],
        ],
    )

    add_heading(doc, "6.3 Engines", 2)
    add_table(
        doc,
        ["Engine", "Role in manual extraction"],
        [
            ["Gemini Flash (default)", "Strong default for proposing structured fields from vision/text."],
            ["Flash-Lite", "Faster/cheaper for simple digital pages; weaker on hard scans."],
            ["Ollama", "Local proposal engine when cloud is not desired."],
        ],
    )

    add_heading(doc, "6.4 Review Outcomes", 2)
    add_table(
        doc,
        ["State", "Meaning", "Reviewer action"],
        [
            ["Filled", "Value proposed from the page.", "Confirm or edit."],
            ["Empty / Error", "Required field still blank.", "Type or look up the value."],
            ["Approved", "Review Decision = Approved.", "Export allowed for hand-off."],
            ["Reject", "Review Decision = Reject.", "Add Comment; do not treat as final."],
        ],
    )
    doc.add_page_break()

    # 7
    add_heading(doc, "7. Extraction API (Supporting Manual Review)", 1)
    add_heading(doc, "7.1 Health", 2)
    add_para(doc, "GET /api/health → service healthy for Manual Review sessions.")

    add_heading(doc, "7.2 Extract", 2)
    add_table(
        doc,
        ["Attribute", "Detail"],
        [
            ["Endpoint", "POST /api/extract (multipart)"],
            ["file", "Source document"],
            ["engine", "gemini | ollama"],
            ["parse_strategy", "ocr | native"],
            ["page_start / page_end", "Optional PDF range for focused manual extraction"],
            ["learned_patterns", "Optional prior reviewer corrections to bias proposals"],
            ["Response", "Proposed fields + page texts + meta (counts, warnings)"],
            ["Limit", "50 MB"],
        ],
    )

    add_heading(doc, "7.3 Configuration Notes", 2)
    add_table(
        doc,
        ["Area", "Control"],
        [
            ["API keys", "UI local storage or server environment; not committed to source control."],
            ["Scope", "API proposes data for Manual Review; it does not finalise business posting."],
            ["Fallback", "UI can extract in-browser if API is down."],
        ],
    )
    doc.add_page_break()

    # 8
    add_heading(doc, "8. Manual Review UI Design", 1)
    add_heading(doc, "8.1 Layout", 2)
    add_bullets(
        doc,
        [
            "Left: document name, page image thumbnails, Docs/Pages counts.",
            "Centre: Upload / page navigation / zoom / rotate / document stage.",
            "Right: scrollable Extracted Data form, line table, Review Decision, Comment.",
            "Drawers: extraction engine settings; assistive Copilot.",
        ],
    )

    add_heading(doc, "8.2 Interaction Rules", 2)
    add_bullets(
        doc,
        [
            "Clicking a thumbnail opens that page in the centre viewer.",
            "Editing a header field updates the working extraction set.",
            "Required empty fields contribute to the Errors count.",
            "Export writes the reviewer’s current values, not the raw first proposal only.",
        ],
    )
    doc.add_page_break()

    # 9
    add_heading(doc, "9. Review Decision in Manual Extraction", 1)
    add_para(doc, "Manual extraction ends with an explicit human decision inside the UI:")
    add_bullets(
        doc,
        [
            "Approved – reviewer accepts the corrected field set for export.",
            "Reject – reviewer rejects the extraction; Comment should explain why.",
            "Approved and Reject are mutually exclusive.",
            "Export is the hand-off artefact from Manual Review; further system posting is out of this SDD’s scope.",
        ],
    )
    doc.add_page_break()

    # 10
    add_heading(doc, "10. Exception Handling", 1)
    add_table(
        doc,
        ["Scenario", "Handling", "Owner"],
        [
            ["API unreachable", "Status message + in-browser fallback extraction.", "Reviewer / IT"],
            ["Engine not configured", "Block extract until key/model verified.", "Reviewer"],
            ["Page extraction failure", "Warn and continue other pages.", "Automation"],
            ["Required fields empty", "Errors counter + red borders.", "Reviewer"],
            ["Unsupported / oversized file", "Client alert; no extract.", "Reviewer"],
            ["Reject selected", "Keep Comment; treat as non-final.", "Review lead"],
        ],
    )
    doc.add_page_break()

    # 11
    add_heading(doc, "11. Security & Access Control", 1)
    add_table(
        doc,
        ["Area", "Control"],
        [
            ["Secrets", "Keys via UI local storage or env vars; never in git."],
            ["Documents", "Processed in browser and/or local API; cloud engine only when selected."],
            ["Manual Review authority", "Only the reviewer session can Approve/Reject and export."],
            ["Downstream systems", "Out of scope for this Manual Extraction SDD."],
        ],
    )

    # 12
    add_heading(doc, "12. Assumptions & Dependencies", 1)
    add_heading(doc, "12.1 Assumptions", 2)
    add_table(
        doc,
        ["ID", "Assumption"],
        [
            ["A-01", "Reviewers use a modern desktop browser."],
            ["A-02", "A configured extraction engine (cloud or local) is available for proposals."],
            ["A-03", "Scanned pages use OCR Vision; clean digital pages may use Native Text."],
            ["A-04", "Blank required fields are completed during Manual Review, not invented by the model."],
            ["A-05", "Excel export is an acceptable hand-off from Manual Extraction."],
        ],
    )
    add_heading(doc, "12.2 Dependencies", 2)
    add_table(
        doc,
        ["ID", "Dependency", "Owner", "Risk if Unavailable"],
        [
            ["D-01", "Python API environment", "Dev / IT", "No server-side extract"],
            ["D-02", "Chosen LLM runtime", "IT / Reviewer", "No field proposals"],
            ["D-03", "Browser PDF rendering libs", "UI hosting", "Weak page preview"],
        ],
    )
    doc.add_page_break()

    # 13
    add_heading(doc, "13. Requirements Traceability Matrix", 1)
    add_table(
        doc,
        ["Req.", "Requirement", "Solution Component", "SDD"],
        [
            ["FR-01", "Upload source documents", "Upload / drop-zone", "4, 5"],
            ["FR-02", "Propose extracted fields", "Extraction API / engines", "6, 7"],
            ["FR-03", "Leave missing fields empty", "Empty-when-missing rule", "6.1"],
            ["FR-04", "Side-by-side Manual Review", "Thumbnails + viewer + form", "8"],
            ["FR-05", "Edit proposed values", "Extracted Data + line table", "5, 8"],
            ["FR-06", "Show unfinished required fields", "Errors counter", "6.4"],
            ["FR-07", "Approve / Reject", "Review Decision", "9"],
            ["FR-08", "Export reviewed extraction", "Excel export", "8"],
            ["FR-09", "Choose cloud or local engine", "Settings drawer", "3, 6.3"],
            ["FR-10", "Continue if API is down", "Browser fallback", "2.3, 10"],
        ],
    )
    doc.add_page_break()

    # 14
    add_heading(doc, "14. Risks & Mitigations", 1)
    add_table(
        doc,
        ["ID", "Risk", "Likelihood", "Impact", "Mitigation"],
        [
            ["SR-01", "Model invents missing values", "Medium", "High", "Empty-when-missing prompts + UI blanks."],
            ["SR-02", "Hard scans reduce proposal quality", "Medium", "High", "OCR Vision + human edit."],
            ["SR-03", "Large documents time out", "Medium", "Medium", "Page range + progress UI."],
            ["SR-04", "Engine unavailable", "Medium", "High", "Verify settings; Ollama or retry."],
            ["SR-05", "Port already in use", "Low", "Low", "Kill listener or use documented ports."],
        ],
    )
    doc.add_page_break()

    # 15
    add_heading(doc, "15. Acceptance Criteria", 1)
    add_table(
        doc,
        ["ID", "Acceptance Criterion", "Verified By"],
        [
            ["AC-01", "Manual Review UI loads with left / centre / right layout.", "Automation"],
            ["AC-02", "API health is visible in the header when running.", "Automation"],
            ["AC-03", "Upload shows page thumbnails and centre preview.", "Reviewer"],
            ["AC-04", "Values present on the page appear in Extracted Data.", "Reviewer"],
            ["AC-05", "Values not on the page remain empty.", "Reviewer"],
            ["AC-06", "Required blanks increase Errors and show field highlighting.", "Reviewer"],
            ["AC-07", "Reviewer can edit fields and line rows before export.", "Reviewer"],
            ["AC-08", "Approved / Reject are exclusive; Comment is available.", "Review lead"],
            ["AC-09", "Export contains the reviewer’s corrected values.", "Reviewer"],
            ["AC-10", "With API stopped, fallback extraction still supports Manual Review.", "Automation"],
        ],
    )

    add_heading(doc, "15.1 Sign-Off", 2)
    add_table(
        doc,
        ["Role", "Name", "Signature", "Date"],
        [
            ["Process Owner", "", "", ""],
            ["Review Lead", "", "", ""],
            ["Automation / IDP Lead", "", "", ""],
            ["IT / Platform Admin", "", "", ""],
        ],
    )

    add_heading(doc, "15.2 How to Start", 2)
    add_para(doc, "Terminal A – Extraction API:", bold=True)
    add_para(doc, "cd /Users/akshayryali/2 && ./start-api.sh")
    add_para(doc, "Terminal B – Manual Review UI:", bold=True)
    add_para(doc, "cd /Users/akshayryali/2 && ./start.sh")
    add_para(
        doc,
        "Open http://localhost:8080 → configure engine → upload document → complete Manual Extraction → Review Decision → Export.",
    )

    return doc


def main() -> None:
    doc = build()
    for path in OUT_PATHS:
        path.parent.mkdir(parents=True, exist_ok=True)
        doc.save(path)
        print(f"Wrote {path}")


if __name__ == "__main__":
    main()
