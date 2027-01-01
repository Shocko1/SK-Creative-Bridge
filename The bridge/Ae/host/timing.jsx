(function(api){
    function markerProperty(c){
        var prop=c.layer?c.layer.property('ADBE Marker'):c.comp.markerProperty;
        if(!prop)throw Error('MARKERS_UNAVAILABLE');
        return prop;
    }
    function describe(prop,i){
        var v=prop.keyValue(i);
        return {index:i,at:prop.keyTime(i),comment:v.comment,chapter:v.chapter,url:v.url,duration:v.duration,
            label:v.label,protectedRegion:v.protectedRegion,parameters:v.getParameters()};
    }
    function exact(prop,t){
        if(!prop.numKeys)return 0;
        var index=prop.nearestKeyIndex(t);
        return Math.abs(prop.keyTime(index)-t)<0.0000001?index:0;
    }
    api.actions.markers=function(c){
        var p=c.input,prop=markerProperty(c),items=[];
        for(var i=p.offset+1;i<=prop.numKeys&&items.length<p.limit;i++)items.push(describe(prop,i));
        return {scope:c.layer?'layer':'composition',total:prop.numKeys,items:items,
            nextOffset:p.offset+items.length<prop.numKeys?p.offset+items.length:null};
    };
    api.actions.editMarker=function(c){
        var p=c.input,prop=markerProperty(c),i=exact(prop,p.at),old=i?describe(prop,i):null,n=prop.numKeys,v=p.values||{};
        if(p.at>c.comp.duration||p.at+(v.duration||0)>c.comp.duration+0.0000001)throw Error('TIME_OUTSIDE_COMPOSITION');
        if(p.mode==='add'?!!i:!i||old.comment!==p.expectedComment)throw Error('MARKER_TARGET_CHANGED');
        if(c.layer&&v.protectedRegion!==undefined)throw Error('COMPOSITION_MARKER_REQUIRED');
        return c.change({before:old,scope:c.layer?'layer':'composition',requested:v,mode:p.mode},function(){
            if(p.mode==='remove'){
                prop.removeKey(i);
                if(exact(prop,p.at)||prop.numKeys!==n-1)throw Error('MARKER_DELETE_UNVERIFIED');
                return {removed:old};
            }
            var marker=i?prop.keyValue(i):new MarkerValue(v.comment||'');
            for(var k in v)if(v.hasOwnProperty(k))marker[k]=v[k];
            if(i)prop.setValueAtKey(i,marker);else prop.setValueAtTime(p.at,marker);
            var written=exact(prop,p.at);
            if(!written||prop.numKeys!==n+(i?0:1))throw Error('MARKER_WRITE_UNVERIFIED');
            var after=describe(prop,written);
            for(k in v)if(v.hasOwnProperty(k)&&v[k]!==after[k]&&!(k==='duration'&&Math.abs(v[k]-after[k])<0.000001))throw Error('MARKER_FIELD_UNVERIFIED');
            if(old&&c.encode(old.parameters)!==c.encode(after.parameters))throw Error('MARKER_PARAMETERS_CHANGED');
            return {before:old,after:after};
        });
    };
    api.actions.timeRemap=function(c){
        var p=c.input,layer=c.layer,before=layer.timeRemapEnabled,keys=p.keys||[],values=[],times=[],i;
        if(!layer.canSetTimeRemapEnabled||!layer.source||!layer.source.duration)throw Error('REMAP_UNAVAILABLE');
        function remap(){return c.layerById(c.comp,p.layerId).property('ADBE Time Remapping');}
        var n=before?remap().numKeys:0;
        if(before&&remap().expressionEnabled)throw Error('REMAP_EXPRESSION_ACTIVE');
        if(before&&(!p.enabled||keys.length)&&n&&p.discardKeys!==true)throw Error('REMAP_KEYS_PROTECTED');
        for(i=0;i<keys.length;i++){
            if(keys[i].at>c.comp.duration||keys[i].at<layer.inPoint||keys[i].at>layer.outPoint||
               keys[i].value>layer.source.duration)throw Error('REMAP_OUT_OF_RANGE');
            values.push(keys[i].value);times.push(keys[i].at);
        }
        return c.change({before:before,priorKeys:n,enabled:p.enabled,keysToWrite:keys.length},function(){
            if(before!==p.enabled)layer.timeRemapEnabled=p.enabled;
            var active=c.layerById(c.comp,p.layerId).timeRemapEnabled;
            if(active!==p.enabled)throw Error('REMAP_SWITCH_UNVERIFIED');
            if(!active)return {enabled:false,keyCount:0};
            var prop=remap(),actual=[];
            if(keys.length){
                for(i=prop.numKeys;i>0;i--)prop.removeKey(i);
                prop.setValuesAtTimes(times,values);
                if(prop.numKeys!==keys.length)throw Error('REMAP_KEYS_UNVERIFIED');
                for(i=0;i<keys.length;i++){
                    if(Math.abs(prop.keyTime(i+1)-times[i])>1e-6||Math.abs(prop.keyValue(i+1)-values[i])>1e-6)
                        throw Error('REMAP_KEYS_UNVERIFIED');
                }
            }
            for(i=1;i<=prop.numKeys&&i<=8;i++)actual.push({at:prop.keyTime(i),value:prop.keyValue(i)});
            return {enabled:true,keyCount:prop.numKeys,sample:actual,timeBase:'composition-seconds to source-seconds'};
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
