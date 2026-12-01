#!/usr/bin/env python3
"""Smoke-test the ai-automation-runner with the Vault secret (in-process only).

Reads vault.decrypted_secrets (name='automation_secret') and POSTs one
manual run to the runner. The secret value is NEVER printed or logged —
only the HTTP status and the (secret-free) response body.

Usage:
  python3 scripts/smoke-test-runner.py [taskKey ...]   (default: principal_briefing)
"""
import json
import sys
import urllib.request

sys.path.insert(0, "/home/hatch/workspace/custom-connectors/custom.supabase-school-saathi/bin")
from supabase_api import call  # noqa: E402

REF = "bsjqeeeemwimzldrehpw"
URL = "https://%s.supabase.co/functions/v1/ai-automation-runner" % REF

status, out = call(
    "POST",
    "/projects/%s/database/query" % REF,
    body={"query": "select decrypted_secret from vault.decrypted_secrets where name = 'automation_secret';"},
)
if status != 201 or not isinstance(out, list) or not out or not out[0].get("decrypted_secret"):
    print("FAIL: could not read Vault secret (HTTP %s)" % status)
    sys.exit(1)
secret = out[0]["decrypted_secret"]
print("Vault secret found (length %d, value not shown)" % len(secret))

tasks = sys.argv[1:] or ["principal_briefing"]
req = urllib.request.Request(
    URL,
    data=json.dumps({"taskKeys": tasks}).encode(),
    headers={"Content-Type": "application/json", "x-automation-secret": secret},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=120) as resp:
        body = resp.read().decode(errors="replace")
        print("Runner HTTP", resp.status)
        print(body[:3000])
except urllib.error.HTTPError as e:
    print("Runner HTTP", e.code)
    print(e.read().decode(errors="replace")[:2000])
    sys.exit(1)
