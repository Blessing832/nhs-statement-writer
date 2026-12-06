-- Migration: files uploaded on a candidate's profile (band evidence, certificates and so on).
-- Run this once in the Supabase SQL editor. The private storage bucket "candidate-files"
-- is created automatically by the app the first time a file is uploaded.

create table if not exists candidate_files (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references clients(id) on delete cascade,
  category      text not null default 'Other',
  file_name     text not null,
  storage_path  text not null,
  mime_type     text,
  size_bytes    bigint,
  created_at    timestamptz not null default now()
);

create index if not exists candidate_files_client_idx on candidate_files(client_id, created_at desc);

-- Only the server (service role) reads or writes this table.
alter table candidate_files enable row level security;

-- Added later: the readable text of each document, so the writer can use it.
alter table candidate_files add column if not exists extracted_text text;
