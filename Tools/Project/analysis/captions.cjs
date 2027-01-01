'use strict';
// A wording decision and a timing review have independent lifetimes.
// This module never prompts a user, creates an approval by default or uploads audio.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
function audioSha256(file){
    const fd=fs.openSync(file,'r');
    try{
        const initial=fs.fstatSync(fd),buffer=Buffer.allocUnsafe(1024*1024),hash=crypto.createHash('sha256');
        check(initial.isFile()&&initial.size>0,'CAPTION_AUDIO_RANGE_REQUIRED');
        let size;
        while((size=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,size));
        const final=fs.statSync(file);
        check(initial.size===final.size&&initial.mtimeMs===final.mtimeMs&&initial.ino===final.ino,'CAPTION_AUDIO_CHANGED');
        return hash.digest('hex');
    }finally{fs.closeSync(fd);}
}
function canonical(value){
    if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
    if(value&&typeof value==='object')return '{'+Object.keys(value).filter(k=>value[k]!==undefined).sort()
        .map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
    return JSON.stringify(value);
}
const digest=value=>sha(canonical(value));
const plain=s=>typeof s==='string'&&!!s.trim();
const collapse=s=>s.trim().replace(/\s+/gu,' ');
const finite=Number.isFinite;
function check(condition,code,details){
    if(!condition)throw Object.assign(Error(code),{code,details});
}
function seconds(t) {
    const n=t&&typeof t==='object'?t.timelineSeconds:t;
    return finite(n)?n:null;
}
function validateWords(words) {
    check(Array.isArray(words)&&words.length,'CAPTION_WORDS_REQUIRED');
    const ids=new Set();
    for(const w of words){
        check(plain(w?.wordId)&&plain(w.text)&&plain(w.sourceId),'CAPTION_INVALID_WORD');
        check(!ids.has(w.wordId),'CAPTION_DUPLICATE_WORD_ID');
        ids.add(w.wordId);
    }
}
// The caller supplies a persistent source recording ID, independent of a later edit or export.
function normalize(data,{sourceId,producer}={}){
    const kind=producer||data?.kind||data?.provider||'unidentified';
    check(plain(sourceId)&&plain(kind),'CAPTION_SOURCE_ID_REQUIRED');
    let candidates=data?.clips;
    if(!candidates){
        const segments=data?.result?.segments??data?.segments;
        if(Array.isArray(segments))candidates=[{segments}];
        else if(plain(data?.text))candidates=[{segments:[{words:data.text.trim().split(/\s+/u).map(text=>({text}))}]}];
        else throw Error('CAPTION_UNSUPPORTED_ALIGNMENT');
    }
    check(Array.isArray(candidates),'CAPTION_UNSUPPORTED_ALIGNMENT');
    const unresolved=[],words=[];
    const clips=candidates.map((clip,ci)=>{
        const source=clip.sourceId||sourceId;
        check(Array.isArray(clip.segments),'CAPTION_INVALID_SEGMENTS');
        const segments=clip.segments.map((s,si)=>{
            check(Array.isArray(s.words)&&(!plain(s.text)||s.words.length),'CAPTION_WORDS_MISSING');
            const list=s.words.map(raw=>{
                const text=raw?.word??raw?.text;
                check(plain(text),'CAPTION_EMPTY_WORD');
                const wordId=raw.wordId??('word-'+digest([source,words.length]).slice(0,24));
                const start=seconds(raw.start),end=seconds(raw.end);
                const word={...raw,text:text.trim(),sourceId:source,wordId,start,end,producer:raw.producer||kind,
                    clipIndex:ci,segmentIndex:si,confidenceMetrics:[]};
                for(const metric of ['score','probability','confidence']){
                    if(finite(raw[metric]))word.confidenceMetrics.push({metric,value:raw[metric],source:word.producer});
                }
                if(!finite(start)||!finite(end)||start<0||end<=start){
                    word.reviewRequired=true;word.alignmentIssue='UNRESOLVED_TIMING';unresolved.push(wordId);
                }
                if(raw.interpolated||raw.estimated)word.reviewRequired=true;
                if(s.speaker!==undefined&&word.speaker===undefined)word.speaker=s.speaker;
                words.push(word);return word;
            });
            return {...s,words:list};
        });
        return {...clip,sourceId:source,segments};
    });
    validateWords(words);
    const sourceText=data.text??words.map(w=>w.text).join(' ');
    const coverageMismatch=collapse(sourceText)!==collapse(words.map(w=>w.text).join(' '));
    return {schemaVersion:2,producer:kind,sourceText,clips,unresolved,coverageMismatch,
        reviewRequired:coverageMismatch||words.some(w=>w.reviewRequired)};
}
function flatten(data){return data.clips.flatMap(c=>c.segments.flatMap(s=>s.words));}
function evidence(a) {
    check(a&&a.by==='user'&&a.status==='approved'&&plain(a.message)&&plain(a.at)&&finite(Date.parse(a.at)),
        'CAPTION_USER_APPROVAL_REQUIRED');
    return {by:a.by,status:a.status,message:a.message,at:a.at};
}
function recordWording(words,approval,sourceText){
    validateWords(words);
    const proof=evidence(approval);
    const approved=words.map(({wordId,sourceId,text})=>({wordId,sourceId,text,approvedAt:proof.at}));
    const text=approved.map(v=>v.text).join(' ');
    check(!sourceText||collapse(sourceText)===collapse(text),'CAPTION_APPROVED_TEXT_COVERAGE');
    const content={schemaVersion:2,words:approved,sourceText:sourceText||text,approval:proof};
    return {...content,wordingSha256:digest(content)};
}
function verifyWording(wording){
    const {wordingSha256,...content}=wording||{};
    check(content.schemaVersion===2&&digest(content)===wordingSha256,'CAPTION_TEXT_CHANGED');
    evidence(content.approval);
    validateWords(content.words);
    check(plain(content.sourceText)&&collapse(content.sourceText)===collapse(content.words.map(w=>w.text).join(' ')),
        'CAPTION_TEXT_CHANGED');
    for(const w of content.words)check(finite(Date.parse(w.approvedAt)),'CAPTION_USER_APPROVAL_REQUIRED');
    return wording;
}
function corrections(wording,changes,approval){
    verifyWording(wording);
    const proof=evidence(approval);
    check(Array.isArray(changes)&&changes.length,'CAPTION_CORRECTIONS_REQUIRED');
    const map=new Map(changes.map(change=>[change.wordId,change.text]));
    check(map.size===changes.length,'CAPTION_DUPLICATE_WORD_ID');
    const words=wording.words.map(w=>{
        if(!map.has(w.wordId))return w;
        const text=map.get(w.wordId);
        check(plain(text),'CAPTION_EMPTY_WORD');map.delete(w.wordId);
        return {...w,text,approvedAt:proof.at,correction:proof};
    });
    check(map.size===0,'CAPTION_UNKNOWN_WORD_ID');
    const content={schemaVersion:2,sourceText:words.map(w=>w.text).join(' '),words,
        approval:wording.approval,previousWordingSha256:wording.wordingSha256};
    return {...content,wordingSha256:digest(content)};
}
function wordingChanges(wording,words){
    verifyWording(wording);
    const known=new Map(wording.words.map(w=>[w.wordId,w]));
    const pending=new Map();
    for(const w of words){
        const prior=known.get(w.wordId);
        if(!prior||prior.sourceId!==w.sourceId||collapse(prior.text)!==collapse(w.text))
            pending.set(w.wordId,{wordId:w.wordId,oldText:prior?.text??null,newText:w.text,sourceChanged:!!prior&&w.sourceId!==prior.sourceId});
    }
    return [...pending.values()];
}
function retime(words,editMap){
    validateWords(words);
    check(Array.isArray(editMap)&&editMap.length,'CAPTION_EDIT_MAP_REQUIRED');
    const sources=new Map();
    for(const w of words){
        if(!sources.has(w.sourceId))sources.set(w.sourceId,[]);
        sources.get(w.sourceId).push(w);
    }
    const mapped=[],partials=new Set();
    let prior=-Infinity;
    for(let i=0;i<editMap.length;i++){
        const cut=editMap[i];
        const {sourceId,sourceIn,sourceOut,timelineStart,speed=1}=cut;
        check(sources.has(sourceId)&&[sourceIn,sourceOut,timelineStart,speed].every(finite)&&
            sourceIn>=0&&sourceOut>sourceIn&&timelineStart>=0&&timelineStart>=prior-1e-8&&speed>0,'CAPTION_INVALID_EDIT_MAP');
        prior=timelineStart+(sourceOut-sourceIn)/speed;
        let previousEnd=-Infinity;
        for(const word of sources.get(sourceId)){
            const {start,end,wordId}=word;
            check(finite(start)&&finite(end)&&start>=0&&end>start,'CAPTION_UNRESOLVED_WORD',{wordId});
            check(start>=previousEnd-1e-8,'CAPTION_OVERLAPPING_WORDS',{wordId});
            previousEnd=end;
            if(end<=sourceIn||start>=sourceOut)continue;
            if(start<sourceIn-1e-8||end>sourceOut+1e-8){partials.add(wordId);continue;}
            mapped.push({...word,editIndex:i,sourceStart:start,sourceEnd:end,
                start:timelineStart+(start-sourceIn)/speed,end:timelineStart+(end-sourceIn)/speed});
        }
    }
    check(!partials.size,'CAPTION_CUT_THROUGH_WORD',{wordIds:[...partials]});
    check(mapped.length,'CAPTION_NO_SURVIVING_WORDS');
    return mapped;
}
function stamp(ms) {
    return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60]
        .map(x=>String(x).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');
}
function cuePlan(mapped,spans,{breakBefore=[],linked=[],targetWords=null}={}){
    check(Array.isArray(spans)&&spans.length,'CAPTION_TIMING_REVIEW_REQUIRED');
    check(targetWords===null||Number.isSafeInteger(targetWords)&&targetWords>0,'INVALID_GROUPING');
    const cuts=new Set(breakBefore),joined=new Set(),groups=[];
    for(const pair of linked){
        check(Array.isArray(pair)&&pair.length===2&&pair.every(plain),'CAPTION_LINK_REQUIRED');
        joined.add(digest(pair));
    }
    let prior=null,region=-1;
    for(const word of mapped){
        const index=spans.findIndex(s=>word.start>=s.start-1e-8&&word.end<=s.end+1e-8);
        check(index!==-1,'CAPTION_CROSSES_SILENCE',{wordId:word.wordId});
        const hard=!prior||index!==region||cuts.has(word.wordId)||prior.breakAfter||word.breakBefore||
            prior.speaker!==word.speaker||prior.sentenceId!==word.sentenceId||prior.phraseId!==word.phraseId||
            prior.editIndex!==word.editIndex;
        const keep=prior&&joined.has(digest([prior.wordId,word.wordId]));
        check(!keep||!hard,'CAPTION_LINK_CROSSES_BOUNDARY');
        if(hard||!keep&&targetWords&&groups[groups.length-1].length>=targetWords)groups.push([]);
        groups[groups.length-1].push(word);prior=word;region=index;
    }
    let endMs=-1;
    return groups.map(group=>{
        const start=Math.floor(group[0].start*1000+1e-7),end=Math.ceil(group[group.length-1].end*1000-1e-7);
        check(start>=endMs&&end>start,'CAPTION_ROUNDING_CONFLICT');endMs=end;
        return {wordIds:group.map(w=>w.wordId),text:group.map(w=>w.text).join(' '),startMs:start,endMs:end};
    });
}
function srt(cues,lines) {
    if(lines!==undefined)check(Array.isArray(lines)&&lines.length===cues.length,'CAPTION_REFLOW_MISMATCH');
    return cues.map((cue,i)=>{
        const text=lines?lines[i]:cue.text;
        check(plain(text)&&collapse(text)===collapse(cue.text)&&!/\n\s*\n/.test(text),'CAPTION_REFLOW_MISMATCH');
        return String(i+1)+'\n'+stamp(cue.startMs)+' --> '+stamp(cue.endMs)+'\n'+text+'\n';
    }).join('\n');
}
function validateSpans(audio,spans){
    check(audio&&path.isAbsolute(audio.path)&&finite(audio.sourceIn)&&audio.sourceIn>=0&&finite(audio.timelineStart)&&
        audio.timelineStart>=0&&finite(audio.duration)&&audio.duration>0,'CAPTION_AUDIO_RANGE_REQUIRED');
    check(Array.isArray(spans)&&spans.length,'CAPTION_TIMING_REVIEW_REQUIRED');
    let prior=audio.timelineStart;
    for(const s of spans){
        check(finite(s.start)&&finite(s.end)&&s.start>=prior-1e-8&&s.end>s.start&&
            s.end<=audio.timelineStart+audio.duration+1e-8,'CAPTION_INVALID_SPEECH_SPANS');
        prior=s.end;
    }
}
function plan(input) {
    const {wording,sourceWords,editMap,audio,speechSpans,grouping={}}=input;
    verifyWording(wording);
    validateWords(sourceWords);
    const ids=new Set(sourceWords.map(w=>w.wordId));
    check(wording.words.every(w=>ids.has(w.wordId)),'CAPTION_WORD_LEDGER_INCOMPLETE');
    const mapped=retime(sourceWords,editMap);
    const changes=wordingChanges(wording,mapped);
    check(!changes.length,'CAPTION_WORD_CHANGES_REQUIRE_APPROVAL',{changes});
    validateSpans(audio,speechSpans);
    const cues=cuePlan(mapped,speechSpans,grouping);
    return {mapped,cues};
}
function timingDigest(r){
    return digest({wordingSha256:r.wording.wordingSha256,sourceWords:r.sourceWords,editMap:r.editMap,
        audio:r.audio,target:r.target,revision:r.revision,srtSha256:r.srtSha256,timing:r.timing});
}
// Call only after acoustic review. The caller supplies the actual user wording decision.
function buildReview(input){
    const {wording,sourceWords,editMap,audio,target,revision,method,reviewedAt,speechSpans,grouping={}}=input;
    check(input.reviewed===true&&plain(method)&&plain(reviewedAt)&&finite(Date.parse(reviewedAt)),
        'CAPTION_TIMING_REVIEW_REQUIRED');
    check(plain(target?.projectPath)&&plain(target?.sequenceId)&&plain(revision),'CAPTION_SEQUENCE_REQUIRED');
    const {cues}=plan(input);
    const content=srt(cues,input.lines);
    const audioSha=audioSha256(audio.path);
    check(audio.sha256===audioSha,'CAPTION_AUDIO_CHANGED');
    const review={schemaVersion:2,wording,sourceWords,editMap,audio,target,revision,srtSha256:sha(content),
        timing:{reviewed:true,method,reviewedAt,speechSpans,grouping,cues}};
    review.timingSha256=timingDigest(review);
    return {review,srt:content};
}
function verifyReview(r,cues,context){
    verifyWording(r.wording);
    check(!r.testOnly&&r.timing?.reviewed===true&&plain(r.timing.method)&&finite(Date.parse(r.timing.reviewedAt)),
        'CAPTION_TIMING_REVIEW_REQUIRED');
    check(plain(context?.target?.projectPath)&&plain(context?.target?.sequenceId)&&plain(context.revision)&&
        context.target.projectPath===r.target?.projectPath&&context.target.sequenceId===r.target?.sequenceId&&
        context.revision===r.revision,'CAPTION_STALE_TIMELINE');
    check(timingDigest(r)===r.timingSha256,'CAPTION_TIMING_CHANGED');
    const expected=plan({...r,speechSpans:r.timing.speechSpans,grouping:r.timing.grouping}).cues;
    check(digest(expected)===digest(r.timing.cues)&&expected.length===cues.length,'CAPTION_TIMING_CHANGED');
    for(let i=0;i<expected.length;i++){
        const parsed=cues[i],planned=expected[i];
        check(collapse(parsed.text)===collapse(planned.text),'CAPTION_TEXT_MISMATCH');
        check(Math.round(parsed.start*1000)===planned.startMs&&Math.round(parsed.end*1000)===planned.endMs,
            'CAPTION_TIMING_CHANGED');
    }
    return {approved:true,cues:cues.length,schemaVersion:2,wordingSha256:r.wording.wordingSha256,timingSha256:r.timingSha256};
}
module.exports={normalize,flatten,recordWording,verifyWording,corrections,wordingChanges,retime,cuePlan,srt,plan,buildReview,verifyReview,sha,audioSha256};
if(require.main===module){
    try{
        const [action,inputPath,outputPath,sourceId]=process.argv.slice(2);
        const raw=fs.readFileSync(inputPath,'utf8').replace(/^\uFEFF/,'');
        const data=action==='normalize'&&/\.txt$/i.test(inputPath)?{text:raw,kind:'speech-draft'}:JSON.parse(raw);
        if(action==='normalize'){
            const result=normalize(data,{sourceId});
            fs.writeFileSync(outputPath,JSON.stringify(result,null,2),{flag:'wx'});
            console.log(JSON.stringify({words:flatten(result).length,reviewRequired:result.reviewRequired,unresolved:result.unresolved}));
        }else if(action==='draft'||action==='final'){
            const stem=action==='draft'?'draft.srt':'captions.srt';
            check(path.basename(outputPath).toLowerCase()===stem,'CAPTION_FILENAME_REQUIRED');
            if(action==='draft')fs.writeFileSync(outputPath,srt(plan(data).cues,data.lines),{flag:'wx'});
            else{
                const result=buildReview(data),review=path.join(path.dirname(outputPath),'caption-review.json');
                check(!fs.existsSync(review)&&!fs.existsSync(outputPath),'CAPTION_OUTPUT_EXISTS');
                fs.writeFileSync(review,JSON.stringify(result.review,null,2),{flag:'wx'});
                fs.writeFileSync(outputPath,result.srt,{flag:'wx'});
            }
            console.log(JSON.stringify({outputPath,stage:action}));
        }else throw Error('UNKNOWN_CAPTION_ACTION');
    }catch(error){console.error(JSON.stringify({code:error.message,details:error.details}));process.exitCode=1;}
}
