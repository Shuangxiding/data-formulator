# Copyright (c) Microsoft Corporation.
# Licensed under the MIT License.

"""Host-side attachment text extraction.

Design goals
------------
* **Host process, not sandbox.** Extracted text is written by the Flask worker,
  which has normal filesystem access. The read-only audit hook in
  ``local_sandbox.py`` only applies to the separate sandbox worker process.
* **Idempotent and cheap to re-check.** ``meta.json`` records source size/mtime;
  an unchanged attachment is never re-parsed.
* **Cross-platform.** ``pdftotext`` (poppler) is used when available because it
  handles CJK CMaps well, with pure-Python ``pypdf`` as the fallback so a
  Windows deployment still works without poppler. The same applies to
  ``textutil`` (macOS) vs ``python-docx``.
* **Bounded output.** Text is chunked with page provenance so retrieval can
  return a small, relevant slice instead of a 400-page dump.

Artifacts for ``scratch/<name>.pdf`` live in
``scratch/.extracted/<name>/``:

* ``content.txt``   — full extracted text with ``<<<PAGE n>>>`` markers
* ``chunks.jsonl``  — ``{"id","source","page","text"}`` per line
* ``meta.json``     — extraction metadata (pages, chars, chunks, extractor)
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

CHUNK_CHARS = 1200
CHUNK_OVERLAP = 150
MAX_PAGES = 2000
MAX_SOURCE_BYTES = 500 * 1024 * 1024

# Extensions we can turn into plain text. Everything else is left untouched so
# the existing "read it with execute_python_script" path still applies.
EXTRACTABLE_EXTENSIONS: frozenset[str] = frozenset({
    ".pdf", ".docx", ".doc", ".rtf", ".xlsx", ".xls", ".xlsm",
    ".csv", ".tsv", ".txt", ".md", ".markdown", ".json", ".jsonl",
    ".html", ".htm", ".xml", ".log", ".pptx",
})

# Extensions whose *raw* content is already usable as text (no parser needed).
_PLAIN_TEXT_EXTENSIONS = frozenset({
    ".csv", ".tsv", ".txt", ".md", ".markdown", ".json", ".jsonl", ".log",
})


def is_extractable(filename: str) -> bool:
    return Path(filename).suffix.lower() in EXTRACTABLE_EXTENSIONS


def _stem_key(filename: str) -> str:
    """Filesystem-safe directory key for an attachment name."""
    key = re.sub(r"[^A-Za-z0-9_.\-]+", "_", Path(filename).name)
    return key[:120] or "attachment"


def extraction_dir(scratch_root: Path, filename: str) -> Path:
    return Path(scratch_root) / ".extracted" / _stem_key(filename)


def _source_signature(path: Path) -> dict[str, Any]:
    st = path.stat()
    return {"size": st.st_size, "mtime": int(st.st_mtime)}


# ---------------------------------------------------------------------------
# Format readers -- each returns a list of (page_number_or_None, text) sections
# ---------------------------------------------------------------------------

def _pdf_via_pdftotext(path: Path) -> list[tuple[int | None, str]]:
    exe = shutil.which("pdftotext")
    if not exe:
        raise RuntimeError("pdftotext not available")
    proc = subprocess.run(
        [exe, "-layout", "-enc", "UTF-8", str(path), "-"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"pdftotext failed: {proc.stderr[:300]!r}")
    text = proc.stdout.decode("utf-8", errors="replace")
    # poppler emits a form feed between pages; keep that provenance so the
    # retrieval index can cite exact page numbers.
    pages = text.split("\f") if "\f" in text else [text]
    out = [(i + 1, p) for i, p in enumerate(pages[:MAX_PAGES]) if p.strip()]
    total = sum(len(p) for _, p in out)
    # A near-empty text layer means a scanned PDF; let the caller try pypdf.
    if total < 50:
        raise RuntimeError("pdftotext produced almost no text (scanned PDF?)")
    return out


def _pdf_via_pypdf(path: Path) -> list[tuple[int | None, str]]:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    out: list[tuple[int | None, str]] = []
    for i, page in enumerate(reader.pages[:MAX_PAGES]):
        try:
            text = page.extract_text() or ""
        except Exception as exc:  # malformed page should not kill the whole doc
            logger.warning("pypdf failed on page %d: %s", i + 1, exc)
            text = ""
        if text.strip():
            out.append((i + 1, text))
    return out


def _read_pdf(path: Path) -> tuple[list[tuple[int | None, str]], str]:
    try:
        return _pdf_via_pdftotext(path), "pdftotext"
    except Exception as exc:
        logger.info("pdftotext unavailable/unsuitable (%s), falling back to pypdf", exc)
    return _pdf_via_pypdf(path), "pypdf"


def _read_docx(path: Path) -> tuple[list[tuple[int | None, str]], str]:
    from docx import Document

    doc = Document(str(path))
    parts: list[str] = []
    for para in doc.paragraphs:
        if para.text.strip():
            parts.append(para.text)
    for table in doc.tables:
        for row in table.rows:
            cells = [c.text.strip().replace("\n", " ") for c in row.cells]
            if any(cells):
                parts.append(" | ".join(cells))
    return [(None, "\n".join(parts))], "python-docx"


def _read_rtf_or_doc(path: Path) -> tuple[list[tuple[int | None, str]], str]:
    exe = shutil.which("textutil")
    if not exe:
        raise RuntimeError("textutil not available (macOS only)")
    proc = subprocess.run(
        [exe, "-convert", "txt", "-stdout", str(path)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"textutil failed: {proc.stderr[:300]!r}")
    return [(None, proc.stdout.decode("utf-8", errors="replace"))], "textutil"


def _read_spreadsheet(path: Path) -> tuple[list[tuple[int | None, str]], str]:
    import pandas as pd

    book = pd.ExcelFile(str(path))
    sections: list[tuple[int | None, str]] = []
    for sheet in book.sheet_names:
        df = book.parse(sheet, nrows=5000)
        if df.empty:
            continue
        text = f"[SHEET: {sheet}]\n" + df.to_csv(index=False)
        sections.append((None, text))
    return sections, "pandas/openpyxl"


def _read_pptx(path: Path) -> tuple[list[tuple[int | None, str]], str]:
    from pptx import Presentation

    prs = Presentation(str(path))
    sections: list[tuple[int | None, str]] = []
    for i, slide in enumerate(prs.slides, start=1):
        lines = []
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False) and shape.text_frame.text.strip():
                lines.append(shape.text_frame.text.strip())
            if getattr(shape, "has_table", False):
                for row in shape.table.rows:
                    lines.append(" | ".join(c.text.strip() for c in row.cells))
        if lines:
            sections.append((i, "\n".join(lines)))
    return sections, "python-pptx"


def _read_plain(path: Path) -> tuple[list[tuple[int | None, str]], str]:
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        try:
            import charset_normalizer
            match = charset_normalizer.from_bytes(raw[:2_000_000]).best()
            text = str(match) if match is not None else raw.decode("utf-8", errors="replace")
        except Exception:
            text = raw.decode("utf-8", errors="replace")
    if path.suffix.lower() in (".html", ".htm", ".xml"):
        try:
            from bs4 import BeautifulSoup
            text = BeautifulSoup(text, "html.parser").get_text("\n")
        except Exception:
            pass
    return [(None, text)], "plain-text"


def _read_sections(path: Path) -> tuple[list[tuple[int | None, str]], str]:
    ext = path.suffix.lower()
    if ext == ".pdf":
        return _read_pdf(path)
    if ext == ".docx":
        return _read_docx(path)
    if ext in (".doc", ".rtf"):
        return _read_rtf_or_doc(path)
    if ext in (".xlsx", ".xls", ".xlsm"):
        return _read_spreadsheet(path)
    if ext == ".pptx":
        return _read_pptx(path)
    return _read_plain(path)


# ---------------------------------------------------------------------------
# Chunking
# ---------------------------------------------------------------------------

def _chunk_sections(
    sections: list[tuple[int | None, str]], source: str
) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    for page, text in sections:
        text = text.replace("\x00", "").strip()
        if not text:
            continue
        start = 0
        while start < len(text):
            end = min(start + CHUNK_CHARS, len(text))
            piece = text[start:end].strip()
            if piece:
                chunks.append({
                    "id": f"{_stem_key(source)}#{len(chunks)}",
                    "source": source,
                    "page": page,
                    "text": piece,
                })
            if end >= len(text):
                break
            start = max(start + 1, end - CHUNK_OVERLAP)
    return chunks


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def ensure_extraction(
    scratch_root: Path | str,
    filename: str,
    *,
    force: bool = False,
) -> dict[str, Any]:
    """Extract ``scratch/<filename>`` into ``scratch/.extracted/<key>/``.

    Returns the ``meta.json`` dict augmented with ``status`` and ``dir``.
    Never raises for a bad/unsupported document: failures become
    ``{"status": "error", "reason": ...}`` so an attachment can never break a
    conversation.
    """
    root = Path(scratch_root)
    src_name = Path(filename).name
    src = root / src_name
    if not src.exists() or not src.is_file():
        return {"status": "error", "reason": "source not found", "source": src_name}
    if not is_extractable(src_name):
        return {"status": "unsupported", "source": src_name}
    if src.stat().st_size > MAX_SOURCE_BYTES:
        return {"status": "error", "reason": "source too large", "source": src_name}

    out_dir = extraction_dir(root, src_name)
    meta_path = out_dir / "meta.json"
    signature = _source_signature(src)
    if not force and meta_path.exists():
        try:
            old = json.loads(meta_path.read_text(encoding="utf-8"))
            if (old.get("signature") == signature
                    and (out_dir / "chunks.jsonl").exists()
                    and old.get("status") == "ok"):
                return {**old, "status": "cached", "dir": str(out_dir)}
        except Exception:
            pass

    t0 = time.time()
    try:
        sections, extractor = _read_sections(src)
        chunks = _chunk_sections(sections, src_name)
        content_parts = []
        for page, text in sections:
            if page is not None:
                content_parts.append(f"\n<<<PAGE {page}>>>\n")
            content_parts.append(text)
        content = "".join(content_parts)

        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "content.txt").write_text(content, encoding="utf-8")
        with (out_dir / "chunks.jsonl").open("w", encoding="utf-8") as fh:
            for chunk in chunks:
                fh.write(json.dumps(chunk, ensure_ascii=False) + "\n")

        pages = max((p or 0 for p, _ in sections), default=0)
        meta: dict[str, Any] = {
            "status": "ok",
            "source": src_name,
            "kind": src.suffix.lower().lstrip("."),
            "extractor": extractor,
            "pages": pages,
            "sections": len(sections),
            "chars": len(content),
            "chunks": len(chunks),
            "signature": signature,
            "elapsed_ms": int((time.time() - t0) * 1000),
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        }
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        logger.info("[AttachmentExtraction] %s -> %d pages, %d chars, %d chunks via %s (%dms)",
                    src_name, pages, len(content), len(chunks), extractor, meta["elapsed_ms"])
        return {**meta, "dir": str(out_dir)}
    except Exception as exc:
        logger.warning("[AttachmentExtraction] failed for %s: %s", src_name, exc, exc_info=True)
        meta = {"status": "error", "source": src_name, "reason": str(exc)[:400]}
        try:
            out_dir.mkdir(parents=True, exist_ok=True)
            meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
        return meta


def ensure_extractions(
    scratch_root: Path | str, filenames: list[str], *, force: bool = False
) -> list[dict[str, Any]]:
    """Extract a list of scratch attachments; returns their meta dicts."""
    return [ensure_extraction(scratch_root, name, force=force) for name in filenames]


def extraction_summary(metas: list[dict[str, Any]]) -> str:
    """Human/LLM-readable one-line-per-file summary for the prompt."""
    lines = []
    for m in metas:
        if m.get("status") not in ("ok", "cached"):
            lines.append(f"- {m.get('source')}: 抽取失败（{m.get('reason', 'unsupported')}）")
            continue
        page = f"{m.get('pages', 0)} 页/" if m.get("pages") else ""
        lines.append(
            f"- {m.get('source')}: 已抽取 {page}{m.get('chars', 0)} 字符、"
            f"{m.get('chunks', 0)} 个文本块（{m.get('extractor')}）"
        )
    return "\n".join(lines)


def read_meta(scratch_root: Path | str, filename: str) -> dict[str, Any] | None:
    path = extraction_dir(scratch_root, filename) / "meta.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
