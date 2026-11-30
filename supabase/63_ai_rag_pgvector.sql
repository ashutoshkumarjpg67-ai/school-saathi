-- School Saathi — 63_ai_rag_pgvector.sql (Phase 8: Tenant-Isolated RAG Knowledge Base)
-- Enables pgvector (0.8.2 available on Postgres 17) and creates tenant-isolated
-- school document + chunk embedding tables with HNSW cosine index and role-filtered search.

create extension if not exists vector;

create table if not exists public.ss_school_documents (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.ss_schools(id) on delete cascade,
  title        text not null,
  category     text not null default 'policy' check (category in ('policy','fees','admission','calendar','holidays','handbook','other')),
  access_level text not null default 'staff' check (access_level in ('admin_only','staff','all')),
  raw_text     text not null,
  uploaded_by  text not null,
  created_at   timestamptz not null default now()
);
create index if not exists idx_ss_school_docs_school
  on public.ss_school_documents (school_id, access_level, created_at desc);

create table if not exists public.ss_school_document_chunks (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.ss_schools(id) on delete cascade,
  document_id uuid not null references public.ss_school_documents(id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0),
  content     text not null,
  embedding   vector(768),
  created_at  timestamptz not null default now()
);
create index if not exists idx_ss_doc_chunks_school_doc
  on public.ss_school_document_chunks (school_id, document_id, chunk_index);
create index if not exists idx_ss_doc_chunks_embedding_hnsw
  on public.ss_school_document_chunks using hnsw (embedding vector_cosine_ops);

alter table public.ss_school_documents       enable row level security;
alter table public.ss_school_document_chunks enable row level security;

drop policy if exists ss_owner_all_ss_school_documents on public.ss_school_documents;
create policy ss_owner_all_ss_school_documents on public.ss_school_documents
  for all to authenticated
  using (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin());

drop policy if exists ss_owner_all_ss_school_document_chunks on public.ss_school_document_chunks;
create policy ss_owner_all_ss_school_document_chunks on public.ss_school_document_chunks
  for all to authenticated
  using (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin())
  with check (public.ss_school_owner(school_id) = (select auth.uid()) or public.is_ss_admin());

grant select, insert, update, delete on public.ss_school_documents       to authenticated;
grant select, insert, update, delete on public.ss_school_document_chunks to authenticated;
grant select, insert, update, delete on public.ss_school_documents, public.ss_school_document_chunks to service_role;

-- Service-role-only tenant-scoped vector similarity search (NEVER granted to anon/authenticated)
create or replace function public.ss_ai_search_chunks(
  p_school_id     uuid,
  p_embedding     vector(768),
  p_access_levels text[],
  p_limit         integer default 5
)
returns table (
  chunk_id    uuid,
  document_id uuid,
  doc_title   text,
  category    text,
  content     text,
  similarity  double precision
)
language sql
security definer
set search_path = public, extensions
as $$
  select
    c.id as chunk_id,
    c.document_id,
    d.title as doc_title,
    d.category,
    c.content,
    1 - (c.embedding <=> p_embedding) as similarity
  from public.ss_school_document_chunks c
  join public.ss_school_documents d on d.id = c.document_id
  where c.school_id = p_school_id
    and d.school_id = p_school_id
    and d.access_level = any(p_access_levels)
    and c.embedding is not null
  order by c.embedding <=> p_embedding asc
  limit greatest(1, least(coalesce(p_limit, 5), 10));
$$;

revoke all on function public.ss_ai_search_chunks(uuid, vector(768), text[], integer) from public, anon, authenticated;
grant execute on function public.ss_ai_search_chunks(uuid, vector(768), text[], integer) to service_role;
