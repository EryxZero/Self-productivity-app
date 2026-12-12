// Service worker: offline app shell, push reminders with action buttons, button clicks.
const CACHE='htk-shell-v4';
const SHELL=['./','index.html','config.js','manifest.webmanifest','icon-192.png','icon-512.png','icons/apple-touch-icon.png','nudge-192.png','nudge-96.png','badge-96.png'];

self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(CACHE).then(c=>Promise.all(SHELL.map(u=>c.add(u).catch(()=>{})))))});
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k!==CACHE&&k.startsWith('htk-shell-'))await caches.delete(k);await clients.claim()})()));

// Network first, so updates arrive. If the network fails, or is silent for 3.5 s (Wi-Fi with no internet), the saved copy answers.
// A slow request keeps running in the background and refreshes the saved copy.
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);if(u.origin!==location.origin)return;
e.respondWith((async()=>{const c=await caches.open(CACHE);
const net=fetch(r).then(res=>{if(res&&res.ok&&!u.search)c.put(r,res.clone());return res});
const saved=async()=>(await c.match(r,{ignoreSearch:true}))||(r.mode==='navigate'?((await c.match('index.html'))||(await c.match('./'))):undefined);
const slow=new Promise((_,no)=>setTimeout(()=>no(new Error('slow')),3500));slow.catch(()=>{});
try{return await Promise.race([net,slow])}
catch(err){const hit=await saved();if(hit){net.catch(()=>{});return hit}return net}})())});

self.addEventListener('push',e=>{let d={};try{d=e.data.json()}catch(_){}
e.waitUntil((async()=>{const cs=await clients.matchAll({type:'window',includeUncontrolled:true});
if(d.tag!=='test'&&cs.some(c=>c.visibilityState==='visible'))return;
const mx=Math.max(0,Math.min(4,(self.Notification&&Notification.maxActions)||2));
const o={body:d.body||'',tag:d.tag,icon:'nudge-192.png',badge:'badge-96.png',silent:!!d.silent,renotify:!!d.tag,requireInteraction:!!(d.data&&d.data.ri),vibrate:[200,100,200],data:Object.assign({id:d.tag},d.data||{})};
if(Array.isArray(d.actions)&&d.actions.length)o.actions=d.actions.slice(0,mx).map(a=>({action:String(a.action),title:String(a.title||'').slice(0,40)}));
await self.registration.showNotification(d.title||'Reminder',o)})())});

// A button tap: tell the open app, or start the app with the action in the address.
self.addEventListener('notificationclick',e=>{const n=e.notification,act=e.action,data=n.data||{};n.close();
e.waitUntil((async()=>{const cs=await clients.matchAll({type:'window',includeUncontrolled:true});
const c=cs.find(x=>x.visibilityState==='visible')||cs[0];
if(act){const id=data.id||n.tag,nav=Array.isArray(data.nav)&&data.nav.includes(act);
 if(c){c.postMessage({type:'nact',id,action:act});if(nav)return c.focus();return}
 return clients.openWindow('./?na='+encodeURIComponent(JSON.stringify({id,action:act})))}
if(c)return c.focus();return clients.openWindow('./')})())});
