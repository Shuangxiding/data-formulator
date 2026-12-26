# Copyright (c) Microsoft Corporation.
# Licensed under the MIT License.

"""Keyword retrieval over host-extracted attachment text.

Deliberately dependency-free (no vector DB, no embedding call): documents are
already chunked with page provenance by ``extractor.py``, and a BM25-flavoured
character/term score is enough to surface the few relevant passages. The point
is that one inspection-tool call replaces a dozen rounds of the model writing
its own PDF parser in a read-only sandbox.
"""

from __future__ import annotations

import json
import logging
import math
import re
from collections import Counter
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

MAX_INDEX_CHUNKS = 40000
MAX_RESULTS = 12
DEFAULT_BUDGET = 9000
SNIPPET_CHARS = 1600

_TERM_SPLIT = re.compile(r"[^\w\u4e00-\u9fff]+", re.UNICODE)


def _query_terms(query: str) -> list[str]:
    """Build a small, language-agnostic term set (words + Chinese n-grams)."""
    q = (query or "").lower().strip()
    if not q:
        return []
    terms: list[str] = []
    for token in _TERM_SPLIT.split(q):
        if not token:
            continue
        if re.fullmatch(r"[\u4e00-\u9fff]+", token):
            if len(token) >= 2:
                terms.append(token)
                # Bigrams keep Chinese queries matchable against natural text.
                terms.extend(token[i:i + 2] for i in range(len(token) - 1))
            else:
                terms.append(token)
        elif len(token) >= 2:
            terms.append(token)
    # De-duplicate while keeping order; cap so a pasted paragraph can't explode.
    seen: set[str] = set()
    out: list[str] = []
    for t in terms:
        if t not in seen:
            seen.add(t)
            out.append(t)
    return out[:60]


def _load_chunks(scratch_root: Path | str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (chunks, metas) for every extraction under ``.extracted/``."""
    base = Path(scratch_root) / ".extracted"
    chunks: list[dict[str, Any]] = []
    metas: list[dict[str, Any]] = []
    if not base.exists():
        return chunks, metas
    for meta_path in sorted(base.glob("*/meta.json")):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            continue
        metas.append(meta)
        if meta.get("status") != "ok":
            continue
        chunk_path = meta_path.parent / "chunks.jsonl"
        if not chunk_path.exists():
            continue
        try:
            with chunk_path.open(encoding="utf-8") as fh:
                for line in fh:
                    if len(chunks) >= MAX_INDEX_CHUNKS:
                        break
                    line = line.strip()
                    if line:
                        chunks.append(json.loads(line))
        except Exception as exc:
            logger.warning("[AttachmentRetrieval] bad index %s: %s", chunk_path, exc)
    return chunks, metas


def index_summary(scratch_root: Path | str) -> dict[str, Any]:
    """Cheap description of what has been extracted (for prompt / diagnostics)."""
    _, metas = _load_chunks(scratch_root)
    ok = [m for m in metas if m.get("status") == "ok"]
    return {
        "documents": len(ok),
        "pages": sum(int(m.get("pages") or 0) for m in ok),
        "chunks": sum(int(m.get("chunks") or 0) for m in ok),
        "chars": sum(int(m.get("chars") or 0) for m in ok),
        "files": [m.get("source") for m in ok],
    }


def search_attachments(
    scratch_root: Path | str,
    query: str,
    top_k: int = 6,
    budget: int = DEFAULT_BUDGET,
) -> dict[str, Any]:
    """Return the most relevant passages with page citations.

    Shape: ``{"status": "ok"|"no_index"|"no_match", "text": ..., "hits": [...]}``
    ``text`` is ready to be handed back as an inspection tool result.
    """
    chunks, metas = _load_chunks(scratch_root)
    if not chunks:
        return {
            "status": "no_index",
            "text": ("没有找到已抽取的附件文本索引。附件可能仍在解析中，"
                     "或为无法提取文字的扫描件/图片型 PDF。"),
            "hits": [],
        }

    terms = _query_terms(query)
    if not terms:
        terms = _query_terms("概述 目录")

    # Document frequency -> idf-like weight (rarer terms discriminate more).
    df = Counter()
    for c in chunks:
        text = c.get("text", "").lower()
        present = {t for t in terms if t in text}
        df.update(present)
    n_docs = len(chunks)
    weights = {
        t: math.log(1.0 + (n_docs - df[t] + 0.5) / (df[t] + 0.5)) + 0.5
        for t in terms
    }
    # Give the full query string a boost so an exact phrase ranks first.
    phrase = (query or "").lower().strip()

    scored: list[tuple[float, dict[str, Any]]] = []
    for c in chunks:
        text = c.get("text", "")
        low = text.lower()
        score = 0.0
        for t in terms:
            count = low.count(t)
            if count:
                score += weights[t] * (1.0 + math.log(count))
        if phrase and len(phrase) >= 2 and phrase in low:
            score *= 2.0
        if score > 0:
            # Mild length normalisation; avoid tiny chunks dominating.
            score /= (1.0 + math.log(1 + len(text) / 800.0))
            scored.append((score, c))
    scored.sort(key=lambda x: -x[0])

    top_k = max(1, min(int(top_k or 6), MAX_RESULTS))
    picked = scored[:top_k]
    if not picked:
        # Still useful: show the opening of each document so the model has
        # something concrete instead of burning another round guessing.
        heads: dict[str, dict[str, Any]] = {}
        for c in chunks:
            heads.setdefault(c.get("source", ""), c)
        picked = [(0.0, c) for c in list(heads.values())[:3]]

    lines: list[str] = []
    hits: list[dict[str, Any]] = []
    used = 0
    for score, c in picked:
        if used >= budget:
            break
        body = (c.get("text") or "")[:SNIPPET_CHARS]
        page = c.get("page")
        src = c.get("source", "attachment")
        header = f"[{src}" + (f" · 第 {page} 页" if page else "") + "]"
        block = f"{header}\n{body}"
        if used + len(block) > budget:
            block = block[:max(0, budget - used)]
        lines.append(block)
        used += len(block)
        hits.append({"source": src, "page": page, "score": round(score, 3)})

    ok_metas = [m for m in metas if m.get("status") == "ok"]
    preamble = f"共检索 {len(ok_metas)} 份已解析附件 / {len(chunks)} 个文本块；返回 {len(hits)} 个相关片段：\n\n"
    return {
        "status": "ok" if scored else "no_match",
        "text": preamble + "\n\n---\n\n".join(lines),
        "hits": hits,
    }
