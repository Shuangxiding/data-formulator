# Copyright (c) Microsoft Corporation.
# Licensed under the MIT License.

"""Host-side attachment extraction and retrieval.

The analyst's Python sandbox is deliberately read-only (see
``sandbox/local_sandbox.py``): model-generated code may read but never write.
Asking the model to parse a large PDF inside that sandbox therefore devolves
into repeated failed attempts (zlib streams, ToUnicode maps, intermediate
files) until the inspection-round budget is exhausted.

This package moves document parsing to the *host* process (Flask), where
writing is allowed, and turns every attachment into plain UTF-8 text plus a
page-aware chunk index under ``scratch/.extracted/``. The agent then consumes
that index through a single inspection tool instead of writing parser code.
"""

from .extractor import (
    EXTRACTABLE_EXTENSIONS,
    ensure_extraction,
    ensure_extractions,
    extraction_summary,
    is_extractable,
)
from .retrieval import search_attachments

__all__ = [
    "EXTRACTABLE_EXTENSIONS",
    "ensure_extraction",
    "ensure_extractions",
    "extraction_summary",
    "is_extractable",
    "search_attachments",
]
