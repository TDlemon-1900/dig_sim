#!/usr/bin/env python3
"""Build the four standalone Phase-1 delivery documents (DOCX) from Markdown sources.

Usage:
  python scripts/build-delivery-docs.py
Reads docs/delivery/01..04-*.md and writes docs/delivery/*.docx.
"""
from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "docs" / "delivery"
FILES = [
    "01-一期交付物说明文档.md",
    "02-项目架构说明.md",
    "03-项目启动说明.md",
    "04-一期项目构建过程说明.md",
]

BODY_FONT = "Microsoft YaHei"
CODE_FONT = "Consolas"
INK = RGBColor(0x14, 0x24, 0x2C)
TEAL = RGBColor(0x0F, 0x5D, 0x57)
MUTED = RGBColor(0x5B, 0x6B, 0x73)


def set_run_font(run, name: str = BODY_FONT, size: float | None = None, bold: bool | None = None, color: RGBColor | None = None):
    run.font.name = name
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), name)
    rfonts.set(qn("w:hAnsi"), name)
    rfonts.set(qn("w:eastAsia"), name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color is not None:
        run.font.color.rgb = color


def shade_cell(cell, hex_fill: str):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    tc_pr.append(shd)


def shade_paragraph(paragraph, hex_fill: str):
    p_pr = paragraph._p.get_or_add_pPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    p_pr.append(shd)


def set_cell_margins(table, top=50, start=70, bottom=50, end=70):
    tbl_pr = table._tbl.tblPr
    mar = OxmlElement("w:tblCellMar")
    for tag, value in [("top", top), ("start", start), ("bottom", bottom), ("end", end)]:
        el = OxmlElement(f"w:{tag}")
        el.set(qn("w:w"), str(value))
        el.set(qn("w:type"), "dxa")
        mar.append(el)
    tbl_pr.append(mar)


def repeat_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:tblHeader")
    el.set(qn("w:val"), "true")
    tr_pr.append(el)


def add_page_number_footer(section):
    footer = section.footer
    paragraph = footer.paragraphs[0]
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run("第 ")
    set_run_font(run, BODY_FONT, 8, color=MUTED)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    text = OxmlElement("w:t")
    text.text = "1"
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run2 = paragraph.add_run()
    set_run_font(run2, BODY_FONT, 8, color=MUTED)
    run2._r.append(fld_begin)
    run2._r.append(instr)
    run2._r.append(fld_sep)
    run2._r.append(text)
    run2._r.append(fld_end)
    run3 = paragraph.add_run(" 页")
    set_run_font(run3, BODY_FONT, 8, color=MUTED)


def add_header(section, doc_title: str):
    header = section.header
    p = header.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    r = p.add_run(f"具身智能实验室数字孪生调度平台 · 一期交付文档  |  {doc_title}")
    set_run_font(r, BODY_FONT, 8, color=MUTED)
    p_pr = p._p.get_or_add_pPr()
    p_bdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "4")
    bottom.set(qn("w:space"), "2")
    bottom.set(qn("w:color"), "B7C5C2")
    p_bdr.append(bottom)
    p_pr.append(p_bdr)


def clean_inline(text: str) -> str:
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", lambda m: m.group(1) if m.group(2).startswith("#") else f"{m.group(1)}（{m.group(2)}）", text)
    text = text.replace("`", "")
    return text


def add_inline(paragraph, text: str, size: float = 9.5, base_bold: bool = False, color: RGBColor = INK, code: bool = False):
    """Add text with **bold** and `code` markers."""
    parts = re.split(r"(\*\*.*?\*\*|`[^`]+`)", text)
    for part in parts:
        if not part:
            continue
        is_code = part.startswith("`") and part.endswith("`") and len(part) >= 2
        is_bold = part.startswith("**") and part.endswith("**") and len(part) >= 4
        content = part[1:-1] if is_code else part[2:-2] if is_bold else part
        content = content.replace("**", "")
        if not content:
            continue
        run = paragraph.add_run(content)
        set_run_font(run, CODE_FONT if (is_code or code) else BODY_FONT, size - 0.5 if is_code else size, bold=base_bold or is_bold, color=color)


