(function(api){
    api.actions.setLayerLock=function(c){
        var p=c.input;
        if(c.layer.locked!==p.expectedLocked)throw Error('LAYER_LOCK_STATE_CHANGED');
        return c.change({before:p.expectedLocked,after:p.locked},function(){
            c.layer.locked=p.locked;
            if(c.layer.locked!==p.locked)throw Error('LAYER_LOCK_UNVERIFIED');
            return {locked:c.layer.locked};
        });
    };
    function dependency(c){
        var visits=0;
        function check(prop,sameComp){
            if(!prop)return;
            if(++visits>200000)throw Error('LAYER_DEPENDENCY_SCAN_LIMIT');
            if(prop.canSetExpression&&prop.expression)throw Error('EXPRESSION_DEPENDENCY_UNVERIFIED');
            if(sameComp&&prop.propertyType===PropertyType.PROPERTY&&prop.propertyValueType===PropertyValueType.LAYER_INDEX){
                if(prop.value===c.layer.index)throw Error('LAYER_IN_USE');
                for(var k=1;k<=prop.numKeys;k++)if(prop.keyValue(k)===c.layer.index)throw Error('LAYER_IN_USE');
            }
            for(var j=1;j<=prop.numProperties;j++)check(prop.property(j),sameComp);
        }
        for(var i=1;i<=c.project.numItems;i++){
            var comp=c.project.item(i);
            if(!(comp instanceof CompItem))continue;
            for(var n=1;n<=comp.numLayers;n++){
                var layer=comp.layer(n);
                if(layer.id===c.layer.id)continue;
                if(layer.parent&&layer.parent.id===c.layer.id||layer.trackMatteLayer&&layer.trackMatteLayer.id===c.layer.id)
                    throw Error('LAYER_IN_USE');
                check(layer,comp.id===c.comp.id);
                for(var a=0;a<api.named.length;a++)check(layer.property(api.named[a]),comp.id===c.comp.id);
            }
        }
        return visits;
    }
    api.actions.removeLayer=function(c){
        var p=c.input,count=c.comp.numLayers,id=p.layerId;
        if(c.layer.index!==p.index||c.layer.name!==p.expectedName)throw Error('LAYER_TARGET_CHANGED');
        if(c.layer.isTrackMatte||c.layer.hasTrackMatte)throw Error('REMOVE_MATTE_LINK_FIRST');
        var checked=dependency(c);
        return c.change({removeLayerId:id,layerName:c.layer.name,propertiesChecked:checked},function(){
            c.layer.remove();c.layer=null;
            if(c.comp.numLayers!==count-1)throw Error('LAYER_REMOVE_UNVERIFIED');
            for(var i=1;i<=c.comp.numLayers;i++)if(c.comp.layer(i).id===id)throw Error('LAYER_REMOVE_UNVERIFIED');
            return {removedLayerId:id,remaining:count-1};
        });
    };
    function state(c,prop){
        if(!prop||!prop.canSetExpression)throw Error('EXPRESSIONS_UNAVAILABLE');
        var t=c.input.at===undefined?c.comp.time:c.input.at;
        if(t>c.comp.duration)throw Error('TIME_OUTSIDE_COMPOSITION');
        var row={engine:c.project.expressionEngine,expression:prop.expression,enabled:prop.expressionEnabled,
            expressionError:prop.expressionError,at:t};
        try{row.sample=api.sample(prop,t);}catch(e){row.sampleUnavailable=true;}
        return row;
    }
    api.actions.inspectExpression=function(c){return state(c,api.resolve(c));};
    api.actions.expressionTemplate=function(c){
        c.writing=true;
        var p=c.input,prop=api.resolve(c),before=state(c,prop),next=before.expression,active=true;
        if((p.expectedExpression!==undefined||before.expression)&&p.expectedExpression!==before.expression)
            throw Error('EXPRESSION_CHANGED');
        if(p.mode==='clear'){next='';active=false;}
        if(p.mode==='disable')active=false;
        if((p.mode==='enable'||p.mode==='disable')&&!next)throw Error('EXPRESSION_MISSING');
        if(p.mode==='loopOut'){
            if(prop.numKeys<2)throw Error('LOOP_REQUIRES_TWO_KEYS');
            next='loopOut("cycle")';
        }
        if(p.mode==='posterize')next='posterizeTime('+Number(p.frameRate)+');\nvalue';
        if(p.mode==='wiggle')next='wiggle('+Number(p.frequency)+','+Number(p.amplitude)+')';
        return c.change({before:before,expression:next,enabled:active},function(){
            try{
                if(before.expression!==next)prop.expression=next;
                if(next)prop.expressionEnabled=active;
                var after=state(c,prop);
                if(after.expression!==next||after.enabled!==active||active&&(after.expressionError||after.sampleUnavailable))
                    throw Error('EXPRESSION_UNVERIFIED');
                return {before:before,after:after};
            }catch(e){
                try{
                    prop.expression=before.expression;
                    if(before.expression)prop.expressionEnabled=before.enabled;
                    if(prop.expression!==before.expression||prop.expressionEnabled!==before.enabled)throw Error('ROLLBACK_FAILED');
                }catch(restore){throw Error('EXPRESSION_RESTORE_UNVERIFIED');}
                throw e;
            }
        });
    };
    api.actions.separateDimensions=function(c){
        c.writing=true;
        var p=c.input,prop=api.resolve(c),target=p.enabled,axes=[],i;
        if(!prop.isSeparationLeader)throw Error('SEPARATION_UNAVAILABLE');
        var count=prop.value.length,original=prop.dimensionsSeparated;
        if(original!==target){
            if(prop.expression||prop.numKeys)throw Error('ANIMATED_SEPARATION_UNSAFE');
            if(original)for(i=0;i<count;i++){
                var axis=prop.getSeparationFollower(i);
                if(axis.numKeys||axis.expression)throw Error('ANIMATED_SEPARATION_UNSAFE');
            }
        }
        return c.change({before:original,after:target},function(){
            if(original!==target)prop.dimensionsSeparated=target;
            if(prop.dimensionsSeparated!==target)throw Error('SEPARATION_UNVERIFIED');
            if(target)for(i=0;i<count;i++){
                var axis=prop.getSeparationFollower(i);
                axes.push({dimension:i,matchName:axis.matchName,value:axis.value});
            }
            return {separated:target,axes:axes};
        });
    };
    api.actions.trackerOverlay=function(c){
        var comp=c.comp,layer=c.layer,input=c.input,options=input.settings;
        if(!(layer instanceof AVLayer)||!layer.hasVideo||comp.numLayers!==1||layer.threeDLayer||
            !layer.enabled||!layer.effectsActive||layer.parent||layer.timeRemapEnabled||layer.stretch!==100||
            layer.width!==comp.width||layer.height!==comp.height||layer.property('ADBE Mask Parade').numProperties)
            throw Error('ISOLATED_TRACKED_PLATE_REQUIRED');
        var source=layer.source;
        if(!source||!source.file||source.useProxy||source.footageMissing||Math.abs(layer.startTime)>1e-6||
            Math.abs(comp.frameRate-source.frameRate)>0.001||Math.abs(comp.pixelAspect-1)>1e-5||
            Math.abs(source.pixelAspect-1)>1e-5||layer.inPoint>1e-6||layer.outPoint<comp.duration-comp.frameDuration*.5)
            throw Error('TRACKER_SOURCE_MISMATCH');
        var names=['anchor','position','scale','rotation'];
        var ideal=[[comp.width/2,comp.height/2],[comp.width/2,comp.height/2],[100,100],0];
        for(var a=0;a<names.length;a++){
            var check=skMotionProperty(layer,names[a]),value=check.value;
            if(a<3&&value.length===3&&value[2]===(a===2?100:0))value=value.slice(0,2);
            if(check.numKeys||check.expressionEnabled||check.isSeparationLeader&&check.dimensionsSeparated||
                c.encode(value)!==c.encode(ideal[a]))throw Error('TRACKER_TRANSFORM_CHANGED');
        }
        var effects=layer.property('ADBE Effect Parade');
        if(!effects||effects.numProperties!==1)throw Error('SINGLE_TRACKER_REQUIRED');
        var tracker=effects.property('ADBE 3D Tracker');
        if(!tracker||!tracker.enabled)throw Error('ACTIVE_TRACKER_REQUIRED');
        var error=tracker.property('ADBE 3D Tracker-0311');
        var numeric=!!(error&&error.name.indexOf('%')<0&&/[0-9]+[.,][0-9]+/.test(error.name));
        // Reopening a saved tracker may temporarily expose formatting placeholders.
        // Opt in only to inspect rendered evidence. Never treat a placeholder as a solve.
        if(!numeric&&options.enabled&&!options.probeSaved)throw Error('SOLVED_TRACKER_REQUIRED');
        var control=tracker.property('ADBE 3D Tracker-0406'),mode=tracker.property('ADBE 3D Tracker-0405');
        var size=tracker.property('ADBE 3D Tracker-0407');
        if(!control||control.numKeys||control.expressionEnabled||!c.supportedControl(control))
            throw Error('TRACKER_RENDER_POINTS_UNAVAILABLE');
        var before=!!control.value,want=options.enabled;
        var plan={before:before,enabled:want,mode:mode?mode.value:null,size:size?size.value:null,averageError:error?error.name:null,numericLabel:numeric};
        return c.change(plan,function(){
            if(before!==want){
                control.setValue(want?1:0);
                if(!!control.value!==want)throw Error('TRACKER_OVERLAY_UNVERIFIED');
            }
            plan.changed=before!==want;
            return plan;
        });
    };
    api.actions.cameraSamples=function(c){
        if(!(c.layer instanceof CameraLayer)||c.layer.autoOrient!==AutoOrientType.NO_AUTO_ORIENT)throw Error('ONE_NODE_CAMERA_REQUIRED');
        var samples=[],times=c.input.times;
        for(var i=0;i<times.length;i++){
            if(times[i]>c.comp.duration)throw Error('TIME_OUTSIDE_COMPOSITION');
            function value(key){return skMotionProperty(c.layer,key).valueAtTime(times[i],false);}
            samples.push({at:times[i],position:value('position'),xyz:[value('xRotation'),value('yRotation'),value('rotation')],
                orientation:value('orientation'),zoom:value('zoom')});
        }
        return {samples:samples};
    };
    api.actions.applyMotionSolution=function(c){
        var p=c.input,s=p.solution,comp=c.comp,layer=c.layer;
        if(!s||s.width!==comp.width||s.height!==comp.height||Math.abs(comp.pixelAspect-s.pixelAspect)>0.00001||
           Math.abs(comp.frameRate-s.fps)>0.001||Math.abs(comp.duration-s.duration)>comp.frameDuration*.5)
            throw Error('MOTION_COMPOSITION_MISMATCH');
        if(s.mode==='cornerPin'){
            var plate=c.layerById(comp,p.settings.plateLayerId),overlay=c.layer;
            if(!plate.source||!plate.source.file||!overlay||overlay.id===plate.id||
                 plate.source.file.fsName.toLowerCase()!==new File(p.sourcePath).fsName.toLowerCase()||
                 overlay.source&&overlay.source.id===plate.source.id)throw Error('CORNER_PIN_PLATE_MISMATCH');
            var checked=[plate,overlay];
            for(var n=0;n<checked.length;n++){
                var object=checked[n];
                if(object.parent||object.threeDLayer||object.timeRemapEnabled||object.stretch!==100||
                 object.width!==s.width||object.height!==s.height||Math.abs(object.startTime)>1e-6||
                 object.inPoint>0||object.outPoint<s.duration-comp.frameDuration*.5||
                 object.source&&(object.source.useProxy||object.source.footageMissing))throw Error('CORNER_PIN_NEEDS_MATCHED_LAYERS');
                var names=['anchor','position','scale','rotation'],ideal=[[s.width/2,s.height/2],[s.width/2,s.height/2],[100,100],0];
                for(var a=0;a<names.length;a++){
                    var check=skMotionProperty(object,names[a]),v=check.value;
                    if(a<3&&v.length===3&&v[2]===(a===2?100:0))v=v.slice(0,2);
                    if(check.numKeys||check.expressionEnabled||c.encode(v)!==c.encode(ideal[a]))throw Error('CORNER_PIN_TRANSFORM_CHANGED');
                }
            }
            var list=overlay.property('ADBE Effect Parade');
            if(plate.property('ADBE Effect Parade').numProperties||list.numProperties||!list.canAddProperty('ADBE Corner Pin'))
                throw Error('CORNER_PIN_NEEDS_ISOLATED_LAYERS');
            return c.change({mode:s.mode,frames:s.frameCount,overlayId:overlay.id,plateId:plate.id},function(){
                var fx=list.addProperty('ADBE Corner Pin'),order=[0,1,3,2],success=false;
                try{
                    for(var k=0;k<4;k++){
                        var control=fx.property('ADBE Corner Pin-000'+(k+1)),times=[],points=[];
                        if(!control)throw Error('CORNER_PIN_CONTROL_MISSING');
                        for(var f=0;f<s.frameCount;f++){times.push(s.corners[f].at);points.push(s.corners[f].points[order[k]]);}
                        control.setValuesAtTimes(times,points);
                        if(control.numKeys!==s.frameCount)throw Error('CORNER_PIN_KEYS_UNVERIFIED');
                        for(f=1;f<=control.numKeys;f++){
                            control.setInterpolationTypeAtKey(f,KeyframeInterpolationType.LINEAR,KeyframeInterpolationType.LINEAR);
                            var point=control.keyValue(f);
                            if(Math.abs(control.keyTime(f)-times[f-1])>.0001||Math.abs(point[0]-points[f-1][0])>.001||
                               Math.abs(point[1]-points[f-1][1])>.001)throw Error('CORNER_PIN_KEYS_UNVERIFIED');
                        }
                    }
                    success=true;
                    return {mode:s.mode,overlayId:overlay.id,plateId:plate.id,keys:4*s.frameCount,effectIndex:fx.propertyIndex,
                      depthVerified:false,requiresVisualCheck:true};
                }finally{if(!success)fx.remove();}
            });
        }
        if(layer){
            if(layer.parent||layer.threeDLayer||layer.timeRemapEnabled||layer.stretch!==100||!layer.source||!layer.source.file||
              layer.source.file.fsName.toLowerCase()!==new File(p.sourcePath).fsName.toLowerCase()||
              Math.abs(layer.startTime)>1e-6||layer.inPoint>0||Math.abs(layer.outPoint-s.duration)>comp.frameDuration*.5||
              layer.width!==comp.width||layer.height!==comp.height)throw Error('STABILIZATION_REQUIRES_UNALTERED_PLATE');
            var props=['position','anchor','scale','rotation'],expect=[[s.width/2,s.height/2],[s.width/2,s.height/2],[100,100],0];
            for(var j=0;j<props.length;j++){
                var prop=skMotionProperty(layer,props[j]);
                var actual=prop.value;
                // On 27, a two-dimensional layer can expose a neutral third axis.
                if(j<3&&actual.length===3&&actual[2]===(j===2?100:0))actual=[actual[0],actual[1]];
                if(prop.numKeys||prop.expressionEnabled||(prop.isSeparationLeader&&prop.dimensionsSeparated)||
                    c.encode(actual)!==c.encode(expect[j]))throw Error('STABILIZATION_TRANSFORM_CHANGED');
            }
        }
        return c.change({mode:s.mode,frames:s.frameCount,layer:s.layer.name},function(){
            var animation=s.layer.animation;
            if(layer)s.layer.animation={};
            var id=addMotionLayers(comp,[s.layer],false,[])[0],control=c.layerById(comp,id);
            if(layer){
                layer.parent=control;
                for(var key in animation)if(animation.hasOwnProperty(key)){
                    var values=[],times=[],channel=skMotionProperty(control,key),series=animation[key];
                    for(var i=0;i<series.length;i++){values.push(series[i].value);times.push(series[i].at);}
                    channel.setValuesAtTimes(times,values);
                    for(i=1;i<=channel.numKeys;i++)channel.setInterpolationTypeAtKey(i,KeyframeInterpolationType.LINEAR,KeyframeInterpolationType.LINEAR);
                }
                if(!layer.parent||layer.parent.id!==id)throw Error('STABILIZER_PARENT_UNVERIFIED');
            }
            var counts={};
            for(var k in animation)if(animation.hasOwnProperty(k)){
                var actual=skMotionProperty(control,k);
                counts[k]=actual.numKeys;
                if(actual.numKeys!==animation[k].length)throw Error('MOTION_KEY_COUNT_MISMATCH');
            }
            return {createdLayerId:id,mode:s.mode,counts:counts,requiresVisualCheck:true};
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
