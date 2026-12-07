-- Migration: let the admin choose which applicants can see their statement balance.
alter table clients add column if not exists show_balance boolean not null default false;
