#!/usr/bin/env python3
"""Prepare a CoS integration candidate from the creator's stable tag.

Called by the existing Guardian updater. No checkout, reset, installer,
untrusted build execution, or production mutation. The owner branch is the
source of our additions; the creator's release commit is the second parent.
"""
import argparse
import json
import re
import subprocess
from pathlib import Path

UPSTREAM = "https://github.com/totec448-spec/chat-on-steroids.git"
OWNER = "https://github.com/evadoumbia07-dot/chat-on-steroids.git"
OWNER_BRANCH = "fix/ecom-cos-native-first-20261216"
OWNER_BASELINE = "f3dcbfffe78c7006329226479cd61944afd00e93"
OWNER_TRACKING_REF = "refs/ecom/integration/owner-native-first-20261216"
HEX = re.compile(r"[0-9a-f]{40}\Z")
VERSION = re.compile(r"\d{1,4}\.\d{1,4}\.\d{1,4}\Z")
REQUIRED = (
    "src/main/mcp/session-goal-tool.ts",
    "src/main/mcp/mission-overview-tool.ts",
    "src/main/mission-tracking.ts",
    "extension/background.js",
    "test/session-goal-tool.test.ts",
    "test/mission-tracking.test.ts",
    "test/extension.test.ts",
)

class SyncError(RuntimeError):
    pass

