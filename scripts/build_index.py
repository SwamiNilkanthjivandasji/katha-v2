#!/usr/bin/env python3
"""Scan topics/ (વિષયવાર) and shastra/ (શાસ્ત્ર કથા) for .md/.txt and regenerate topics/index.json."""

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOPICS_DIR = ROOT / "topics"
SHASTRA_DIR = ROOT / "shastra"
INDEX_PATH = TOPICS_DIR / "index.json"


def parse_frontmatter(text: str):
    normalized = text.replace("\r\n", "\n")
    if not normalized.startswith("---\n"):
        return {}, normalized
    end_idx = normalized.find("\n---\n", 4)
    if end_idx == -1:
        return {}, normalized
    yaml_block = normalized[4:end_idx]
    body = normalized[end_idx + 5 :]
    meta = {}
    for line in yaml_block.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        k = k.strip()
        v = v.strip()
        if v.startswith("[") and v.endswith("]"):
            meta[k] = [
                item.strip().strip("\"'")
                for item in v[1:-1].split(",")
                if item.strip()
            ]
        else:
            meta[k] = v.strip("\"'")
    return meta, body


def scan_folder(folder: Path, section: str):
    if not folder.exists():
        return []
    found = []
    for path in sorted(folder.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in {".md", ".txt"}:
            continue
        rel = path.relative_to(folder)
        topic_id = f"{section}/{rel.with_suffix('').as_posix()}"
        raw = path.read_text(encoding="utf-8")
        meta, body = parse_frontmatter(raw)

        first_line = next(
            (ln.strip("# ").strip() for ln in body.splitlines() if ln.strip()),
            path.stem,
        )
        content_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]

        found.append(
            {
                "id": topic_id,
                "title": meta.get("title") or first_line,
                "section": section,
                "path": f"./{folder.name}/{rel.as_posix()}",
                "updatedAt": content_hash,
            }
        )
    return found


def main():
    items = scan_folder(TOPICS_DIR, "vishay") + scan_folder(SHASTRA_DIR, "shastra")
    payload = {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "topics": items,
    }
    INDEX_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Generated {INDEX_PATH} with {len(items)} topics.")


if __name__ == "__main__":
    main()
