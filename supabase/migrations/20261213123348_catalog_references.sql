create function public.catalog_references(kind text, label text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare field text; pattern jsonb;
begin
 if not acf_private.allowed('admin') or kind not in ('areas','lines','quick_words') or nullif(trim(label),'') is null
 then raise exception '无法检查该资料'; end if;
 if kind='quick_words' then return jsonb_build_object('text_only',true); end if;
 field=case when kind='areas' then 'area' else 'line' end;
 pattern=jsonb_build_array(jsonb_build_object(field,label));
 return jsonb_build_object(
  'drafts',(select count(*) from public.work_drafts d where case when kind='areas' then d.area else d.line end=label),
  'reports',(select count(*) from public.work_reports where items @> pattern),
  'versions',(select count(*) from public.report_versions where items @> pattern),
  'requests',(select count(*) from public.report_requests where items @> pattern),
  'recycled',(select count(*) from public.report_recycle_bin where items @> pattern));
end $$;
create function public.remove_inactive_catalog_value(kind text,label text) returns void
language plpgsql security definer set search_path='' as $$
declare impact jsonb; matched integer;
begin
 if not acf_private.allowed('admin') then raise exception '需要基础资料管理权限'; end if;
 perform 1 from public.system_settings where id=1 for update;
 impact=public.catalog_references(kind,label);
 if exists(select from jsonb_each(impact) e where e.key<>'text_only' and (e.value::text)::int>0)
 then raise exception '仍有业务记录引用，请保留停用状态'; end if;
 update public.system_settings set
 inactive_areas=case when kind='areas' then array_remove(inactive_areas,label) else inactive_areas end,
 inactive_lines=case when kind='lines' then array_remove(inactive_lines,label) else inactive_lines end,
 inactive_quick_words=case when kind='quick_words' then array_remove(inactive_quick_words,label) else inactive_quick_words end
 where id=1 and label=any(case kind when 'areas' then inactive_areas when 'lines' then inactive_lines else inactive_quick_words end);
 get diagnostics matched=row_count;
 if matched<>1 then raise exception '资料已变动，请刷新'; end if;
end $$;
revoke all on function public.catalog_references(text,text),public.remove_inactive_catalog_value(text,text) from public,anon;
grant execute on function public.catalog_references(text,text),public.remove_inactive_catalog_value(text,text) to authenticated;
