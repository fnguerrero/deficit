-- ============================================================
-- Déficit — `subido` lo pone el servidor, no el reloj del dispositivo.
--
-- `subido` es la marca con la que cada dispositivo pide "lo nuevo". Si la pone
-- el que sube, un celular con la hora atrasada sube filas "viejas" que los
-- demás ya no vuelven a pedir: se pierden sin un solo aviso.
--
-- Correr en Supabase → SQL Editor, DESPUÉS de supabase-perfil.sql y después de
-- publicar la versión de la app que trae el cursor de bajada. Es seguro
-- correrlo de nuevo y no cambia ninguna fila que ya exista.
-- ============================================================

create or replace function public.marcar_subido()
returns trigger
language plpgsql
as $$
begin
  new.subido := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  return new;
end;
$$;

drop trigger if exists comidas_subido on public.comidas;
create trigger comidas_subido before insert or update on public.comidas
  for each row execute function public.marcar_subido();

drop trigger if exists dias_subido on public.dias;
create trigger dias_subido before insert or update on public.dias
  for each row execute function public.marcar_subido();

drop trigger if exists perfil_subido on public.perfil;
create trigger perfil_subido before insert or update on public.perfil
  for each row execute function public.marcar_subido();
