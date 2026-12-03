self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(clients.claim()));
self.addEventListener('push',e=>{let d={};try{d=e.data.json()}catch(_){}
e.waitUntil((async()=>{const cs=await clients.matchAll({type:'window',includeUncontrolled:true});
if(d.tag!=='test'&&cs.some(c=>c.visibilityState==='visible'))return;
await self.registration.showNotification(d.title||'Reminder',{body:d.body||'',tag:d.tag,icon:'icon-192.png',badge:'icon-192.png',silent:!!d.silent,renotify:true,vibrate:[200,100,200]})})())});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil((async()=>{const cs=await clients.matchAll({type:'window',includeUncontrolled:true});if(cs.length)return cs[0].focus();return clients.openWindow('./')})())});
