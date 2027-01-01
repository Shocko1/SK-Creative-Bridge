'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const base='../../The bridge/', Ajv=require(base+'Mcp/node_modules/ajv');
const {schemas}=require(base+'shared/schemas/catalog.cjs');
const {describe}=require(base+'shared/discovery-help.cjs');
const tools=require(base+'shared/schemas/tools.cjs');
const {evidence}=require(base+'shared/compatibility-matrix.json');
const ajv=new Ajv({strict:false,allErrors:true});
const routes={
 '/precision':'precision','/transitions':'precision','/geometry':'geometry','/timeline-items':'timeline-items',
 '/tracks':'tracks','/edit':'editing','/place':'placement','/control':'automation','/audio-transition':'audio-transition',
 '/effects':'effects','/batch':'engine','/preflight':'engine','/export':'export','/library':'library'
};
test('Every advertised example fits the wire and per-action schema and the available pure host validator',t=>{
 // The downloadable schemas must describe the same interface as the running server.
 for(const entry of [...tools,{name:'catalog'}]){
  const data=entry.name==='catalog'?schemas:entry;
  const published=require(base+'Mcp/schemas/'+entry.name+'.json');
  assert.ok(JSON.stringify(published)===JSON.stringify(data),'Regenerate the '+entry.name+' schema with shared/schemas/tools.cjs');
 }
 const valid=ajv.compile(tools.find(t=>t.name==='adobe_execute').inputSchema), failures=[];
 for(const d of Object.values(schemas)){
  const help=describe({action:d.action}),tpl=help.template;
  try{
   assert.equal(tpl.action,d.action);
   if(!valid(tpl))throw Error(ajv.errorsText(valid.errors));
   const check=ajv.compile(d.inputSchema);
   if(!check(tpl.input))throw Error(ajv.errorsText(check.errors));
   const {input,target,operationId}=structuredClone(tpl);
   if(d.app==='ae'){
    // The native sequence validator checks adjacent files on disk. Keep the
    // example numbering but create both frames in an owned, empty directory.
    if(d.verb==='importSequence'){
     const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-catalog-frames-'));
     const frames=[];
     t.after(()=>{for(const file of frames)fs.unlinkSync(file);fs.rmdirSync(dir);});
     input.sources=input.sources.map(src=>{
      const file=path.join(dir,path.win32.basename(src));
      assert.equal(path.dirname(file),dir);
      fs.writeFileSync(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),{flag:'wx'});
      frames.push(file);
      return file;
     });
    }
    if(d.scope==='ae'&&!['applyPreset','importProject'].includes(d.verb))
      require(base+'Ae/src/schema.cjs').validate(d.route,d.verb,{...target,...input,operationId,action:d.verb});
   }else if(d.app==='pr'&&routes[d.route]&&d.verb!=='saved-preset-status'){
    const info=d.scope==='sequence'?{target}:{...target};
    const p={...info,...input,operationId:input.jobId||operationId,action:d.verb};
    const name=d.topic==='linked'?'timeline-razor':d.verb?.endsWith('clone-video')?'clone-video':d.verb?.endsWith('ripple-delete')?'ripple':routes[d.route];
    const mod=require(base+'Pr/src/'+name+'.cjs');
    if(d.route==='/library')mod.valid(p);
    else mod.validate(p);
   }
  }catch(e){failures.push(d.action+' '+e.message);}
 }
 assert.equal(failures.length,0,failures.join('\n'));
});
test('No examples or giant schema in topic listings and no stale proof',()=>{
 const topics=describe({limit:100}).topics;
 assert.ok(topics.length>10);
 for(const t of topics){
  assert.doesNotMatch(t.description,/^Request this topic/);
  const data=describe({topic:t.name,limit:100});
  assert.equal(data.total,t.count);
  assert.doesNotMatch(JSON.stringify(data),/inputSchema|projectPath.*\.prproj/);
 }
 for(const b of evidence)for(const name of b.actions){
  const id=b.app+'.'+name;
  assert.ok(schemas[id],id);
  const proof=describe({action:id});
  assert.ok(proof.verifiedBuilds.includes(b.fileVersion));
  assert.equal(proof.lastVerifiedBuild,proof.verifiedBuilds[0]);
  assert.ok(require('../../The bridge/shared/adobe-discovery.cjs').compare(proof.lastVerifiedBuild,b.fileVersion)>=0);
 }
 assert.equal(describe({action:'local.camera.solve'}).lastVerifiedBuild,null);
});
