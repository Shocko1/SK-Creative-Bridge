'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {parse}=require('../src/timeline-page.cjs'),{hash}=require('../src/store.cjs');
test('timeline sends one unchanged revision and a filtered page over CEP with exact characters',()=>{
 const ctx=vm.createContext({});
 for(const f of ['base','bridge','editing'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../host',f+'.jsx'),'utf8'),ctx);
 ctx.PrBridgeHost.target=()=>({markers:{getFirstMarker:()=>null},timebase:4233600000,getInPointAsTime:()=>({seconds:0}),getOutPointAsTime:()=>({seconds:6000})});
 const rows=Array.from({length:5224},(_,i)=>({sourcePath:'F:\\مقاطع 👍 & title\\line\n"'+i+'".mp4',start:i,end:i+1,type:'video',track:0}));
 ctx.PrBridgeHost.all=()=>rows;
 const p={start:600,end:4100,offset:3470,limit:50};
 const send=p=>ctx.PrBridgeHost.dispatch('timeline',JSON.stringify(p));
 const legacy=send(p),next=send({...p,skWire:'timeline-v1'}),view=parse(next);
 assert.equal(hash(view.baseline),hash(JSON.parse(legacy).baseline));
 assert.equal(view.totalItems,3500);assert.deepEqual(view.items,rows.slice(4070,4100));assert.equal(view.appendEnd,5224);
 assert.ok(Buffer.byteLength(next)<Buffer.byteLength(legacy)*.65);
 const tail=parse(send({...p,offset:4000,skWire:'timeline-v1'}));assert.deepEqual(tail.items,[]);
});
test('pretty-printed page and baseline keep the exact revision',()=>{
 const items=[{text:'مرحبا\nSK'}],baseline=JSON.stringify(items,null,2);
 const raw='SK-PAGE-1\n'+JSON.stringify({ok:true,items,totalItems:1},null,2)+'\n'+baseline;
 assert.deepEqual(parse(raw).items,items);assert.equal(parse(raw).baseline,baseline);
});
test('a damaged timeline envelope cannot be mistaken for an empty timeline',()=>{
 assert.throws(()=>parse('SK-PAGE-1\n{}'));
 assert.throws(()=>parse('SK-PAGE-1\n{"ok":true,"items":[],"totalItems":0}\n['));
 assert.throws(()=>parse('SK-PAGE-1\n{"ok":true,"items":[1],"totalItems":0}\n[]'));
});
