'use strict';
// Read original local media. No downloaded proxies, shell strings or transcript data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {promisify}=require('node:util'),execFile=promisify(require('node:child_process').execFile);
const {guard}=require('../../../The bridge/Ae/src/output.cjs');
const root=path.resolve(__dirname,'../../..');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
const fileDigest=file=>hash(fs.readFileSync(file));
const n=value=>value==null||!Number.isFinite(Number(value))?null:Number(value);
const fmt=value=>value.toFixed(9);
const id=value=>hash(JSON.stringify(value));
function metadata(file){
    const s=fs.statSync(file);
    if(!s.isFile()||!s.size)throw Error('EMPTY_OR_MISSING_MEDIA');
    return {file,bytes:s.size,modified:s.mtimeMs,changed:s.ctimeMs,ino:s.ino};
}
function local(file){
    if(typeof file!=='string'||!path.isAbsolute(file)||/^[\\/]{2}/.test(file)||file.includes('\0'))throw Error('LOCAL_ABSOLUTE_PATH_REQUIRED');
    return path.resolve(file);
}
function tools(){
    const config=read(path.join(root,'Tools','tools.json'));
    function resolve(name){
        const file=path.resolve(root,config[name]);
        if(!fs.existsSync(file)||!fs.statSync(file).isFile()||path.basename(file).toLowerCase()!==name+'.exe')throw Error('REGISTERED_TOOL_MISSING');
        return fs.realpathSync(file);
    }
    return {ffmpeg:resolve('ffmpeg'),ffprobe:resolve('ffprobe')};
}
async function run(exe,args,cwd){
    try{return await execFile(exe,args,{encoding:'utf8',windowsHide:true,cwd,timeout:180000,maxBuffer:8*1024*1024});}
    catch(error){
        const code=error.killed?'MEDIA_TOOL_TIMEOUT':path.parse(exe).name.toUpperCase()+'_FAILED';
        throw Object.assign(Error(code),{detail:String(error.stderr||error.message).slice(-800)});
    }
}
async function probe(exe,source){
    // A bounded frame scan can advance FFprobe's inferred start time. Read headers separately.
    const info=await run(exe,['-v','error','-protocol_whitelist','file','-show_entries',
        'format=format_name,duration,start_time,bit_rate:stream=index,codec_name,codec_type,width,height,pix_fmt,sample_aspect_ratio,display_aspect_ratio,r_frame_rate,avg_frame_rate,time_base,start_pts,start_time,duration_ts,duration,channels,channel_layout,sample_rate:stream_disposition=attached_pic,default:stream_tags=DURATION',
        '-of','json',source.file]);
    const data=JSON.parse(info.stdout),streams=data.streams||[],format=data.format||{};
    const video=streams.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic);
    const sample=video?JSON.parse((await run(exe,['-v','error','-protocol_whitelist','file','-read_intervals','%+#96',
        '-select_streams',String(video.index),'-show_entries','frame=stream_index,best_effort_timestamp,best_effort_timestamp_time',
        '-of','json',source.file])).stdout):{};
    const first=(sample.frames||[]).filter(frame=>frame.stream_index===video?.index&&n(frame.best_effort_timestamp_time)!==null)
        .map(frame=>({pts:frame.best_effort_timestamp,seconds:n(frame.best_effort_timestamp_time)}));
    const deltas=first.slice(1).map((frame,i)=>frame.pts-first[i].pts);
    const timing={timeBase:video?.time_base,scope:'first 96 demuxed packets',samples:first,
        variableInSample:deltas.length>1?Math.max(...deltas)-Math.min(...deltas)>1:null};
    const origin=n(format.start_time)??n(video?.start_time)??0,videoStart=n(video?.start_time)??first[0]?.seconds??origin;
    let duration=n(video?.duration)??n(format.duration);
    // Matroska's DURATION tag may describe the end PTS, including a nonzero initial offset.
    const endTag=video?.tags?.DURATION?.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
    if(endTag&&n(video.duration)===null){
        const tagged=Number(endTag[1])*3600+Number(endTag[2])*60+Number(endTag[3]);
        if(tagged>videoStart)duration=tagged-videoStart;
    }
    return {status:'success',clipId:id(source).slice(0,12),sourcePath:source.file,bytes:source.bytes,
        format,streams,videoStream:video?.index??null,origin,videoStart,duration,timing};
}
function sourceClock(pts,timeBase) {
    const [a,b]=timeBase.split('/').map(Number);
    const value=Number(pts)*a/b;
    if(!Number.isFinite(value))throw Error('INVALID_SOURCE_TIMESTAMP');
    return value;
}
function png(file,width,height){
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.size<33||stat.size>32*1024*1024)throw Error('INVALID_PNG_FILE');
    const data=fs.readFileSync(file);
    if(data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||data.readUInt32BE(16)!==width||
        data.readUInt32BE(20)!==height||data.subarray(-12).toString('hex')!=='0000000049454e44ae426082')
        throw Error('MEDIA_IMAGE_INCOMPLETE');
    return hash(data);
}
function publish(file,bytes){
    const tmp=file+'.'+crypto.randomUUID()+'.partial';
    fs.writeFileSync(tmp,bytes,{flag:'wx'});
    try {fs.copyFileSync(tmp,file,fs.constants.COPYFILE_EXCL);}
    finally {fs.unlinkSync(tmp);}
}
function cacheFile(dir,index){return path.join(dir,'cell-'+String(index).padStart(2,'0')+'.json');}
function cacheRead(dir,key,index) {
    const file=cacheFile(dir,index);
    if(!fs.existsSync(file))return null;
    const record=read(file);
    const expected='frame-'+String(index).padStart(2,'0')+'.png';
    if(record.key!==key||record.index!==index||record.name!==expected||record.sha256!==png(path.join(dir,expected),384,216))
        throw Error('CONTACT_CACHE_CHANGED');
    return record;
}
function drawLabel(clip){
    const fontPath=path.join(process.env.SystemRoot||'C:\\Windows','Fonts','arial.ttf');
    const font=fs.existsSync(fontPath)&&/^[A-Za-z]:[\\a-zA-Z0-9. ]+$/.test(fontPath)
        ?"fontfile='"+fontPath.replace(/\\/g,'/').replace(':','\\:')+"'":"font=Arial";
    return "drawtext="+font+":text='"+clip+"  %{pts\\:hms}':fontcolor=white:fontsize=17:box=1:boxborderw=4:boxcolor=black@0.85:x=10:y=h-th-10";
}
async function makeCell(exe,info,dir,key,index,requested,start,end,previous){
    const name='frame-'+String(index).padStart(2,'0')+'.png';
    const finalPath=path.join(dir,name);
    const staging=path.join(dir,crypto.randomUUID()+'.partial.png');
    const filters=['showinfo','scale=384:216:force_original_aspect_ratio=decrease:reset_sar=1',
        'pad=384:216:(ow-iw)/2:(oh-ih)/2:black',drawLabel(info.clipId)].join(',');
    const args=['-hide_banner','-nostdin','-n','-copyts','-ss',fmt(Math.max(0,requested-info.origin)),
        '-threads','2','-protocol_whitelist','file','-i',info.sourcePath,'-map','0:'+info.videoStream,
        '-an','-sn','-vf',filters,'-frames:v','1','-fps_mode','passthrough','-threads','1','-update','1',staging];
    const result=await run(exe,args);
    const tb=result.stderr.match(/showinfo[^\n]*?config in time_base:\s*(\d+\/\d+)/);
    const pts=result.stderr.match(/showinfo[^\n]*?\bn:\s*0\s+pts:\s*(-?\d+)/);
    let stamp=pts&&tb?{pts:pts[1],timeBase:tb[1],seconds:sourceClock(pts[1],tb[1])}:null;
    let from=staging,repeated=false;
    if(!stamp||stamp.seconds>=end-1e-8||stamp.seconds<start-1e-5){
        if(!previous)throw Error('NO_VIDEO_FRAME_WITHIN_RANGE');
        // Sparse tails can lack a later frame. Retain the last actual in-range stamp and label the repetition.
        stamp=previous.source;from=path.join(dir,previous.name);repeated=true;
    }
    const sha256=png(from,384,216);
    if(fs.existsSync(finalPath)){
        if(png(finalPath,384,216)!==sha256)throw Error('CONTACT_CELL_CONFLICT');
    }else fs.copyFileSync(from,finalPath,fs.constants.COPYFILE_EXCL);
    if(fs.existsSync(staging))fs.unlinkSync(staging);
    const cell={key,index,name,requested,source:stamp,repeated,sha256};
    publish(cacheFile(dir,index),JSON.stringify(cell));
    return cell;
}
async function tiles(tool,input,source,info){
    if(info.videoStream===null)throw Error('VIDEO_STREAM_REQUIRED');
    const start=input.start??0,end=input.end??info.duration;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>1e9||
       (info.duration!==null&&end>info.duration+0.00001))throw Error('INVALID_MEDIA_RANGE');
    const base=guard(root,local(input.outputRoot));
    if(path.relative(base,source.file)==='')throw Error('OUTPUT_ROOT_IS_SOURCE');
    const sourceStart=info.videoStart+start,sourceEnd=info.videoStart+end;
    const fingerprint={schemaVersion:1,source,stream:info.videoStream,start,end,videoStart:info.videoStart,
        tools:[metadata(tool.ffmpeg),metadata(tool.ffprobe)],layout:'4x4-384x216',label:drawLabel(info.clipId)};
    const key=id(fingerprint),dir=guard(root,path.join(base,'SK-contact-'+key.slice(0,24)));
    fs.mkdirSync(dir,{recursive:true});
    guard(root,dir);
    if(fs.lstatSync(dir).isSymbolicLink())throw Error('CONTACT_DIRECTORY_LINK');
    const reportPath=path.join(dir,'manifest.json'),outputPath=path.join(dir,'contact.png');
    const cells=[];let reused=0;
    for(let i=0;i<16;i++){
        const requested=sourceStart+(sourceEnd-sourceStart)*i/16;
        let cell=cacheRead(dir,key,i);
        if(cell)reused++;
        else cell=await makeCell(tool.ffmpeg,info,dir,key,i,requested,sourceStart,sourceEnd,cells[i-1]);
        cells.push(cell);
        if(id(metadata(source.file))!==id(source))throw Error('MEDIA_SOURCE_CHANGED');
    }
    if(fs.existsSync(reportPath)){
        const saved=read(reportPath);
        if(saved.key!==key||saved.sha256!==png(outputPath,1536,864)||id(saved.cells)!==id(cells))throw Error('CONTACT_SHEET_CHANGED');
    }else{
        const stage=path.join(dir,crypto.randomUUID()+'.partial.png');
        await run(tool.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-framerate','1','-start_number','0',
            '-i','frame-%02d.png','-frames:v','1','-vf','tile=4x4:nb_frames=16','-update','1',stage],dir);
        const sha256=png(stage,1536,864);
        if(fs.existsSync(outputPath)){
            if(png(outputPath,1536,864)!==sha256)throw Error('CONTACT_SHEET_CONFLICT');
        }else fs.copyFileSync(stage,outputPath,fs.constants.COPYFILE_EXCL);
        fs.unlinkSync(stage);
        if(id(metadata(source.file))!==id(source))throw Error('MEDIA_SOURCE_CHANGED');
        publish(reportPath,JSON.stringify({key,fingerprint,clipId:info.clipId,sourceStart,sourceEnd,cells,sha256},null,2));
    }
    return {status:'success',verified:true,clipId:info.clipId,sourcePath:source.file,outputPath,reportPath,
        start,end,sourceStart,sourceEnd,frames:16,reused,distinctFrames:new Set(cells.map(c=>c.source.pts)).size,
        timestamps:cells.map(c=>c.source.seconds)};
}
async function execute(route,input) {
    if(!['probe','tiles'].includes(route))throw Error('UNKNOWN_MEDIA_ACTION');
    const filename=local(input?.sourcePath),real=local(fs.realpathSync(filename));
    if(/\.(?:m3u8?|pls|ffconcat|mpd|sdp|url|lnk|json|xml|txt|html?)$/i.test(real))throw Error('DIRECT_MEDIA_FILE_REQUIRED');
    const source=metadata(real),tool=tools(),info=await probe(tool.ffprobe,source);
    if(id(metadata(real))!==id(source))throw Error('MEDIA_SOURCE_CHANGED');
    return route==='probe'?info:tiles(tool,input,source,info);
}
module.exports={execute};
