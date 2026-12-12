#!/usr/bin/env python3
"""Convert .docx (Word) files to clean .md files using Word Paragraph Styles.

Uses only Python standard library (zipfile + xml.etree.ElementTree). No pip install required.

Usage:
  1) Inspect paragraph styles used in your .docx file:
     python scripts/docx_to_md.py my_file.docx --list-styles

  2) Convert a single .docx or a whole folder of .docx files into topics/ or shastra/:
     python scripts/docx_to_md.py my_file.docx --out topics/
     python scripts/docx_to_md.py path/to/docx_folder --out shastra/

  3) Map custom Word style names (optional):
     python scripts/docx_to_md.py my_file.docx --out shastra/ --quote-styles "Quote,Kadi,Shloka" --h2-styles "Heading1,Heading2,Title2"
"""

import argparse
import re
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from pathlib import Path

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = f"{{{W_NS}}}"

DEFAULT_H2_STYLES = {"main heading", "mainheading", "heading1", "heading 1"}
DEFAULT_H3_STYLES = {"second heading", "secondheading", "heading2", "heading 2", "heading3", "heading 3", "subtitle", "title", "center bold red"}
DEFAULT_QUOTE_STYLES = {"shlok", "shloka", "sakhi", "kadi", "quote", "intensequote", "intense quote", "blocktext", "verse"}


def load_style_map(zf: zipfile.ZipFile) -> dict[str, str]:
    """Return {styleId: lowercased_style_name} from word/styles.xml."""
    mapping: dict[str, str] = {}
    if "word/styles.xml" not in zf.namelist():
        return mapping
    root = ET.fromstring(zf.read("word/styles.xml"))
    for style in root.findall(f"{W}style"):
        sid = style.attrib.get(f"{W}styleId", "")
        name_el = style.find(f"{W}name")
        sname = name_el.attrib.get(f"{W}val", sid) if name_el is not None else sid
        if sid:
            mapping[sid] = sname.strip()
    return mapping


def extract_paragraph_text(p: ET.Element) -> str:
    """Extract paragraph text preserving bold (**...**) and soft line breaks."""
    parts: list[str] = []
    for child in p:
        if child.tag != f"{W}r":
            continue
        rpr = child.find(f"{W}rPr")
        is_bold = False
        if rpr is not None:
            b_el = rpr.find(f"{W}b")
            if b_el is not None and b_el.attrib.get(f"{W}val", "1") not in {"0", "false"}:
                is_bold = True

        run_chunks: list[str] = []
        for elem in child:
            if elem.tag == f"{W}t":
                run_chunks.append(elem.text or "")
            elif elem.tag == f"{W}tab":
                run_chunks.append(" ")
            elif elem.tag in {f"{W}br", f"{W}cr"}:
                run_chunks.append("\n")

        txt = "".join(run_chunks)
        if not txt:
            continue
        if is_bold and txt.strip():
            lead = txt[: len(txt) - len(txt.lstrip())]
            trail = txt[len(txt.rstrip()) :]
            parts.append(f"{lead}**{txt.strip()}**{trail}")
        else:
            parts.append(txt)

    # Merge adjacent **bold** **bold** spans separated only by whitespace
    joined = "".join(parts).replace("****", "")
    joined = re.sub(r"\*\*(\s+)\*\*", r"\1", joined)
    return joined.strip()


def inspect_docx_styles(docx_path: Path):
    with zipfile.ZipFile(docx_path, "r") as zf:
        style_map = load_style_map(zf)
        doc = ET.fromstring(zf.read("word/document.xml"))
        body = doc.find(f"{W}body")
        counts: Counter[str] = Counter()
        samples: dict[str, str] = {}
        for p in body.findall(f"{W}p"):
            ppr = p.find(f"{W}pPr")
            sid = "Normal"
            if ppr is not None:
                ps = ppr.find(f"{W}pStyle")
                if ps is not None:
                    sid = ps.attrib.get(f"{W}val", "Normal")
            sname = style_map.get(sid, sid)
            txt = extract_paragraph_text(p)
            if not txt:
                continue
            counts[sname] += 1
            if sname not in samples:
                samples[sname] = txt[:70].replace("\n", " ")

    print(f"\nStyles found in {docx_path.name}:")
    for sname, cnt in counts.most_common():
        print(f"  - {sname} ({cnt}x): {samples[sname]}")


