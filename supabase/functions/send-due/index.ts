import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";
const sb=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"*","Content-Type":"application/json"};
const out=(o:unknown,s=200)=>new Response(JSON.stringify(o),{status:s,headers:cors});

// A reminder that is more than 30 minutes late is dropped, not delivered as a stale alert.
const MAX_AGE_MS=30*60*1000;
const MAX_TRIES=3;
// Step 2 (after the new app is deployed): set to true so only a signed-in owner can send a test push.
const REQUIRE_USER_FOR_TEST=false;

Deno.serve(async(req)=>{
  if(req.method==="OPTIONS")return new Response(null,{headers:cors});
  try{webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT")!,Deno.env.get("VAPID_PUBLIC")!,Deno.env.get("VAPID_PRIVATE")!)}
  catch(e){return out({ok:false,error:"VAPID secrets are missing or wrong: "+(e as Error).message},500)}

  const test=new URL(req.url).searchParams.get("test");
  if(test){
    const {data}=await sb.from("push_subs").select("sub,user_id").eq("device_id",test).maybeSingle();
    if(!data)return out({ok:false,error:"This device is not registered on the server. Turn the switch off, then on again."});
    if(REQUIRE_USER_FOR_TEST){
      const tok=(req.headers.get("authorization")||"").replace(/^Bearer /i,"");
      const {data:u}=await sb.auth.getUser(tok);
      if(!u||!u.user||u.user.id!==data.user_id)return out({ok:false,error:"Sign in first."},401);
    }
    try{await webpush.sendNotification(data.sub,JSON.stringify({title:"Test reminder",body:"Background reminders work on this device.",tag:"test"}),{TTL:300,urgency:"high"});return out({ok:true})}
    catch(e:any){if(e.statusCode===404||e.statusCode===410)await sb.from("push_subs").delete().eq("device_id",test);return out({ok:false,error:"The push service refused it (code "+e.statusCode+"). Turn the switch off, then on again."})}
  }

  if(req.headers.get("x-cron-secret")!==Deno.env.get("CRON_SECRET"))return out({ok:false,error:"bad secret"},401);

  const nowIso=new Date().toISOString();
  const cutoff=new Date(Date.now()-MAX_AGE_MS).toISOString();

  // 1) Expire reminders that are too late to be useful.
  await sb.from("push_events").update({sent:true}).eq("sent",false).lt("fire_at",cutoff);

  // 2) Read what is due now.
  const {data,error}=await sb.from("push_events")
    .select("id,title,body,tag,silent,actions,data,attempts,push_subs(device_id,sub)")
    .eq("sent",false).lte("fire_at",nowIso).gte("fire_at",cutoff).limit(200);
  if(error)return out({ok:false,error:"Could not read due reminders: "+error.message},500);

  let n=0;const errs:string[]=[];
  for(const e of (data??[]) as any[]){
    // Claim the row first so two overlapping runs never send the same reminder twice.
    const {data:claimed}=await sb.from("push_events").update({sent:true}).eq("id",e.id).eq("sent",false).select("id");
    if(!claimed||!claimed.length)continue;
    if(!e.push_subs)continue;
    const payload:Record<string,unknown>={title:e.title,body:e.body,tag:e.tag,silent:e.silent};
    if(Array.isArray(e.actions)&&e.actions.length)payload.actions=e.actions;
    if(e.data&&typeof e.data==="object")payload.data=e.data;
    try{
      await webpush.sendNotification(e.push_subs.sub,JSON.stringify(payload),{TTL:3600,urgency:"high"});
      n++;
    }catch(err:any){
      const code=err&&err.statusCode;
      if(code===404||code===410){await sb.from("push_subs").delete().eq("device_id",e.push_subs.device_id);continue}
      const transient=!code||code===429||code>=500;
      const tries=(e.attempts||0)+1;
      if(transient&&tries<MAX_TRIES)await sb.from("push_events").update({sent:false,attempts:tries}).eq("id",e.id);
      errs.push("send failed: "+(code||"")+" "+(err.body||err.message||err));
    }
  }
  if(errs.length)return out({ok:false,sent:n,error:errs.join("; ").slice(0,300)},500);
  return out({ok:true,sent:n});
});
