'use strict';
// Only isolated fixtures can request an ephemeral socket. Avoid piling up
// 'listening' handlers when retrying a failed listen on the same server.
const ports=Object.freeze([56321,56322,56323,56324,56325]);
function attempt(server, port) {
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{server.off('listening',ready);server.off('error',failed)};
    const ready=()=>{cleanup();resolve()};
    const failed=error=>{cleanup();reject(error)};
    server.once('error',failed);
    server.once('listening',ready);
    try { server.listen(port,'127.0.0.1') } catch(error) { failed(error) }
  });
}
async function bind(server,production) {
  if(production===false) return attempt(server,0);
  for(let pass=0;pass<2;pass++) {
    if(pass) await new Promise(r=>setTimeout(r,120));
    for(const port of ports) {
      try { await attempt(server,port); return }
      catch(error) { if(error.code!=='EADDRINUSE') throw error }
    }
  }
  throw Object.assign(Error('UXP_PORTS_EXHAUSTED'),{code:'UXP_PORTS_EXHAUSTED',ports});
}
module.exports={bind};
