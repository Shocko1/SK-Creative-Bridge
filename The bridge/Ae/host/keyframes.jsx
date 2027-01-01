(function(api){
    function describe(prop,i){
        var row={index:i,at:prop.keyTime(i),value:api.serialize(prop,prop.keyValue(i)),
            incoming:String(prop.keyInInterpolationType(i)),outgoing:String(prop.keyOutInterpolationType(i))};
        function describeEase(a){
            var result=[];
            for(var n=0;n<a.length;n++)result.push({speed:a[n].speed,influence:a[n].influence});
            return result;
        }
        if(prop.keyInTemporalEase)try{
            row.easeIn=describeEase(prop.keyInTemporalEase(i));row.easeOut=describeEase(prop.keyOutTemporalEase(i));
            row.temporalAuto=prop.keyTemporalAutoBezier(i);row.temporalContinuous=prop.keyTemporalContinuous(i);
        }catch(e){row.temporalUnavailable=true;}
        var kind=api.valueKind(prop);
        // AE reports isSpatial for mask paths too. Only spatial vectors accept tangent and roving calls.
        if(prop.isSpatial&&(kind==='TwoD_SPATIAL'||kind==='ThreeD_SPATIAL')){
            row.inTangent=prop.keyInSpatialTangent(i);row.outTangent=prop.keyOutSpatialTangent(i);
            row.spatialAuto=prop.keySpatialAutoBezier(i);row.spatialContinuous=prop.keySpatialContinuous(i);
            row.roving=prop.keyRoving(i);
        }
        return row;
    }
    api.actions.readKeys=function(c){
        var prop=api.resolve(c),p=c.input,keys=[],bytes=0;
        if(api.kind(prop)!=='PROPERTY')throw Error('LEAF_PROPERTY_REQUIRED');
        for(var i=p.offset+1;i<=prop.numKeys&&keys.length<p.limit;i++){
            var row=describe(prop,i);bytes+=c.encode(row).length;
            if(bytes>240000){if(!keys.length)throw Error('KEY_RESPONSE_TOO_LARGE');break;}
            keys.push(row);
        }
        var end=p.offset+keys.length;
        return {keys:keys,total:prop.numKeys,nextOffset:end<prop.numKeys?end:null};
    };
    api.actions.editKeys=function(c){
        c.writing=true;
        var p=c.input,prop=api.resolve(c),keys=p.keys||[],values=[],eases=[],remove=[],i,k,j;
        c.requireWritableProperty(prop,true);
        if(p.range[1]>c.comp.duration)throw Error('TIME_OUTSIDE_COMPOSITION');
        var type=api.valueKind(prop),dimensions=type==='TwoD'?2:type==='ThreeD'?3:1;
        if(!c.supportedControl(prop)&&type!=='SHAPE'&&type!=='LAYER_INDEX'&&type!=='MASK_INDEX')throw Error('PROPERTY_WRITE_UNSUPPORTED');
        if(prop.matchName==='ADBE Time Remapping')throw Error('TIME_REMAP_SPECIAL_HANDLING_REQUIRED');
        var vertices=type==='SHAPE'?prop.value.vertices.length:0;
        var spatial=type==='TwoD_SPATIAL'?2:type==='ThreeD_SPATIAL'?3:0,times=[],hasRoving=false;
        function makeEase(items){
            var list=[];
            if(items&&items.length!==dimensions)throw Error('INVALID_EASE_DIMENSIONS');
            if(items)for(var k=0;k<dimensions;k++)list.push(new KeyframeEase(items[k].speed,items[k].influence));
            return list;
        }
        for(i=0;i<keys.length;i++){
            k=keys[i];
            if(k.interpolation&&!prop.isInterpolationTypeValid(KeyframeInterpolationType[k.interpolation]))throw Error('UNSUPPORTED_INTERPOLATION');
            if(k.incoming&&(!prop.isInterpolationTypeValid(KeyframeInterpolationType[k.incoming])||
                !prop.isInterpolationTypeValid(KeyframeInterpolationType[k.outgoing])))throw Error('UNSUPPORTED_INTERPOLATION');
            if((k.inTangent||k.spatialAuto!==undefined||k.spatialContinuous!==undefined||k.roving!==undefined)&&
               (!spatial||!prop.isSpatial||k.inTangent&&k.inTangent.length!==spatial))throw Error('INVALID_SPATIAL_KEY');
            if(k.roving&&(i===0||i===keys.length-1))throw Error('ROVING_INTERIOR_KEY_REQUIRED');
            if(k.roving)hasRoving=true;
            times.push(k.at);
            if(p.mode==='add'&&prop.numKeys&&Math.abs(prop.keyTime(prop.nearestKeyIndex(k.at))-k.at)<1e-7)throw Error('KEY_EXISTS');
            values.push(api.next(c,prop,k.value));
            if(type==='SHAPE'&&values[i].vertices.length!==vertices)throw Error('PATH_VERTEX_COUNT_MISMATCH');
            eases.push({incoming:makeEase(k.easeIn||k.ease),outgoing:makeEase(k.easeOut||k.ease)});
        }
        if(p.mode==='replace'||p.mode==='delete')for(i=prop.numKeys;i>=1;i--)
            if(prop.keyTime(i)>=p.range[0]&&prop.keyTime(i)<=p.range[1])remove.push(i);
        var prior=prop.numKeys;
        return c.change({priorKeyCount:prior,removeIndices:remove,writeKeys:keys},function(){
            prop=api.resolve(c);
            for(i=0;i<remove.length;i++)prop.removeKey(remove[i]);
            var indices=[],batch=keys.length>1&&typeof prop.setValuesAtTimes==='function';
            if(batch)prop.setValuesAtTimes(times,values);
            else for(i=0;i<keys.length;i++)prop.setValueAtTime(times[i],values[i]);
            for(i=0;i<keys.length;i++){
                k=keys[i];
                var idx=prop.nearestKeyIndex(k.at);
                if(Math.abs(prop.keyTime(idx)-k.at)>1e-7)throw Error('KEY_TIMESTAMP_UNVERIFIED');
                indices.push(idx);
                if(k.interpolation||k.incoming)prop.setInterpolationTypeAtKey(idx,KeyframeInterpolationType[k.incoming||k.interpolation],KeyframeInterpolationType[k.outgoing||k.interpolation]);
                if(eases[i].incoming.length)prop.setTemporalEaseAtKey(idx,eases[i].incoming,eases[i].outgoing);
                if(k.temporalContinuous!==undefined)prop.setTemporalContinuousAtKey(idx,k.temporalContinuous);
                if(k.temporalAuto!==undefined)prop.setTemporalAutoBezierAtKey(idx,k.temporalAuto);
                if(k.inTangent)prop.setSpatialTangentsAtKey(idx,k.inTangent,k.outTangent);
                if(k.spatialContinuous!==undefined)prop.setSpatialContinuousAtKey(idx,k.spatialContinuous);
                if(k.spatialAuto!==undefined)prop.setSpatialAutoBezierAtKey(idx,k.spatialAuto);
            }
            if(spatial)for(i=0;i<keys.length;i++)if(keys[i].roving!==undefined){
                prop.setRovingAtKey(indices[i],keys[i].roving);
                if(prop.keyRoving(indices[i])!==keys[i].roving)throw Error('ROVING_UNVERIFIED');
            }
            var samples=[],different=[];
            for(i=0;i<keys.length;i++){
                var actual=api.sample(prop,hasRoving?prop.keyTime(indices[i]):keys[i].at);
                if(c.encode(actual.stored)!==c.encode(api.serialize(prop,values[i])))different.push(i);
                if(i<4||i===keys.length-1)samples.push(actual);
            }
            return {priorKeyCount:prior,keyCount:prop.numKeys,removed:remove.length,bulk:batch,roving:hasRoving,samples:samples,storedDifferences:different,
                midpoint:api.sample(prop,(p.range[0]+p.range[1])/2)};
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