def git(repo, *args, allowed=(0,)):
    proc = subprocess.run(
        ["git", "--no-replace-objects", "-C", str(repo), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        timeout=120, check=False,
    )
    if proc.returncode not in allowed:
        raise SyncError("GIT_" + args[0].upper().replace("-", "_") + "_FAILED")
    return proc.returncode, proc.stdout.strip()

def oid(repo, ref):
    value = git(repo, "rev-parse", "--verify", ref)[1]
    if not HEX.fullmatch(value):
        raise SyncError("INVALID_OBJECT_ID")
    return value

def version(v):
    if not isinstance(v, str) or not VERSION.fullmatch(v):
        raise SyncError("INVALID_STABLE_VERSION")
    return tuple(map(int, v.split(".")))

def package_version(repo, ref):
    return json.loads(git(repo, "show", ref + ":package.json")[1])["version"]

def ancestor(repo, a, b):
    return git(repo, "merge-base", "--is-ancestor", a, b, allowed=(0, 1))[0] == 0

def has_object(repo, ref):
    return git(repo, "cat-file", "-e", ref, allowed=(0, 1, 128))[0] == 0

def check_paths(repo, ref):
    for name in REQUIRED:
        git(repo, "cat-file", "-e", ref + ":" + name)

def prepare(repo, base, stable, stable_version):
    """Pure Git object/ref operations; never touches a checked-out file."""
    base, stable = oid(repo, base + "^{commit}"), oid(repo, stable + "^{commit}")
    current = package_version(repo, base)
    if package_version(repo, stable) != stable_version:
        raise SyncError("UPSTREAM_VERSION_MISMATCH")
    check_paths(repo, base)
    result = {"base": base, "upstream": stable, "upstream_version": stable_version,
              "base_version": current, "deployment": False, "validation_required": False}
    if version(stable_version) < version(current):
        return dict(result, status="NO_DOWNGRADE")
    if ancestor(repo, stable, base):
        return dict(result, status="UPSTREAM_ALREADY_INTEGRATED")
    if version(stable_version) == version(current):
        return dict(result, status="SAME_VERSION_HISTORY_REVIEW_REQUIRED")
    rc, output = git(repo, "merge-tree", "--write-tree", base, stable, allowed=(0, 1))
    if rc:
        return dict(result, status="MERGE_CONFLICT_REVIEW_REQUIRED", validation_required=True)
    tree = output.splitlines()[0] if output else ""
    if not HEX.fullmatch(tree) or package_version(repo, tree) != stable_version:
        raise SyncError("INVALID_MERGED_VERSION")
    check_paths(repo, tree)
    ref = "refs/heads/ecom-upstream-candidate/" + stable_version + "-" + base[:12] + "-" + stable[:12]
    rc, existing = git(repo, "show-ref", "--verify", "--hash", ref, allowed=(0, 1, 128))
    if rc == 0:
        candidate = oid(repo, ref)
        if oid(repo, candidate + "^{tree}") != tree or git(repo, "show", "-s", "--format=%P", candidate)[1] != base + " " + stable:
            raise SyncError("CANDIDATE_REF_DIVERGED")
    else:
        candidate = git(repo, "-c", "user.name=ECOM OS Integration", "-c",
                        "user.email=ecom-os-integration@users.noreply.github.com",
                        "commit-tree", tree, "-p", base, "-p", stable,
                        "-m", "Merge official CoS " + stable_version + " into ECOM OS integration candidate")[1]
        if not HEX.fullmatch(candidate):
            raise SyncError("INVALID_CANDIDATE")
        git(repo, "update-ref", ref, candidate, "0" * 40)
    return dict(result, status="CANDIDATE_PREPARED", candidate=candidate,
                candidate_ref=ref, validation_required=True)

def check_owner_history(repo, owner_id, prior=None):
    if not ancestor(repo, OWNER_BASELINE, owner_id):
        raise SyncError("OWNER_BASELINE_MISMATCH")
    if prior and not ancestor(repo, prior, owner_id):
        raise SyncError("OWNER_HISTORY_REWRITE")

def sync(repo, stable_version):
    version(stable_version)
    repo = Path(repo).resolve(strict=True)
    # Exact repositories, not a mutable remote alias, untrusted URL or main tip.
    if git(repo, "remote", "get-url", "upstream")[1] != UPSTREAM:
        raise SyncError("UNEXPECTED_UPSTREAM")
    if git(repo, "remote", "get-url", "owner")[1] != OWNER:
        raise SyncError("UNEXPECTED_OWNER")
    tag = "refs/tags/v" + stable_version
    _, advertised = git(repo, "ls-remote", "--tags", UPSTREAM, tag, tag + "^{}")
    refs = dict(line.split("\t")[::-1] for line in advertised.splitlines() if "\t" in line)
    tag_id = refs.get(tag, "")
    expected = refs.get(tag + "^{}", tag_id)
    if not HEX.fullmatch(tag_id) or not HEX.fullmatch(expected):
        raise SyncError("OFFICIAL_STABLE_TAG_UNAVAILABLE")
    tag_ref = "refs/ecom/upstream/" + tag.removeprefix("refs/tags/")
    base_ref = OWNER_TRACKING_REF
    # Pin the tag object itself. Even refs outside refs/tags must never be
    # silently moved if a release tag was rewritten.
    rc, prior_tag = git(repo, "show-ref", "--verify", "--hash", tag_ref, allowed=(0, 1, 128))
    if rc == 0 and prior_tag != tag_id:
        raise SyncError("OFFICIAL_TAG_REWRITE")
    if not has_object(repo, tag_id) or not has_object(repo, expected):
        git(repo, "fetch", "--no-tags", "--no-recurse-submodules", UPSTREAM, tag)
    if oid(repo, tag_id) != tag_id or oid(repo, tag_id + "^{commit}") != expected:
        raise SyncError("OFFICIAL_TAG_CHANGED")
    git(repo, "update-ref", tag_ref, tag_id, prior_tag if rc == 0 else "0" * 40)
    # Reject owner history rewrites before changing our private tracking ref.
    _, owner_advertised = git(repo, "ls-remote", OWNER, "refs/heads/" + OWNER_BRANCH)
    owner_id = owner_advertised.split("\t")[0]
    if not HEX.fullmatch(owner_id):
        raise SyncError("OWNER_INTEGRATION_UNAVAILABLE")
    # Reuse the exact advertised commit when cached, otherwise fetch it.
    # The next poll reconciles a branch that advances during this one.
    if not has_object(repo, owner_id):
        git(repo, "fetch", "--no-tags", "--no-recurse-submodules", OWNER, "refs/heads/" + OWNER_BRANCH)
    if oid(repo, owner_id + "^{commit}") != owner_id:
        raise SyncError("OWNER_MOVED_DURING_FETCH")
    rc, prior = git(repo, "show-ref", "--verify", "--hash", base_ref, allowed=(0, 1, 128))
    check_owner_history(repo, owner_id, prior if rc == 0 else None)
    git(repo, "update-ref", base_ref, owner_id, prior if rc == 0 else "0" * 40)
    return prepare(repo, owner_id, expected, stable_version)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--stable-version", required=True)
    args = parser.parse_args()
    try:
        result = sync(args.repo, args.stable_version)
        print(json.dumps(result, sort_keys=True))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError, SyncError) as exc:
        # Never put remote credentials, arbitrary subprocess output, or paths in the receipt.
        print(json.dumps({"status": "SOURCE_SYNC_FAILED",
                          "reason": str(exc) if isinstance(exc, SyncError) else type(exc).__name__,
                          "deployment": False}))
        return 2
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
