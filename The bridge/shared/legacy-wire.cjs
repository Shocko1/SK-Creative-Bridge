'use strict';
// Low-level compatibility adapters keep their historic native response shape.
// New plans must use the common command client for grants, receipts and recovery.
const routes=require('./legacy-routes.json');
const {tokenFor}=require('./wire-access.cjs');
const fs=require('fs'),path=require('path'),http=require('http');
function create(app){
 const isAE=app==='ae';
 async function request(name,data,options={}){
  const file=path.join(process.env.LOCALAPPDATA,'EditWithAI',isAE?'Ae':'Pr','session.json');
  if(isAE&&!fs.existsSync(file))return {status:'error',code:'AE_BRIDGE_NOT_READY',readiness:'bridgeDisconnected'};
  const s=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  if(s.host!=='127.0.0.1'||!Number.isInteger(s.port)||s.port<1||s.port>65535||!/^[0-9a-f]{64}$/i.test(s.token))throw Error('INVALID_SESSION');
  if(options.version!=null&&String(s.appVersion||'').split('.')[0]!==String(options.version).slice(-2))
   return {status:'error',code:'INCOMPATIBLE_RUNNING_EDITOR'};
  const timeout=options.timeout??300;
  if(!Number.isFinite(timeout)||timeout<=0||timeout>86400)throw Error('INVALID_TIMEOUT');
  let route=name.startsWith('/')?name:'/'+name;
  if(!/^\/[a-z0-9-]+(?:\?[a-zA-Z0-9%=&._-]+)?$/.test(route))throw Error('INVALID_ROUTE');
  if(isAE&&route==='/operation'){
   if(typeof data!=='string'||!data)throw Error('OPERATION_ID_REQUIRED');
   route+='?operationId='+encodeURIComponent(data);data=undefined;
  }else if(options.wait===false&&data!==undefined)route+='?wait=false';
  const body=data===undefined?null:JSON.stringify(data);
  if(body&&Buffer.byteLength(body)>1048576)throw Error('REQUEST_TOO_LARGE');
  return new Promise((ok,no)=>{
   const headers={Authorization:'Bearer '+tokenFor(s,route,data)};
   if(body)Object.assign(headers,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});
   const q=http.request({agent:false,hostname:s.host,port:s.port,path:route,method:body?'POST':'GET',headers},r=>{
    let b='';r.setEncoding('utf8');r.on('data',c=>{b+=c;if(b.length>16777216)r.destroy(Error('RESPONSE_TOO_LARGE'))});
    r.on('error',no);r.on('end',()=>{try{ok(JSON.parse(b))}catch{no(Error('HOST_REPLY_UNCERTAIN'))}});
   });
   q.on('error',err=>{if(isAE)return ok({status:'error',code:err.message==='TIMEOUT'?'AE_REQUEST_TIMEOUT':'AE_CONNECTION_UNAVAILABLE',readiness:'bridgeDisconnected'});no(err)});
   q.setTimeout(timeout*1000,()=>q.destroy(Error('TIMEOUT')));q.end(body);
  });
 }
 async function run(argv){
  const cmd=argv.shift(),args=[],options={};
  for(let i=0;i<argv.length;i++){
   if(argv[i]==='--async')options.wait=false;
   else if(argv[i]==='--timeout')options.timeout=Number(argv[++i]);
   else if(argv[i]==='--version')options.version=Number(argv[++i]);
   else args.push(argv[i]);
  }
  if(!routes[app].includes(cmd)||args.length>1)throw Error('INVALID_NATIVE_COMMAND');
  const read=cmd==='health'||cmd==='state';
  if(read&&args.length||!read&&!args.length&&cmd!=='refresh')throw Error('CHECK_ARGUMENTS');
  const payload=read?undefined:cmd==='operation'?args[0]:args[0]?JSON.parse(fs.readFileSync(args[0],'utf8').replace(/^\uFEFF/,'')):{};
  return request(cmd,payload,options);
 }
 function main(argv=process.argv.slice(2)){
  run(argv).then(v=>{
   console.log(JSON.stringify(v));
   if(!['success','accepted','pending'].includes(v.status))process.exitCode=1;
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
 }
 return {request,main,commands:routes[app]};
}
module.exports={create};
