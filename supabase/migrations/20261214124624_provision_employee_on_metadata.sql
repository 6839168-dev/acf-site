-- Auth can attach server-controlled provisioning metadata after the initial insert.
create trigger provision_acf_employee_on_metadata
after update of raw_app_meta_data on auth.users
for each row when (
  new.raw_app_meta_data ? 'acf_provision'
  and not coalesce(old.raw_app_meta_data ? 'acf_provision', false)
) execute function acf_private.provision_employee();
