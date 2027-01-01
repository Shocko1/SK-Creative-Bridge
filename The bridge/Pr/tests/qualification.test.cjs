'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {hash}=require('../src/store.cjs'),{receipt}=require('../src/qualification.cjs');
test('build probe permission is bound to a fixed scratch file, time, owner and session',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-qualification-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const name='build-check-'+'a'.repeat(24);
 const dir=path.join(root,'One time use things',name),project=path.join(dir,'Qualification.prproj');
 fs.mkdirSync(dir,{recursive:true});
 const proof=path.join(root,'qualify-'+name+'.json');
 const test={store:{root,useJobPaths:true},session:{port:15501,owner:{pid:122,build:'26.5.4.3'}},token:'test',sessionFile:path.join(root,'session.json')};
 const ticket={project,issued:Date.now(),session:hash(['test',15501]).slice(0,24),adapter:process.pid,pid:122,build:'26.5.4.3'};
 assert.equal(receipt(test,project),null);
 fs.writeFileSync(proof,JSON.stringify(ticket));
 assert.equal(receipt(test,project).file,project);
 fs.writeFileSync(project,'owned');
 assert.equal(receipt(test,project).build,'26.5.4.3');
 assert.equal(receipt(test,project,Date.now()+910000),null);
 assert.equal(receipt(test,path.join(dir,'Other.prproj')),null);
 assert.equal(receipt({...test,token:'rotated'},project),null);
 for(const update of [{adapter:1},{pid:132},{issued:Date.now()+9999},{session:'stale'},{project:dir},{build:'26.5.4.1'}]){
  fs.writeFileSync(proof,JSON.stringify({...ticket,...update}));
  assert.equal(receipt(test,project),null);
 }
});
test('a boolean save claim is specific to a full reviewed build and to the approved fixture only during testing',()=>{
 const context=vm.createContext({app:{project:{path:'example'}},PrBridgeBase:{_normPath:s=>s}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../host/project.jsx'),'utf8'),context);
 const host=context.PrBridgeProject;
 assert.equal(host.qualifiedBuild(['27.0.1.7'],'27.0.1.7','example'),true);
 assert.equal(host.qualifiedBuild(['27.0.1.7'],'27.0.1.8','example'),false);
 assert.equal(host.qualifiedBuild(['27.*'],'27.0.1.7','example'),true);
 for(const id of ['27.0..7','27.0.01.7','27.0.1.7x8','27.0.1.7.8',null])
  assert.equal(host.qualifiedBuild(['27.*'],id,'example'),false);
 assert.equal(host.qualifiedBuild(['27..*'],'27.0.1.7','example'),false);
 host.testScope={file:'example',build:'26.5.4.3',until:Date.now()+10000};
 assert.equal(host.qualifiedBuild([],'26.5.4.3','example'),true);
 assert.equal(host.qualifiedBuild([],'26.5.4.3','other'),false);
 assert.equal(host.qualifiedBuild([],'26.5.4.2','example'),false);
 context.app.project.path='other';
 assert.equal(host.qualifiedBuild([],'26.5.4.3','example'),false);
});
