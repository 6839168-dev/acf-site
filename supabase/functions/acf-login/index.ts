import {createClient} from "npm:@supabase/supabase-js@2.49.4";
import {authAddress, cleanAccount, headers, reply} from "../_shared/account.ts";

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, {headers});
  if (req.method !== "POST") return reply({error:"Method not allowed"},405);
  try {
    const {account, password} = await req.json();
    if (typeof password !== "string" || !password) return reply({error:"账号或密码错误"},401);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!,
      {auth:{persistSession:false,autoRefreshToken:false}});
    const login = cleanAccount(account);
    let address = await authAddress(login);
    if (login.includes("@")) {
      const directory = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
        {auth:{persistSession:false,autoRefreshToken:false}});
      const owner = await directory.rpc("acf_owner_auth_address", {login_name:login});
      if (owner.error) return reply({error:"登录服务暂时不可用，请稍后重试"},503);
      if (owner.data) address = owner.data;
    }
    const {data,error} = await db.auth.signInWithPassword({email:address,password});
    if (error && (error.status === 0 || error.status >= 500)) return reply({error:"登录服务暂时不可用，请稍后重试"},503);
    if (error || !data.session) return reply({error:error?.status===429?"尝试过于频繁，请稍后重试":"账号或密码错误"},error?.status===429?429:401);
    return reply({access_token:data.session.access_token,refresh_token:data.session.refresh_token});
  } catch { return reply({error:"登录失败，请检查账号和密码"},400); }
});
