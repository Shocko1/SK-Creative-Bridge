'use strict';
function parse(reply,all=false){
 const prefix='SK-PAGE-1\n';
 if(typeof reply!=='string'||!reply.startsWith(prefix))throw Error('INVALID_TIMELINE_ENVELOPE');
 let sep=reply.indexOf('\n',prefix.length);
 if(sep<0)throw Error('INVALID_TIMELINE_ENVELOPE');
 // Some hosts emit pretty JSON after importing captions. JSON strings cannot contain raw LF.
 if(reply[sep+1]!=='['||reply[sep-1]!=='}'){
  const boundary=/\}\s*\n(?=\[)/g;boundary.lastIndex=prefix.length;
  const matched=boundary.exec(reply);if(!matched)throw Error('INVALID_TIMELINE_ENVELOPE');
  sep=boundary.lastIndex-1;
 }
 let page;
 try{page=JSON.parse(reply.slice(prefix.length,sep))}catch{throw Error('INVALID_TIMELINE_HEADER')}
 const baseline=reply.slice(sep+1);
 if(page?.ok!==true||!Array.isArray(page.items)||!Number.isSafeInteger(page.totalItems)||page.totalItems<page.items.length||
    !baseline.startsWith('[')||!baseline.endsWith(']'))throw Error('INVALID_TIMELINE_PAGE');
 let items;try{items=JSON.parse(baseline)}catch{throw Error('INVALID_TIMELINE_BASELINE')}
 if(!Array.isArray(items)||items.length<page.totalItems)throw Error('INVALID_TIMELINE_PAGE');
 if(all){
  if(items.length!==page.totalItems)throw Error('UNEXPECTED_INTERNAL_FILTER');
  return {...page,baseline,items};
 }
 return {...page,baseline,pagedByHost:true};
}
module.exports={parse};
