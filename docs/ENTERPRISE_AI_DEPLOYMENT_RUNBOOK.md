# School Saathi — Enterprise AI OS Deployment Runbook (Phase 10)

## 1. Pre-Deployment Checklist (Zero-Risk Order)
1. **Review & Approve Branch:** All Enterprise AI changes live on `feat/enterprise-ai-os` (`main` and `staging` remain untouched until you explicitly approve merging).
2. **Apply SQL Migrations in Order (Supabase SQL Editor or MCP):**
   - `supabase/62_ai_foundation.sql` (6 tenant-isolated `ss_ai_*` tables + RLS + indexes)
   - `supabase/63_ai_rag_pgvector.sql` (`pgvector` extension + `ss_school_documents` + `ss_school_document_chunks` + HNSW index + `ss_ai_search_chunks` RPC)
3. **Configure Server-Side Secret (NEVER in frontend):**
   - In Supabase Dashboard → **Edge Functions → Secrets**, add:
     - `GEMINI_API_KEY` = your Google AI Studio / Gemini API key
     - *(Optional)* `GEMINI_MODEL` = `gemini-2.5-flash` (default)
4. **Deploy Edge Functions:**
   - `ai-chat` (`verify_jwt: false` because it supports BOTH Supabase JWTs AND custom `ss_*_sessions` tokens verified internally via `_shared/auth.ts`)
   - `ai-approve-action` (`verify_jwt: false`, verified internally via `_shared/auth.ts`)
   - `ai-usage` (`verify_jwt: false`, verified internally via `_shared/auth.ts`)
   - `ai-knowledge-search` (`verify_jwt: false`, verified internally via `_shared/auth.ts`)
   - Redeploy `delete-account` and `admin-delete-school` (`verify_jwt: true`) so school deletion cleans up the 8 new AI/RAG tables.

## 2. Privacy & India DPDP Act Compliance Checklist
- **PII Redaction Active:** `_shared/redact.ts` strips Aadhaar, Indian mobile numbers, and emails before calling Gemini, and replaces student names with anonymous aliases (`Student #1`).
- **Free Tier Warning:** Google AI Studio Free Tier does NOT guarantee zero data retention for model training. Use synthetic/demo data on Free Tier, and switch to Gemini Pay-As-You-Go API before enabling AI for live schools with real student records.
- **Human-in-the-Loop:** AI never auto-publishes notices, modifies marks, alters fee records, or sends bulk messages. Every write proposal requires explicit human approval and supports 1-click Rollback.

## 3. Estimated Running Costs
| Stage | Supabase | Gemini API (`2.5 Flash`) | Monthly Total |
|---|---|---|---|
| **Dev / Demo / Small Pilot** | Free Tier (₹0) | Free Tier (₹0, RPM/RPD capped) | **₹0** |
| **1–5 Live Schools (Pay-As-You-Go)** | Free Tier (₹0) | ~₹50–₹150 / school / month (capped at 500 req/mo) | **₹250–₹750 / mo** |
| **20+ Live Schools (Production Scale)** | Supabase Pro ($25/mo) | ~₹1,500–₹3,000 / mo | **~₹3,600–₹5,100 / mo** |
