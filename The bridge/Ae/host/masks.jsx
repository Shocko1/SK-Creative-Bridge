(function(api){
    function group(c){
        var masks=c.layerById(c.comp,c.input.layerId).property('ADBE Mask Parade');
        if(!masks)throw Error('MASK_UNAVAILABLE');
        return masks;
    }
    function readMask(c,index){
        var mask=group(c).property(index),time=c.input.at===undefined?c.comp.time:c.input.at;
        if(!mask||mask.matchName!=='ADBE Mask Atom')throw Error('MASK_TARGET_CHANGED');
        if(time<0||time>c.comp.duration)throw Error('TIME_OUTSIDE_COMPOSITION');
        function get(key){return mask.property(key).valueAtTime(time,false);}
        var path=mask.property('ADBE Mask Shape');
        return {index:index,name:mask.name,locked:mask.locked,inverted:mask.inverted,mode:String(mask.maskMode),color:mask.color,
            rotoBezier:mask.rotoBezier,at:time,space:'layer',keyCount:path.numKeys,geometry:api.serialize(path,path.valueAtTime(time,false)),
            feather:get('ADBE Mask Feather'),opacity:get('ADBE Mask Opacity'),expansion:get('ADBE Mask Offset')};
    }
    api.actions.masks=function(c){
        var p=c.input,n=group(c).numProperties,items=[];
        for(var i=p.offset+1;i<=n&&items.length<p.limit;i++)items.push(readMask(c,i));
        return {items:items,total:n,nextOffset:p.offset+items.length<n?p.offset+items.length:null};
    };
    api.actions.editMask=function(c){
        var p=c.input,g=group(c),count=g.numProperties,v=p.values||{},before=readMask(c,p.index),i;
        if(before.name!==p.expectedName)throw Error('MASK_TARGET_CHANGED');
        if(before.locked){
            if(p.mode!=='update'||v.locked!==false)throw Error('MASK_LOCKED');
            for(var k in v)if(v.hasOwnProperty(k)&&k!=='locked')throw Error('UNLOCK_SEPARATELY');
        }
        if(p.mode==='move'&&p.toIndex>count)throw Error('INVALID_MASK_DESTINATION');
        var props={geometry:'ADBE Mask Shape',feather:'ADBE Mask Feather',opacity:'ADBE Mask Opacity',expansion:'ADBE Mask Offset'};
        for(i in props)if(props.hasOwnProperty(i)&&v[i]!==undefined)c.requireWritableProperty(g.property(p.index).property(props[i]),false);
        return c.change({before:before,mode:p.mode,requested:v,toIndex:p.toIndex},function(){
            var current=group(c).property(p.index),index=p.index;
            if(current.name!==p.expectedName)throw Error('MASK_TARGET_CHANGED');
            if(p.mode==='remove'){
                current.remove();
                if(group(c).numProperties!==count-1)throw Error('MASK_REMOVAL_UNVERIFIED');
                return {removed:before,remaining:count-1};
            }
            if(p.mode==='duplicate'){
                index=current.duplicate().propertyIndex;
                if(group(c).numProperties!==count+1)throw Error('MASK_COPY_UNVERIFIED');
            }else if(p.mode==='move'){current.moveTo(p.toIndex);index=p.toIndex;}
            else{
                if(v.mode!==undefined)current.maskMode=MaskMode[v.mode];
                if(v.inverted!==undefined)current.inverted=v.inverted;
                if(v.name!==undefined)current.name=v.name;
                if(v.rotoBezier!==undefined)current.rotoBezier=v.rotoBezier;
                if(v.color!==undefined)current.color=v.color;
                for(i in props)if(props.hasOwnProperty(i)&&v[i]!==undefined)
                    current.property(props[i]).setValue(i==='geometry'?api.geometry(v.geometry):v[i]);
                if(v.locked!==undefined)current.locked=v.locked;
            }
            var after=readMask(c,index);
            if(p.mode==='move'&&after.name!==before.name)throw Error('MASK_MOVE_UNVERIFIED');
            return {before:before,after:after};
        });
    };
    api.actions.addMask=function(c){
        var p=c.input,geometry=api.geometry(p.geometry),mode=MaskMode[p.mode||'ADD'];
        function masks(){return c.layerById(c.comp,p.layerId).property('ADBE Mask Parade');}
        if(!masks()||!masks().canAddProperty('ADBE Mask Atom')||mode===undefined)throw Error('MASK_UNAVAILABLE');
        return c.change({geometry:p.geometry,mode:p.mode||'ADD'},function(){
            var index=masks().addProperty('ADBE Mask Atom').propertyIndex,mask=masks().property(index);
            if(!mask||mask.matchName!=='ADBE Mask Atom')throw Error('MASK_TARGET_CHANGED');
            if(p.name)mask.name=p.name;
            mask.maskMode=mode;
            if(p.inverted!==undefined)mask.inverted=p.inverted;
            if(p.color!==undefined)mask.color=p.color;
            if(p.rotoBezier!==undefined)mask.rotoBezier=p.rotoBezier;
            var path=mask.property('ADBE Mask Shape');
            path.setValue(geometry);
            if(p.feather!==undefined)mask.property('ADBE Mask Feather').setValue(p.feather);
            if(p.opacity!==undefined)mask.property('ADBE Mask Opacity').setValue(p.opacity);
            if(p.expansion!==undefined)mask.property('ADBE Mask Offset').setValue(p.expansion);
            if(p.locked!==undefined)mask.locked=p.locked;
            return {maskIndex:index,name:mask.name,geometry:api.serialize(path,path.value),mode:String(mask.maskMode),inverted:mask.inverted,
                color:mask.color,rotoBezier:mask.rotoBezier,locked:mask.locked};
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
