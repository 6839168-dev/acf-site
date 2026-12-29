-- Remove an unreferenced process and its language aliases atomically.
-- Existing business-reference guards and catalog-edit permissions remain in
-- force. Line numbers and shortcut words have no translation mappings.
create or replace function public.remove_inactive_catalog_value(kind text, label text)
returns void language plpgsql security definer set search_path='' as $function$
declare impact jsonb; matched integer;
begin
 if not acf_private.settings_access('can_edit_catalog') then
  raise exception '需要基础资料管理权限';
 end if;
 perform 1 from public.system_settings where id=1 for update;
 impact=public.catalog_references(kind,label);
 if exists(select from jsonb_each(impact) e
   where e.key<>'text_only' and (e.value::text)::int>0)
 then raise exception '仍有业务记录引用，请保留停用状态'; end if;
 update public.system_settings set
   inactive_areas=case when kind='areas' then array_remove(inactive_areas,label) else inactive_areas end,
   inactive_lines=case when kind='lines' then array_remove(inactive_lines,label) else inactive_lines end,
   inactive_quick_words=case when kind='quick_words' then array_remove(inactive_quick_words,label) else inactive_quick_words end,
   area_translations=case when kind='areas' then area_translations - label else area_translations end
 where id=1 and label=any(case kind when 'areas' then inactive_areas
   when 'lines' then inactive_lines else inactive_quick_words end);
 get diagnostics matched=row_count;
 if matched<>1 then raise exception '资料已变动，请刷新'; end if;
end $function$;
