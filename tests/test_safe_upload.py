"""Offline regression tests for uploader decisions, backups and conditional writes."""
import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
import urllib.error
import urllib.parse
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "safe_katha_uploader", Path(__file__).resolve().parents[1] / "scripts" / "upload_to_firebase.py"
)
UPLOAD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(UPLOAD)

REVISION = "2026-12-11T10:00:00.000000Z"
NEW_REVISION = "2026-12-11T11:00:00.000000Z"


def remote_document(doc_id="chapter", revision=REVISION, content="મૂળ કથા"):
    return {
        "name": f"projects/test-only/databases/(default)/documents/kathas/{doc_id}",
        "updateTime": revision,
        "fields": {"title": {"stringValue": "પ્રકરણ ૧૩૭"}, "content": {"stringValue": content}},
    }


def metadata(hash_value="old-hash", revision=REVISION):
    return {"updatedAt": hash_value, "remoteUpdateTime": revision, "title": "પ્રકરણ ૧૩૭", "folderPath": "ભક્તચિંતામણિ", "sourceHash": hash_value, "editOrigin": "file"}


class SafeUploadTests(unittest.TestCase):
    def test_initial_baseline_requires_review_when_cloud_differs(self):
        self.assertEqual(UPLOAD.choose_upload("same-hash", metadata("same-hash")), "same")
        self.assertEqual(UPLOAD.choose_upload("local-hash", metadata("edit-123")), "conflict")
        self.assertEqual(UPLOAD.choose_upload("new-hash", None), "create")

    def test_app_only_and_two_sided_changes_preserve_cloud(self):
        previous = {"localHash": "old-hash", "remoteUpdateTime": REVISION}
        changed_cloud = metadata("edit-456", NEW_REVISION)
        self.assertEqual(UPLOAD.choose_upload("old-hash", changed_cloud, previous), "cloud-only")
        self.assertEqual(UPLOAD.choose_upload("new-local-hash", changed_cloud, previous), "conflict")
        self.assertEqual(UPLOAD.choose_upload("new-local-hash", metadata(), previous), "update")

    def test_cloud_deletion_of_previously_synced_file_requires_review(self):
        previous = {"localHash": "old-hash", "remoteUpdateTime": REVISION}
        self.assertEqual(UPLOAD.choose_upload("old-hash", None, previous), "conflict")

    def test_unicode_quoted_titles_and_windows_line_endings_round_trip(self):
        title = 'પ્રકરણ ૧૩૭ — "મહિમા"'
        source = f"---\r\ntitle: {json.dumps(title, ensure_ascii=False)}\r\n---\r\n\r\n## મુખ્ય પ્રસંગ\r\nકથાનું લખાણ\r\n"
        meta, body = UPLOAD.parse_frontmatter(source)
        self.assertEqual(meta["title"], title)
        self.assertEqual(body, "\n## મુખ્ય પ્રસંગ\nકથાનું લખાણ\n")
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "પ્રકરણ ૧૩૭.md").write_bytes(b"\xef\xbb\xbf" + source.encode("utf-8"))
            records = UPLOAD.collect_files(folder, "shastra")
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0][2]["title"], title)
            self.assertEqual(records[0][2]["content"], body)
            self.assertEqual(records[0][2]["updatedAt"], records[0][2]["sourceHash"])

    def test_new_documents_require_nonexistence(self):
        calls = []
        def request(url, token=None, method="GET", payload=None):
            calls.append((url, method, payload))
            return {"updateTime": NEW_REVISION}
        with patch.object(UPLOAD, "request_json", side_effect=request):
            result = UPLOAD.upload_doc("new-doc", {"title": "નવી કથા", "content": "લખાણ"}, "test-token")
        self.assertEqual(result, NEW_REVISION)
        self.assertEqual(len(calls), 1)
        parsed = urllib.parse.parse_qs(urllib.parse.urlparse(calls[0][0]).query)
        self.assertEqual(parsed["currentDocument.exists"], ["false"])
        self.assertEqual(calls[0][1], "PATCH")

    def test_replacement_backs_up_full_original_before_conditional_patch(self):
        original = remote_document()
        with tempfile.TemporaryDirectory() as directory:
            backup = Path(directory) / "backup"
            calls = []
            def request(url, token=None, method="GET", payload=None):
                calls.append(method)
                if method == "GET":
                    return original
                self.assertTrue((backup / "chapter.json").exists())
                self.assertEqual(json.loads((backup / "chapter.json").read_text(encoding="utf-8")), original)
                query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
                self.assertEqual(query["currentDocument.updateTime"], [REVISION])
                self.assertEqual(set(query["updateMask.fieldPaths"]), {"title", "content", "updatedAt"})
                self.assertEqual(payload["fields"]["content"]["stringValue"], "મારો સુધારો")
                return {"updateTime": NEW_REVISION}
            with patch.object(UPLOAD, "request_json", side_effect=request):
                UPLOAD.upload_doc("chapter", {"title": "પ્રકરણ ૧૩૭", "content": "મારો સુધારો", "updatedAt": "new-hash"}, "test-token", REVISION, backup)
            self.assertEqual(calls, ["GET", "PATCH"])

    def test_newer_cloud_revision_before_backup_prevents_write(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(UPLOAD, "request_json", return_value=remote_document(revision=NEW_REVISION)) as request:
                with self.assertRaises(UPLOAD.RevisionConflict):
                    UPLOAD.upload_doc("chapter", {"content": "સ્થાનિક લખાણ"}, "test-token", REVISION, Path(directory))
                self.assertEqual(request.call_count, 1)
                self.assertFalse((Path(directory) / "chapter.json").exists())

    def test_backup_failure_blocks_overwrite_and_delete(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(UPLOAD, "request_json", return_value=remote_document()) as request:
                with patch.object(Path, "write_text", side_effect=OSError("disk full")):
                    with self.assertRaises(OSError):
                        UPLOAD.upload_doc("chapter", {"content": "નવું લખાણ"}, "test-token", REVISION, Path(directory))
                    with self.assertRaises(OSError):
                        UPLOAD.delete_doc("chapter", "test-token", REVISION, Path(directory))
                self.assertTrue(all(call.args[2:] != ("PATCH",) for call in request.call_args_list))
                self.assertEqual(request.call_count, 2)  # Only two reads, no mutations.

    def test_delete_is_backed_up_and_revision_checked(self):
        original = remote_document()
        with tempfile.TemporaryDirectory() as directory:
            backup = Path(directory)
            calls = []
            def request(url, token=None, method="GET", payload=None):
                calls.append(method)
                if method == "GET":
                    return original
                self.assertEqual(method, "DELETE")
                self.assertEqual(json.loads((backup / "chapter.json").read_text(encoding="utf-8")), original)
                query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
                self.assertEqual(query["currentDocument.updateTime"], [REVISION])
                return {}
            with patch.object(UPLOAD, "request_json", side_effect=request):
                UPLOAD.delete_doc("chapter", "test-token", REVISION, backup)
            self.assertEqual(calls, ["GET", "DELETE"])

    def test_canonical_precondition_errors_are_classified_as_conflicts(self):
        for method in ["PATCH", "DELETE"]:
            for code, status in [(400, "FAILED_PRECONDITION"), (409, "ALREADY_EXISTS"), (412, "FAILED_PRECONDITION")]:
                with self.subTest(method=method, status=status, code=code):
                    body = io.BytesIO(json.dumps({"error": {"status": status}}).encode())
                    error = urllib.error.HTTPError("https://example.invalid/test", code, "Conflict", {}, body)
                    with patch.object(UPLOAD.urllib.request, "urlopen", side_effect=error):
                        with self.assertRaises(UPLOAD.RevisionConflict):
                            UPLOAD.request_json("https://example.invalid/test", "test-token", method, {"test": True})

    def test_removed_cloud_doc_is_not_recreated_without_explicit_review_choice(self):
        fields = {"title": "પ્રકરણ ૧૩૭", "content": "જૂની સ્થાનિક નકલ", "updatedAt": "old-hash"}
        item = ("chapter", "shastra/પ્રકરણ ૧૩૭", fields)
        previous = {"chapter": {"localHash": "old-hash", "remoteUpdateTime": REVISION}}
        with patch.object(UPLOAD, "collect_files", side_effect=[[item], []]), \
             patch.object(UPLOAD, "sign_in", return_value="test-token"), \
             patch.object(UPLOAD, "fetch_existing_docs", return_value={}), \
             patch.object(UPLOAD, "load_state", return_value=previous), \
             patch.object(UPLOAD, "save_state"), \
             patch.object(UPLOAD, "upload_doc") as upload, \
             patch.object(UPLOAD.getpass, "getpass", return_value="test-password"), \
             patch("builtins.input", return_value="test@example.invalid"), \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(UPLOAD.main([]), 0)
            upload.assert_not_called()

    def test_explicit_recreation_uses_create_precondition_path(self):
        fields = {"title": "પ્રકરણ ૧૩૭", "content": "મંજૂર સ્થાનિક નકલ", "updatedAt": "old-hash"}
        item = ("chapter", "shastra/પ્રકરણ ૧૩૭", fields)
        previous = {"chapter": {"localHash": "old-hash", "remoteUpdateTime": REVISION}}
        with patch.object(UPLOAD, "collect_files", side_effect=[[item], []]), \
             patch.object(UPLOAD, "sign_in", return_value="test-token"), \
             patch.object(UPLOAD, "fetch_existing_docs", return_value={}), \
             patch.object(UPLOAD, "load_state", return_value=previous), \
             patch.object(UPLOAD, "save_state"), \
             patch.object(UPLOAD, "upload_doc", return_value=NEW_REVISION) as upload, \
             patch.object(UPLOAD.getpass, "getpass", return_value="test-password"), \
             patch("builtins.input", side_effect=["test@example.invalid", "y"]), \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(UPLOAD.main(["--review-conflicts"]), 0)
            self.assertEqual(upload.call_count, 1)
            self.assertIsNone(upload.call_args.args[3])

    def test_state_is_written_atomically_without_tokens(self):
        documents = {"chapter": {"localHash": "new-hash", "remoteUpdateTime": NEW_REVISION}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".katha-upload-state.json"
            with patch.object(UPLOAD, "STATE_PATH", path):
                UPLOAD.save_state(documents)
                self.assertEqual(UPLOAD.load_state(), documents)
                self.assertFalse(path.with_suffix(".tmp").exists())
                self.assertNotIn("token", path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
