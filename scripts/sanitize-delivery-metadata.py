#!/usr/bin/env python3
"""Strip author/creator/producer metadata from the four delivery PDFs.

Keeps only a neutral /Title. Removes XMP metadata streams and Info author fields.
Run after PDF conversion, before rebuilding the delivery package.
"""
from __future__ import annotations

from pathlib import Path

from pypdf import PdfReader, PdfWriter

ROOT = Path(__file__).resolve().parent.parent
PDF_DIR = ROOT / "docs" / "delivery"


def main():
    for pdf in sorted(PDF_DIR.glob("0[1-4]-*.pdf")):
        reader = PdfReader(str(pdf))
        title = reader.metadata.title if reader.metadata else pdf.stem
        writer = PdfWriter(clone_from=reader)
        # Only neutral title; drop author/creator/producer/subject/date.
        writer.add_metadata({"/Title": title or pdf.stem})
        info = writer._info.get_object() if writer._info is not None else None
        if info is not None:
            for key in ["/Author", "/Creator", "/Producer", "/Subject", "/Keywords", "/CreationDate", "/ModDate"]:
                info.pop(key, None)
        # Drop XMP metadata stream (may contain creator/company info).
        try:
            if "/Metadata" in writer._root_object:
                del writer._root_object["/Metadata"]
        except Exception:
            pass
        tmp = pdf.with_suffix(".pdf.tmp")
        with open(tmp, "wb") as fh:
            writer.write(fh)
        tmp.replace(pdf)
        print(f"[pdf] {pdf.name}: author/creator/producer stripped; title kept")


if __name__ == "__main__":
    main()
