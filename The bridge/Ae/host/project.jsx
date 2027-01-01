(function(api){
    function folder(project,id){
        var f=id===undefined||id===project.rootFolder.id?project.rootFolder:project.itemByID(id);
        if(!(f instanceof FolderItem))throw Error('FOLDER_NOT_FOUND');
        return f;
    }
    function under(item,parentId){
        for(var f=item.parentFolder;f;f=f.parentFolder)if(f.id===parentId)return true;
        return false;
    }
    api.actions.createFolder=function(c){
        var p=c.input,parent=folder(c.project,p.folderId);
        return c.change({name:p.name,parentId:parent.id},function(){
            var created=parent.items.addFolder(p.name);
            if(created.parentFolder.id!==parent.id)throw Error('NEW_FOLDER_UNVERIFIED');
            return {item:c.describeItem(created)};
        });
    };
    api.actions.updateItem=function(c){
        var p=c.input,item=c.project.itemByID(p.itemId),dest;
        if(!item||item.id===c.project.rootFolder.id)throw Error('ITEM_NOT_FOUND');
        if(p.folderId!==undefined){
            dest=folder(c.project,p.folderId);
            if(dest.id===item.id||under(dest,item.id))throw Error('FOLDER_CYCLE');
        }
        return c.change({before:c.describeItem(item),name:p.name,folderId:p.folderId},function(){
            if(dest)item.parentFolder=dest;
            if(p.name)item.name=p.name;
            return {item:c.describeItem(c.project.itemByID(p.itemId))};
        });
    };
    api.actions.importProject=function(c){
        var project=c.project,p=c.input,file=new File(p.sourcePath),old={},i,existing;
        if(!file.exists||file.fsName.toLowerCase()===c.currentPath().toLowerCase())throw Error('SELF_IMPORT_OR_INVALID_PROJECT');
        var options=new ImportOptions(file);
        if(!options.canImportAs(ImportAsType.PROJECT))throw Error('PROJECT_IMPORT_UNAVAILABLE');
        options.importAs=ImportAsType.PROJECT;
        for(i=1;i<=project.numItems;i++)old['id'+project.item(i).id]=true;
        return c.change({sourcePath:file.fsName,compName:p.compName},function(){
            var added=project.importFile(options),candidates=[];
            if(!(added instanceof FolderItem)||old['id'+added.id])throw Error('IMPORTED_FOLDER_UNVERIFIED');
            for(i=1;i<=project.numItems;i++){
                existing=project.item(i);
                if(old['id'+existing.id]||!(existing instanceof CompItem)||!under(existing,added.id))continue;
                if(p.compName===undefined||p.compName===existing.name)candidates.push(c.describe(existing));
            }
            return {importedFolderId:added.id,candidates:candidates,ambiguous:candidates.length>1,
                resolvedCompId:candidates.length===1?candidates[0].id:null};
        });
    };
    function footage(c){
        var item=c.project.itemByID(c.input.itemId);
        if(!(item instanceof FootageItem)||!item.mainSource)throw Error('FOOTAGE_ITEM_REQUIRED');
        return item;
    }
    function safeField(o,key){
        try{var v=o[key];return typeof v==='undefined'?null:v;}catch(missing){return null;}
    }
    function sourceInfo(source){
        if(!source)return null;
        var file=safeField(source,'file');
        return {sourcePath:file?file.fsName:null,exists:!!(file&&file.exists),missingPath:safeField(source,'missingFootagePath'),
            still:source.isStill,nativeFrameRate:safeField(source,'nativeFrameRate'),conformFrameRate:safeField(source,'conformFrameRate'),
            alphaMode:String(safeField(source,'alphaMode')),invertAlpha:safeField(source,'invertAlpha'),premulColor:safeField(source,'premulColor'),
            hasAlpha:source.hasAlpha,loop:safeField(source,'loop'),fieldSeparationType:String(safeField(source,'fieldSeparationType'))};
    }
    function describeFootage(item){
        var refs=item.usedIn||[],uses=[];
        for(var i=0;i<refs.length;i++)uses.push(refs[i].id);
        return {itemId:item.id,name:item.name,offline:item.footageMissing,width:item.width,height:item.height,
            duration:item.duration,frameRate:item.frameRate,pixelAspect:item.pixelAspect,hasVideo:item.hasVideo,hasAudio:item.hasAudio,
            source:sourceInfo(item.mainSource),proxy:sourceInfo(item.proxySource),proxyEnabled:!!item.useProxy,usedIn:uses};
    }
    api.actions.footageInfo=function(c){return {footage:describeFootage(footage(c))};};
    function sameFile(f,g){return !!(f&&g&&f.fsName.toLowerCase()===g.fsName.toLowerCase());}
    api.actions.manageFootage=function(c){
        var p=c.input,item=footage(c),before=describeFootage(item),settings=p.settings||{},mode=p.mode;
        var file=p.sourcePath?new File(p.sourcePath):null,src=item.mainSource,changes={},k;
        if(file&&!file.exists)throw Error('FOOTAGE_NOT_FOUND');
        if(settings.expectedName!==undefined&&settings.expectedName!==item.name)throw Error('FOOTAGE_TARGET_CHANGED');
        if(mode==='relink'&&!before.offline)throw Error('RELINK_REQUIRES_MISSING_ITEM');
        if(mode==='replace'&&before.offline)throw Error('USE_RELINK_FOR_OFFLINE_ITEM');
        if(mode==='toggleProxy'&&(!before.proxy||settings.enabled&&!before.proxy.exists))throw Error('PROXY_NOT_AVAILABLE');
        if(mode==='clearProxy'&&!before.proxy)throw Error('NO_PROXY_ATTACHED');
        if(mode==='attachProxy'&&sameFile(item.file,file))throw Error('PROXY_MATCHES_SOURCE');
        if(mode==='interpret'){
            if(before.offline)throw Error('FOOTAGE_OFFLINE');
            if(src.isStill&&(settings.loop!==undefined||settings.conformFrameRate!==undefined||settings.fieldSeparationType))throw Error('STILL_HAS_NO_TIMEBASE');
            if(!src.hasAlpha&&(settings.alphaMode||settings.invertAlpha!==undefined||settings.premulColor))throw Error('SOURCE_HAS_NO_ALPHA');
            if(settings.premulColor&&(settings.alphaMode||String(src.alphaMode).split('.').pop())!=='PREMULTIPLIED')throw Error('PREMULTIPLIED_ALPHA_REQUIRED');
            if(settings.alphaMode)changes.alphaMode=AlphaMode[settings.alphaMode];
            for(k in settings)if(settings.hasOwnProperty(k)&&k!=='alphaMode'){
                changes[k]=k==='fieldSeparationType'?FieldSeparationType[settings[k]]:settings[k];
            }
            for(k in changes)if(changes.hasOwnProperty(k)&&(changes[k]===undefined||safeField(src,k)===null))throw Error('INTERPRETATION_NOT_SUPPORTED');
        }
        return c.change({before:before,mode:mode,requested:settings,sourcePath:p.sourcePath,verifiedInput:p.expectedSha256},function(){
            if(mode==='attachProxy')item.setProxy(file);
            else if(mode==='clearProxy')item.setProxyToNone();
            else if(mode==='toggleProxy')item.useProxy=settings.enabled;
            else if(mode==='interpret'){
                for(k in changes)if(changes.hasOwnProperty(k)){
                    src[k]=changes[k];
                    if(k==='premulColor'){
                        for(var j=0;j<3;j++)if(Math.abs(src[k][j]-changes[k][j])>0.0001)throw Error('INTERPRETATION_UNVERIFIED');
                    }else if(typeof changes[k]==='number'?Math.abs(src[k]-changes[k])>0.0001:src[k]!=changes[k])throw Error('INTERPRETATION_UNVERIFIED');
                }
            }else item.replace(file);
            item=footage(c);
            var after=describeFootage(item);
            if(c.encode(before.usedIn)!==c.encode(after.usedIn))throw Error('FOOTAGE_USES_CHANGED');
            if(mode==='relink'||mode==='replace'){
                if(after.offline||!sameFile(item.file,file))throw Error('FOOTAGE_RELINK_UNVERIFIED');
                if(settings.allowFormatChange!==true&&(before.hasVideo!==after.hasVideo||before.hasAudio!==after.hasAudio||
                    before.width!==after.width||before.height!==after.height||Math.abs(before.frameRate-after.frameRate)>0.001||
                    Math.abs(before.duration-after.duration)>0.001||Math.abs(before.pixelAspect-after.pixelAspect)>0.0001))
                    throw Error('FOOTAGE_FORMAT_CHANGED_REVIEW_CHECKPOINT');
            }
            if(mode==='attachProxy'&&(!after.proxyEnabled||!sameFile(item.proxySource.file,file))||
               mode==='clearProxy'&&(after.proxyEnabled||after.proxy)||mode==='toggleProxy'&&after.proxyEnabled!==settings.enabled)
                throw Error('PROXY_CHANGE_UNVERIFIED');
            return {itemId:item.id,mode:mode,before:before,after:after,verifiedInput:p.expectedSha256};
        });
    };
    api.actions.importSequence=function(c){
        var p=c.input,first=new File(p.sources[0]),last=new File(p.sources[p.sources.length-1]),dest=folder(c.project,p.folderId);
        var opt=new ImportOptions(first),prior={};
        if(!first.exists||!last.exists||!opt.canImportAs(ImportAsType.FOOTAGE))throw Error('SEQUENCE_IMPORT_UNAVAILABLE');
        opt.importAs=ImportAsType.FOOTAGE;opt.sequence=true;opt.forceAlphabetical=false;
        for(var i=1;i<=c.project.numItems;i++)prior['id'+c.project.item(i).id]=true;
        return c.change({first:first.fsName,last:last.fsName,frames:p.sources.length,parentId:dest.id,frameRate:p.frameRate},function(){
            var item=c.project.importFile(opt);
            if(!(item instanceof FootageItem)||prior['id'+item.id]||item.mainSource.isStill||item.footageMissing||!sameFile(item.file,first))
                throw Error('IMAGE_SEQUENCE_UNVERIFIED');
            if(p.frameRate!==undefined)item.mainSource.conformFrameRate=p.frameRate;
            item.parentFolder=dest;
            var frames=Math.round(item.duration*item.frameRate);
            if(frames!==p.sources.length||item.parentFolder.id!==dest.id||p.frameRate!==undefined&&Math.abs(item.frameRate-p.frameRate)>.001)
                throw Error('SEQUENCE_FRAME_COUNT_OR_RATE_MISMATCH');
            return {itemId:item.id,frames:frames,footage:describeFootage(item)};
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
