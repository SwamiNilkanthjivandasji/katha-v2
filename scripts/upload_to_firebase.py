#!/usr/bin/env python3
"""Upload local Markdown/text with revision checks and recoverable server backups.

Run from the project directory: python scripts/upload_to_firebase.py
Use --review-conflicts to review differences before replacing server text.
Existing --delete-stale remains explicit; every deletion is backed up and checked.
"""

import argparse
import getpass
import hashlib
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

FIREBASE_API_KEY = "AIzaSyCaZYX2JszZBj_ypLCTgax8FH-X2GVAtGs"
FIREBASE_PROJECT_ID = "katha-v2"
ROOT = Path(__file__).resolve().parent.parent
TOPICS_DIR = ROOT / "topics"
SHASTRA_DIR = ROOT / "shastra"
STATE_PATH = ROOT / ".katha-upload-state.json"
BACKUP_ROOT = ROOT / ".katha-upload-backups"
BASE_URL = (
    f"https://firestore.googleapis.com/v1/projects/{FIREBASE_PROJECT_ID}"
    "/databases/(default)/documents/kathas"
)


class RevisionConflict(Exception):
    """The cloud document changed after it was reviewed."""


def parse_frontmatter(text):
    normalized = text.replace("\r\n", "\n")
    if not normalized.startswith("---\n"):
        return {}, normalized
    end = normalized.find("\n---\n", 4)
    if end == -1:
        return {}, normalized
    meta = {}
    for line in normalized[4:end].splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            raw = value.strip()
            if raw.startswith('"'):
                try:
                    raw = json.loads(raw)
                except (ValueError, TypeError):
                    raw = raw.strip('"')
            else:
                raw = raw.strip("'")
            meta[key.strip()] = raw
    return meta, normalized[end + 5:]


def request_json(url, token=None, method="GET", payload=None):
    headers = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            raw = response.read()
            return json.loads(raw.decode("utf-8")) if raw else {}
    except urllib.error.HTTPError as error:
        code = ""
        try:
            code = json.loads(error.read().decode("utf-8")).get("error", {}).get("status", "")
        except (ValueError, AttributeError, UnicodeError):
            pass
        if method in {"PATCH", "DELETE"} and (error.code in {404, 409, 412} or code in {"FAILED_PRECONDITION", "ALREADY_EXISTS", "ABORTED", "NOT_FOUND"}):
            raise RevisionConflict("Cloud text changed; kept the cloud copy. Run again to review.") from error
        raise


def sign_in(email, password):
    url = f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}"
    result = request_json(url, method="POST", payload={
        "email": email, "password": password, "returnSecureToken": True,
    })
    return result["idToken"]


