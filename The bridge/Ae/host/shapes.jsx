(function(api){
    api.geometry=function(spec){
        var shape=new Shape(),zeros=[];
        for(var i=0;i<spec.vertices.length;i++)zeros.push([0,0]);
        shape.vertices=spec.vertices;shape.closed=spec.closed;
        shape.inTangents=spec.inTangents||zeros;
        shape.outTangents=spec.outTangents||zeros;
        return shape;
    };
    api.actions.addShape=function(c){
        var p=c.input,geometry=api.geometry(p.geometry);
        function root(){return c.layerById(c.comp,p.layerId).property('ADBE Root Vectors Group');}
        if(!root()||!root().canAddProperty('ADBE Vector Group'))throw Error('SHAPE_LAYER_REQUIRED');
        return c.change({name:p.name,geometry:p.geometry,operators:p.operators||[]},function(){
            var index=root().addProperty('ADBE Vector Group').propertyIndex;
            function group(){return root().property(index);}
            function contents(){return group().property('ADBE Vectors Group');}
            function append(match){
                if(!contents().canAddProperty(match))throw Error('SHAPE_OPERATOR_UNAVAILABLE');
                var i=contents().addProperty(match).propertyIndex;
                var added=contents().property(i);
                if(added.matchName!==match)throw Error('SHAPE_TARGET_CHANGED');
                return added;
            }
            if(p.name)group().name=p.name;
            append('ADBE Vector Shape - Group').property('ADBE Vector Shape').setValue(geometry);
            if(p.fill)append('ADBE Vector Graphic - Fill').property('ADBE Vector Fill Color').setValue(p.fill);
            if(p.stroke){
                var stroke=append('ADBE Vector Graphic - Stroke');
                stroke.property('ADBE Vector Stroke Color').setValue(p.stroke);
                stroke.property('ADBE Vector Stroke Width').setValue(p.strokeWidth);
            }
            var operators=p.operators||[],actual=[];
            for(var i=0;i<operators.length;i++)actual.push(append('ADBE Vector Filter - '+operators[i]).matchName);
            var path=contents().property(1).property('ADBE Vector Shape');
            return {groupIndex:index,groupName:group().name,geometry:api.serialize(path,path.value),operators:actual};
        });
    };
    api.actions.buildShape=function(c){
        var input=c.input.settings,summary=[];
        function root(){return c.layerById(c.comp,c.input.layerId).property('ADBE Root Vectors Group');}
        function access(indices){
            var o=root();
            for(var i=0;i<indices.length;i++)o=o.property(indices[i]);
            return o;
        }
        function append(indices,kind){
            var parent=access(indices);
            if(!parent||!parent.canAddProperty(kind))throw Error('VECTOR_PROPERTY_UNAVAILABLE '+kind);
            var pos=parent.addProperty(kind).propertyIndex,next=indices.concat([pos]);
            if(access(next).matchName!==kind)throw Error('VECTOR_GROUP_CHANGED');
            return next;
        }
        function equal(a,b){
            if(a instanceof Array){
                if(a.length!==b.length)return false;
                for(var i=0;i<a.length;i++)if(!equal(a[i],b[i]))return false;
                return true;
            }
            return typeof a==='number'&&Math.abs(a-b)<.0001;
        }
        function put(node,suffix,value){
            if(value===undefined)return;
            var prop=access(node).property('ADBE Vector '+suffix);
            if(!prop)throw Error('VECTOR_SETTING_UNAVAILABLE '+suffix);
            if(value instanceof Array&&value.length===4&&prop.value.length===3&&value[3]===1)value=value.slice(0,3);
            c.checkValue(prop,value);prop.setValue(value);
            if(!equal(value,prop.value))throw Error('VECTOR_SETTING_UNVERIFIED '+suffix);
        }
        function stroke(node,x){
            var caps={butt:1,round:2,square:3},joins={miter:1,round:2,bevel:3};
            put(node,'Stroke Width',x.width);put(node,'Stroke Line Cap',caps[x.cap]);put(node,'Stroke Line Join',joins[x.join]);
            if(!x.dashes)return;
            var d=node.concat(['ADBE Vector Stroke Dashes']),n;
            function dash(suffix,val){
                var key='Stroke '+suffix,g=access(d),full='ADBE Vector '+key;
                if(g.canAddProperty(full))append(d,full);else if(!g.property(full))throw Error('DASH_UNAVAILABLE');
                put(d,key,val);
            }
            for(n=0;n<x.dashes.length;n++)dash((n%2?'Gap ':'Dash ')+(1+Math.floor(n/2)),x.dashes[n]);
            if(x.offset!==undefined)dash('Offset',x.offset);
        }
        function probeColors(node){
            var prop=access(node).property('ADBE Vector Grad Colors');
            var result={present:!!prop,alternative:'ae.composition.addGradient'};
            if(!prop)return result;
            result.type=String(prop.propertyValueType);
            result.supportsExpressions=!!prop.canSetExpression;
            var disposable=/[\\\/]One time use things[\\\/]/i.test(c.currentPath());
            var value=null;
            try{value=prop.value;result.readable=value!==null&&value!==undefined;}
            catch(readError){result.readable=false;result.readError=String(readError).slice(0,180);}
            if(disposable){
                // On a newly created test group only. Never write a guess to an opaque
                // value on a real project. Remove the probe even on an unexpected success.
                var group=append([],'ADBE Vector Group'),temp=group.concat(['ADBE Vectors Group']);
                try{
                    var kind=access(node).matchName,checkNode=append(temp,kind);
                    var target=access(checkNode).property('ADBE Vector Grad Colors');
                    result.tested=true;
                    try{
                        target.setValue([[0,1,0,0,1],[1,0,0,1,1]]);
                        result.arrayAccepted=true;
                    }catch(writeError){result.arrayAccepted=false;result.writeError=String(writeError).slice(0,200);}
                }finally{access(group).remove();}
            }
            return result;
        }
        function populate(group,spec,level){
            var t=group.concat(['ADBE Vector Transform Group']),v=spec.transform||{},g=group.concat(['ADBE Vectors Group']);
            var tr={anchor:'Anchor',position:'Position',scale:'Scale',rotation:'Rotation',opacity:'Group Opacity',skew:'Skew',axis:'Skew Axis'};
            for(var k in tr)if(tr.hasOwnProperty(k))put(t,tr[k],v[k]);
            var names={group:'Group',rect:'Shape - Rect',ellipse:'Shape - Ellipse',star:'Shape - Star',polygon:'Shape - Star',
                path:'Shape - Group',fill:'Graphic - Fill',stroke:'Graphic - Stroke',gradientFill:'Graphic - G-Fill',gradientStroke:'Graphic - G-Stroke'};
            for(var i=0;i<spec.items.length;i++){
                var x=spec.items[i],kind=x.kind,match='ADBE Vector '+(kind==='operator'?'Filter - '+x.operator:names[kind]);
                var node=append(g,match),display=x.name||(x.group&&x.group.name);
                if(display)access(node).name=display;
                summary.push({kind:kind,matchName:match,depth:level,index:access(node).propertyIndex,name:access(node).name});
                if(kind==='group')populate(node,x.group,level+1);
                if(kind==='rect'||kind==='ellipse'){
                    var prefix=kind==='rect'?'Rect ':'Ellipse ';
                    put(node,prefix+'Position',x.position);put(node,prefix+'Size',x.size);put(node,'Rect Roundness',x.roundness);
                }
                if(kind==='star'||kind==='polygon'){
                    put(node,'Star Type',kind==='star'?1:2);put(node,'Star Points',x.points);put(node,'Star Position',x.position);
                    put(node,'Star Rotation',x.rotation);put(node,'Star Outer Radius',x.outerRadius);put(node,'Star Inner Radius',x.innerRadius);
                }
                if(kind==='path'){
                    var pathProp=access(node).property('ADBE Vector Shape'),s=api.geometry(x.geometry);
                    pathProp.setValue(s);
                    if(!equal(pathProp.value.vertices,s.vertices)||pathProp.value.closed!==s.closed||
                        !equal(pathProp.value.inTangents,s.inTangents)||!equal(pathProp.value.outTangents,s.outTangents))throw Error('SHAPE_GEOMETRY_UNVERIFIED');
                }
                if(kind==='fill'||kind==='gradientFill'){put(node,'Fill Color',x.color);put(node,'Fill Opacity',x.opacity);}
                if(kind==='stroke'||kind==='gradientStroke'){put(node,'Stroke Color',x.color);put(node,'Stroke Opacity',x.opacity);stroke(node,x);}
                if(kind==='gradientFill'||kind==='gradientStroke'){
                    put(node,'Grad Type',x.type==='linear'?1:2);put(node,'Grad Start Pt',x.start);put(node,'Grad End Pt',x.end);
                    summary[summary.length-1].stops='native-default';
                    summary[summary.length-1].channels=probeColors(node);
                }
            }
            if(access(g).numProperties!==spec.items.length)throw Error('VECTOR_ORDER_UNVERIFIED');
        }
        if(!root()||!root().canAddProperty('ADBE Vector Group'))throw Error('SHAPE_LAYER_REQUIRED');
        return c.change({group:input},function(){
            var group=append([],'ADBE Vector Group'),prior=group[0]-1;
            try{
                if(input.name)access(group).name=input.name;
                populate(group,input,1);
                return {groupIndex:group[0],groupName:access(group).name,entries:summary};
            }catch(failure){
                if(root().numProperties===prior+1&&access(group).matchName==='ADBE Vector Group')access(group).remove();
                if(root().numProperties!==prior)throw Error('VECTOR_CLEANUP_UNVERIFIED');
                throw failure;
            }
        });
    };
    // Native ramps used as luma mattes. Each color is an ordinary editable vector
    // fill. The matte reaches 100% at the next stop, so only adjacent stops mix.
    api.actions.addGradient=function(c){
        var comp=c.comp,p=c.input,o=p.settings,name=p.name||'SK Gradient';
        var w=comp.width,h=comp.height,radial=o.type==='radial',a=o.start,b=o.end;
        function at(t){return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];}
        var spec={name:name,gradient:o,method:'editable-luma-ramps',layers:o.stops.length*2-1};
        if(comp.pixelAspect!==1)throw Error('SQUARE_PIXELS_REQUIRED');
        return c.change(spec,function(){
            var scene=c.project.items.addComp(name,w,h,1,comp.duration,comp.frameRate);
            var parentLayer=null,done=false,details=[];
            function value(prop,v){
                if(!prop)throw Error('GRADIENT_PARAMETER_UNAVAILABLE');
                var before=prop.value;
                if(v instanceof Array&&v.length===3&&before.length===4)v=[v[0],v[1],v[2],1];
                if(v instanceof Array&&v.length===2&&before.length===3)v=[v[0],v[1],0];
                c.checkValue(prop,v);prop.setValue(v);
                var after=prop.value;
                if(v instanceof Array){
                    for(var i=0;i<v.length;i++)if(Math.abs(after[i]-v[i])>.0005)throw Error('GRADIENT_COLOR_UNVERIFIED');
                }else if(Math.abs(after-v)>.0005)throw Error('GRADIENT_CONTROL_UNVERIFIED');
            }
            function fill(title,rgb){
                var layer=scene.layers.addShape();layer.name=title;
                var transform=layer.property('ADBE Transform Group'),center=[w/2,h/2];
                value(transform.property('ADBE Anchor Point'),center);
                value(transform.property('ADBE Position'),center);
                function contents(){return layer.property('ADBE Root Vectors Group');}
                var rect=contents().addProperty('ADBE Vector Shape - Rect');
                value(rect.property('ADBE Vector Rect Size'),[w,h]);
                value(rect.property('ADBE Vector Rect Position'),center);
                var paint=contents().addProperty('ADBE Vector Graphic - Fill');
                value(paint.property('ADBE Vector Fill Color'),rgb);
                return layer;
            }
            function effect(l,match){
                var group=l.property('ADBE Effect Parade');
                if(!group.canAddProperty(match))throw Error('GRADIENT_EFFECT_UNAVAILABLE '+match);
                return group.addProperty(match);
            }
            function control(g,label,key){
                var prop=g.property(label)||g.property(key);
                if(!prop)throw Error('GRADIENT_CONTROL_MISSING '+key);
                return prop;
            }
            function levels(l,black){
                var fx=effect(l,'ADBE Pro Levels2'),inB=null,inW=null,names=[];
                for(var i=1;i<=fx.numProperties;i++){
                    var prop=fx.property(i);
                    if(!prop)continue;
                    if(names.length<12)names.push(prop.matchName+'='+prop.name);
                    if(!inB&&prop.name==='Input Black')inB=prop;
                    if(!inW&&prop.name==='Input White')inW=prop;
                }
                if(!inB||!inW||inB.value!==0||!(inW.value>0))throw Error('GRADIENT_LEVELS_CONTROL '+names.join('|'));
                value(inB,black*inW.value);
                return inB.matchName;
            }
            try{
                if(scene.frameRate!==comp.frameRate&&Math.abs(scene.frameRate-comp.frameRate)>.0001)throw Error('GRADIENT_TIMING_MISMATCH');
                var base=fill('Stop 1',o.stops[0].color);
                details.push({at:0,fillId:base.id});
                for(var i=1;i<o.stops.length;i++){
                    var current=o.stops[i],prior=o.stops[i-1],channel=fill('Stop '+(i+1),current.color);
                    var mask=fill('Blend '+i+' to '+(i+1),[1,1,1]),ramp=effect(mask,'ADBE Ramp');
                    value(control(ramp,'Ramp Shape','ADBE Ramp-0005'),radial?2:1);
                    value(control(ramp,'Start of Ramp','ADBE Ramp-0001'),radial?a:at(prior.at));
                    value(control(ramp,'End of Ramp','ADBE Ramp-0003'),at(current.at));
                    value(control(ramp,'Start Color','ADBE Ramp-0002'),[0,0,0]);
                    value(control(ramp,'End Color','ADBE Ramp-0004'),[1,1,1]);
                    var code=radial&&i>1?levels(mask,prior.at/current.at):null;
                    if(!channel.setTrackMatte)throw Error('GRADIENT_MATTE_UNSUPPORTED');
                    channel.setTrackMatte(mask,TrackMatteType.LUMA);
                    mask.enabled=false;
                    if(!channel.hasTrackMatte||!channel.trackMatteLayer||channel.trackMatteLayer.id!==mask.id||
                       channel.trackMatteType!==TrackMatteType.LUMA)throw Error('GRADIENT_MATTE_UNVERIFIED');
                    details.push({at:current.at,fillId:channel.id,matteId:mask.id,levelControl:code});
                }
                parentLayer=comp.layers.add(scene);
                if(scene.numLayers!==spec.layers||!parentLayer.source||parentLayer.source.id!==scene.id)throw Error('GRADIENT_LAYER_UNVERIFIED');
                done=true;
                return {layerId:parentLayer.id,gradientCompId:scene.id,name:scene.name,method:spec.method,gradient:o,controls:details};
            }finally{
                if(!done){
                    if(parentLayer&&parentLayer.source&&parentLayer.source.id===scene.id)parentLayer.remove();
                    if(scene.usedIn.length===0)scene.remove();
                }
            }
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
