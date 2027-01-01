(function(api){
    function kind(prop) {
        if(prop.propertyType===PropertyType.PROPERTY)return 'PROPERTY';
        if(prop.propertyType===PropertyType.INDEXED_GROUP)return 'INDEXED_GROUP';
        return 'NAMED_GROUP';
    }
    function valueKind(prop) {
        var names=['OneD','TwoD','ThreeD','TwoD_SPATIAL','ThreeD_SPATIAL','COLOR','LAYER_INDEX','MASK_INDEX',
            'SHAPE','MARKER','TEXT_DOCUMENT','CUSTOM_VALUE','NO_VALUE'];
        for(var i=0;i<names.length;i++)if(PropertyValueType[names[i]]===prop.propertyValueType)return names[i];
        return 'UNKNOWN';
    }
    function children(parent,root) {
        var rows=[], counts={}, i, p;
        function add(prop,index,named) {
            if(!prop)return;
            var k='k'+prop.matchName;
            if(named&&counts[k])return;
            counts[k]=(counts[k]||0)+1;
            var segment={matchName:prop.matchName,name:prop.name,occurrence:counts[k],expectedType:kind(prop)};
            if(index)segment.index=index;
            if(segment.expectedType==='PROPERTY')segment.expectedValueType=valueKind(prop);
            rows.push({prop:prop,segment:segment});
        }
        for(i=1;i<=parent.numProperties;i++)add(parent.property(i),i,false);
        if(root)for(i=0;i<api.named.length;i++){
            try { p=parent.property(api.named[i]); } catch(ignored){p=null;}
            add(p,null,true);
        }
        return rows;
    }
    function resolve(c) {
        var path=c.input.path;
        var prop=c.layerById(c.composition(c.targetProject()),c.input.layerId);
        for(var i=0;i<path.length;i++){
            var selector=path[i], rows=children(prop,i===0), matches=[], seen=0;
            for(var j=0;j<rows.length;j++){
                var s=rows[j].segment;
                if(selector.matchName?s.matchName!==selector.matchName:selector.name&&s.name!==selector.name)continue;
                seen++;
                if(selector.occurrence&&seen!==selector.occurrence)continue;
                if(selector.index&&selector.index!==s.index)continue;
                if(selector.name&&selector.name!==s.name)continue;
                matches.push(rows[j]);
            }
            if(matches.length>1)throw Error('AMBIGUOUS_PROPERTY_SELECTOR');
            if(!matches.length)throw Error('PROPERTY_NOT_FOUND');
            var chosen=matches[0];
            if((selector.expectedType&&chosen.segment.expectedType!==selector.expectedType)||
                (selector.expectedValueType&&chosen.segment.expectedValueType!==selector.expectedValueType))
                throw Error('PROPERTY_TYPE_CHANGED');
            prop=chosen.prop;
            if(prop.locked&&c.writing)throw Error('PROPERTY_LOCKED');
        }
        return prop;
    }
    function meta(prop){
        var row={type:kind(prop),name:prop.name,matchName:prop.matchName,index:prop.propertyIndex,modified:prop.isModified};
        if(row.type!=='PROPERTY'){row.children=prop.numProperties; return row;}
        row.valueType=valueKind(prop);
        row.units=prop.unitsText;
        row.keyCount=prop.numKeys;
        row.animatable=prop.canVaryOverTime;
        row.canSetExpression=prop.canSetExpression;
        row.expressionEnabled=prop.expressionEnabled;
        if(prop.isSeparationLeader)row.separated=prop.dimensionsSeparated;
        if(prop.isSeparationFollower)row.axis=prop.separationDimension;
        if(prop.hasMin)row.min=prop.minValue;
        if(prop.hasMax)row.max=prop.maxValue;
        return row;
    }
    api.actions.inspectTree=function(c){
        var p=c.input, rows=[], count=0, more=false, query=(p.query||'').toLowerCase(), bytes=0;
        function emit(row) {
            if(query&&(row.name+' '+(row.matchName||'')).toLowerCase().indexOf(query)<0)return;
            if(count++<p.offset)return;
            var size=c.encode(row).length;
            if(rows.length>=p.limit||bytes+size>240000){more=true;return;}
            rows.push(row);bytes+=size;
        }
        function walk(prop,root,path,depth,compId,layerId) {
            if(!depth||more)return;
            var list=children(prop,root);
            for(var i=0;i<list.length&&!more;i++){
                var row=meta(list[i].prop);
                row.path=path.concat([list[i].segment]);row.compId=compId;row.layerId=layerId;
                emit(row);
                if(row.type!=='PROPERTY')walk(list[i].prop,false,row.path,depth-1,compId,layerId);
            }
        }
        function layers(comp,depth){
            if(!depth)return;
            for(var l=1;l<=comp.numLayers&&!more;l++){
                var layer=comp.layer(l);
                emit({type:'layer',compId:comp.id,layerId:layer.id,index:l,name:layer.name,locked:layer.locked});
                walk(layer,true,[],depth-1,comp.id,layer.id);
            }
        }
        if(c.layer)walk(resolve(c),!p.path.length,p.path,p.depth,p.compId,p.layerId);
        else if(c.comp)layers(c.comp,p.depth);
        else for(var i=1;i<=c.project.numItems&&!more;i++){
            var item=c.project.item(i);
            if(!(item instanceof CompItem))continue;
            emit({type:'composition',name:item.name,compId:item.id});layers(item,p.depth-1);
        }
        if(more&&!rows.length)throw Error('PROPERTY_RESPONSE_TOO_LARGE');
        return {items:rows,nextOffset:more?p.offset+rows.length:null,expressionEngine:c.project.expressionEngine};
    };
    function serialize(prop,value){
        switch(valueKind(prop)){
        case 'TEXT_DOCUMENT':
            return {text:value.text,font:value.font,fontSize:value.fontSize,tracking:value.tracking,
                direction:String(value.direction),justification:String(value.justification),
                substituted:value.fontObject?value.fontObject.isSubstitute:null};
        case 'SHAPE':
            return {vertices:value.vertices,inTangents:value.inTangents,outTangents:value.outTangents,closed:value.closed};
        case 'MARKER':
            return {comment:value.comment,chapter:value.chapter,duration:value.duration,url:value.url,
                label:value.label,parameters:value.getParameters()};
        case 'CUSTOM_VALUE':case 'UNKNOWN':case 'NO_VALUE':throw Error('PROPERTY_VALUE_UNSUPPORTED');
        default:return value;
        }
    }
    function sample(prop,time){
        if(kind(prop)!=='PROPERTY')throw Error('LEAF_PROPERTY_REQUIRED');
        if(/^(CUSTOM_VALUE|NO_VALUE|UNKNOWN)$/.test(valueKind(prop)))throw Error('PROPERTY_VALUE_UNSUPPORTED');
        return {at:time,stored:serialize(prop,prop.valueAtTime(time,true)),evaluated:serialize(prop,prop.valueAtTime(time,false))};
    }
    function at(c){
        var time=c.input.at===undefined?c.comp.time:c.input.at;
        if(time<0||time>c.comp.duration)throw Error('TIME_OUTSIDE_COMPOSITION');
        return time;
    }
    function next(c,prop,v) {
        var type=valueKind(prop);
        if(type==='LAYER_INDEX'){
            if(!v||v.targetLayerId===undefined)throw Error('TARGET_LAYER_ID_REQUIRED');
            return v.targetLayerId===null?0:c.layerById(c.comp,v.targetLayerId).index;
        }
        if(type==='MASK_INDEX'){
            var masks=c.layer.property('ADBE Mask Parade');
            if(!masks||typeof v!=='number'||v%1||v<0||v>masks.numProperties)throw Error('INVALID_MASK_INDEX');
            return v;
        }
        if(type==='SHAPE'){
            if(!v||!v.vertices)throw Error('INVALID_PATH_GEOMETRY');
            return api.geometry(v);
        }
        if(!c.supportedControl(prop))throw Error('PROPERTY_WRITE_UNSUPPORTED');
        if(typeof v==='boolean')v=v?1:0;
        c.checkValue(prop,v);
        return v;
    }
    api.actions.readProperty=function(c){
        var prop=resolve(c);return {property:meta(prop),value:sample(prop,at(c))};
    };
    api.actions.setProperty=function(c){
        c.writing=true;
        var p=c.input, prop=resolve(c), time=at(c), before=sample(prop,time);
        c.requireWritableProperty(prop,false);
        if(p.expectedValue!==undefined&&c.encode(before.stored)!==c.encode(p.expectedValue))throw Error('PROPERTY_VALUE_CHANGED');
        var v=next(c,prop,p.value), requested=serialize(prop,v);
        return c.change({before:before,requested:requested},function(){
            prop=resolve(c);
            if(c.encode(sample(prop,time).stored)!==c.encode(before.stored))throw Error('PROPERTY_VALUE_CHANGED');
            prop.setValue(v);
            var after=sample(prop,time);
            return {before:before,requested:requested,after:after,storedDiffers:c.encode(requested)!==c.encode(after.stored)};
        });
    };
    api.resolve=resolve;api.kind=kind;api.valueKind=valueKind;api.serialize=serialize;api.sample=sample;api.next=next;
    api.moduleCount++;
}($.global.SK_AE));
