'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),os=require('node:os');
const fs=require('node:fs'),path=require('node:path');
const adapter=require('../../Tools/Project/analysis/captions.cjs');
const {verify}=require('../../The bridge/Pr/src/caption-review.cjs');
const {Store,hash}=require('../../The bridge/Pr/src/store.cjs');
const {execute}=require('../../The bridge/Pr/src/captions.cjs');
const approval={by:'user',at:'2026-12-26T00:00:00Z',message:'Synthetic test fixture only',status:'approved'};
function setup(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-captions-v2-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const audioPath=path.join(root,'edited.wav'),sourcePath=path.join(root,'captions.srt'),reviewPath=path.join(root,'caption-review.json');
    fs.writeFileSync(audioPath,'synthetic audio fingerprint');
    const sourceWords=['أنا','رحت','البيت','بدري'].map((text,i)=>({wordId:'w'+i,sourceId:'take1',text,start:i,end:i+0.75}));
    const wording=adapter.recordWording(sourceWords,approval);
    const target={projectPath:path.join(root,'edit.prproj'),sequenceId:'seq1'};
    const revision=hash('timeline');
    const plan={wording,sourceWords,target,revision,method:'fixture',reviewed:true,reviewedAt:'2026-12-26T01:00:00Z',
        audio:{path:audioPath,sha256:adapter.sha(fs.readFileSync(audioPath)),sourceIn:0,duration:3,timelineStart:3},
        editMap:[{sourceId:'take1',sourceIn:0,sourceOut:3,timelineStart:3,speed:1}],
        speechSpans:[{start:3,end:5.75}],lines:['أنا رحت\nالبيت']};
    function save(result){
        fs.writeFileSync(sourcePath,result.srt);fs.writeFileSync(reviewPath,JSON.stringify(result.review));
    }
    return {root,plan,save,sourcePath,reviewPath,context:{target,revision}};
}
test('both aligners preserve repeated occurrences, distinct confidence metrics and missing times',()=>{
    const raw=[{word:'أنا',start:0,end:0.1,score:0.92},{word:'أنا',start:0.3,end:0.6,probability:0.68},{word:'here'}];
    const first=adapter.normalize({kind:'example-aligner',result:{segments:[{words:raw}]}},{sourceId:'take1'});
    const second=adapter.normalize({kind:'stable',result:{segments:[{words:raw.map(({word,...rest})=>({text:word,...rest}))}]}},{sourceId:'take1'});
    const a=adapter.flatten(first),b=adapter.flatten(second);
    assert.equal(new Set(a.map(w=>w.wordId)).size,3);
    assert.deepEqual(a.map(w=>w.wordId),b.map(w=>w.wordId));
    assert.equal(a[0].probability,undefined);assert.equal(a[1].score,undefined);
    assert.deepEqual(a[0].confidenceMetrics,[{metric:'score',value:0.92,source:'example-aligner'}]);
    assert.equal(a[2].start,null);assert.equal(first.unresolved[0],a[2].wordId);
    assert.throws(()=>adapter.retime(a,[{sourceId:'take1',sourceIn:0,sourceOut:1,timelineStart:0}]),/UNRESOLVED_WORD/);
});
test('deletion, three-second move, reflow and previewed dispatch preserve the initial user spelling decision',async t=>{
    const f=setup(t),result=adapter.buildReview(f.plan);f.save(result);
    assert.match(result.srt,/00:00:03,000 --> 00:00:05,750/);
    assert.equal(result.srt.includes('بدري'),false);
    assert.deepEqual(result.review.timing.cues[0].wordIds,['w0','w1','w2']);
    assert.equal(verify(f.sourcePath,f.reviewPath,f.context).wordingSha256,f.plan.wording.wordingSha256);
    assert.equal(adapter.buildReview({...f.plan,lines:['أنا رحت البيت']}).review.wording.wordingSha256,f.plan.wording.wordingSha256);
    const speed=adapter.retime(f.plan.sourceWords,[{...f.plan.editMap[0],speed:2}]);
    assert.equal(speed[2].end,4.375);
    const calls=[];
    const res=await execute(new Store(f.root),async action=>{
        calls.push(action);
        if(action==='timeline')return {ok:true,baseline:'timeline'};
        if(action==='captionImport')return {ok:true,created:true};
        if(action==='save')return {ok:true,saveEvidence:{verified:true}};
        throw Error('Unexpected host action '+action);
    },
        {...f.context,operationId:'captions',sourcePath:f.sourcePath,reviewPath:f.reviewPath});
    assert.equal(res.status,'success');
    assert.deepEqual(calls,['timeline','captionImport','save','timeline']);
});
test('agent spelling changes identify only affected words, direct corrections preserve other approval dates',t=>{
    const f=setup(t);f.plan.sourceWords[1].text='روحت';
    assert.throws(()=>adapter.buildReview(f.plan),error=>error.details.changes.length===1&&error.details.changes[0].wordId==='w1');
    f.plan.wording=adapter.corrections(f.plan.wording,[{wordId:'w1',text:'روحت'}],{...approval,at:'2026-12-26T02:00:00Z'});
    delete f.plan.lines;
    assert.match(adapter.buildReview(f.plan).srt,/روحت/);
    assert.equal(f.plan.wording.words[2].approvedAt,approval.at);
    f.plan.editMap[0].sourceOut=2.3;
    assert.throws(()=>adapter.buildReview(f.plan),error=>error.code==='CAPTION_CUT_THROUGH_WORD'&&error.details.wordIds[0]==='w2');
});
test('stale sequence, stale timing, changed audio or SRT and draft files are rejected independently',t=>{
    const f=setup(t),result=adapter.buildReview(f.plan);f.save(result);
    const verifyNow=()=>verify(f.sourcePath,f.reviewPath,f.context);
    assert.throws(()=>verify(f.sourcePath,f.reviewPath,{...f.context,revision:'other'}),/STALE_TIMELINE/);
    const draft=path.join(f.root,'draft.srt');fs.copyFileSync(f.sourcePath,draft);
    assert.throws(()=>verify(draft,f.reviewPath,f.context),/DRAFT_NOT_IMPORTABLE/);
    fs.appendFileSync(f.sourcePath,'\n');assert.throws(verifyNow,/TIMING_CHANGED/);
    result.review.editMap[0].timelineStart=0;f.save(result);assert.throws(verifyNow,/TIMING_CHANGED/);
    fs.writeFileSync(f.plan.audio.path,'changed');assert.throws(verifyNow,/AUDIO_CHANGED/);
    fs.writeFileSync(f.reviewPath,JSON.stringify({schemaVersion:1,testOnly:true,approval:{...approval,status:'user-test-waiver'}}));
    assert.throws(verifyNow,/USER_APPROVAL_REQUIRED/);
});
test('explicit speech gaps override density, linked English terms stay together',()=>{
    const words=['يلا','نبتدي','food','court'].map((text,i)=>({wordId:String(i),text,start:i,end:i+0.7,editIndex:0}));
    const groups=adapter.cuePlan(words,[{start:0,end:.7},{start:1,end:3.7}],{targetWords:2,linked:[['2','3']],breakBefore:['2']});
    assert.deepEqual(groups.map(g=>g.text),['يلا','نبتدي','food court']);
    assert.equal(groups[0].endMs,700);assert.equal(groups[1].startMs,1000);
});
