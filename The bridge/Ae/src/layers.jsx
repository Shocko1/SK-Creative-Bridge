var skMotionTransformNames = {
    position:'ADBE Position', anchor:'ADBE Anchor Point', scale:'ADBE Scale', opacity:'ADBE Opacity',
    rotation:'ADBE Rotate Z', xRotation:'ADBE Rotate X', yRotation:'ADBE Rotate Y', orientation:'ADBE Orientation',
    pointOfInterest:'ADBE Anchor Point', zoom:'ADBE Camera Zoom'
};
function skMotionProperty(layer, key) {
    if (!skMotionTransformNames.hasOwnProperty(key)) return null;
    if (key === 'pointOfInterest' && !(layer instanceof CameraLayer)) return null;
    if (key === 'anchor' && layer instanceof CameraLayer) return null;
    var group = layer.property(key === 'zoom' ? 'ADBE Camera Options Group' : 'ADBE Transform Group');
    return group ? group.property(skMotionTransformNames[key]) : null;
}

function addMotionLayers(comp, layers, captionTemplate, textControls) {
    var added = [];
    var imported = {};

    function captionControl(effects, matchName, name, value) {
        var effect = effects.addProperty(matchName);
        effect.name = name;
        effect.property(1).setValue(value);
    }

    function addText(spec) {
        var layer = spec.kind==='boxText'?comp.layers.addBoxText(spec.size,spec.text):comp.layers.addText(spec.text);
        var source = layer.property('ADBE Text Properties').property('ADBE Text Document');
        var document = source.value;
        var styledCaption = captionTemplate && spec.name !== 'Font Name';
        document.fontSize = spec.fontSize || 60;
        document.fillColor = spec.color || [1,1,1];
        document.justification = ParagraphJustification.CENTER_JUSTIFY;
        if (styledCaption) document.direction = ParagraphDirection.DIRECTION_RIGHT_TO_LEFT;
        if (spec.font) document.font = spec.font;
        source.setValue(document);
        var rect = layer.sourceRectAtTime(0,false);
        var transform = layer.property('ADBE Transform Group');
        transform.property('ADBE Anchor Point').setValue([rect.left+rect.width/2,rect.top+rect.height/2]);
        document = source.value;
        if (document.fontObject && document.fontObject.isSubstitute) throw Error('FONT_UNAVAILABLE: '+document.font);
        if (styledCaption) {
            document.applyStroke = true;
            document.strokeColor = [1,1,1];
            document.strokeWidth = 2;
            source.setValue(document);
            var effects = layer.property('ADBE Effect Parade');
            captionControl(effects,'ADBE Slider Control','Font Size x10',(spec.fontSize || 60)/10);
            captionControl(effects,'ADBE Color Control','Fill Color',spec.color || [1,1,1]);
            captionControl(effects,'ADBE Color Control','Stroke Color',[1,1,1]);
            captionControl(effects,'ADBE Slider Control','Stroke Width',2);
            source.expression = 'text.sourceText.style.setFont(thisComp.layer("Font Name").text.sourceText.toString()).setFontSize(effect("Font Size x10")(1)*10).setFillColor(effect("Fill Color")(1)).setApplyStroke(true).setStrokeColor(effect("Stroke Color")(1)).setStrokeWidth(effect("Stroke Width")(1))';
        }
        if (captionTemplate && spec.name === 'Caption Text')
            transform.property('ADBE Anchor Point').expression = 'var r=sourceRectAtTime(time,false);[r.left+r.width/2,r.top+r.height/2]';
        textControls.push(source);
        return layer;
    }

    function addShape(spec) {
        var layer = comp.layers.addShape();
        var group = layer.property('ADBE Root Vectors Group').addProperty('ADBE Vector Group');
        var contents = group.property('ADBE Vectors Group');
        var ellipse = spec.kind === 'ellipse';
        var shape = contents.addProperty(ellipse ? 'ADBE Vector Shape - Ellipse' : 'ADBE Vector Shape - Rect');
        shape.property(ellipse ? 'ADBE Vector Ellipse Size' : 'ADBE Vector Rect Size').setValue(spec.size);
        if (!ellipse) shape.property('ADBE Vector Rect Roundness').setValue(spec.roundness || 0);
        var fill = contents.addProperty('ADBE Vector Graphic - Fill');
        fill.property('ADBE Vector Fill Color').setValue(spec.color || [0.25,0.5,1]);
        return layer;
    }

    function mapPicture(layer,spec){
        function put(property,frames,kind){
            if(!property)throw Error('DL_PROPERTY_MISSING');
            var ts=[],vs=[],i,j;
            for(i=0;i<frames.length;i++){
                var f=frames[i],v=f.value;
                if(kind==='anchor'){
                    v=[v[0]*layer.source.width,v[1]*layer.source.height];
                    // AE can retain a third anchor coordinate on two-dimensional footage.
                    var before=property.value;
                    if(before&&before.length===3)v.push(before[2]);
                }
                if(kind==='time'){
                    v=f.source;
                    if(v>layer.source.duration+comp.frameDuration/2)throw Error('RETIME_SOURCE_OUTSIDE_MEDIA');
                }
                ts.push(spec.start+f.at);vs.push(v);
            }
            if(ts.length===1)property.setValue(vs[0]);
            else{
                property.setValuesAtTimes(ts,vs);
                if(kind==='time'){
                    for(i=property.numKeys;i>=1;i--){
                        var existing=property.keyTime(i),keep=false;
                        for(j=0;j<ts.length;j++)if(Math.abs(existing-ts[j])<.000001){keep=true;break;}
                        if(!keep)property.removeKey(i);
                    }
                }
                for(i=1;i<=property.numKeys;i++){
                    property.setInterpolationTypeAtKey(i,KeyframeInterpolationType.LINEAR,KeyframeInterpolationType.LINEAR);
                    if(property.isSpatial)property.setSpatialAutoBezierAtKey(i,false);
                }
            }
            function same(a,b){
                if(a instanceof Array&&b instanceof Array){if(a.length!==b.length)return false;for(var k=0;k<b.length;k++)if(!same(a[k],b[k]))return false;return true;}
                return a===b||Math.abs(Number(a)-Number(b))<.0001;
            }
            if(kind==='time'){
                if(property.numKeys!==ts.length)throw Error('RETIME_KEY_COUNT_MISMATCH_'+property.numKeys+'_OF_'+ts.length);
                for(i=1;i<vs.length;i++){
                    var mid=(ts[i-1]+ts[i])/2;
                    if(!same(property.valueAtTime(mid,true),(vs[i-1]+vs[i])/2))
                        throw Error('RETIME_SEGMENT_READBACK_MISMATCH_'+i);
                }
            }
            for(i=0;i<vs.length;i++)if(!same(property.valueAtTime(ts[i],true),vs[i]))throw Error('DL_PROPERTY_READBACK_MISMATCH_'+kind+'_'+i+'_'+String(property.valueAtTime(ts[i],true))+'_EXPECTED_'+String(vs[i]));
        }
        if(spec.sourceTimeMap){
            if(!layer.canSetTimeRemapEnabled)throw Error('TIME_REMAP_UNAVAILABLE');
            layer.timeRemapEnabled=true;
            put(layer.property('ADBE Time Remapping'),spec.sourceTimeMap,'time');
        }
        if(spec.anchorFraction)put(skMotionProperty(layer,'anchor'),spec.anchorFraction,'anchor');
        var effects=spec.mappedEffects||[];
        for(var i=0;i<effects.length;i++){
            var descriptor=effects[i],parade=layer.property('ADBE Effect Parade');
            if(!parade.canAddProperty(descriptor.matchName))throw Error('AE_EFFECT_NOT_INSTALLED: '+descriptor.matchName);
            var effect=parade.addProperty(descriptor.matchName);
            for(var j=0;j<descriptor.controls.length;j++){
                var c=descriptor.controls[j],prop=effect.property(j+1);
                if(!prop||String(prop.name)!==c.name)throw Error('AE_EFFECT_CONTROL_DIFFERS: '+c.name);
                put(prop,c.frames,'value');
            }
        }
    }
    function addMedia(spec) {
        var file = new File(spec.sourcePath);
        var key = 'source:'+file.fsName.toLowerCase();
        if (!imported.hasOwnProperty(key)) {
            var options = new ImportOptions(file);
            if (!options.canImportAs(ImportAsType.FOOTAGE)) throw Error('FOOTAGE_IMPORT_UNSUPPORTED');
            options.importAs = ImportAsType.FOOTAGE;
            imported[key] = app.project.importFile(options);
        }
        var item = imported[key];
        var offset = spec.sourceOffset || 0;
        if (offset > 0 && item.mainSource.isStill) throw Error('STILL_SOURCE_OFFSET_UNSUPPORTED');
        if (spec.kind === 'footage' && !spec.sourceTimeMap && !item.mainSource.isStill &&
            offset+spec.end-spec.start > item.duration+comp.frameDuration/2) throw Error('FOOTAGE_RANGE_OUTSIDE_SOURCE');
        var layer = comp.layers.add(item);
        layer.startTime = spec.start-offset;
        if (spec.audioEnabled !== undefined) {
            if (spec.audioEnabled && !layer.hasAudio) throw Error('FOOTAGE_HAS_NO_AUDIO');
            if (layer.hasAudio) layer.audioEnabled = spec.audioEnabled;
        }
        if (spec.videoEnabled !== undefined) {
            if (spec.videoEnabled && !layer.hasVideo) throw Error('FOOTAGE_HAS_NO_VIDEO');
            if (layer.hasVideo) layer.enabled = spec.videoEnabled;
        }
        return layer;
    }

    function addCamera(spec) {
        var layer = comp.layers.addCamera(spec.name || 'Camera', [comp.width/2,comp.height/2]);
        if(spec.oneNode){
            layer.autoOrient=AutoOrientType.NO_AUTO_ORIENT;
            if(layer.autoOrient!==AutoOrientType.NO_AUTO_ORIENT)throw Error('ONE_NODE_CAMERA_UNAVAILABLE');
        }
        if (spec.pointOfInterest !== undefined) skMotionProperty(layer,'pointOfInterest').setValue(spec.pointOfInterest);
        if (spec.zoom !== undefined) skMotionProperty(layer,'zoom').setValue(spec.zoom);
        return layer;
    }

    function animate(property, keys, start, easing) {
        var j,times=[],values=[];
        if(keys.length>1&&typeof property.setValuesAtTimes==='function'){
            for(j=0;j<keys.length;j++){times.push(start+keys[j].at);values.push(keys[j].value);}
            property.setValuesAtTimes(times,values);
        }else for (j=0;j<keys.length;j++) property.setValueAtTime(start+keys[j].at,keys[j].value);
        if (!easing || easing === 'host') return;
        var dimensions = property.propertyValueType === PropertyValueType.TwoD ? 2 :
            property.propertyValueType === PropertyValueType.ThreeD ? 3 : 1;
        var style = KeyframeInterpolationType[easing.toUpperCase()];
        for (j = 1; j <= property.numKeys; j++) {
            property.setInterpolationTypeAtKey(j,style,style);
            if (easing !== 'bezier') continue;
            var ease = [];
            for (var e = 0; e < dimensions; e++) ease.push(new KeyframeEase(0,60));
            property.setTemporalEaseAtKey(j,ease,ease);
        }
    }

    for (var i = 0; i < layers.length; i++) {
        var spec = layers[i], layer;
        if (spec.kind==='text'||spec.kind==='boxText') layer=addText(spec);
        else if(spec.kind==='solid')layer=comp.layers.addSolid(spec.color||[0,0,0],spec.name||'Solid',spec.size[0],spec.size[1],comp.pixelAspect,comp.duration);
        else if(spec.kind==='light'){
            layer=comp.layers.addLight(spec.name||'Light',[spec.position[0],spec.position[1]]);
            layer.lightType=LightType[spec.lightType];
            if(layer.lightType!==LightType[spec.lightType])throw Error('LIGHT_TYPE_UNVERIFIED');
            if(spec.color)layer.property('ADBE Light Options Group').property('ADBE Light Color').setValue(spec.color);
        }
        else if (spec.kind === 'image' || spec.kind === 'footage') layer = addMedia(spec);
        else if (spec.kind === 'camera') layer = addCamera(spec);
        else if (spec.kind === 'null') layer = comp.layers.addNull(comp.duration);
        else layer = addShape(spec);
        layer.name = spec.name || spec.kind+' '+(i+1);
        if (spec.kind!=='camera'&&spec.kind!=='light'&&spec.threeD)layer.threeDLayer=true;
        if(spec.sourceTimeMap||spec.anchorFraction||spec.mappedEffects)mapPicture(layer,spec);
        layer.inPoint = spec.start;
        layer.outPoint = spec.end;
        if(spec.kind!=='light'||spec.lightType!=='AMBIENT')skMotionProperty(layer,'position').setValue(spec.position);
        var animation = spec.animation || {};
        for (var key in animation)
            if (animation.hasOwnProperty(key)) animate(skMotionProperty(layer,key),animation[key],spec.start,spec.easing);
        added.push(layer.id);
    }
    return added;
}
