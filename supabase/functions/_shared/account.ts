export const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
export function reply(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers });
}
export function cleanAccount(value: unknown) {
  if (typeof value !== "string") throw Error("请输入登录账号");
  const account = value.trim();
  if (!account || account.length > 254 || /[\u0000-\u001f\u007f]/.test(account) ||
      account.toLowerCase().endsWith("@login.acf.invalid")) throw Error("请输入有效登录账号");
  return account;
}
export async function authAddress(account: string) {
  const key = account.toLowerCase();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(key) && /^[\x21-\x7E]+$/.test(key)) return key;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("") + "@login.acf.invalid";
}
