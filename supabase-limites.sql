-- ============================================================
-- Déficit — topes de tamaño y de filas.
--
-- El registro está abierto y la anon key es pública: RLS impide ver lo ajeno,
-- pero no impide que una cuenta llene la base ella sola.
--
-- Correr en Supabase → SQL Editor, DESPUÉS de todos los otros supabase-*.sql.
-- Es seguro correrlo de nuevo. Los checks van como `not valid`: valen para lo
-- que se escriba de acá en adelante y no tocan ni revisan lo que ya está.
-- ============================================================

-- ---------- 1. tamaño de cada campo ----------

alter table public.comidas drop constraint if exists comidas_tamanos;
alter table public.comidas add constraint comidas_tamanos check (
      length(llave) <= 64
  and length(id) <= 80
  and length(titulo) <= 500
  and length(notas) <= 4000
  and length(momento) <= 40
  and pg_column_size(items) <= 65536
  and (perfil is null or pg_column_size(perfil) <= 8192)
  and (ambiguedad is null or pg_column_size(ambiguedad) <= 8192)
) not valid;

alter table public.dias drop constraint if exists dias_tamanos;
alter table public.dias add constraint dias_tamanos check (
      length(llave) <= 64
  and length(nota) <= 4000
  and length(coalesce(sueno_calidad, '')) <= 40
  and length(coalesce(animo, '')) <= 40
) not valid;

alter table public.perfil drop constraint if exists perfil_tamanos;
alter table public.perfil add constraint perfil_tamanos check (
      length(llave) <= 64
  and length(coalesce(modo, '')) <= 40
  and length(coalesce(plazo, '')) <= 40
  and length(coalesce(sexo, '')) <= 10
  and (cfg is null or pg_column_size(cfg) <= 32768)
) not valid;

-- El host del endpoint se vuelve a validar en el Worker (proxy/push.js).
alter table public.push_subs drop constraint if exists push_subs_tamanos;
alter table public.push_subs add constraint push_subs_tamanos check (
      length(llave) <= 64
  and length(endpoint) <= 1000
  and endpoint ~ '^https://[a-z0-9.-]+/'
  and length(coalesce(p256dh, '')) <= 200
  and length(coalesce(auth, '')) <= 100
  and length(coalesce(tz, '')) <= 64
  and pg_column_size(horarios) <= 8192
) not valid;

-- ---------- 2. filas por cuenta ----------
-- Una vez por sentencia y no por fila: la app sube en tandas.
-- 30.000 comidas son más de 25 años a tres por día.

create or replace function public.tope_de_filas()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_max int := tg_argv[0]::int;
  v_user uuid;
  v_total bigint;
begin
  for v_user in select distinct user_id from nuevas where user_id is not null loop
    execute format('select count(*) from %I.%I where user_id = $1', tg_table_schema, tg_table_name)
      into v_total using v_user;
    if v_total > v_max then
      raise exception 'Se alcanzó el máximo de % filas en %', v_max, tg_table_name
        using errcode = 'check_violation';
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function public.tope_de_filas() from public, anon, authenticated;

drop trigger if exists comidas_tope on public.comidas;
create trigger comidas_tope after insert on public.comidas
  referencing new table as nuevas
  for each statement execute function public.tope_de_filas('30000');

drop trigger if exists dias_tope on public.dias;
create trigger dias_tope after insert on public.dias
  referencing new table as nuevas
  for each statement execute function public.tope_de_filas('20000');

drop trigger if exists perfil_tope on public.perfil;
create trigger perfil_tope after insert on public.perfil
  referencing new table as nuevas
  for each statement execute function public.tope_de_filas('50');

drop trigger if exists push_subs_tope on public.push_subs;
create trigger push_subs_tope after insert on public.push_subs
  referencing new table as nuevas
  for each statement execute function public.tope_de_filas('20');
