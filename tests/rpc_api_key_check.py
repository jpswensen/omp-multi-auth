#!/usr/bin/env python3
"""Host test: API-key accounts over OMP RPC mode in an isolated agent dir.
Adds two OpenAI keys (picker path and `add <provider>` path), checks that list shows
both masked and labelled, removes one, and runs `limits`. Needs `omp` on PATH.
"""
import json, os, re, sys
from omp_rpc import OmpRpc, choose, confirm, type_text

KEY_A = "sk-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaa1111"
KEY_B = "sk-test-bbbbbbbbbbbbbbbbbbbbbbbbbbbb2222"

rpc = OmpRpc()
try:
    rpc.wait_ready()
    rpc.command("/multi-auth add",
                [choose(r"^API key"), choose(r"^OpenAI"), type_text(KEY_A), type_text("first")],
                until=r"Added|No API key")
    added = rpc.command("/multi-auth add openai", [type_text(KEY_B), type_text("second")], until=r"Added|No API key")
    assert re.search(r"Added second for OpenAI \(API key\) \(2 key\(s\)\)", added[-1]), added

    listing = rpc.command("/multi-auth list", until=r"serving this session")[-1]
    assert "first (API key sk-…1111)" in listing, listing
    assert "second (API key sk-…2222)" in listing, listing
    assert KEY_A not in listing and KEY_B not in listing, "list leaked a key"

    with open(os.path.join(rpc.agent_dir, "multi-auth.json")) as f:
        state = f.read()
    assert "first" in state and KEY_A not in state and KEY_B not in state, state

    rpc.command("/multi-auth remove first", [confirm()], until=r"Removed")
    listing = rpc.command("/multi-auth list", until=r"serving this session")[-1]
    assert "second" in listing and "first" not in listing, listing
    assert "first" not in json.load(open(os.path.join(rpc.agent_dir, "multi-auth.json")))["labels"].values()

    limits = rpc.command("/multi-auth limits", until=r"accounts? •|account$")[-1]
    assert "second (API key sk-…2222)" in limits, limits
    assert re.search(r"1 account", limits), limits
except Exception:
    for entry in rpc.log: print("  ui:", entry)
    print(rpc.close()); print("✗ api-key accounts: FAILED")
    raise
rpc.close()
print("✓ api-key accounts: add, list, remove, limits")
