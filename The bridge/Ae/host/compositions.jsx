(function(api){
    api.actions.updateComposition=function(c){
        var comp=c.comp,v=c.input.values,prior={},blocked=[],k,i,keys=0,reduce=false,review=c.input.settings;
        for(k in v)if(v.hasOwnProperty(k)){
            if(comp[k]===undefined)throw Error('COMPOSITION_FIELD_UNAVAILABLE');
            prior[k]=comp[k];
        }
        if(v.renderer){
            var valid=false;
            for(i=0;i<comp.renderers.length;i++)if(comp.renderers[i]===v.renderer)valid=true;
            if(!valid)throw Error('RENDERER_UNAVAILABLE');
        }
        if(v.duration!==undefined&&v.duration<comp.duration){
            reduce=true;
            function countPast(prop){
                if(!prop||!prop.numKeys)return;
                for(var j=prop.numKeys;j>=1&&prop.keyTime(j)>=v.duration-1e-7;j--)keys++;
            }
            if(Math.abs(v.duration/comp.frameDuration-Math.round(v.duration/comp.frameDuration))>.0001)throw Error('FRAME_BOUNDARY_REQUIRED');
            if(v.frameRate!==undefined)throw Error('CHANGE_DURATION_SEPARATELY');
            for(i=1;i<=comp.numLayers;i++){
                if(comp.layer(i).outPoint>v.duration+1e-7)blocked.push(comp.layer(i).id);
                api.scanLayer(comp.layer(i),countPast);
            }
            countPast(comp.markerProperty);
            if(!c.preview&&(!review||review.reviewedDuration!==v.duration||c.encode(review.affectedLayerIds)!==c.encode(blocked)||
                  review.keysPastEnd!==keys))throw Error('REVIEW_DURATION_REDUCTION_REQUIRED');
        }
        var start=v.workAreaStart===undefined?comp.workAreaStart:v.workAreaStart;
        var duration=v.workAreaDuration===undefined?comp.workAreaDuration:v.workAreaDuration;
        if(reduce){
            if(v.workAreaStart===undefined&&start>=v.duration)start=0;
            if(v.workAreaDuration===undefined)duration=Math.min(duration,v.duration-start);
            if(duration<comp.frameDuration-1e-7)throw Error('WORK_AREA_OUTSIDE_COMPOSITION');
        }
        if((reduce||v.workAreaStart!==undefined||v.workAreaDuration!==undefined)&&start+duration>(v.duration||comp.duration)+1e-7)
            throw Error('WORK_AREA_OUTSIDE_COMPOSITION');
        return c.change({before:prior,requested:v,layersPastEnd:blocked,keysPastEnd:keys,review:reduce?{reviewedDuration:v.duration,affectedLayerIds:blocked,keysPastEnd:keys}:null,workArea:{start:start,duration:duration}},function(){
            if(v.duration!==undefined)comp.duration=v.duration;
            for(k in v)if(v.hasOwnProperty(k)&&k!=='duration'&&k!=='workAreaStart'&&k!=='workAreaDuration')comp[k]=v[k];
            if(reduce||v.workAreaStart!==undefined||v.workAreaDuration!==undefined){
                if(start>comp.workAreaStart){comp.workAreaDuration=duration;comp.workAreaStart=start;}
                else {comp.workAreaStart=start;comp.workAreaDuration=duration;}
            }
            var after={};
            for(k in v)if(v.hasOwnProperty(k))after[k]=comp[k];
            if(reduce&&(Math.abs(comp.duration-v.duration)>.00001||Math.abs(comp.workAreaStart-start)>.00001||Math.abs(comp.workAreaDuration-duration)>.00001))throw Error('DURATION_UNVERIFIED');
            if(v.renderer&&after.renderer!==v.renderer)throw Error('RENDERER_NOT_APPLIED');
            return {before:prior,after:after,composition:c.describe(comp)};
        });
    };
    api.actions.duplicateComposition=function(c){
        var p=c.input,copies={},ids={};
        function duplicate(comp){
            var key='id'+comp.id;
            if(copies[key])return copies[key];
            var copy=comp.duplicate();
            copies[key]=copy;ids[comp.id]=copy.id;
            if(p.deep)for(var i=1;i<=comp.numLayers;i++){
                var source=comp.layer(i).source;
                if(!(source instanceof CompItem))continue;
                var next=duplicate(source);
                copy.layer(i).replaceSource(next,false);
                if(copy.layer(i).source.id!==next.id)throw Error('NESTED_COPY_UNVERIFIED');
            }
            return copy;
        }
        return c.change({source:c.describe(c.comp),deep:p.deep===true,name:p.name},function(){
            var copy=duplicate(c.comp);
            if(p.name)copy.name=p.name;
            return {composition:c.describe(copy),compositionIds:ids};
        });
    };
    // Frame counts must include both indexed groups and AE's named top-level groups.
    api.scanLayer=function(layer,visit){
        var scanned=0;
        function walk(g,depth){
            if(!g)return;
            if(++scanned>50000||depth>50)throw Error('LAYER_INSPECTION_LIMIT');
            if(g.propertyType===PropertyType.PROPERTY){visit(g);return;}
            var roots={},i,v;
            for(i=1;i<=g.numProperties;i++){
                v=g.property(i);if(!v)continue;
                roots['m'+v.matchName]=true;walk(v,depth+1);
            }
            if(!depth)for(i=0;i<api.named.length;i++)if(!roots['m'+api.named[i]]){
                try{v=g.property(api.named[i]);}catch(noGroup){v=null;}
                walk(v,1);
            }
        }
        walk(layer,0);
    };
    api.moduleCount++;
}($.global.SK_AE));