def parse_table_row(line: str) -> list[str]:
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|"):
        line = line[:-1]
    cells = re.split(r"(?<!\\)\|", line)
    return [clean_inline(cell.strip().replace("\\|", "|")) for cell in cells]


def is_separator_row(cells: list[str]) -> bool:
    return all(re.fullmatch(r":?-{2,}:?", c.strip()) for c in cells if c.strip()) and any(c.strip() for c in cells)


def add_table(doc: Document, rows: list[list[str]]):
    if not rows:
        return
    cols = max(len(r) for r in rows)
    table = doc.add_table(rows=0, cols=cols)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    set_cell_margins(table)
    big_table = len(rows) > 30
    font_size = 7.4 if big_table else (8.2 if cols >= 6 else 8.8)
    for r_idx, row in enumerate(rows):
        cells = table.add_row().cells
        for c_idx in range(cols):
            text = row[c_idx] if c_idx < len(row) else ""
            cell = cells[c_idx]
            cell.text = ""
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(1)
            p.paragraph_format.line_spacing = 1.1
            # table cells can contain <br>; split with line breaks
            segments = text.split("<br>")
            for s_idx, seg in enumerate(segments):
                if s_idx:
                    p.add_run().add_break()
                add_inline(p, seg, size=font_size, base_bold=(r_idx == 0), color=RGBColor(0xFF, 0xFF, 0xFF) if r_idx == 0 else INK)
            if r_idx == 0:
                shade_cell(cell, "0F5D57")
            elif r_idx % 2 == 0:
                shade_cell(cell, "F2F7F6")
    if rows:
        repeat_header(table.rows[0])


def add_code_block(doc: Document, lines: list[str]):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.left_indent = Cm(0.25)
    p.paragraph_format.line_spacing = 1.05
    shade_paragraph(p, "F3F5F6")
    for i, line in enumerate(lines):
        if i:
            p.add_run().add_break()
        run = p.add_run(line)
        set_run_font(run, CODE_FONT, 8.1, color=RGBColor(0x1F, 0x2D, 0x35))


