'use strict';

const fs=require('fs');
const {request}=require('../Pr/client.cjs');

async function main(){
 const input=process.argv[2];
 if(!input)throw Error('Usage: node client.cjs request.json | capabilities | presets [name] | resume');
 const payload=['capabilities','presets','resume'].includes(input)?{action:input,name:process.argv[3]}:JSON.parse(fs.readFileSync(input,'utf8').replace(/^\uFEFF/,''));
 const result=payload.action==='presets'?await require('./presets.cjs').presets(payload):
  payload.action==='plan-transfer'?require('./transfer.cjs').plan(payload):await request('/media-encoder',payload);
 console.log(JSON.stringify(result,null,2));
 if(!['success','pending'].includes(result.status))process.exitCode=1;
}

if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
