'use strict';
// The worker uses only its plugin-private directory. No project API calls occur
// before a durable running record. Reconnection answers claims, never replays.
const permitted=['activate-sequence','effects','verify-effects','project-media','editor','encoder','advanced','library','references','clone-video','linked-razor','ripple-delete','frames'];
let running=null,connection=null;
function disconnect(){if(connection)connection.close();}
async function connect(folder,endpoint,worker,helpers){
 const {read,write,dispatch}=helpers;
 if(endpoint.protocol!==3||!Number.isInteger(endpoint.port)||endpoint.port<1||endpoint.port>65535||
    !/^[0-9a-f]{64}$/.test(endpoint.uxpToken)||!/^[0-9a-f]{32}$/.test(endpoint.serverSessionId))throw Error('INVALID_ENDPOINT');
 return new Promise((resolve,reject)=>{
  let ws;try{ws=new WebSocket('ws://localhost:'+endpoint.port+'/uxp-ws');}catch(e){ws=new WebSocket('ws://127.0.0.1:'+endpoint.port+'/uxp-ws');}
  let ready=false;
  connection=ws;
  const send=body=>{
   if(ws.readyState===1)ws.send(JSON.stringify({protocol:3,role:'worker',serverSessionId:endpoint.serverSessionId,workerStartedAt:worker.startedAt,...body}));
  };
  ws.onopen=()=>send({type:'hello',token:endpoint.uxpToken,hostVersion:worker.hostVersion,workerVersion:worker.workerVersion});
  ws.onclose=()=>{if(connection===ws)connection=null;resolve(ready);};
  ws.onerror=()=>{if(helpers.status)helpers.status('socket-error');try{ws.close();}catch(e){}reject(Error('SOCKET_FAILED'));};
  ws.onmessage=async event=>{
   try{
    if(connection!==ws||typeof event.data!=='string'||event.data.length>1048576)throw Error('MESSAGE_SIZE');
    const m=JSON.parse(event.data);
    if(m.protocol!==3||m.role!=='server'||m.serverSessionId!==endpoint.serverSessionId||m.workerStartedAt!==worker.startedAt)throw Error('STALE_SESSION');
    if(m.type==='ready'){ready=true;if(helpers.status)helpers.status('ready');return;}
    if(!ready||!/^[0-9a-f]{32}$/.test(m.requestId)||typeof m.operationId!=='string'||m.operationId.length>200||
       !/^[0-9a-f]{64}$/.test(m.stepId)||!['dispatch','query-claim'].includes(m.type))throw Error('INVALID_COMMAND');
    const id=m.requestId,name='claim-'+id+'.json',claim={type:'claim',operationId:m.operationId,requestId:id,stepId:m.stepId,workerStartedAt:worker.startedAt};
    if(running){
     if(running.requestId===id)send({...claim,state:'running'});
     else send({...claim,state:'absent'});
     return;
    }
    running=claim;
    try{
     const old=await read(folder,name);
     if(old){
      if(old.operationId!==claim.operationId||old.stepId!==claim.stepId||old.workerStartedAt!==worker.startedAt)throw Error('CLAIM_CONFLICT');
      send(old);return;
     }
     if(m.type==='query-claim'){send({...claim,state:'absent'});return;}
     if(permitted.indexOf(m.action)===-1)throw Error('INVALID_ACTION');
     await write(folder,name,{...claim,state:'running'});
     const start=Date.now();
     let receipt;
     try{receipt={...claim,state:'completed',result:await dispatch(folder,{id,action:m.action,payload:m.payload})};}
     catch(e){receipt={...claim,state:'failed',code:String(e.message||e)};}
     receipt.hostMs=Date.now()-start;
     await write(folder,name,receipt);
     send(receipt);
     if(connection&&connection!==ws)connection.close(); // new session queries the completed claim
    }finally{running=null;}
   }catch(e){ws.close();}
  };
 });
}
module.exports={connect,disconnect};
