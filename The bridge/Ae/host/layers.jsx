(function(api){
    function dependsOn(comp,target,seen){
        if(!(comp instanceof CompItem))return false;
        if(comp.id===target.id)return true;
        if(seen[comp.id])return false;
        seen[comp.id]=true;
        for(var i=1;i<=comp.numLayers;i++)if(dependsOn(comp.layer(i).source,target,seen))return true;
        return false;
    }
    api.actions.addItemLayer=function(c){
        var p=c.input,item=c.project.itemByID(p.itemId);
        if(!(item instanceof CompItem)&&!(item instanceof FootageItem))throw Error('AV_ITEM_REQUIRED');
        if(dependsOn(item,c.comp,{}))throw Error('COMPOSITION_CYCLE');
        if(item.footageMissing)throw Error('FOOTAGE_OFFLINE');
        return c.change({source:c.describeItem(item),name:p.name},function(){
            var layer=c.comp.layers.add(item);
            if(p.name)layer.name=p.name;
            if(!layer.source||layer.source.id!==item.id)throw Error('LAYER_SOURCE_UNVERIFIED');
            return {itemId:item.id,createdLayerId:layer.id,layer:c.describeLayer(layer,false)};
        });
    };
    api.actions.duplicateLayer=function(c){
        return c.change({sourceLayerId:c.layer.id,name:c.input.name},function(){
            var layer=c.layer.duplicate();
            if(c.input.name)layer.name=c.input.name;
            return {createdLayerId:layer.id,layer:c.describeLayer(layer,false)};
        });
    };
    api.actions.updateLayer=function(c){
        var v=c.input.values,layer=c.layer,prior={},k,reference;
        var mapped={};
        function enumValue(key,value){
            if(key==='quality')return LayerQuality[value];
            if(key==='samplingQuality')return LayerSamplingQuality[value];
            if(key==='frameBlendingType')return FrameBlendingType[value];
            if(key==='blendingMode')return BlendingMode[value];
            return value;
        }
        if(v.above||v.below){
            reference=c.layerById(c.comp,v.above||v.below);
            if(reference.id===layer.id)throw Error('SELF_REORDER');
            prior.index=layer.index;
        }
        for(k in v)if(v.hasOwnProperty(k)&&k!=='above'&&k!=='below'){
            if(layer[k]===undefined||k==='audioEnabled'&&!layer.hasAudio)throw Error('LAYER_FIELD_UNAVAILABLE');
            if(k==='collapseTransformation'&&!layer.canSetCollapseTransformation)throw Error('COLLAPSE_NOT_AVAILABLE');
            mapped[k]=enumValue(k,v[k]);
            if(mapped[k]===undefined)throw Error('LAYER_ENUM_NOT_SUPPORTED');
            prior[k]=typeof layer[k]==='object'?String(layer[k]):layer[k];
        }
        var start=v.inPoint===undefined?layer.inPoint:v.inPoint,end=v.outPoint===undefined?layer.outPoint:v.outPoint;
        if(start>=end)throw Error('INVALID_LAYER_RANGE');
        return c.change({before:prior,requested:v},function(){
            if(v.above)layer.moveBefore(reference);
            else if(v.below)layer.moveAfter(reference);
            else {
                if(v.outPoint!==undefined&&end>layer.outPoint)layer.outPoint=end;
                if(v.inPoint!==undefined)layer.inPoint=start;
                if(v.outPoint!==undefined)layer.outPoint=end;
                for(k in v)if(v.hasOwnProperty(k)&&k!=='inPoint'&&k!=='outPoint')layer[k]=mapped[k];
            }
            var after={};
            for(k in prior)if(prior.hasOwnProperty(k)){
                var actual=layer[k];after[k]=typeof actual==='object'?String(actual):actual;
                if(k!=='index'&&typeof mapped[k]!=='number'&&actual!=mapped[k])throw Error('LAYER_SWITCH_UNVERIFIED');
            }
            return {before:prior,after:after,layer:c.describeLayer(layer,false)};
        });
    };
    function selected(c){
        var layers=[];
        for(var i=0;i<c.input.layerIds.length;i++){
            var layer=c.layerById(c.comp,c.input.layerIds[i]);
            c.requireUnlocked(layer);layers.push(layer);
        }
        return layers;
    }
    api.actions.sequenceLayers=function(c){
        var layers=selected(c),cursor=c.input.start,overlap=c.input.overlap||0,diff=[];
        for(var i=0;i<layers.length;i++){
            var layer=layers[i],length=layer.outPoint-layer.inPoint;
            if(length<=overlap||cursor+length>c.comp.duration+1e-7)throw Error('INVALID_SEQUENCE_TIMING');
            diff.push({layerId:layer.id,priorStart:layer.startTime,startTime:layer.startTime+cursor-layer.inPoint,
                inPoint:cursor,outPoint:cursor+length});
            cursor+=length-overlap;
        }
        var dissolve=c.input.settings&&c.input.settings.dissolve,ramps=[];
        function fade(idx,a,b,from,to){
            var f=layers[idx],opacity=skMotionProperty(f,'opacity');
            if(!opacity||opacity.value!==100||opacity.numKeys||opacity.expressionEnabled||f.isTrackMatte||f.hasTrackMatte)throw Error('DISSOLVE_REQUIRES_STATIC_OPAQUE_LAYERS');
            c.requireWritableProperty(opacity,true);
            ramps.push({layerId:f.id,times:[a,b],values:[from,to]});
        }
        if(dissolve)for(i=1;i<layers.length;i++){
            if(i>1&&diff[i-2].outPoint>diff[i].inPoint+1e-6)throw Error('THREE_WAY_OVERLAP');
            var front=layers[i-1].index<layers[i].index?i-1:i;
            if(front===i-1||dissolve==='both')fade(i-1,diff[i].inPoint,diff[i-1].outPoint,100,0);
            if(front===i||dissolve==='both')fade(i,diff[i].inPoint,diff[i-1].outPoint,0,100);
        }
        return c.change({layers:diff,ramps:ramps},function(){
            for(var j=0;j<diff.length;j++){
                var target=c.layerById(c.comp,diff[j].layerId);
                target.startTime=diff[j].startTime;
                if(Math.abs(target.inPoint-diff[j].inPoint)>1e-6||Math.abs(target.outPoint-diff[j].outPoint)>1e-6)
                    throw Error('LAYER_TIMING_UNVERIFIED');
            }
            for(j=0;j<ramps.length;j++){
                var ramp=ramps[j],prop=skMotionProperty(c.layerById(c.comp,ramp.layerId),'opacity');
                for(var k=0;k<2;k++){
                    prop.setValueAtTime(ramp.times[k],ramp.values[k]);
                    var n=prop.nearestKeyIndex(ramp.times[k]);
                    prop.setInterpolationTypeAtKey(n,KeyframeInterpolationType.LINEAR,KeyframeInterpolationType.LINEAR);
                    if(timingError(prop.keyTime(n),ramp.times[k])||prop.keyValue(n)!==ramp.values[k])throw Error('DISSOLVE_UNVERIFIED');
                }
            }
            return {layers:diff,ramps:ramps};
        });
    };
    api.actions.precompose=function(c){
        var p=c.input,layers=selected(c);
        if(!p.moveAllAttributes&&(layers.length!==1||!(layers[0] instanceof AVLayer)||!layers[0].source))
            throw Error('LEAVE_ATTRIBUTES_REQUIRES_ONE_AV_SOURCE');
        return c.change({layerIds:p.layerIds,name:p.name,moveAllAttributes:p.moveAllAttributes},function(){
            var indices=[];
            for(var i=0;i<p.layerIds.length;i++)indices.push(c.layerById(c.comp,p.layerIds[i]).index);
            indices.sort(function(a,b){return a-b;});
            var nested=c.comp.layers.precompose(indices,p.name,p.moveAllAttributes);
            if(!(nested instanceof CompItem))throw Error('PRECOMPOSE_UNVERIFIED');
            return {composition:c.describe(nested),parent:c.describe(c.comp)};
        });
    };
    function timingError(x,y){return Math.abs(x-y)>1e-5;}
    // AE can report false for a ShapeLayer or TextLayer tested against AVLayer.
    // Test the native concrete classes and leave camera/light layers excluded.
    function avTimelineLayer(row){
        return row instanceof AVLayer||row instanceof ShapeLayer||row instanceof TextLayer;
    }
    function near(v,w){
        if(v instanceof Array){if(v.length!==w.length)return false;for(var i=0;i<v.length;i++)if(!near(v[i],w[i]))return false;return true;}
        return typeof v==='number'&&typeof w==='number'&&!timingError(v,w);
    }
    function verify(prop,v){if(!near(prop.value,v))throw Error('TRANSFORM_UNVERIFIED');}
    function references(c){
        var layer=c.layer,id=layer.id;
        if(layer.parent||layer.hasTrackMatte||layer.trackMatteLayer||layer.isTrackMatte)throw Error('SPLIT_LINKED_LAYER');
        function inspect(p){
            if(p.canSetExpression&&p.expression)throw Error('SPLIT_EXPRESSION_REVIEW_REQUIRED');
            if(p.propertyValueType===PropertyValueType.LAYER_INDEX&&
               (p.numKeys||p.value===layer.index))throw Error('SPLIT_LAYER_REFERENCE');
        }
        // Even disabled expressions can use layer name, index or a computed reference.
        for(var i=1;i<=c.project.numItems;i++){
            var comp=c.project.item(i);if(!(comp instanceof CompItem))continue;
            for(var k=1;k<=comp.numLayers;k++){
                var row=comp.layer(k);
                if(row.parent&&row.parent.id===id||row.trackMatteLayer&&row.trackMatteLayer.id===id)throw Error('SPLIT_DEPENDENT_LAYER');
                api.scanLayer(row,inspect);
            }
        }
    }
    api.actions.splitLayer=function(c){
        var layer=c.layer,p=c.input,at=p.at,comp=c.comp;
        var id=layer.id,inTime=layer.inPoint,outTime=layer.outPoint,start=layer.startTime,oldCount=comp.numLayers;
        if(!avTimelineLayer(layer)||layer.timeRemapEnabled||layer.stretch<0)throw Error('SPLIT_NEEDS_FORWARD_AV_LAYER');
        if(at<inTime+comp.frameDuration-1e-7||at>outTime-comp.frameDuration+1e-7||at>=comp.duration||
            Math.abs(at/comp.frameDuration-Math.round(at/comp.frameDuration))>.0001)throw Error('SPLIT_FRAME_REQUIRED');
        references(c);
        var generated=layer instanceof ShapeLayer||layer instanceof TextLayer;
        var sourceId=!generated&&layer.source?layer.source.id:null,canTrimOrigin=false;
        if(generated){
            var effects=layer.property('ADBE Effect Parade');
            canTrimOrigin=(!effects||!effects.numProperties)&&(!layer.marker||!layer.marker.numKeys);
            api.scanLayer(layer,function(prop){if(prop.numKeys||prop.isTimeVarying)canTrimOrigin=false;});
        }
        var diff={leftLayerId:id,left:[inTime,at],right:[at,outTime],compareFrames:[at-comp.frameDuration,at]};
        return c.change(diff,function(){
            var right=layer.duplicate(),newId=right.id,left=c.layerById(comp,id);
            if(newId===id||comp.numLayers!==oldCount+1)throw Error('SPLIT_DUPLICATE_UNVERIFIED');
            try{
                if(p.name)right.name=p.name;
                right.inPoint=at;
                if(timingError(right.outPoint,outTime))right.outPoint=outTime;
                left.outPoint=at;
                left=c.layerById(comp,id);right=c.layerById(comp,newId);
                if(timingError(right.inPoint,at)||timingError(right.outPoint,outTime))throw Error('SPLIT_RIGHT_BOUNDS_UNVERIFIED '+right.inPoint+' '+right.outPoint);
                if(timingError(left.inPoint,inTime)||timingError(left.outPoint,at))throw Error('SPLIT_LEFT_BOUNDS_UNVERIFIED '+left.inPoint+' '+left.outPoint);
                // Source-free, static shapes and titles may anchor their local origin at the new in-point.
                // Preserve exact time mapping for footage, precomps, keys, markers and effects.
                if(timingError(left.startTime,start)||timingError(right.startTime,start)&&(!canTrimOrigin||timingError(right.startTime,at)))
                    throw Error('SPLIT_ORIGIN_UNVERIFIED '+start+' '+left.startTime+' '+right.startTime);
                if(generated){
                    if((left instanceof ShapeLayer)!==(right instanceof ShapeLayer)||(left instanceof TextLayer)!==(right instanceof TextLayer))
                        throw Error('SPLIT_TYPE_CHANGED');
                }else if(sourceId===null||!left.source||!right.source||left.source.id!==sourceId||right.source.id!==sourceId)
                    throw Error('SPLIT_SOURCE_CHANGED');
                diff.origins=[left.startTime,right.startTime];
            }catch(failure){
                try{left.outPoint=outTime;right.remove();}catch(restore){throw Error('SPLIT_REVIEW_CHECKPOINT');}
                throw failure;
            }
            diff.rightLayerId=newId;diff.requiresVisualCheck=true;return diff;
        });
    };
    function fitOrCenter(c,mode){
        var l=c.layer,t=l.property('ADBE Transform Group'),scale=t.property('ADBE Scale'),pos=t.property('ADBE Position'),
            anchor=t.property('ADBE Anchor Point'),angle=t.property('ADBE Rotate Z');
        if(!avTimelineLayer(l)||l.threeDLayer||l.parent||!l.sourceRectAtTime||!angle)throw Error('NEED_UNPARENTED_STATIC_2D_LAYER');
        var bounds=l.sourceRectAtTime(c.comp.time,true),w=bounds.width,h=bounds.height;
        if(!(w>0&&h>0)||l.source&&Math.abs(l.source.pixelAspect-c.comp.pixelAspect)>.0001)throw Error('CHECK_PIXEL_ASPECT_AND_BOUNDS');
        var props=[scale,pos,anchor,angle];
        for(var k=0;k<props.length;k++)c.requireWritableProperty(props[k],false);
        var a=anchor.value,s=scale.value,old=pos.value,x=bounds.left+w/2,y=bounds.top+h/2;
        var r=angle.value*Math.PI/180,co=Math.cos(r),si=Math.sin(r),dx=(x-a[0])*s[0]/100,dy=(y-a[1])*s[1]/100;
        var center=mode==='centerAnchor',factor=1,newScale=s,newPosition=[old[0]+co*dx-si*dy,old[1]+si*dx+co*dy];
        if(!center){
            var width=Math.abs(co*w*s[0]/100)+Math.abs(si*h*s[1]/100),height=Math.abs(si*w*s[0]/100)+Math.abs(co*h*s[1]/100);
            if(!(width>0&&height>0))throw Error('ZERO_SCALE');
            factor=mode==='fitWidth'?c.comp.width/width:mode==='fitHeight'?c.comp.height/height:Math.min(c.comp.width/width,c.comp.height/height);
            newScale=[s[0]*factor,s[1]*factor];
            newPosition=[c.comp.width/2,c.comp.height/2];
        }
        var next=[x,y];
        if(a.length===3)next.push(a[2]);if(old.length===3)newPosition.push(old[2]);if(!center&&s.length===3)newScale.push(s[2]);
        c.checkValue(anchor,next);c.checkValue(scale,newScale);c.checkValue(pos,newPosition);
        var diff={before:{anchor:a,position:old,scale:s},after:{anchor:next,position:newPosition,scale:newScale},bounds:bounds};
        return c.change(diff,function(){
            anchor.setValue(next);if(!center)scale.setValue(newScale);pos.setValue(newPosition);
            verify(anchor,next);verify(scale,newScale);verify(pos,newPosition);return diff;
        });
    }
    function reverseKeys(c,o){
        var oldPath=c.input.path,prop;
        c.input.path=o.path;try{prop=api.resolve(c);}finally{c.input.path=oldPath;}
        c.requireWritableProperty(prop,true);
        if(prop.isSpatial||prop.numKeys<2||!c.supportedControl(prop))throw Error('REVERSE_NONSPATIAL_NUMERIC_KEYS_REQUIRED');
        var keys=[],i,t;
        for(i=1;i<=prop.numKeys;i++){
            t=prop.keyTime(i);if(t<o.range[0]-1e-7||t>o.range[1]+1e-7)continue;
            if(prop.keyInInterpolationType(i)!==KeyframeInterpolationType.LINEAR||prop.keyOutInterpolationType(i)!==KeyframeInterpolationType.LINEAR)
                throw Error('REVERSE_LINEAR_KEYS_REQUIRED');
            keys.push({index:i,at:t,value:prop.keyValue(i)});
        }
        if(keys.length<2)throw Error('REVERSE_TWO_KEYS_REQUIRED');
        var lo=keys[0].at,hi=keys[keys.length-1].at,next=[];
        for(i=keys.length-1;i>=0;i--)next.push({at:lo+(hi-keys[i].at),value:keys[i].value});
        return c.change({prior:keys,reversed:next},function(){
            for(i=keys.length-1;i>=0;i--)prop.removeKey(keys[i].index);
            for(i=0;i<next.length;i++){
                prop.setValueAtTime(next[i].at,next[i].value);
                var index=prop.nearestKeyIndex(next[i].at);
                prop.setInterpolationTypeAtKey(index,KeyframeInterpolationType.LINEAR,KeyframeInterpolationType.LINEAR);
                if(timingError(prop.keyTime(index),next[i].at)||!near(prop.keyValue(index),next[i].value))throw Error('REVERSED_KEY_UNVERIFIED');
            }
            return {range:[lo,hi],count:next.length};
        });
    }
    function reverseLayer(c){
        var l=c.layer,stretch=l.stretch,inTime=l.inPoint,outTime=l.outPoint;
        if(!avTimelineLayer(l)||l.timeRemapEnabled||typeof stretch!=='number'||!stretch)throw Error('REVERSE_AV_LAYER_REQUIRED');
        return c.change({prior:stretch,next:-stretch,inPoint:inTime,outPoint:outTime},function(){
            l.stretch=-stretch;l.startTime+=inTime-l.inPoint;
            if(timingError(l.stretch,-stretch)||timingError(l.inPoint,inTime)||timingError(l.outPoint,outTime))throw Error('REVERSE_TIME_UNVERIFIED');
            return {stretch:l.stretch,inPoint:l.inPoint,outPoint:l.outPoint,requiresVisualCheck:true};
        });
    }
    function convert(c,mode){
        var comp=c.comp,l=c.layer,names={textToShapes:'Create Shapes from Text',textToMasks:'Create Masks from Text',
            vectorToShapes:'Create Shapes from Vector Layer',audioToKeys:'Convert Audio to Keyframes'};
        if(!names.hasOwnProperty(mode))throw Error('UNSUPPORTED_LAYER_ACTION');
        if((mode==='textToShapes'||mode==='textToMasks')&&!(l instanceof TextLayer))throw Error('TEXT_LAYER_REQUIRED');
        if(mode==='audioToKeys'&&(!l.hasAudio||!l.audioEnabled))throw Error('AUDIBLE_LAYER_REQUIRED');
        if(mode==='vectorToShapes'&&(!l.source||!l.source.file||!/[.](ai|eps|pdf)$/i.test(l.source.file.fsName)))throw Error('VECTOR_LAYER_REQUIRED');
        if(!app.isoLanguage||!/^en/i.test(app.isoLanguage))throw Error('ENGLISH_MENU_REQUIRED');
        var command=app.findMenuCommandId(names[mode]);
        if(!(command>0))throw Error('LAYER_COMMAND_UNAVAILABLE');
        var count=comp.numLayers,known={},previous=[],i,row,time=comp.time;
        for(i=1;i<=count;i++){
            row=comp.layer(i);known['id'+row.id]=true;
            if(row.selected)previous.push(row.id);
        }
        return c.change({menu:names[mode],layerId:l.id,needsActiveViewer:true},function(){
            if(c.project.activeItem!==comp||!app.activeViewer||app.activeViewer.type!==ViewerType.VIEWER_COMPOSITION)
                throw Error('ACTIVE_COMPOSITION_VIEWER_REQUIRED');
            var result=null;
            try{
                for(i=1;i<=count;i++)comp.layer(i).selected=comp.layer(i).id===l.id;
                if(comp.selectedLayers.length!==1||comp.selectedLayers[0].id!==l.id)throw Error('LAYER_SELECTION_UNVERIFIED');
                app.executeCommand(command);
                if(comp.numLayers!==count+1)throw Error('CONVERSION_LAYER_COUNT_UNVERIFIED');
                for(i=1;i<=comp.numLayers;i++)if(!known['id'+comp.layer(i).id])result=comp.layer(i);
                if(!result)throw Error('CONVERSION_LAYER_NOT_FOUND');
                if(mode==='textToMasks'&&!(result.property('ADBE Mask Parade').numProperties>0))throw Error('MASKS_UNVERIFIED');
                if((mode==='textToShapes'||mode==='vectorToShapes')&&(!(result instanceof ShapeLayer)||
                   !result.property('ADBE Root Vectors Group').numProperties))throw Error('SHAPES_UNVERIFIED');
                if(mode==='audioToKeys'){
                    var effects=result.property('ADBE Effect Parade'),keys=0;
                    for(i=1;i<=effects.numProperties;i++)if(effects.property(i).matchName==='ADBE Slider Control')
                        keys+=effects.property(i).property(1).numKeys;
                    if(!keys)throw Error('AUDIO_KEYS_UNVERIFIED');
                }
                return {createdLayerId:result.id,layer:c.describeLayer(result,false),requiresVisualCheck:true};
            }finally{
                comp.time=time;
                for(i=1;i<=comp.numLayers;i++)if(comp.layer(i).selected)comp.layer(i).selected=false;
                for(i=0;i<previous.length;i++)c.layerById(comp,previous[i]).selected=true;
            }
        });
    }
    api.actions.layerAction=function(c){
        var m=c.input.mode;
        if(m==='centerAnchor'||m==='fit'||m==='fitWidth'||m==='fitHeight')return fitOrCenter(c,m);
        if(m==='reverseLayer')return reverseLayer(c);
        if(m==='reverseKeys')return reverseKeys(c,c.input.settings);
        return convert(c,m);
    };
    api.actions.cameraRig=function(c){
        var o=c.input.settings,comp=c.comp,camera=c.layer,id=camera.id;
        if(!(camera instanceof CameraLayer)||!comp.activeCamera||comp.activeCamera.id!==id)throw Error('ACTIVE_CAMERA_REQUIRED');
        function sub(a,b){return [a[0]-b[0],a[1]-b[1],a[2]-b[2]];}
        function cross(a,b){return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}
        function unit(v){var mag=Math.sqrt(v[0]*v[0]+v[1]*v[1]+v[2]*v[2]);if(mag<.00001)throw Error('DEGENERATE_GROUND_POINTS');return [v[0]/mag,v[1]/mag,v[2]/mag];}
        var x=unit(sub(o.xPoint,o.origin)),z=unit(cross(x,sub(o.planePoint,o.origin))),y=unit(cross(z,x)),rad=180/Math.PI;
        var horizontal=Math.sqrt(x[0]*x[0]+x[1]*x[1]);
        if(horizontal<.00001)throw Error('GROUND_AXIS_SINGULARITY');
        var angles=[Math.atan2(y[2],z[2])*rad,Math.atan2(-x[2],horizontal)*rad,Math.atan2(x[1],x[0])*rad];
        var child=o.attachLayerId?c.layerById(comp,o.attachLayerId):null;
        if(child){
            c.requireUnlocked(child);
            if(!avTimelineLayer(child)||!child.threeDLayer||child.parent)throw Error('UNPARENTED_3D_AV_LAYER_REQUIRED');
        }
        var plan={origin:o.origin,axes:[x,y,z],degrees:angles,cameraId:id,attachLayerId:o.attachLayerId};
        return c.change(plan,function(){
            var ctl=comp.layers.addNull(comp.duration),ok=false;
            try{
                ctl.name=o.name||'SK ground';ctl.threeDLayer=true;
                skMotionProperty(ctl,'anchor').setValue([0,0,0]);
                skMotionProperty(ctl,'position').setValue(o.origin);
                var keys=['xRotation','yRotation','rotation'];
                for(var i=0;i<keys.length;i++)skMotionProperty(ctl,keys[i]).setValue(angles[i]);
                var stored=skMotionProperty(ctl,'position').value;
                for(var j=0;j<3;j++){
                    if(Math.abs(stored[j]-o.origin[j])>Math.max(.0005,Math.abs(o.origin[j])*1e-7))
                        throw Error('GROUND_POSITION_UNVERIFIED '+c.encode(stored)+' '+c.encode(o.origin));
                }
                plan.storedOrigin=stored;
                // A transform cannot depend on its own world transform. Read the world
                // vectors from independent point controls on the new, unparented null.
                var fx=ctl.property('ADBE Effect Parade');
                var controlId='ADBE Point3D Control';
                if(!fx||!fx.canAddProperty(controlId))throw Error('RIG_PROBE_UNAVAILABLE');
                var probe=fx.addProperty(controlId);
                try{
                    var ref=probe.property(1);
                    if(!ref||!ref.canSetExpression)throw Error('RIG_EXPRESSION_UNAVAILABLE');
                    plan.readback=[];
                    var basis=['[1,0,0]','[0,1,0]','[0,0,1]'];
                    for(i=0;i<3;i++){
                        var axis=basis[i];
                        ref.expression='thisLayer.toWorldVec('+axis+')';
                        ref.expressionEnabled=true;
                        var result=ref.valueAtTime(comp.time,false);
                        if(ref.expressionError||!near(result,plan.axes[i]))
                            throw Error('GROUND_BASIS_UNVERIFIED '+i+' '+axis+' '+c.encode(plan.axes[i])+' '+c.encode(result)+' '+String(ref.expressionError||'').slice(0,120));
                        plan.readback.push([result[0],result[1],result[2]]);
                    }
                }finally{probe.remove();}
                if(child){
                    child.setParentWithJump(ctl);
                    if(!child.parent||child.parent.id!==ctl.id)throw Error('GROUND_ATTACHMENT_UNVERIFIED');
                }
                plan.createdLayerId=ctl.id;plan.requiresVisualCheck=true;ok=true;return plan;
            }finally{
                if(!ok){
                    if(child&&child.parent&&child.parent.id===ctl.id)child.setParentWithJump(null);
                    ctl.remove();
                }
            }
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
