'use strict';
// The visible panel is a client only. Closing it must leave the Custom extension alive.
const fs=require('fs'),path=require('path'),http=require('http');
function request(refresh=false){
 const conf=JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA,'EditWithAI','Ae','session.json'),'utf8'));
 if(conf.host!=='127.0.0.1'||!Number.isInteger(conf.port)||conf.port<1||conf.port>65535||!/^[a-f0-9]{64}$/.test(conf.token))
  throw Error('INVALID_AE_SESSION');
 return new Promise((ok,no)=>{
  const q=http.request({host:conf.host,port:conf.port,path:refresh?'/refresh':'/state',method:refresh?'POST':'GET',agent:false,
   headers:{Authorization:'Bearer '+require('../../shared/wire-access.cjs').tokenFor(conf,refresh?'/refresh':'/state',refresh?{}:undefined),'Content-Type':'application/json'}},r=>{
   let text='';r.setEncoding('utf8');r.on('data',s=>{text+=s;if(text.length>512*1024)r.destroy()});
   r.on('error',no);r.on('end',()=>{try{const reply=JSON.parse(text);if(reply.status!=='success')throw Error(reply.code||'AE_NOT_READY');ok(reply)}catch(e){no(e)}});
  });
  q.on('error',no);q.setTimeout(5500,()=>q.destroy(Error('AE_UNREACHABLE')));q.end(refresh?'{}':undefined);
 });
}
async function show({cs,status,document,root,locked,read=request,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 const start='local.editwithai.aftereffects.bridge.startup';
 const check=async()=>{
  for(let n=0;n<18;n++){
   try{const s=await read();status.textContent=s.readiness==='busy'?'Busy':'Ready';return true;}
   catch(e){
    if(!n&&['ENOENT','ECONNREFUSED'].includes(e.code))cs.requestOpenExtension(start,'');
    if(e.message==='INVALID_AE_SESSION')throw e;
    await sleep(500);
   }
  }
  status.textContent='SK background connection unavailable. See Installation.';
  return false;
 };
 const {installRefresh}=require(path.join(root,'The bridge','Pr','src','refresh.cjs'));
 installRefresh(document,{locked,stop:async()=>{await read(true)},reload:()=>document.location.reload()});
 await check();
}
module.exports={request,show};
