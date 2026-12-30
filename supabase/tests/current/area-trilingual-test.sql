-- Isolated CI regression: the system starts with the approved catalog and
-- translations, while the underlying work area/line fields stay unchanged.
begin;
do $test$
declare settings_row public.system_settings%rowtype;
begin
 select * into strict settings_row from public.system_settings where id=1;
 if cardinality(settings_row.areas)<>16 or cardinality(settings_row.lines)<>14 then
  raise exception 'Baseline process/line count changed';
 end if;
 if settings_row.areas[1]<>'混料' or settings_row.areas[9]<>'贴合养生区'
 or settings_row.areas[10]<>'多片锯' or settings_row.areas[15]<>'RGV' then
  raise exception 'Baseline process order changed';
 end if;
 if settings_row.area_translations->'混料'->>'en'<>'Mixing'
 or settings_row.area_translations->'混料'->>'es'<>'Mezcla'
 or settings_row.area_translations->'贴合养生区'->>'es'<>'Curado de laminación'
 or settings_row.area_translations->'多片锯'->>'es'<>'Sierra múltiple'
 then raise exception 'Area default translations mismatch';end if;
 if not pg_catalog.has_function_privilege('authenticated',
  'public.save_multilingual_catalog(text,text[],text[],jsonb,text[],text[],jsonb)','EXECUTE')
 or pg_catalog.has_function_privilege('anon',
  'public.save_multilingual_catalog(text,text[],text[],jsonb,text[],text[],jsonb)','EXECUTE')
 or pg_catalog.has_function_privilege('authenticated',
  'public.save_area_catalog(text[],text[],jsonb,text[],text[],jsonb)','EXECUTE')
 or pg_catalog.has_function_privilege('authenticated',
  'public.save_catalog_choices(text,text[],text[],text[],text[])','EXECUTE')
 then raise exception 'Unified catalog grant mismatch';end if;
 if settings_row.line_translations->'1A'->>'en'<>'1A'
 or settings_row.line_translations->'2B'->>'es'<>'2B'
 or settings_row.quick_word_translations->'维修'->>'en'<>'Repair'
 or settings_row.quick_word_translations->'维修'->>'es'<>'Reparación'
 or settings_row.quick_word_translations->'清理'->>'es'<>'Limpieza'
 then raise exception 'Line and shortcut default translations mismatch';end if;
 if cardinality(settings_row.quick_words)<>6 then raise exception 'Shortcut catalog changed';end if;
 if to_regprocedure('acf_private.expand_backup_configuration(jsonb)') is null then
  raise exception 'Legacy configuration backup expander missing';
 end if;
 -- Permanently deleting an unused process must not keep stale en/es names
 -- which could unexpectedly reappear on a newly created process.
 if position('area_translations=case when kind=''areas'' then area_translations - label'
   in pg_get_functiondef('public.remove_inactive_catalog_value(text,text)'::regprocedure))=0
 then raise exception 'Permanent catalog removal leaves orphan translations';end if;
end $test$;
rollback;
