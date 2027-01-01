(function(api){
    var caps={normal:'FONT_NORMAL_CAPS',smallCaps:'FONT_SMALL_CAPS',allCaps:'FONT_ALL_CAPS',allSmallCaps:'FONT_ALL_SMALL_CAPS'};
    function str(v){return v===undefined?null:String(v);}
    function source(c){
        var g=c.layer.property('ADBE Text Properties'),prop=g&&g.property('ADBE Text Document');
        if(!prop)throw Error('TEXT_LAYER_REQUIRED');
        return prop;
    }
    function time(c){
        var t=c.input.at===undefined?c.comp.time:c.input.at;
        if(t<0||t>c.comp.duration)throw Error('TIME_OUTSIDE_COMPOSITION');
        return t;
    }
    function range(doc,r){
        if(!r)return doc;
        if(!doc.characterRange)throw Error('CHARACTER_RANGE_UNAVAILABLE');
        if(r[1]>doc.text.length||/[\uDC00-\uDFFF]/.test(doc.text.charAt(r[0]))||/[\uDC00-\uDFFF]/.test(doc.text.charAt(r[1])))
            throw Error('CHARACTER_RANGE_SPLITS_TEXT');
        return doc.characterRange(r[0],r[1]);
    }
    function style(text){
        var v={},fields=['font','fontSize','tracking','leading','baselineShift','applyStroke','strokeOverFill','strokeWidth','applyFill',
            'horizontalScale','verticalScale','fauxBold','fauxItalic','fontCapsOption','direction','justification','autoLeading','fillColor','strokeColor'];
        for(var i=0;i<fields.length;i++)try{
            var key=fields[i],value=text[key];
            if(value!==undefined)v[key]=key==='fontCapsOption'||key==='direction'||key==='justification'?str(value):value;
        }catch(ignored){}
        try{v.substituted=text.fontObject?text.fontObject.isSubstitute:null;}catch(ignoredFont){v.substituted=null;}
        return v;
    }
    function bounds(c,t){
        var r=c.layer.sourceRectAtTime(t,false),x=r.left,y=r.top,b={left:x,top:y,width:r.width,height:r.height};
        var result={localBounds:b,at:t,projected:null};
        if(Math.abs(t-c.comp.time)>1e-8||!c.layer.sourcePointToComp){result.reason='PROJECTION_REQUIRES_CURRENT_COMP_TIME';return result;}
        var corners=[[x,y],[x+r.width,y],[x+r.width,y+r.height],[x,y+r.height]],out=[],inside=true;
        try{
            for(var i=0;i<4;i++){
                var pt=c.layer.sourcePointToComp(corners[i]);
                if(!pt||!isFinite(pt[0])||!isFinite(pt[1]))throw Error('INVALID_PROJECTION');
                out.push([pt[0],pt[1]]);
                if(pt[0]<0||pt[1]<0||pt[0]>c.comp.width||pt[1]>c.comp.height)inside=false;
            }
            result.projected={corners:out,inside:inside,mode:'sourcePointToComp',requiresPreview:true};
        }catch(e){result.reason='HOST_PROJECTION_UNAVAILABLE';}
        return result;
    }
    api.actions.fonts=function(c){
        if(!app.fonts||!app.fonts.allFonts)throw Error('FONT_DISCOVERY_UNAVAILABLE');
        var p=c.input,fonts=app.fonts.allFonts,query=(p.query||'').toLowerCase(),rows=[],n=0;
        for(var i=0;i<fonts.length;i++)for(var j=0;j<fonts[i].length;j++){
            var f=fonts[i][j];
            if(query&&(f.postScriptName+' '+f.familyName+' '+f.styleName).toLowerCase().indexOf(query)<0)continue;
            if(n>=p.offset&&rows.length<p.limit)rows.push({font:f.postScriptName,family:f.familyName,style:f.styleName,
                substitute:f.isSubstitute,fontID:f.fontID});
            n++;
        }
        return {total:n,items:rows,nextOffset:p.offset+rows.length<n?p.offset+rows.length:null};
    };
    api.actions.inspectText=function(c){
        var prop=source(c),t=time(c),doc=prop.valueAtTime(t,false),r=c.input.characterRange;
        return {at:t,text:doc.text,pointText:doc.pointText,boxText:doc.boxText,boxTextSize:doc.boxText?doc.boxTextSize:null,
            boxOverflow:doc.boxText?doc.boxOverflow:null,keys:prop.numKeys,style:style(range(doc,r)),bounds:bounds(c,t),
            characterRange:r||null,expressionEnabled:prop.expressionEnabled};
    };
    api.actions.updateText=function(c){
        var p=c.input,v=p.values,prop=source(c),t=time(c),key=0;
        if(prop.numKeys){
            if(p.at===undefined)throw Error('TEXT_KEY_TIME_REQUIRED');
            key=prop.nearestKeyIndex(t);
            if(Math.abs(prop.keyTime(key)-t)>1e-7)throw Error('TEXT_KEY_NOT_FOUND');
        }
        c.requireWritableProperty(prop,!!key);
        var doc=key?prop.keyValue(key):prop.value,before=api.serialize(prop,doc),r=p.characterRange;
        if(v.font){
            if(!app.fonts||!app.fonts.getFontsByPostScriptName)throw Error('FONT_DISCOVERY_UNAVAILABLE');
            var fonts=app.fonts.getFontsByPostScriptName(v.font);
            if(!fonts||!fonts.length||fonts[0].isSubstitute)throw Error('FONT_NOT_INSTALLED');
            if(fonts.length!==1)throw Error('AMBIGUOUS_POSTSCRIPT_NAME');
        }
        if(v.text!==undefined)doc.text=v.text;
        var target=range(doc,r);
        for(var k in v)if(v.hasOwnProperty(k)){
            if(k==='text')continue;
            if(k==='direction')target.direction=v[k]==='rtl'?ParagraphDirection.DIRECTION_RIGHT_TO_LEFT:ParagraphDirection.DIRECTION_LEFT_TO_RIGHT;
            else if(k==='justification')target.justification=ParagraphJustification[v[k].toUpperCase()+'_JUSTIFY'];
            else if(k==='fontCapsOption'){
                if(typeof FontCapsOption==='undefined'||FontCapsOption[caps[v[k]]]===undefined)throw Error('CAPITALIZATION_UNAVAILABLE');
                target.fontCapsOption=FontCapsOption[caps[v[k]]];
            }else target[k]=v[k];
        }
        return c.change({before:before,requested:v,characterRange:r||null,key:key},function(){
            if(key)prop.setValueAtKey(key,doc);else prop.setValue(doc);
            var actual=key?prop.keyValue(key):prop.value,after=api.serialize(prop,actual),updated=style(range(actual,r));
            if((v.font&&updated.font!==v.font)||updated.substituted)throw Error('FONT_SUBSTITUTION_DETECTED');
            if(v.text!==undefined&&after.text!==v.text)throw Error('TEXT_READBACK_MISMATCH');
            if(v.fontCapsOption&&updated.fontCapsOption!==String(FontCapsOption[caps[v.fontCapsOption]]))throw Error('CAPITALIZATION_UNVERIFIED');
            var measured=bounds(c,t);
            return {before:before,after:after,style:updated,localBounds:measured.localBounds,bounds:measured,key:key};
        });
    };
    api.actions.addTextAnimator=function(c){
        source(c);
        var p=c.input,v=p.values,select=p.selector,names={position:'Position 3D',scale:'Scale 3D',anchor:'Anchor Point 3D',opacity:'Opacity',
            rotation:'Rotation',rotationX:'Rotation X',rotationY:'Rotation Y',fill:'Fill Color',stroke:'Stroke Color',strokeWidth:'Stroke Width',
            tracking:'Tracking Amount',blur:'Blur'};
        function animators(){return c.layerById(c.comp,p.layerId).property('ADBE Text Properties').property('ADBE Text Animators');}
        if(!animators()||!animators().canAddProperty('ADBE Text Animator'))throw Error('ANIMATOR_UNAVAILABLE');
        if((v.rotationX!==undefined||v.rotationY!==undefined)&&!c.layer.threeDPerChar)throw Error('PER_CHARACTER_3D_REQUIRED');
        return c.change({name:p.name,values:v,selector:select},function(){
            var idx=animators().addProperty('ADBE Text Animator').propertyIndex;
            function animator(){return animators().property(idx);}
            function group(){return animator().property('ADBE Text Animator Properties');}
            function selectors(){return animator().property('ADBE Text Selectors');}
            var success=false;
            try{
            animator().name=p.name;
            var type=select.type||'range';
            var selectorMatch='ADBE Text Expressible Selector';
            if(type==='range')selectorMatch='ADBE Text Selector';
            else if(type==='wiggly')selectorMatch='ADBE Text Wiggly Selector';
            if(selectors().numProperties===1&&selectors().property(1).matchName!==selectorMatch)selectors().property(1).remove();
            if(!selectors().numProperties&&!selectors().canAddProperty(selectorMatch))throw Error('SELECTOR_KIND_UNAVAILABLE');
            var rangeIndex=selectors().numProperties?1:selectors().addProperty(selectorMatch).propertyIndex;
            var actual={},key;
            for(key in v)if(v.hasOwnProperty(key)){
                var match='ADBE Text '+names[key],value=v[key],g=group();
                // Property lookup alone can return a hidden placeholder. Activate it on the new animator.
                if(!g.canAddProperty(match))throw Error('TEXT_ANIMATOR_PROPERTY_UNAVAILABLE');
                var index=g.addProperty(match).propertyIndex;
                var prop=group().property(index);
                if(!prop||prop.matchName!==match)throw Error('TEXT_ANIMATOR_TARGET_CHANGED');
                if(value instanceof Array&&prop.value.length===3&&value.length===2)value=[value[0],value[1],key==='scale'?100:0];
                if(value instanceof Array&&prop.value.length===3&&value.length===4&&value[3]===1)value=[value[0],value[1],value[2]];
                c.checkValue(prop,value);prop.setValue(value);actual[key]=prop.value;
            }
            function rangeSelector(){return selectors().property(rangeIndex);}
            // The location of Range controls differs between AE releases. Search only
            // the newly added selector. Accept a unique native channel or English label.
            function control(match,label){
                var wanted='ADBE Text '+match,exact=[],english=[],available=[];
                function scan(branch,depth){
                    if(!branch||depth>3)return;
                    for(var i=1;i<=branch.numProperties;i++){
                        var child=branch.property(i);if(!child)continue;
                        if(child.propertyType===PropertyType.PROPERTY){
                            if(child.matchName===wanted)exact.push(child);
                            if(label&&child.name===label)english.push(child);
                            if(available.length<22)available.push(String(child.matchName).replace(/^ADBE Text /,''));
                        }else scan(child,depth+1);
                    }
                }
                scan(rangeSelector(),0);
                if(exact.length===1)return exact[0];
                if(!exact.length&&english.length===1)return english[0];
                throw Error('SELECTOR_CONTROL_UNAVAILABLE '+match+' ['+available.join('|')+']');
            }
            if(rangeSelector().matchName!==selectorMatch)throw Error('TEXT_SELECTOR_UNAVAILABLE');
            var selected={type:type,basedOn:select.basedOn||'characters'};
            function selectorParam(match,value,label){
                if(value===undefined)return;
                var channel=control(match,label);
                c.checkValue(channel,value);channel.setValue(value);
                if(Math.abs(Number(channel.value)-value)>.0001)throw Error('SELECTOR_CONTROL_UNVERIFIED');
            }
            var units=select.units==='index'?'Index':'Percent';
            if(type==='range'){
                // Some AE builds expose a default selector with a matching generic ID
                // but wiggly-only children. Replace only the selector on this new animator.
                try{control('Range Units','Units');}
                catch(badRange){
                    var keys=['Range Selector','ADBE Text Selector','ADBE Text Range Selector'],found=false;
                    for(var k=0;k<keys.length&&!found;k++){
                        if(!selectors().canAddProperty(keys[k]))continue;
                        var candidate=selectors().addProperty(keys[k]),trial=candidate.propertyIndex,old=rangeIndex;
                        rangeIndex=trial;
                        try{control('Range Units','Units');found=true;}catch(wrongKind){}
                        if(found){selectors().property(old).remove();rangeIndex=trial>old?trial-1:trial;}
                        else{selectors().property(trial).remove();rangeIndex=old;}
                    }
                    if(!found)throw badRange;
                }
                selectorParam('Range Units',units==='Index'?2:1,'Units');
            }
            if(select.basedOn)selectorParam('Range Type2',
                {characters:1,charactersNoSpaces:2,words:3,lines:4}[select.basedOn],'Based On');
            if(type==='wiggly'){
                selectorParam('Wiggly Max Amount',select.maximum,'Max Amount');
                selectorParam('Wiggly Min Amount',select.minimum,'Min Amount');
                selectorParam('Temporal Freq',select.rate,'Wiggles/Second');
                selectorParam('Wiggly Random Seed',select.seed,'Random Seed');
                selected=select;
            }else if(type==='expression'){
                var amount=control('Expressible Amount','Amount');
                if(!amount||!amount.canSetExpression)throw Error('SELECTOR_EXPRESSION_UNAVAILABLE');
                amount.expression=select.template==='alternate'?'textIndex % 2 ? 100 : 0':
                    'clamp((time - inPoint) * '+String(select.rate)+' - textIndex + 1, 0, 1) * 100';
                amount.expressionEnabled=true;
                amount.valueAtTime(c.comp.time,false);
                if(amount.expressionError||!amount.expressionEnabled)throw Error('SELECTOR_EXPRESSION_FAILED');
                selected=select;
            }else{
            if(select.randomSeed!==undefined){
                selectorParam('Randomize Order',1,'Randomize Order');
                selectorParam('Random Seed',select.randomSeed,'Random Seed');
                selected.randomSeed=select.randomSeed;
            }
            selected.units=select.units||'percent';
            var fields={start:units+' Start',end:units+' End',offset:units+' Offset',
                smoothness:'Selector Smoothness',easeHigh:'Levels Max Ease',easeLow:'Levels Min Ease',amount:'Selector Max Amount'};
            for(key in fields)if(fields.hasOwnProperty(key)&&select[key]!==undefined){
                var selectorProp=control(fields[key],key==='start'?'Start':key==='end'?'End':key==='offset'?'Offset':null);
                c.checkValue(selectorProp,select[key]);selectorProp.setValue(select[key]);selected[key]=selectorProp.value;
            }
            }
            var result={index:idx,name:animator().name,values:actual,selector:selected,selectorIndex:rangeIndex};
            success=true;return result;
            }finally{
                if(!success&&animators().numProperties===idx&&animator().matchName==='ADBE Text Animator')animator().remove();
            }
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
