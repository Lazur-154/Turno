-- Nazov firmy (hlavicka tlaceneho vykazu). Majitel ho meni v Nastaveniach.
alter table public.settings add column if not exists nazov_firmy text;
do $$ begin
  alter table public.settings add constraint settings_nazov_firmy_dlzka check (nazov_firmy is null or char_length(nazov_firmy) <= 100);
exception when duplicate_object then null; end $$;