def convert_docx_to_md(
    docx_path: Path,
    h2_styles: set[str],
    h3_styles: set[str],
    quote_styles: set[str],
) -> str:
    with zipfile.ZipFile(docx_path, "r") as zf:
        style_map = load_style_map(zf)
        doc = ET.fromstring(zf.read("word/document.xml"))
        body = doc.find(f"{W}body")

        # Always use the exact .docx filename (without extension) as title
        title = docx_path.stem
        md_lines: list[str] = []

        for p in body.findall(f"{W}p"):
            txt = extract_paragraph_text(p)
            if not txt:
                continue

            ppr = p.find(f"{W}pPr")
            sid = "Normal"
            is_list = False
            if ppr is not None:
                ps = ppr.find(f"{W}pStyle")
                if ps is not None:
                    sid = ps.attrib.get(f"{W}val", "Normal")
                if ppr.find(f"{W}numPr") is not None:
                    is_list = True

            sname_lower = style_map.get(sid, sid).lower()
            sid_lower = sid.lower()

            if sname_lower in h2_styles or sid_lower in h2_styles:
                clean = txt.replace("**", "").strip()
                md_lines.append(f"## {clean}\n")
            elif sname_lower in h3_styles or sid_lower in h3_styles:
                clean = txt.replace("**", "").strip()
                md_lines.append(f"### {clean}\n")
            elif sname_lower in quote_styles or sid_lower in quote_styles:
                # Strip bold markers inside quotes because quote box is already bold
                clean_q = txt.replace("**", "").strip()
                for qline in clean_q.splitlines():
                    if qline.strip():
                        md_lines.append(f"> {qline.strip()}  ")
                md_lines.append("")
            elif is_list:
                md_lines.append(f"- {txt}")
            else:
                if md_lines and md_lines[-1].startswith("- "):
                    md_lines.append("")
                md_lines.append(f"{txt}\n")

    frontmatter = f'---\ntitle: "{title}"\n---\n\n'
    return frontmatter + "\n".join(md_lines).strip() + "\n"


def main():
    parser = argparse.ArgumentParser(description="Convert .docx files to .md using paragraph styles.")
    parser.add_argument("input", type=Path, help="Path to a .docx file or directory of .docx files")
    parser.add_argument("--out", type=Path, default=Path("topics"), help="Output directory (default: topics/)")
    parser.add_argument("--list-styles", action="store_true", help="Print paragraph styles in the .docx file")
    parser.add_argument("--h1-styles", default="", help="Comma-separated style names for document title")
    parser.add_argument("--h2-styles", default="", help="Comma-separated style names for ## headings")
    parser.add_argument("--h3-styles", default="", help="Comma-separated style names for ### headings")
    parser.add_argument("--quote-styles", default="", help="Comma-separated style names for > quote/kadi")
    args = parser.parse_args()

    files = [args.input] if args.input.is_file() else sorted(args.input.rglob("*.docx"))
    if not files:
        print("No .docx files found.")
        return

    if args.list_styles:
        for f in files:
            inspect_docx_styles(f)
        return

    h2 = DEFAULT_H2_STYLES | {s.strip().lower() for s in args.h2_styles.split(",") if s.strip()}
    h3 = DEFAULT_H3_STYLES | {s.strip().lower() for s in args.h3_styles.split(",") if s.strip()}
    quotes = DEFAULT_QUOTE_STYLES | {s.strip().lower() for s in args.quote_styles.split(",") if s.strip()}

    args.out.mkdir(parents=True, exist_ok=True)
    is_dir_input = args.input.is_dir()
    for f in files:
        if f.name.startswith("~$") or f.stem.endswith(" - Copy"):
            continue
        md_content = convert_docx_to_md(f, h2, h3, quotes)
        rel = f.relative_to(args.input) if is_dir_input else Path(f.name)
        out_path = args.out / rel.with_suffix(".md")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(md_content, encoding="utf-8")
        print(f"Converted: {rel} -> {out_path}")


if __name__ == "__main__":
    main()
