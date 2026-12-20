import {createClient} from "npm:@supabase/supabase-js@2.49.4";
import {authAddress, cleanAccount, headers, reply} from "../_shared/account.ts";

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null,{headers});
  if (req.method !== "POST") return reply({error:"Method not allowed"},405);
  try {
    const authorization = req.headers.get("Authorization") ?? "";
    const url = Deno.env.get("SUPABASE_URL")!;
    const options = {auth:{persistSession:false,autoRefreshToken:false}};
    const caller = createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{
      ...options,global:{headers:{Authorization:authorization}},
    });
    const {data:{user},error} = await caller.auth.getUser(authorization.replace(/^Bearer /i,""));
    if (error || !user) return reply({error:"请重新登录"},401);
    const {data:profile} = await caller.from("profiles").select("active,is_admin").eq("id",user.id).single();
    if (!profile?.active) return reply({error:"没有员工管理权限"},403);
    const db = createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,options);
    const b = await req.json();
    if (b.action==="create" || b.action==="reset") {
      if (typeof b.password!=="string" || b.password.length<6) return reply({error:"密码至少6位"},400);
    }
    if (b.action==="create") {
      const scope=await caller.rpc("operation_can_create_employee");
      if (scope.error || scope.data !== true) return reply({error:"没有创建员工的权限"},403);
      const name=typeof b.name==="string"?b.name.trim():"";
      if (!name || name.length>100) return reply({error:"请检查员工姓名"},400);
      const account=cleanAccount(b.account || b.email || name);
      const address = await authAddress(account);
      const created=await db.auth.admin.createUser({email:address,password:b.password,
        email_confirm:true,app_metadata:{acf_account:account,acf_auth_address:address,acf_provision:{actor:user.id,name}}});
      if (created.error) throw created.error;
      return reply({ok:true});
    }
    if (!["reset","rename_account","rename_name"].includes(b.action)) return reply({error:"未知操作"},400);
    if (b.id===user.id) return reply({error:"不能在员工管理中修改本人资料"},403);
    const {data:target,error:lookupError}=await caller.rpc("employee_admin_targets").eq("employee_id",b.id).maybeSingle();
    const capability = b.action==="reset" ? "reset_password" : b.action;
    if (lookupError || !target?.[capability]) return reply({error:"不能修改该账号"},403);
    if (b.action==="rename_name") {
      const name=typeof b.name==="string"?b.name.trim():"";
      if (!name || name.length>100) return reply({error:"请检查员工姓名"},400);
      const result=await caller.rpc("rename_managed_employee",{employee:target.employee_id,new_name:name});
      if (result.error) throw result.error;
    } else {
      const account=b.action==="rename_account"?cleanAccount(b.account):null;
      const address = account ? await authAddress(account) : null;
      const operation=b.action==="reset"?"reset_password":"rename_account";
      const prepared=await caller.rpc("prepare_employee_auth_change",{employee:target.employee_id,operation});
      if(prepared.error)throw prepared.error;
      const metadata=account && address
        ? {acf_change_id:prepared.data,acf_account:account,acf_account_actor:user.id,acf_auth_address:address}
        : {acf_change_id:prepared.data};
      const result=await db.auth.admin.updateUserById(target.employee_id,account && address
        ? {email:address,email_confirm:true,app_metadata:metadata}
        : {password:b.password,app_metadata:metadata});
      if(result.error)throw result.error;
    }
    return reply({ok:true});
  } catch (err) {
    const message=err instanceof Error?err.message:"操作失败";
    return reply({error:/exists|registered|duplicate/i.test(message)?"登录账号已被使用":/[\u4e00-\u9fff]/.test(message)?message:"操作失败，请检查输入并刷新重试"},400);
  }
});
