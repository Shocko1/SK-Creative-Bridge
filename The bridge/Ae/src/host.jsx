function skAfterEffectsHost(action, input) {
    function encode(value) {
        if (value === null || value === undefined) return 'null';
        if (typeof value === 'number') return isFinite(value) ? String(value) : 'null';
        if (typeof value === 'boolean') return String(value);
        if (typeof value === 'string') {
            return '"' + value.replace(/[\x00-\x1f\\"]/g, function (c) {
                return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4);
            }) + '"';
        }
        var arr = value instanceof Array, elements = [], key;
        if (arr) {
            for (var i = 0; i < value.length; i++) elements.push(encode(value[i]));
        } else {
            for (key in value) if (value.hasOwnProperty(key)) elements.push(encode(key) + ':' + encode(value[key]));
        }
        return (arr ? '[' : '{') + elements.join(',') + (arr ? ']' : '}');
    }

    function currentPath() {
        return app.project && app.project.file ? app.project.file.fsName : '';
    }

    function documentInstance(){
        if(typeof $==='undefined'||!$.global.SK_AE)return null;
        var api=$.global.SK_AE;
        if(!app.project){api.instance=null;return null;}
        // AE invalidates native objects even when they remain reachable through $.global.
        // Keep primitive identity observations only, never an AE Project or Item wrapper.
        // This observes bridge opens/closes, empty intervals and identity changes.
        // A manual same-file reopen wholly between calls can reuse all these values.
        var revision=app.project.revision,rootId=app.project.rootFolder?app.project.rootFolder.id:null;
        if(!api.instance||api.rootId!==rootId||api.projectPath!==currentPath()||revision<api.revision){
            api.rootId=rootId;api.projectPath=currentPath();
            api.instance=String(new Date().getTime())+'-'+String(Math.random());
        }
        api.revision=revision;
        return api.instance;
    }

    function invalidateDocument(){
        if(typeof $!=='undefined'&&$.global.SK_AE)$.global.SK_AE.instance=null;
    }

    function samePath(left, right) {
        return left.toLowerCase() === right.toLowerCase();
    }

    function dirty() {
        try { return app.project && typeof app.project.dirty === 'boolean' ? app.project.dirty : null; }
        catch (ignored) { return null; }
    }

    function targetProject() {
        if (!currentPath() || !samePath(currentPath(), new File(input.projectPath).fsName))
            throw Error('PROJECT_TARGET_MISMATCH');
        if (input.documentInstance !== undefined && (!input.documentInstance || documentInstance() !== input.documentInstance))
            throw Error('PROJECT_INSTANCE_CHANGED');
        if (input.expectedRevision !== undefined && app.project.revision !== input.expectedRevision)
            throw Error('PROJECT_REVISION_MISMATCH');
        return app.project;
    }

    // A paused queue may report rendering=false. Read native per-item states
    // at each boundary and treat unrecognised/missing data as unverifiable.
    function queueState(project) {
        var unknown={state:'unknown',items:null},busy={state:'busy',items:null};
        try {
            if(app.isRenderEngine===true||app.isWatchFolder===true)return busy;
            if(app.isRenderEngine!==false||app.isWatchFolder!==false)return unknown;
            var q=project.renderQueue, n=q.numItems;
            if(q.rendering===true)return busy;
            if(q.rendering!==false||typeof n!=='number'||!(n>=0&&n<=10000)||n!==Math.floor(n))return unknown;
            for(var i=1;i<=n;i++){
                var row=q.item(i),status=row.status;
                if(status===undefined||status===null)return unknown;
                if(status===RQItemStatus.WILL_CONTINUE||status===RQItemStatus.QUEUED||
                    status===RQItemStatus.RENDERING||status===RQItemStatus.NEEDS_OUTPUT||row.render===true)return busy;
                if(row.render!==false||(status!==RQItemStatus.UNQUEUED&&status!==RQItemStatus.DONE&&
                    status!==RQItemStatus.USER_STOPPED&&status!==RQItemStatus.ERR_STOPPED))return unknown;
            }
            if(q.rendering!==false||q.numItems!==n||app.isRenderEngine!==false||app.isWatchFolder!==false)return unknown;
            return {state:'idle',items:n};
        } catch(unavailable){return unknown;}
    }

    function requireIdle(project,empty) {
        var q=queueState(project);
        if(q.state==='busy')throw Error('AE_RENDER_QUEUE_BUSY');
        if(q.state!=='idle')throw Error('AE_RENDER_QUEUE_UNKNOWN');
        if(empty&&q.items!==0)throw Error('EMPTY_EDITOR_REQUIRED');
    }

    function guardClose(project) {
        if(!input.documentInstance||input.documentInstance!==documentInstance()||
            typeof input.expectedRevision!=='number'||project.revision!==input.expectedRevision||dirty()===null)
            throw Error('PROJECT_IDENTITY_UNKNOWN');
        requireIdle(project,false);
    }

    function describe(comp) {
        return {
            id: comp.id, name: comp.name, width: comp.width, height: comp.height,
            duration: comp.duration, fps: comp.frameRate, pixelAspect:comp.pixelAspect, layers: comp.numLayers,
            dynamicLinkGUID:comp.dynamicLinkGUID||null,workArea:{start:comp.workAreaStart,duration:comp.workAreaDuration},
            renderer:comp.renderer,renderers:comp.renderers
        };
    }

    function composition(project) {
        var comp = project.itemByID(input.compId);
        if (!(comp instanceof CompItem)) throw Error('COMPOSITION_NOT_FOUND');
        return comp;
    }

    function layerById(comp,id) {
        for (var i = 1; i <= comp.numLayers; i++) if (comp.layer(i).id === id) return comp.layer(i);
        throw Error('LAYER_NOT_FOUND');
    }

    function keyframes(property) {
        var keys = [];
        if (property.numKeys > 2000) return null;
        for (var i = 1; i <= property.numKeys; i++)
            keys.push({at:property.keyTime(i),value:property.keyValue(i)});
        return keys;
    }

    function describeLayer(layer, includeTransform) {
        var parent = layer.parent;
        var matte = layer.trackMatteLayer;
        var camera = layer instanceof CameraLayer;
        var source = layer.source;
        var kind = 'other';
        if (camera) kind = 'camera';
        else if (layer.nullLayer) kind = 'null';
        else if (layer instanceof TextLayer) kind = 'text';
        else if (layer instanceof ShapeLayer) kind = 'shape';
        else if (source instanceof FootageItem) kind = 'footage';
        var result = {
            id:layer.id,index:layer.index,name:layer.name,start:layer.inPoint,end:layer.outPoint,startTime:layer.startTime,
            locked:layer.locked,enabled:layer.enabled,parentLayerId:parent ? parent.id : null,
            matteLayerId:matte ? matte.id : null,matteType:matte ? Number(layer.trackMatteType) : null,
            threeD:camera || layer.threeDLayer === true,
            kind:kind
        };
        if (source && source.file) result.sourcePath = source.file.fsName;
        if (layer.hasAudio) result.audioEnabled = layer.audioEnabled;
        if (!includeTransform) return result;
        result.transform = {};
        for (var key in skMotionTransformNames) {
            if (!skMotionTransformNames.hasOwnProperty(key)) continue;
            var property = skMotionProperty(layer,key);
            if (!property) continue;
            result.transform[key] = {
                value:property.value,keys:keyframes(property),keyCount:property.numKeys,expression:property.expressionEnabled === true,
                separated:property.isSeparationLeader && property.dimensionsSeparated
            };
        }
        return result;
    }

    function requireUnlocked(layer) {
        if (layer.locked) throw Error('LAYER_LOCKED');
    }

    function setParent(comp,layer) {
        var parent = input.parentLayerId === null ? null : layerById(comp,input.parentLayerId);
        for (var ancestor=parent; ancestor; ancestor=ancestor.parent)
            if (ancestor.id === layer.id) throw Error('LAYER_PARENT_CYCLE');
        if (input.preserveWorldTransform === false) {
            if (parent) layer.setParentWithJump(parent);
            else layer.setParentWithJump();
        } else layer.parent = parent;
        return {layer:describeLayer(layer,false)};
    }

    // ExtendScript does not expose the AVLayer prototype consistently for
    // text and vector layers. Both classes support modern track mattes and 3D.
    function mediaLayer(value) {
        return value instanceof AVLayer || (typeof ShapeLayer !== 'undefined' && value instanceof ShapeLayer) ||
            (typeof TextLayer !== 'undefined' && value instanceof TextLayer);
    }
    function setMatte(comp,layer) {
        if (!mediaLayer(layer)) throw Error('TRACK_MATTE_UNSUPPORTED');
        if (input.matteLayerId === null) layer.removeTrackMatte();
        else {
            var matte = layerById(comp,input.matteLayerId);
            if (!mediaLayer(matte)) throw Error('INVALID_MATTE_LAYER');
            for (var cursor=matte; cursor; cursor=cursor.trackMatteLayer)
                if (cursor.id === layer.id) throw Error('LAYER_MATTE_CYCLE');
            var types={alpha:TrackMatteType.ALPHA,alphaInverted:TrackMatteType.ALPHA_INVERTED,
                luma:TrackMatteType.LUMA,lumaInverted:TrackMatteType.LUMA_INVERTED};
            layer.setTrackMatte(matte,types[input.matteType]);
        }
        return {layer:describeLayer(layer,false)};
    }

    function effects(layer) {
        var effectGroup=layer.property('ADBE Effect Parade');
        if (!effectGroup) throw Error('EFFECTS_UNSUPPORTED_FOR_LAYER');
        return effectGroup;
    }

    // A native effect added successfully does not prove analysis completed.
    // Never invoke a command ID, dismiss a warning or start another render.
    function warpInfo(comp,layer) {
        var group=effects(layer),warp=null,controls=[],other=[],i,j;
        for(i=1;i<=group.numProperties;i++){
            var eff=group.property(i);
            if(eff.matchName==='ADBE SubspaceStabilizer'){
                if(warp)throw Error('AMBIGUOUS_STABILIZER');
                warp=eff;
            } else other.push(eff.matchName);
        }
        var source=layer.source, file=source instanceof FootageItem && source.file;
        var key={app:app.version,compId:comp.id,layerId:layer.id,sourceId:source?source.id:null,
          path:file?file.fsName:null,rate:comp.frameRate,duration:comp.duration,start:layer.startTime,
          sourceRate:source?source.frameRate:null,sourceDuration:source?source.duration:null,
          width:comp.width,height:comp.height,pixelAspect:comp.pixelAspect,stretch:layer.stretch,
          inPoint:layer.inPoint,outPoint:layer.outPoint,remapped:!!layer.timeRemapEnabled,
          proxy:source?!!source.useProxy:false,enabled:!!layer.enabled,effectsActive:!!layer.effectsActive,
          otherEffects:other,maskCount:layer.mask?layer.mask.numProperties:0,threeD:!!layer.threeDLayer,
          parentId:layer.parent?layer.parent.id:null,warpEnabled:!!(warp&&warp.enabled)};
        if(typeof skMotionProperty==='function'){
            key.transform=[];
            var names=['anchor','position','scale','rotation'];
            for(var n=0;n<names.length;n++){
                var channel=skMotionProperty(layer,names[n]);
                if(channel)key.transform.push([names[n],channel.value,channel.numKeys,!!channel.expressionEnabled]);
            }
        }
        if(warp){
            for(j=1;j<=warp.numProperties;j++){
                var p=warp.property(j);
                if(!p)continue;
                var c={id:p.matchName,label:p.name,index:j};
                try{if(supportedControl(p)){
                    var value=p.value;
                    if(typeof value==='number'||typeof value==='boolean')c.value=value;
                    c.keys=p.numKeys;c.expression=!!p.expressionEnabled;
                    if(p.hasMin)c.min=p.minValue;
                    if(p.hasMax)c.max=p.maxValue;
                }}catch(inaccessible){c.unavailable=true;}
                controls.push(c);
            }
        }
        return {revision:app.project.revision,compId:comp.id,layerId:layer.id,stabilization:{
          state:warp?'unverified':'missing',analysisVerified:false,layerCount:comp.numLayers,viewerActive:app.project.activeItem===comp,
          effectIndex:warp?warp.propertyIndex:null,controls:controls,target:key}};
    }

    function startWarp(comp,layer) {
        if(!(layer instanceof AVLayer)||!(layer.source instanceof FootageItem)||!layer.source.file||
            layer.source.footageMissing||!layer.source.file.exists||layer.source.mainSource.isStill||
            layer.source.useProxy||!layer.hasVideo||layer.width!==comp.width||layer.height!==comp.height||
            layer.threeDLayer||layer.parent||!layer.enabled||!layer.effectsActive||layer.timeRemapEnabled||
            layer.stretch!==100||layer.outPoint-layer.inPoint<5*comp.frameDuration||
            Math.abs(layer.source.frameRate-comp.frameRate)>.001||Math.abs(layer.source.pixelAspect-comp.pixelAspect)>.0001)
            throw Error('STABILIZER_REQUIRES_UNMODIFIED_MATCHING_FOOTAGE');
        var group=effects(layer),match='ADBE SubspaceStabilizer';
        if(group.property(match))throw Error('STABILIZER_ALREADY_PRESENT');
        if(group.numProperties||layer.property('ADBE Mask Parade').numProperties)throw Error('STABILIZER_ISOLATE_LAYER_FIRST');
        if(!group.canAddProperty(match))throw Error('STABILIZER_NOT_AVAILABLE');
        if(input.phase==='preview')return {preview:true,change:'add-native-stabilizer',revision:app.project.revision};
        if(dirty()!==false)throw Error('SAVE_STABILIZER_PROJECT_FIRST');
        return withUndo('SK native stabilization',function(){
            if(input.openViewer===true)comp.openInViewer();
            var effect=group.addProperty(match);
            if(!effect||effect.matchName!==match)throw Error('STABILIZER_NOT_ADDED');
            var requested=input.settings||{},names=['result','smoothness','method','framing'],ids=['0019','0020','0028','0022'];
            for(var n=0;n<names.length;n++){
                var v=requested[names[n]];
                if(v===undefined)continue;
                var p=effect.property(match+'-'+ids[n]);
                if(!p||!supportedControl(p))throw Error('STABILIZER_CONTROL_UNAVAILABLE');
                if(Math.abs(p.value-v)>.0001)p.setValue(v);
                if(Math.abs(p.value-v)>.0001)throw Error('STABILIZER_CONTROL_UNVERIFIED');
            }
            var result=warpInfo(comp,layer);
            result.effectAdded=true;
            return result;
        });
    }

    function cameraTrackStatus(comp,layer) {
        var effect=effects(layer).property('ADBE 3D Tracker');
        var error=effect && effect.property('ADBE 3D Tracker-0311');
        var method=effect && effect.property('ADBE 3D Tracker-0313');
        // Adobe exposes the solved error as a display label, not a readable property value.
        var channels=null;
        if(effect&&action==='cameraTrackStatus'&&effect.numProperties){
            channels={total:effect.numProperties,controls:[],threeD:[],opaque:[]};
            // A solve label and point data are different artifacts. Report only native
            // controls that really exist, never interpret arbitrary 3D values as tracks.
            for(var n=1;n<=effect.numProperties&&n<=160;n++){
                var prop=effect.property(n);
                if(!prop)continue;
                var row={matchName:prop.matchName,label:String(prop.name).slice(0,120)};
                try{
                    row.type=String(prop.propertyValueType);
                    if(prop.propertyValueType===PropertyValueType.ThreeD||prop.propertyValueType===PropertyValueType.ThreeD_SPATIAL){
                        var point=prop.value;
                        if(point instanceof Array&&point.length===3)channels.threeD.push({id:prop.matchName,value:point,keys:prop.numKeys});
                    }else if(prop.propertyValueType===PropertyValueType.CUSTOM_VALUE)channels.opaque.push(prop.matchName);
                }catch(unreadable){row.unreadable=true;}
                channels.controls.push(row);
            }
        }
        var label=error ? error.name : null;
        var placeholder=label && label.indexOf('%')>=0;
        var match=label && !placeholder && label.match(/[0-9]+[.,][0-9]+/);
        var state=effect ? (placeholder?'unverified':'unsolved') : 'missing';
        if (match) state='solved';
        return {
            projectPath:currentPath(),compId:comp.id,layerId:layer.id,revision:app.project.revision,
            trackerChannels:channels,tracking:{state:state,
                averageErrorPixels:match ? Number(match[0].replace(',','.')) : null,
                averageErrorLabel:label,methodLabel:method ? method.name : null}
        };
    }

    function startCameraTrack(comp,layer) {
        if (!(layer instanceof AVLayer) || !layer.hasVideo || !layer.enabled || layer.threeDLayer ||
            layer.nullLayer || !layer.source || (layer.source instanceof FootageItem && layer.source.mainSource.isStill))
            throw Error('AE_CAMERA_TRACK_FOOTAGE_REQUIRED');
        var prior=cameraTrackStatus(comp,layer);
        if (prior.tracking.state === 'solved') return prior;
        if (prior.tracking.state !== 'missing') throw Error('AE_CAMERA_TRACKER_ALREADY_PRESENT');
        if (layer.width !== comp.width || layer.height !== comp.height || layer.source.pixelAspect !== comp.pixelAspect)
            throw Error('AE_CAMERA_TRACK_DIMENSIONS_MISMATCH');

        var command=app.findMenuCommandId('Track Camera');
        if (!command) throw Error('AE_CAMERA_TRACK_COMMAND_UNAVAILABLE');
        var selected=comp.selectedLayers;
        var selection=[];
        for (var i=0; i<selected.length; i++) selection.push(selected[i].id);
        try {
            comp.openInViewer();
            for (var j=0; j<selected.length; j++) selected[j].selected=false;
            layer.selected=true;
            app.executeCommand(command);
            var result=cameraTrackStatus(comp,layer);
            if (result.tracking.state === 'missing') throw Error('AE_CAMERA_TRACKER_NOT_ADDED');
            result.previousSelection=selection;
            return result;
        } catch (error) {
            restoreCameraSelection(comp,layer,selection);
            throw error;
        }
    }

    function restoreCameraSelection(comp,layer,selection) {
        var current=comp.selectedLayers;
        if (current.length !== 1 || current[0].id !== layer.id) return;
        layer.selected=false;
        var selected={};
        for (var i=0; i<selection.length; i++) selected[selection[i]]=true;
        for (var j=1; j<=comp.numLayers; j++) {
            var candidate=comp.layer(j);
            if (selected[candidate.id]) candidate.selected=true;
        }
    }

    function supportedControl(property) {
        var t = property.propertyValueType;
        return t === PropertyValueType.OneD || t === PropertyValueType.TwoD || t === PropertyValueType.TwoD_SPATIAL ||
            t === PropertyValueType.ThreeD || t === PropertyValueType.ThreeD_SPATIAL || t === PropertyValueType.COLOR;
    }

    function describeControl(property) {
        var supported = supportedControl(property);
        var data = {index:property.propertyIndex,matchName:property.matchName,name:property.name,supported:supported};
        if (supported) {
            data.value = property.value;
            data.keys = keyframes(property);
            data.keyCount = property.numKeys;
            data.expressionEnabled = property.expressionEnabled === true;
            data.canVaryOverTime = property.canVaryOverTime;
            if (property.hasMin) data.min=property.minValue;
            if (property.hasMax) data.max=property.maxValue;
        }
        return data;
    }

    function describeEffect(effect) {
        var properties=[];
        for (var i=1; i<=effect.numProperties; i++) properties.push(describeControl(effect.property(i)));
        return {index:effect.propertyIndex,matchName:effect.matchName,name:effect.name,enabled:effect.enabled,properties:properties};
    }

    function requireWritableProperty(property,animated) {
        if (!property || property.expressionEnabled || (property.isSeparationLeader && property.dimensionsSeparated))
            throw Error('PROPERTY_UNSUPPORTED');
        if (animated && !property.canVaryOverTime) throw Error('PROPERTY_NOT_ANIMATABLE');
        if (!animated && property.numKeys > 0) throw Error('PROPERTY_ALREADY_ANIMATED');
    }

    function checkValue(property,next) {
        var current=property.value;
        if ((current instanceof Array && (!(next instanceof Array) || next.length !== current.length)) ||
            (!(current instanceof Array) && typeof next !== 'number')) throw Error('PROPERTY_VALUE_MISMATCH');
        var list=next instanceof Array ? next : [next];
        var color=property.propertyValueType === PropertyValueType.COLOR;
        for (var i=0; i<list.length; i++)
            if ((color && (list[i] < 0 || list[i] > 1)) ||
                (property.hasMin && list[i] < property.minValue) || (property.hasMax && list[i] > property.maxValue))
                throw Error('PROPERTY_VALUE_OUT_OF_RANGE');
    }

    function checkFrames(property,values,duration) {
        for (var v=0;v<values.length;v++) {
            if (values[v].at < 0 || values[v].at >= duration) throw Error('TIME_OUTSIDE_COMPOSITION');
            checkValue(property,values[v].value);
        }
    }

    function applyValues(property,values,animated) {
        if (!animated) { property.setValue(values); return; }
        for (var i=0; i<values.length; i++) property.setValueAtTime(values[i].at,values[i].value);
    }

    function setEffectControl(comp,layer) {
        var effect=effects(layer).property(input.effectIndex);
        if (!effect || effect.matchName !== input.effectMatchName || effect.name !== input.effectName)
            throw Error('EFFECT_TARGET_MISMATCH');
        var property=effect.property(input.parameterIndex);
        if (!property || property.matchName !== input.parameterMatchName) throw Error('EFFECT_PARAMETER_TARGET_MISMATCH');
        if (!supportedControl(property)) throw Error('EFFECT_PARAMETER_UNSUPPORTED');
        requireWritableProperty(property,input.keyframes);
        if (input.keyframes) checkFrames(property,input.value,comp.duration);
        else checkValue(property,input.value);
        return withUndo('SK effect control',function(){
            applyValues(property,input.value,input.keyframes);
            return {effect:describeEffect(effect),property:describeControl(property)};
        });
    }

    function withUndo(name, callback) {
        app.beginUndoGroup(name);
        try { return callback(); } finally { app.endUndoGroup(); }
    }

    function describeItem(item) {
        var folder = item instanceof FolderItem;
        var comp = item instanceof CompItem;
        var footage = item instanceof FootageItem;
        var file = footage && item.file;
        var parent = item.parentFolder;
        var kind = 'other';
        if (folder) kind = 'folder';
        else if (comp) kind = 'composition';
        else if (footage) kind = file ? 'footage' : 'generatedFootage';
        return {
            id:item.id, name:item.name, parentId:parent && parent.id,
            kind:kind,
            sourcePath:file ? file.fsName : null, offline:footage ? item.footageMissing === true : null
        };
    }

    function projectItems(project) {
        var items = [], count = project.numItems;
        for (var i = input.offset + 1; i <= count && items.length < input.limit; i++) {
            items.push(describeItem(project.item(i)));
        }
        var end = input.offset + items.length;
        return {projectPath:currentPath(), revision:project.revision, rootFolderId:project.rootFolder.id,
            items:items, totalItems:count, nextOffset:end < count ? end : null};
    }

    function importMedia(project) {
        var folder = input.folderId === undefined ? project.rootFolder :
            (input.folderId === project.rootFolder.id ? project.rootFolder : project.itemByID(input.folderId));
        if (!(folder instanceof FolderItem)) throw Error('IMPORT_FOLDER_NOT_FOUND');
        var rows = {}, results = [], pending = [];
        for (var i = 1; i <= project.numItems; i++) {
            var item = project.item(i);
            if (!(item instanceof FootageItem) || !item.file || item.parentFolder.id !== folder.id) continue;
            var key = 'file-' + item.file.fsName.toLowerCase();
            if (!rows[key]) rows[key] = [];
            rows[key].push(describeItem(item));
        }
        for (var j = 0; j < input.sources.length; j++) {
            var destination = new File(input.sources[j]);
            if (!destination.exists) throw Error('SOURCE_FOOTAGE_MISSING');
            var existing = rows['file-' + destination.fsName.toLowerCase()];
            var row = {path:destination.fsName, status:existing ? 'existing' : 'pending', items:existing || []};
            results.push(row);
            if (existing) continue;
            var options = new ImportOptions(destination);
            if (!options.canImportAs(ImportAsType.FOOTAGE)) {
                row.status = 'failed';
                row.code = 'FOOTAGE_FORMAT_UNSUPPORTED';
                continue;
            }
            options.importAs = ImportAsType.FOOTAGE;
            options.sequence = false;
            pending.push({options:options,row:row});
        }
        return withUndo('SK import media', function () {
            var imported = 0, failed = 0;
            for (var k = 0; k < pending.length; k++) {
                var job = pending[k];
                try {
                    var created = project.importFile(job.options);
                    if (!(created instanceof FootageItem) || !created.file ||
                        !samePath(created.file.fsName,job.row.path)) throw Error('IMPORT_NOT_VERIFIED');
                    created.parentFolder = folder;
                    if (created.parentFolder.id !== folder.id) throw Error('IMPORT_FOLDER_NOT_VERIFIED');
                    job.row.items.push(describeItem(created));
                    job.row.status = 'imported';
                    imported++;
                } catch (error) {
                    job.row.status = 'failed';
                    job.row.code = String(error.message || error);
                }
            }
            for (var m = 0; m < results.length; m++) if (results[m].status === 'failed') failed++;
            return {projectPath:currentPath(),revision:project.revision,items:results,imported:imported,
                failed:failed,partial:failed > 0};
        });
    }

    function footageRemovalPreview(project) {
        var targets = {}, results = [], expressionLocation = null, scannedProperties = 0;
        for (var i = 0; i < input.itemIds.length; i++) {
            var item = project.itemByID(input.itemIds[i]);
            if (!(item instanceof FootageItem) || !item.file) throw Error('FILE_FOOTAGE_ITEM_NOT_FOUND');
            var row = describeItem(item);
            row.references = [];
            var usedIn = item.usedIn;
            if (!(usedIn instanceof Array)) throw Error('FOOTAGE_USAGE_UNAVAILABLE');
            for (var j = 0; j < usedIn.length; j++) {
                row.references.push({kind:'composition',compId:usedIn[j].id,compName:usedIn[j].name});
            }
            targets['id-' + item.id] = row;
            results.push(row);
        }

        function addReference(source,kind,comp,layer) {
            var reference = source && targets['id-' + source.id];
            if (reference) reference.references.push({kind:kind,compId:comp.id,compName:comp.name,layerId:layer.id});
        }

        function inspectProperty(property,comp,layer) {
            if (!property) return;
            if (++scannedProperties > 200000) throw Error('FOOTAGE_DEPENDENCY_SCAN_LIMIT');
            if (property.canSetAlternateSource) addReference(property.alternateSource,'mediaReplacement',comp,layer);
            if (!expressionLocation && property.canSetExpression && property.expression) {
                expressionLocation = {compId:comp.id,compName:comp.name,layerId:layer.id};
            }
            for (var i = 1; i <= property.numProperties; i++) inspectProperty(property.property(i),comp,layer);
        }

        // The layer's indexed children omit several named property groups.
        var named = typeof $ !== 'undefined' && $.global.SK_AE ? $.global.SK_AE.named : ['ADBE Transform Group','ADBE Time Remapping','ADBE Text Properties',
            'ADBE Root Vectors Group','ADBE Camera Options Group','ADBE Light Options Group',
            'ADBE Material Options Group','ADBE Geometry Options Group','ADBE Audio Group','ADBE Layer Styles',
            'ADBE Extrsn Options Group','ADBE Plane Options Group','ADBE Layer Overrides'];
        for (var p = 1; p <= project.numItems; p++) {
            var comp = project.item(p);
            if (!(comp instanceof CompItem)) continue;
            for (var l = 1; l <= comp.numLayers; l++) {
                var layer = comp.layer(l);
                addReference(layer.source,'layer',comp,layer);
                inspectProperty(layer,comp,layer);
                for (var n = 0; n < named.length; n++) inspectProperty(layer.property(named[n]),comp,layer);
            }
        }

        var removable = true;
        for (var index = 0; index < results.length; index++) {
            var entry = results[index];
            entry.removable = entry.references.length === 0 && !expressionLocation;
            if (!entry.removable) removable = false;
        }
        return {projectPath:currentPath(),revision:project.revision,items:results,removable:removable,
            expressionLocation:expressionLocation};
    }

    function removeFootage(project) {
        var preview = footageRemovalPreview(project);
        if (!preview.removable) throw Error(preview.expressionLocation ? 'FOOTAGE_EXPRESSION_DEPENDENCIES_UNVERIFIED' : 'FOOTAGE_IN_USE');
        return withUndo('SK remove unused footage references', function () {
            for (var i = 0; i < input.itemIds.length; i++) project.itemByID(input.itemIds[i]).remove();
            var removed = {};
            for (var j = 0; j < input.itemIds.length; j++) removed['id-' + input.itemIds[j]] = true;
            for (var k = 1; k <= project.numItems; k++) {
                if (removed['id-' + project.item(k).id]) throw Error('FOOTAGE_REMOVAL_NOT_VERIFIED');
            }
            return {projectPath:currentPath(),revision:project.revision,removed:preview.items};
        });
    }

    function dispatch() {
        var project = app.project;
        if (action === 'state') {
            var observedQueue=queueState(project);
            return {appVersion:app.version, projectPath:currentPath(), items:project ? project.numItems : 0,
                renderQueueState:observedQueue.state,renderQueueItems:observedQueue.items,
                compId:project&&project.activeItem instanceof CompItem?project.activeItem.id:null,
                documentInstance:documentInstance(),
                dirty:dirty(), revision:project && typeof project.revision === 'number' ? project.revision : null,
                fileAccess:app.preferences.getPrefAsLong('Main Pref Section v2','Pref_SCRIPTING_FILE_NETWORK_SECURITY') === 1};
        }
        if(action==='retireEmptyTest'){
            if(!project || currentPath() || project.numItems!==0 || dirty()!==false ||
                project.revision!==input.expectedRevision || !input.documentInstance ||
                documentInstance()!==input.documentInstance ||
                typeof app.quit!=='function') throw Error('EMPTY_EDITOR_REQUIRED');
            requireIdle(project,true);
            app.quit();
            return {requested:true};
        }
        if (action === 'closeTest') {
            project=targetProject();
            guardClose(project);
            invalidateDocument();
            if(project.close(CloseOptions.DO_NOT_SAVE_CHANGES)===false||currentPath())throw Error('AE_CLOSE_FAILED');
            if (!app.project) app.newProject();
            return {projectPath:currentPath()};
        }
        if (action === 'createEmpty') {
            if (project && (currentPath() || project.numItems !== 0 || dirty() !== false))
                throw Error('CLOSE_EXISTING_AE_PROJECT_FIRST');
            var draft = new File(input.projectPath);
            if (draft.exists) throw Error('OUTPUT_ALREADY_EXISTS');
            invalidateDocument();
            app.newProject();
            app.project.save(draft);
            if (!draft.exists || !samePath(currentPath(),draft.fsName) || dirty() !== false)
                throw Error('AE_DRAFT_PROJECT_UNVERIFIED');
            return {projectPath:currentPath()};
        }
        if (action === 'activateCreatedProject') {
            project=targetProject();
            var destination=new File(input.destinationPath);
            if (!destination.exists || project.numItems !== 0 || dirty() !== false)
                throw Error('AE_DRAFT_PROJECT_CHANGED');
            invalidateDocument();
            if (project.close(CloseOptions.DO_NOT_SAVE_CHANGES) === false) throw Error('AE_CLOSE_FAILED');
            app.open(destination);
            if (!samePath(currentPath(),destination.fsName)) throw Error('PROJECT_OPEN_UNVERIFIED');
            return {projectPath:currentPath(),items:app.project.numItems,dirty:dirty(),revision:app.project.revision};
        }
        if (action === 'open') {
            var file = new File(input.projectPath);
            if (!file.exists) throw Error('PROJECT_NOT_FOUND');
            if (currentPath() && samePath(currentPath(),file.fsName)) return {projectPath:currentPath(), alreadyOpen:true};
            if (project && (currentPath() || project.numItems > 0 || dirty() === true))
                throw Error('CLOSE_EXISTING_AE_PROJECT_FIRST');
            invalidateDocument();
            app.open(file);
            if (!samePath(currentPath(),file.fsName)) throw Error('PROJECT_OPEN_UNVERIFIED');
            return {projectPath:currentPath(), alreadyOpen:false};
        }

        project = targetProject();
        if (typeof $ !== 'undefined' && $.global.SK_AE && $.global.SK_AE.actions.hasOwnProperty(action)) {
            return $.global.SK_AE.dispatch(action,{
                input:input, project:project, currentPath:currentPath, composition:composition,
                describe:describe, describeItem:describeItem, describeLayer:describeLayer, layerById:layerById,
                withUndo:withUndo, requireUnlocked:requireUnlocked, requireWritableProperty:requireWritableProperty,
                checkValue:checkValue, supportedControl:supportedControl, encode:encode, targetProject:targetProject
            });
        }
        if (action === 'items') return projectItems(project);
        if (action === 'verifyImportedFolder') {
            var parent=project.itemByID(input.folderId);
            if (!(parent instanceof FolderItem)) throw Error('IMPORTED_FOLDER_NOT_FOUND');
            for (var id=0;id<input.compIds.length;id++){
                var child=project.itemByID(input.compIds[id]);
                if(!(child instanceof CompItem))throw Error('IMPORTED_COMPOSITION_NOT_FOUND');
                var ancestor=child.parentFolder;
                while(ancestor&&ancestor.id!==parent.id)ancestor=ancestor.parentFolder;
                if(!ancestor)throw Error('IMPORTED_FOLDER_CHANGED');
            }
            return {verified:true};
        }
        if (action === 'importMedia') return importMedia(project);
        if (action === 'previewRemoveFootage') return footageRemovalPreview(project);
        if (action === 'removeFootage') return removeFootage(project);
        if (action === 'save'||action==='saveForClose') {
            if(action==='saveForClose')guardClose(project);
            var priorRevision=project.revision, priorDirty=dirty(), outcome=project.save(), savedFile=new File(input.projectPath);
            if (outcome === false || !savedFile.exists || !(savedFile.length > 0) ||
                dirty() !== false || !samePath(currentPath(),savedFile.fsName) || project.revision !== priorRevision)
                throw Error('AE_PROJECT_SAVE_UNVERIFIED');
            var saved={projectPath:currentPath(),dirty:false,revision:project.revision,priorDirty:priorDirty,bytes:savedFile.length};
            if(action==='saveForClose'){
                if(documentInstance()!==input.documentInstance)throw Error('PROJECT_INSTANCE_CHANGED');
                saved.documentInstance=input.documentInstance;
                saved.modified=savedFile.modified&&savedFile.modified.getTime();
                if(typeof saved.modified!=='number'||!isFinite(saved.modified))throw Error('AE_PROJECT_SAVE_UNVERIFIED');
            }
            return saved;
        }
        if(action==='closeSaved'){
            if(!input.documentInstance||documentInstance()!==input.documentInstance||dirty()!==false)
                throw Error('PROJECT_CHANGED_AFTER_SAVE');
            var savedTarget=new File(input.projectPath);
            if(!savedTarget.exists||!savedTarget.modified||savedTarget.length!==input.bytes||
                savedTarget.modified.getTime()!==input.modified)throw Error('AE_PROJECT_FILE_CHANGED');
            guardClose(project);
            invalidateDocument();
            if(project.close(CloseOptions.DO_NOT_SAVE_CHANGES)===false||currentPath())throw Error('AE_CLOSE_FAILED');
            if(!app.project)app.newProject();
            return {closed:true};
        }
        if (action === 'compositions') {
            var comps = [];
            for (var i = 1; i <= project.numItems; i++)
                if (project.item(i) instanceof CompItem) comps.push(describe(project.item(i)));
            return {projectPath:currentPath(), compositions:comps};
        }
        if (action === 'effectCatalog') {
            var installed=app.effects, matches=[], query=(input.query || '').toLowerCase(), total=0, offset=input.offset||0, limit=input.limit||100;
            if (!installed) throw Error('EFFECT_CATALOG_UNAVAILABLE');
            for (var k=0; k<installed.length; k++) {
                var found=installed[k];
                if ((found.displayName+' '+found.matchName+' '+found.category).toLowerCase().indexOf(query)<0) continue;
                if (total++ < offset || matches.length >= limit) continue;
                matches.push({name:found.displayName,matchName:found.matchName,category:found.category,version:found.version});
            }
            return {effects:matches,revision:project.revision,total:total,truncated:total>offset+limit,nextOffset:total>offset+limit?offset+limit:null};
        }
        if (action === 'addComposition') {
            var spec = input.composition;
            return withUndo('SK add composition', function () {
                var added=project.items.addComp(spec.name,spec.width,spec.height,spec.pixelAspect,spec.duration,spec.fps);
                if(spec.workArea) {
                    added.workAreaDuration=spec.workArea.duration;added.workAreaStart=spec.workArea.start;
                    if(Math.abs(added.workAreaStart-spec.workArea.start)>1e-5||Math.abs(added.workAreaDuration-spec.workArea.duration)>1e-5)
                        throw Error('WORK_AREA_UNVERIFIED');
                }
                return {composition:describe(added)};
            });
        }

        var comp = composition(project);
        if (action === 'composition') {
            var layers = [];
            for (var j = 1; j <= comp.numLayers; j++) layers.push(describeLayer(comp.layer(j),false));
            return {composition:describe(comp), layers:layers};
        }
        if (action === 'addLayers') {
            for (var n = 0; n < input.layers.length; n++) {
                // AE rounds some frame-aligned durations to its internal time base.
                if (input.layers[n].end > comp.duration+0.00001) throw Error('LAYER_OUTSIDE_COMPOSITION');
                if (input.layers[n].end > comp.duration) input.layers[n].end=comp.duration;
            }
            return withUndo('SK add layers', function () {
                return {layerIds:addMotionLayers(comp,input.layers,false,[]), composition:describe(comp)};
            });
        }
        if (action === 'preview') {
            var previewFile = new File(input.outputPath);
            if (previewFile.exists) throw Error('OUTPUT_ALREADY_EXISTS');
            if (input.at < 0 || input.at >= comp.duration) throw Error('TIME_OUTSIDE_COMPOSITION');
            var priorTime=comp.time, res=comp.resolutionFactor, selected=(comp.selectedLayers||[]).slice(0);
            if (!res || res.length!==2 || !(res[0]>0 && res[1]>0)) throw Error('PREVIEW_RESOLUTION_UNKNOWN');
            var resolution=[res[0],res[1]], priorDirty=dirty(), wanted={}, s;
            for (s=0;s<selected.length;s++) wanted['id-'+selected[s].id]=true;
            try {
                // Even assigning the current resolution can dirty a saved AE project.
                if (resolution[0]!==1 || resolution[1]!==1) comp.resolutionFactor=[1,1];
                comp.saveFrameToPng(input.at,previewFile);
            } finally {
                try {
                    var now=comp.resolutionFactor;
                    if (!now || now[0]!==resolution[0] || now[1]!==resolution[1])
                        comp.resolutionFactor=resolution;
                } finally {
                    try {
                        if (comp.time!==priorTime) comp.time=priorTime;
                    } finally {
                        var selectionNow=(comp.selectedLayers||[]).slice(0), stillSelected={};
                        for (s=0;s<selectionNow.length;s++) {
                            var key='id-'+selectionNow[s].id;
                            if (wanted[key]) stillSelected[key]=true;
                            else selectionNow[s].selected=false;
                        }
                        for (s=0;s<selected.length;s++)
                            if (!stillSelected['id-'+selected[s].id]) selected[s].selected=true;
                    }
                }
            }
            var preview={outputPath:previewFile.fsName, composition:describe(comp), at:input.at,
                priorDirty:priorDirty, dirty:dirty(), scaled:resolution[0]!==1 || resolution[1]!==1};
            if (priorDirty===false && preview.dirty===true) preview.warning='AE_PREVIEW_CHANGED_DIRTY_STATE';
            return preview;
        }
        if (action === 'queueInMediaEncoder') {
            var gate=input._skQueueProof;
            if (!gate || gate.mode!=='enqueue-only' || gate.hostVersion!==String(app.version) ||
                !gate.sessionId || !gate.encoderPid || !gate.me || !gate.ae || gate.compId!==comp.id ||
                gate.revision!==project.revision || gate.document!==documentInstance() || input.startQueue!==false)
                throw Error('AE_TO_AME_REQUIRES_VERIFIED_PAIR');
            if (dirty() !== false) throw Error('SAVED_PROJECT_REQUIRED_FOR_RENDER');
            var queue=project.renderQueue, dest=new File(input.destinationPath), row, accepted;
            if (dest.exists) throw Error('OUTPUT_ALREADY_EXISTS');
            if (typeof queue.queueInAME !== 'function') throw Error('AE_TO_AME_UNAVAILABLE');
            if (queue.rendering || queue.canQueueInAME) throw Error('AE_RENDER_QUEUE_ALREADY_HAS_READY_ITEMS');
            var priorCount=queue.numItems;
            try {
                row=queue.items.add(comp);
                row.outputModule(1).file=dest;
                if (!queue.canQueueInAME) throw Error('AE_TO_AME_ITEM_NOT_QUEUED');
                accepted=queue.queueInAME(false);
                if (accepted === false) throw Error('AE_TO_AME_HANDOFF_REFUSED');
            } finally {
                if (row) {
                    row.remove();
                    if (queue.numItems !== priorCount) throw Error('AE_QUEUE_RESTORE_FAILED');
                    if (dirty() === true) project.save();
                }
            }
            return {composition:describe(comp),projectPath:currentPath(),requestedOutputPath:dest.fsName,
                handoff:'requested',jobId:null,queueStartRequested:false};
        }
        if (action === 'renderTarget') {
            if (dirty() !== false) throw Error('SAVED_PROJECT_REQUIRED_FOR_RENDER');
            var duplicates=false,media=[],matchingRows=[],selectedRow=null,first=0,seen={},queue=project.renderQueue;
            for (var m = 1; m <= project.numItems; m++) {
                var item = project.item(m);
                if (item instanceof CompItem && item.id !== comp.id && String(item.name).toLowerCase() === String(comp.name).toLowerCase())
                    duplicates=true;
                if (item instanceof FootageItem && item.file) {
                    if (item.footageMissing || !item.file.exists) throw Error('MISSING_RENDER_MEDIA');
                    if (!seen['$'+item.file.fsName])media.push(item.file.fsName);
                    seen['$'+item.file.fsName]=true;
                }
                if (item.useProxy && item.proxySource && item.proxySource.file) {
                    if(!item.proxySource.file.exists)throw Error('MISSING_RENDER_PROXY');
                    if (!seen['$'+item.proxySource.file.fsName])media.push(item.proxySource.file.fsName);
                    seen['$'+item.proxySource.file.fsName]=true;
                }
            }
            for(var qi=1;qi<=queue.numItems;qi++){
                var qr=queue.item(qi);
                if(qr.comp.id===comp.id && qr.numOutputModules===1)matchingRows.push(qi);
            }
            if(input.queueIndex!==undefined){
                if(input.queueIndex<1||input.queueIndex>queue.numItems||queue.item(input.queueIndex).comp.id!==comp.id||
                    queue.item(input.queueIndex).numOutputModules!==1)throw Error('RENDER_QUEUE_TARGET_MISMATCH');
                selectedRow=input.queueIndex;
            }else if(duplicates&&matchingRows.length===1)selectedRow=matchingRows[0];
            try{first=comp.displayStartFrame;}catch(ignore){}
            if(typeof first!=='number')first=Math.round(comp.displayStartTime*comp.frameRate);
            var proof={composition:describe(comp),appVersion:app.version,projectPath:currentPath(),revision:project.revision,
                ambiguous:duplicates,queueIndex:selectedRow,media:media,displayStartFrame:first};
            if(selectedRow!==null){
                proof.renderTemplates=queue.item(selectedRow).templates;
                proof.outputModules=queue.item(selectedRow).outputModule(1).templates;
            }
            return proof;
        }

        var layer = layerById(comp,input.layerId);
        if (action === 'layer') return {layer:describeLayer(layer,true)};
        if (action === 'stabilizationStatus') return warpInfo(comp,layer);
        if (action === 'cameraTrackStatus') return cameraTrackStatus(comp,layer);
        if (action === 'restoreCameraTrackSelection') {
            restoreCameraSelection(comp,layer,input.previousSelection);
            return {};
        }
        if (action === 'effects') {
            var group=effects(layer), list=[];
            for (var e=1;e<=group.numProperties;e++) list.push(describeEffect(group.property(e)));
            return {effects:list,layerId:layer.id};
        }
        requireUnlocked(layer);
        if (action === 'stabilizeLayer') return startWarp(comp,layer);
        if (action === 'trackCamera') return startCameraTrack(comp,layer);
        if (action === 'setParent') return withUndo('SK parent layer',function(){ return setParent(comp,layer); });
        if (action === 'setTrackMatte') return withUndo('SK track matte',function(){ return setMatte(comp,layer); });
        if (action === 'setThreeD') {
            if (!mediaLayer(layer)) throw Error('LAYER_3D_MODE_UNSUPPORTED');
            return withUndo('SK layer 3D mode',function(){
                layer.threeDLayer=input.threeD;
                return {layer:describeLayer(layer,false)};
            });
        }
        if (action === 'addEffect') {
            var match=input.matchName, effectGroup=effects(layer);
            if (match === 'ADBE 3D Tracker') throw Error('USE_TRACK_CAMERA_ACTION');
            if (match === 'ADBE SubspaceStabilizer')
                throw Error('INTERACTIVE_ANALYSIS_EFFECT_UNSUPPORTED');
            if (!effectGroup.canAddProperty(match)) throw Error('EFFECT_UNSUPPORTED');
            return withUndo('SK add effect',function(){
                var effect=effectGroup.addProperty(match);
                if (input.name) effect.name=input.name;
                return {effect:describeEffect(effect),layerId:layer.id};
            });
        }
        if (action === 'setEffectControl') return setEffectControl(comp,layer);
        if (action === 'setTransform') {
            var names = [], key, property, values;
            for (key in input.values) {
                if (!input.values.hasOwnProperty(key)) continue;
                property = skMotionProperty(layer,key);
                requireWritableProperty(property,input.keyframes);
                values = input.values[key];
                if (input.keyframes) checkFrames(property,values,comp.duration);
                else checkValue(property,values);
                names.push(key);
            }
            return withUndo('SK layer transform', function () {
                for (var l=0;l<names.length;l++) {
                    key=names[l];
                    applyValues(skMotionProperty(layer,key),input.values[key],input.keyframes);
                }
                return {layer:describeLayer(layer,true)};
            });
        }
        throw Error('UNKNOWN_HOST_ACTION');
    }

    try { return encode({status:'success', result:dispatch()}); }
    catch (error) { return encode({status:'error',code:String(error.message||error),line:error.line||null,
        file:error.fileName?String(error.fileName).split(/[\\\/]/).pop():null,action:action}); }
}