def build_doc(md_path: Path, out_path: Path, index: int):
    lines = md_path.read_text(encoding="utf-8").splitlines()
    title = next((ln[2:].strip() for ln in lines if ln.startswith("# ")), md_path.stem)
    doc = Document()
    props = doc.core_properties
    props.title = title
    props.subject = "具身智能实验室数字孪生调度平台 · 一期交付文档"
    # 交付文档不保留个人/单位作者标识与联系方式
    props.author = ""
    props.last_modified_by = ""
    props.comments = "一期交付文档"
    props.category = ""
    props.keywords = ""
    props.created = datetime(2026, 12, 24)
    props.modified = datetime(2026, 12, 24)

    section = doc.sections[0]
    if index == 1:
        section.orientation = WD_ORIENT.LANDSCAPE
        section.page_width = Cm(29.7)
        section.page_height = Cm(21.0)
    else:
        section.page_height = Cm(29.7)
        section.page_width = Cm(21.0)
    section.top_margin = Cm(1.9)
    section.bottom_margin = Cm(1.8)
    section.left_margin = Cm(1.8)
    section.right_margin = Cm(1.8)
    add_header(section, f"{index:02d} · {title}")
    add_page_number_footer(section)

    normal = doc.styles["Normal"]
    normal.font.name = BODY_FONT
    normal.font.size = Pt(9.5)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)

    i = 0
    in_code = False
    code_lines: list[str] = []
    table_rows: list[list[str]] = []
    title_done = False

    def flush_table():
        nonlocal table_rows
        if table_rows:
            add_table(doc, table_rows)
            doc.add_paragraph().paragraph_format.space_after = Pt(2)
            table_rows = []

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if stripped.startswith("```"):
            if in_code:
                add_code_block(doc, code_lines)
                code_lines = []
                in_code = False
            else:
                flush_table()
                in_code = True
            i += 1
            continue
        if in_code:
            code_lines.append(line)
            i += 1
            continue

        # tables
        if stripped.startswith("|") and stripped.endswith("|"):
            rows = parse_table_row(stripped)
            if not is_separator_row(rows):
                table_rows.append(rows)
            i += 1
            continue
        flush_table()

        if not stripped:
            i += 1
            continue

        if stripped.startswith("<!--"):
            i += 1
            continue

        if stripped.startswith("# "):
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.LEFT
            p.paragraph_format.space_before = Pt(4)
            p.paragraph_format.space_after = Pt(10)
            r = p.add_run(title)
            set_run_font(r, BODY_FONT, 22, bold=True, color=TEAL)
            # teal bottom rule
            p_pr = p._p.get_or_add_pPr()
            p_bdr = OxmlElement("w:pBdr")
            bottom = OxmlElement("w:bottom")
            bottom.set(qn("w:val"), "single")
            bottom.set(qn("w:sz"), "18")
            bottom.set(qn("w:space"), "4")
            bottom.set(qn("w:color"), "0F5D57")
            p_bdr.append(bottom)
            p_pr.append(p_bdr)
            title_done = True
            i += 1
            continue

        if stripped.startswith("## "):
            text = clean_inline(stripped[3:].strip())
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(12)
            p.paragraph_format.space_after = Pt(5)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(text)
            set_run_font(r, BODY_FONT, 14, bold=True, color=TEAL)
            i += 1
            continue

        if stripped.startswith("### "):
            text = clean_inline(stripped[4:].strip())
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(9)
            p.paragraph_format.space_after = Pt(3)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(text)
            set_run_font(r, BODY_FONT, 11.5, bold=True, color=INK)
            i += 1
            continue

        if stripped == "---":
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(4)
            p.paragraph_format.space_after = Pt(4)
            p_pr = p._p.get_or_add_pPr()
            p_bdr = OxmlElement("w:pBdr")
            bottom = OxmlElement("w:bottom")
            bottom.set(qn("w:val"), "single")
            bottom.set(qn("w:sz"), "4")
            bottom.set(qn("w:space"), "1")
            bottom.set(qn("w:color"), "D7E0DE")
            p_bdr.append(bottom)
            p_pr.append(p_bdr)
            i += 1
            continue

        if stripped.startswith("> "):
            block = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                block.append(lines[i].strip()[1:].strip())
                i += 1
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.4)
            p.paragraph_format.right_indent = Cm(0.2)
            p.paragraph_format.space_before = Pt(3)
            p.paragraph_format.space_after = Pt(5)
            p.paragraph_format.line_spacing = 1.25
            shade_paragraph(p, "F2F7F6")
            add_inline(p, " ".join(block), size=9.2, color=MUTED)
            continue

        m_bullet = re.match(r"^[-*]\s+(.*)$", stripped)
        if m_bullet:
            p = doc.add_paragraph(style="List Bullet")
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.line_spacing = 1.22
            add_inline(p, m_bullet.group(1).strip(), size=9.5)
            i += 1
            continue

        m_num = re.match(r"^(\d+)\.\s+(.*)$", stripped)
        if m_num:
            p = doc.add_paragraph(style="List Number")
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.line_spacing = 1.22
            add_inline(p, m_num.group(2).strip(), size=9.5)
            i += 1
            continue

        # paragraph (merge consecutive plain lines)
        block = [stripped]
        i += 1
        while i < len(lines):
            nxt = lines[i].strip()
            if not nxt or nxt.startswith(("#", "|", ">", "```", "- ", "* ", "---", "<!--")) or re.match(r"^\d+\.\s+", nxt):
                break
            block.append(nxt)
            i += 1
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.line_spacing = 1.28
        add_inline(p, " ".join(block), size=9.5)

    flush_table()
    if in_code and code_lines:
        add_code_block(doc, code_lines)
    doc.save(out_path)
    return len(lines)


def main():
    for idx, name in enumerate(FILES, start=1):
        md = SRC_DIR / name
        out = SRC_DIR / name.replace(".md", ".docx")
        n = build_doc(md, out, idx)
        print(f"[build] {out.name} ({n} md lines)")


if __name__ == "__main__":
    main()
