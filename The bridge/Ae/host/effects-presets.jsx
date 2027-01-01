(function(api){
    function effectList(c){
        var list=c.layerById(c.comp,c.input.layerId).property('ADBE Effect Parade');
        if(!list)throw Error('EFFECTS_UNAVAILABLE');
        return list;
    }
    function describe(effect,index){
        return {index:index,name:effect.name,matchName:effect.matchName,enabled:effect.enabled,controls:effect.numProperties};
    }
    api.actions.editEffect=function(c){
        var p=c.input,list=effectList(c),count=list.numProperties,fx=list.property(p.index);
        if(!fx||fx.matchName!==p.matchName||fx.name!==p.expectedName)throw Error('EFFECT_TARGET_CHANGED');
        if(fx.matchName==='ADBE 3D Tracker'||fx.matchName==='ADBE SubspaceStabilizer')throw Error('ANALYSIS_EFFECT_REQUIRES_DEDICATED_ACTION');
        if(p.mode==='move'&&p.toIndex>count)throw Error('INVALID_EFFECT_DESTINATION');
        if(p.mode==='update'&&p.values.enabled!==undefined&&!fx.canSetEnabled)throw Error('EFFECT_SWITCH_UNAVAILABLE');
        var before=describe(fx,p.index);
        return c.change({before:before,mode:p.mode,toIndex:p.toIndex,requested:p.values},function(){
            var current=effectList(c).property(p.index),index=p.index;
            if(!current||current.name!==before.name||current.matchName!==before.matchName)throw Error('EFFECT_TARGET_CHANGED');
            if(p.mode==='remove'){
                current.remove();
                if(effectList(c).numProperties!==count-1)throw Error('EFFECT_REMOVE_UNVERIFIED');
                return {removed:before,remaining:count-1};
            }
            if(p.mode==='duplicate'){
                index=current.duplicate().propertyIndex;
                if(effectList(c).numProperties!==count+1)throw Error('EFFECT_COPY_UNVERIFIED');
            }else if(p.mode==='move'){current.moveTo(p.toIndex);index=p.toIndex;}
            else{
                if(p.values.enabled!==undefined)current.enabled=p.values.enabled;
                if(p.values.name!==undefined)current.name=p.values.name;
            }
            var after=describe(effectList(c).property(index),index);
            if(after.matchName!==before.matchName||p.mode==='update'&&(
                p.values.name!==undefined&&after.name!==p.values.name||
                p.values.enabled!==undefined&&after.enabled!==p.values.enabled))throw Error('EFFECT_CHANGE_UNVERIFIED');
            return {before:before,after:after};
        });
    };
    function selection(comp){
        var ids=[];
        for(var i=1;i<=comp.numLayers;i++)if(comp.layer(i).selected)ids.push(comp.layer(i).id);
        return ids;
    }
    function snapshot(c,layer){
        var rows={},count=0,keys=0,limited=false;
        function sample(prop,value){
            try{
                if(value===null||typeof value==='number'||typeof value==='string'||typeof value==='boolean'||value instanceof Array)return value;
                if(prop.propertyValueType===PropertyValueType.SHAPE)return api.serialize(prop,value);
                if(prop.propertyValueType===PropertyValueType.TEXT_DOCUMENT)return {text:value.text,font:value.font,fontSize:value.fontSize};
            }catch(unreadable){}
            return {unreadable:true};
        }
        function inspect(group,path,depth){
            if(!group)return;
            if(depth>32||++count>12000){limited=true;return;}
            var leaf=group.propertyType===PropertyType.PROPERTY,row={matchName:group.matchName,name:group.name};
            if(path!=='')rows['@'+path]=row;
            var i;
            if(leaf){
                try{
                    if(group.canSetExpression){row.expression=group.expression;row.enabled=!!group.expressionEnabled;}
                    row.keys=group.numKeys;
                    if(row.keys){
                        row.keyframes=[];
                        for(i=1;i<=row.keys;i++){
                            if(++keys>30000){limited=true;break;}
                            var key={at:group.keyTime(i),value:sample(group,group.keyValue(i))};
                            if(group.keyInInterpolationType){
                                key.incoming=String(group.keyInInterpolationType(i));key.outgoing=String(group.keyOutInterpolationType(i));
                            }
                            row.keyframes.push(key);
                        }
                    }else if(group.propertyValueType!==PropertyValueType.NO_VALUE)
                        row.value=sample(group,group.valueAtTime(c.input.at,true));
                }catch(unreadable){row.unavailable=true;}
                return;
            }
            if(group.canSetEnabled)row.enabled=group.enabled;
            var seen={},prop;
            for(i=1;i<=group.numProperties&&!limited;i++){
                prop=group.property(i);if(!prop)continue;
                seen['m'+prop.matchName]=true;
                inspect(prop,path+'/'+i+':'+prop.matchName,depth+1);
            }
            if(!depth)for(i=0;i<api.named.length&&!limited;i++)if(!seen['m'+api.named[i]]){
                try{prop=group.property(api.named[i]);}catch(skip){prop=null;}
                if(prop)inspect(prop,path+'/'+prop.matchName,depth+1);
            }
        }
        inspect(layer,'',0);
        return {rows:rows,scanned:count,keyCount:keys,truncated:limited};
    }
    function summary(s){return {scanned:s.scanned,keyCount:s.keyCount,truncated:s.truncated};}
    function changes(c,before,after){
        var all={},k,limit=c.input.settings&&c.input.settings.detailLimit||60,result={
            added:0,removed:0,modified:0,expressionChanges:0,keyChanges:0,rows:[],truncated:before.truncated||after.truncated};
        for(k in before.rows)if(before.rows.hasOwnProperty(k))all[k]=true;
        for(k in after.rows)if(after.rows.hasOwnProperty(k))all[k]=true;
        var budget=120000;
        function compact(row){
            if(!row)return null;
            if(c.encode(row).length<1800)return row;
            result.truncated=true;
            return {name:row.name,matchName:row.matchName,keys:row.keys,enabled:row.enabled,
                expressionPresent:!!row.expression,queryPathForDetails:true};
        }
        for(k in all)if(all.hasOwnProperty(k)){
            var a=before.rows[k],b=after.rows[k],kind=!a?'added':!b?'removed':'modified';
            if(a&&b&&c.encode(a)===c.encode(b))continue;
            result[kind]++;
            var expression=!!(a&&a.expression||b&&b.expression)&&(!a||!b||a.expression!==b.expression||a.enabled!==b.enabled);
            var keyed=c.encode(a&&a.keyframes)!==c.encode(b&&b.keyframes);
            if(expression)result.expressionChanges++;if(keyed)result.keyChanges++;
            if(result.rows.length>=limit||budget<=0){result.truncated=true;continue;}
            var data={path:k.slice(1),change:kind,expressionChanged:expression,keysChanged:keyed,before:compact(a),after:compact(b)};
            budget-=c.encode(data).length;result.rows.push(data);
        }
        return result;
    }
    api.actions.applyPreset=function(c){
        var p=c.input,comp=c.comp,file=new File(p.presetPath),old=selection(comp),at=comp.time,n=comp.numLayers;
        if(!file.exists||file.length!==p.verifiedBytes)throw Error('PRESET_CHANGED');
        if(p.at>comp.duration)throw Error('TIME_OUTSIDE_COMPOSITION');
        if(!c.layer.applyPreset)throw Error('PRESET_LAYER_UNAVAILABLE');
        var prior=snapshot(c,c.layer);
        return c.change({layerId:c.layer.id,preset:file.name,at:p.at,before:summary(prior)},function(){
            var beforeRevision=c.project.revision,i,changed=false;
            try{
                comp.time=p.at;
                for(i=1;i<=comp.numLayers;i++)comp.layer(i).selected=comp.layer(i).id===p.layerId;
                var current=selection(comp);
                if(current.length!==1||current[0]!==p.layerId)throw Error('PRESET_SELECTION_UNVERIFIED');
                c.layerById(comp,p.layerId).applyPreset(file);
                changed=c.project.revision!==beforeRevision;
            }finally{
                comp.time=at;
                for(i=1;i<=comp.numLayers;i++)if(comp.layer(i).selected)comp.layer(i).selected=false;
                for(i=0;i<old.length;i++)c.layerById(comp,old[i]).selected=true;
            }
            if(comp.numLayers!==n||c.encode(selection(comp))!==c.encode(old)||Math.abs(comp.time-at)>0.000001)
                throw Error('PRESET_CONTEXT_CHANGED');
            var after=snapshot(c,c.layerById(comp,p.layerId)),delta=changes(c,prior,after);
            if(!changed&&!delta.added&&!delta.removed&&!delta.modified)throw Error('NO_PRESET_CHANGE_OBSERVED');
            return {layerId:p.layerId,before:summary(prior),after:summary(after),changes:delta,selectionRestored:true,timeRestored:true,requiresVisualCheck:true};
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