def collect_files(folder, section):
    if not folder.exists():
        return []
    items = []
    for path in sorted(folder.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in {".md", ".txt"}:
            continue
        rel = path.relative_to(folder)
        raw = path.read_text(encoding="utf-8-sig")
        meta, body = parse_frontmatter(raw)
        first_line = next((line.strip("# ").strip() for line in body.splitlines() if line.strip()), path.stem)
        rel_key = f"{section}/{rel.with_suffix('').as_posix()}"
        content_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
        items.append((hashlib.sha1(rel_key.encode("utf-8")).hexdigest()[:20], rel_key, {
            "title": str(meta.get("title") or first_line), "section": section,
            "folderPath": rel.parent.as_posix() if rel.parent.as_posix() != "." else "",
            "format": path.suffix.lower(), "content": body, "updatedAt": content_hash,
            "sourceHash": content_hash, "editOrigin": "file",
        }))
    return items


def fetch_existing_docs(token):
    existing = {}
    page_token = ""
    while True:
        params = [("pageSize", "300")]
        for name in ["updatedAt", "title", "folderPath", "sourceHash", "editOrigin"]:
            params.append(("mask.fieldPaths", name))
        if page_token:
            params.append(("pageToken", page_token))
        data = request_json(f"{BASE_URL}?{urllib.parse.urlencode(params)}", token)
        for document in data.get("documents", []):
            fields = document.get("fields", {})
            item = {key: fields.get(key, {}).get("stringValue", "")
                    for key in ["updatedAt", "title", "folderPath", "sourceHash", "editOrigin"]}
            item["remoteUpdateTime"] = document.get("updateTime", "")
            existing[document["name"].rsplit("/", 1)[-1]] = item
        page_token = data.get("nextPageToken", "")
        if not page_token:
            return existing


def choose_upload(local_hash, remote, previous=None):
    """Never silently choose an older local file over a changed cloud document."""
    if remote is None:
        return "conflict" if previous else "create"
    if remote.get("updatedAt") == local_hash:
        return "same"
    if previous and previous.get("remoteUpdateTime") == remote.get("remoteUpdateTime"):
        return "update"
    if previous and previous.get("localHash") == local_hash:
        return "cloud-only"
    # Includes legacy edit-* values and the first run with no known baseline.
    return "conflict"


def document_url(doc_id):
    return f"{BASE_URL}/{urllib.parse.quote(doc_id, safe='')}"


def backup_remote(doc_id, expected_revision, token, backup_dir):
    document = request_json(document_url(doc_id), token)
    if document.get("updateTime") != expected_revision:
        raise RevisionConflict("Cloud document changed before backup; no write made.")
    backup_dir.mkdir(parents=True, exist_ok=True)
    path = backup_dir / f"{doc_id}.json"
    path.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return document


def upload_doc(doc_id, fields, token, expected_revision=None, backup_dir=None):
    params = [("updateMask.fieldPaths", key) for key in fields]
    if expected_revision:
        if backup_dir is None:
            raise ValueError("An existing document requires a backup directory.")
        backup_remote(doc_id, expected_revision, token, backup_dir)
        params.append(("currentDocument.updateTime", expected_revision))
    else:
        params.append(("currentDocument.exists", "false"))
    result = request_json(
        f"{document_url(doc_id)}?{urllib.parse.urlencode(params)}", token, "PATCH",
        {"fields": {key: {"stringValue": str(value)} for key, value in fields.items()}},
    )
    return result.get("updateTime", "")


def delete_doc(doc_id, token, expected_revision, backup_dir):
    backup_remote(doc_id, expected_revision, token, backup_dir)
    params = urllib.parse.urlencode({"currentDocument.updateTime": expected_revision})
    return request_json(f"{document_url(doc_id)}?{params}", token, "DELETE")


def load_state():
    try:
        state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        return state.get("documents", {}) if state.get("version") == 1 else {}
    except (FileNotFoundError, ValueError, TypeError):
        return {}


def save_state(documents):
    temporary = STATE_PATH.with_suffix(".tmp")
    temporary.write_text(json.dumps({"version": 1, "documents": documents}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(STATE_PATH)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--review-conflicts", action="store_true", help="Show local/cloud previews and ask before each replacement")
    parser.add_argument("--delete-stale", action="store_true", help="Explicitly remove cloud files absent locally, with revision checks and backups")
    parser.add_argument("--topics-dir", type=Path, default=TOPICS_DIR, help="Source topic directory (read-only)")
    parser.add_argument("--shastra-dir", type=Path, default=SHASTRA_DIR, help="Source scripture directory (read-only)")
    parser.add_argument("--dry-run", action="store_true", help="Count and validate local files without connecting to Firebase")
    args = parser.parse_args(argv)
    if FIREBASE_PROJECT_ID != "katha-v2":
        print("Safety stop: this uploader is only for Firebase project katha-v2.")
        return 2
    items = collect_files(args.topics_dir, "vishay") + collect_files(args.shastra_dir, "shastra")
    print(f"Source topics: {args.topics_dir}\nSource shastra: {args.shastra_dir}")
    print(f"Target Firebase project: {FIREBASE_PROJECT_ID}")
    print(f"Found {len(items)} local Katha files.")
    if not items:
        return 0
    if args.dry_run:
        print("Dry run complete. No Firebase login, writes or deletes were performed.")
        return 0
    try:
        token = sign_in(input("Firebase Email: ").strip(), getpass.getpass("Firebase Password: "))
        remote = fetch_existing_docs(token)
    except (urllib.error.URLError, KeyError) as error:
        print(f"Could not sign in or read cloud files ({type(error).__name__}). No files changed.")
        return 1
    manifest = load_state()
    backup_dir = BACKUP_ROOT / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    uploads, conflicts = [], []
    same = cloud_only = 0
    for item in items:
        doc_id, rel_key, fields = item
        prior = remote.get(doc_id)
        decision = choose_upload(fields["updatedAt"], prior, manifest.get(doc_id))
        if decision == "same":
            same += 1
            manifest[doc_id] = {"localHash": fields["updatedAt"], "remoteUpdateTime": prior["remoteUpdateTime"]}
        elif decision == "cloud-only":
            cloud_only += 1
            print(f"Kept newer cloud text: {rel_key}")
        elif decision == "conflict":
            conflicts.append(item)
        else:
            uploads.append((item, prior["remoteUpdateTime"] if prior else None))
    print(f"Unchanged: {same} | Cloud edits preserved: {cloud_only} | Ready: {len(uploads)} | Review needed: {len(conflicts)}")
    for item in conflicts:
        doc_id, rel_key, fields = item
        print(f"Review needed: {rel_key}")
        if not args.review_conflicts:
            continue
        if doc_id not in remote:
            print("This document was removed from the cloud since the previous upload.")
            print("\nLOCAL TEXT:\n" + fields["content"][:1500])
            answer = input(f"Explicitly re-create this removed document ({rel_key})? (y/N): ").strip().lower()
            if answer in {"y", "yes"}:
                uploads.append((item, None))
            continue
        latest = request_json(document_url(doc_id), token)
        cloud_fields = latest.get("fields", {})
        print("\nCLOUD TEXT:\n" + cloud_fields.get("content", {}).get("stringValue", "")[:1500])
        print("\nLOCAL TEXT:\n" + fields["content"][:1500])
        answer = input(f"Replace cloud text with this local file ({rel_key})? (y/N): ").strip().lower()
        if answer in {"y", "yes"}:
            uploads.append((item, latest["updateTime"]))
    if conflicts and not args.review_conflicts:
        print("Cloud text was kept. To compare and choose, run: python scripts/upload_to_firebase.py --review-conflicts")
    failed = 0
    success = 0
    def worker(job):
        item, revision = job
        doc_id, rel_key, fields = item
        try:
            update_time = upload_doc(doc_id, fields, token, revision, backup_dir)
            return item, update_time, None
        except Exception as error:
            return item, None, error
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(worker, job) for job in uploads]
        for future in as_completed(futures):
            item, update_time, error = future.result()
            doc_id, rel_key, fields = item
            if error:
                failed += 1
                print(f"NOT CHANGED: {rel_key} ({type(error).__name__}: {error})")
            else:
                success += 1
                manifest[doc_id] = {"localHash": fields["updatedAt"], "remoteUpdateTime": update_time}
                print(f"Uploaded: {rel_key}")
    save_state(manifest)
    local_ids = {item[0] for item in items}
    stale = [doc_id for doc_id in remote if doc_id not in local_ids]
    if stale:
        print(f"\nCloud files absent from this local folder: {len(stale)}")
        for doc_id in stale:
            print(f"  - {remote[doc_id]['folderPath']}/{remote[doc_id]['title']}")
        if not args.delete_stale:
            print("Keeping all cloud-only files. Deletion requires --delete-stale explicitly.")
        if args.delete_stale:
            for doc_id in stale:
                try:
                    delete_doc(doc_id, token, remote[doc_id]["remoteUpdateTime"], backup_dir)
                    manifest.pop(doc_id, None)
                    print(f"Deleted after backup: {remote[doc_id]['title']}")
                except Exception as error:
                    failed += 1
                    print(f"KEPT: {remote[doc_id]['title']} ({type(error).__name__}: {error})")
            save_state(manifest)
    print(f"\nUploaded: {success}; failed or changed during upload: {failed}.")
    if backup_dir.exists():
        print(f"Previous cloud versions saved at: {backup_dir}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
