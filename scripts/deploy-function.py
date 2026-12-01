#!/usr/bin/env python3
"""Deploy a bundled (single-file) Edge Function with verify_jwt=false.

The stock helper hardcodes verify_jwt=true, but the School Saathi AI
functions authenticate with custom session tokens (resolveAuthContext),
not Supabase JWTs — the deployed v181 functions all run verify_jwt=false,
and flipping it would 401 every app call at the gateway. The automation
runner additionally authenticates by shared secret only (pg_cron sends no
JWT), so it must also be false.

Usage:
  python3 scripts/deploy-function.py <slug> <bundled-index.ts>
"""
import sys

sys.path.insert(0, "/home/hatch/workspace/custom-connectors/custom.supabase-school-saathi/bin")
from supabase_api import call, multipart  # noqa: E402

REF = "bsjqeeeemwimzldrehpw"

slug, path = sys.argv[1], sys.argv[2]
with open(path, "rb") as f:
    content = f.read()
metadata = {"entrypoint_path": "index.ts", "verify_jwt": False, "name": slug}
body, ctype = multipart(metadata, "index.ts", content)
status, out = call("POST", "/projects/%s/functions/deploy?slug=%s" % (REF, slug),
                   body=body, content_type=ctype)
print("HTTP", status)
print(str(out)[:2000])
if status != 201:
    sys.exit(1)
print("OK: %s deployed (verify_jwt=false)" % slug)
