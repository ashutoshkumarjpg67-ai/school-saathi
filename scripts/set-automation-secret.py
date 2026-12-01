#!/usr/bin/env python3
"""Set the AUTOMATION_SECRET Edge Function secret from the Vault secret.

Reads vault.decrypted_secrets (name='automation_secret') via the Management
API database/query endpoint and posts the SAME value as the Edge Function
secret AUTOMATION_SECRET via POST /v1/projects/{ref}/secrets.

The secret value is NEVER printed, logged, or written to disk — it lives
only in process memory between the two API calls.

Usage:
  python3 scripts/set-automation-secret.py
"""
import sys

sys.path.insert(0, "/home/hatch/workspace/custom-connectors/custom.supabase-school-saathi/bin")
from supabase_api import call  # noqa: E402  (same credential flow as the helper)

REF = "bsjqeeeemwimzldrehpw"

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

status2, out2 = call(
    "POST",
    "/projects/%s/secrets" % REF,
    body=[{"name": "AUTOMATION_SECRET", "value": secret}],
)
print("Set Edge Function secret: HTTP %s" % status2)
if status2 not in (200, 201):
    print("FAIL: %s" % (str(out2)[:500],))
    sys.exit(1)
print("OK: AUTOMATION_SECRET is set (value never printed)")
