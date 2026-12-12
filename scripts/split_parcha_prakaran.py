#!/usr/bin/env python3
"""Split the monolithic Parcha Prakaran markdown file into separate chapter files
with clean, consistent headings for the reader's TOC sidebar.
"""

from pathlib import Path
import re

FOLDER = Path("shastra/પરચાપ્રકરણ કથા")
SOURCE = FOLDER / "પરચા પ્રકરણ કથા - સ્વામી નીલકંઠજીવનદાસજી.md"

CHAPTER_RE = re.compile(
    r"^(?:#{1,3}|>)\s*Chapter_name\s*-\s*ભક્તચિંતામણિ\s+પ્રકરણ\s*:-\s*([૦-૯0-9]+)\s*$"
)
DUP_HEADER_RE = re.compile(
    r"^(?:#{1,3}|>)\s*ભક્તચિંતામણિ\s+પ્રકરણ\s*:-\s*[૦-૯0-9]+\s*$"
)
COLOPHON_RE = re.compile(r"^(?:#{1,3}|>)\s*(ઈતિ\s+શ્રી.+)$")
STORY_BOLD_RE = re.compile(r"^\*\*।\s*।?\s*(.+?)\s*।?\s*।\*\*\s*$")
STORY_QUOTE_DASH_RE = re.compile(r"^>\s*-:\s*(.+?)\s*:-\s*$")
SUB_TAG_RE = re.compile(r"^(?:\*\*|#{1,3}\s*)-:\s*(.+?)\s*:-(?:\*\*)?\s*$")


def clean_chapter_lines(raw_lines: list[str], chap_num: str) -> str:
    out: list[str] = []
    skipped_dup = False
    added_subtitle = False

    for raw in raw_lines:
        line = raw.rstrip()
        stripped = line.strip()

        if not skipped_dup and DUP_HEADER_RE.match(stripped):
            skipped_dup = True
            continue

        # First non-empty line right after chapter header is usually the chapter summary
        if skipped_dup and not added_subtitle and stripped:
            added_subtitle = True
            if not stripped.startswith(("#", ">", "*")):
                out.append(f"**{stripped}**")
                continue

        # Colophon: never a heading
        m_col = COLOPHON_RE.match(stripped)
        if m_col:
            out.append(f"> *{m_col.group(1).strip()}*")
            continue

        # **।। ...ની વાત ।।** -> ## ...
        m_story = STORY_BOLD_RE.match(stripped)
        if m_story:
            title_txt = m_story.group(1).strip(" ।.")
            out.append(f"## {title_txt}")
            continue

        # > -: ... :- -> ## ...
        m_qdash = STORY_QUOTE_DASH_RE.match(stripped)
        if m_qdash:
            out.append(f"## {m_qdash.group(1).strip()}")
            continue

        # **-: હાસ્ય :-** or ### -: હાસ્ય :- -> ### ...
        m_sub = SUB_TAG_RE.match(stripped)
        if m_sub:
            out.append(f"### {m_sub.group(1).strip()}")
            continue

        # Clean ## ।। ... ।। -> ## ...
        if stripped.startswith("## "):
            inner = stripped[3:].strip()
            inner = re.sub(r"^।\s*।?\s*|\s*।?\s*।$", "", inner).strip()
            out.append(f"## {inner}")
            continue

        out.append(line)

    # Trim leading/trailing blank lines
    while out and not out[0].strip():
        out.pop(0)
    while out and not out[-1].strip():
        out.pop()

    frontmatter = f'---\ntitle: "પ્રકરણ {chap_num}"\n---\n\n'
    return frontmatter + "\n".join(out) + "\n"


def main() -> None:
    lines = SOURCE.read_text(encoding="utf-8").splitlines()
    chapters: list[tuple[str, list[str]]] = []
    current_num: str | None = None
    current_buf: list[str] = []

    for line in lines:
        m = CHAPTER_RE.match(line.strip())
        if m:
            if current_num is not None:
                chapters.append((current_num, current_buf))
            current_num = m.group(1).strip()
            current_buf = []
        elif current_num is not None:
            current_buf.append(line)

    if current_num is not None:
        chapters.append((current_num, current_buf))

    if not chapters:
        raise RuntimeError("No chapters found!")

    for chap_num, chap_lines in chapters:
        target = FOLDER / f"પ્રકરણ {chap_num}.md"
        content = clean_chapter_lines(chap_lines, chap_num)
        target.write_text(content, encoding="utf-8")
        h_count = sum(1 for l in content.splitlines() if re.match(r"^#{1,3}\s+", l))
        print(f"Created {target.name} ({len(chap_lines)} lines, {h_count} TOC headings)")

    SOURCE.unlink()
    print(f"Removed monolithic file: {SOURCE.name}")


if __name__ == "__main__":
    main()
