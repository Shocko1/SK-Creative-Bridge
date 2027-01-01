(function(api){
    function list(values){
        var a=[];for(var i=0;i<values.length;i++)a.push(String(values[i]));return a;
    }
    function templates(row,index){
        if(!row||row.numOutputModules<1)throw Error('OUTPUT_MODULE_UNAVAILABLE');
        return {queueIndex:index,renderTemplates:list(row.templates),outputModules:list(row.outputModule(1).templates),
            compId:row.comp.id,enabled:row.render,outputCount:row.numOutputModules};
    }
    api.actions.renderTemplates=function(c){
        var q=c.project.renderQueue,p=c.input;
        if(!q.numItems)return {queueItems:0,available:false,reason:'RENDER_QUEUE_EMPTY'};
        var idx=p.queueIndex||1;
        if(idx>q.numItems)throw Error('INVALID_QUEUE_INDEX');
        var info=templates(q.item(idx),idx);
        if(p.queueIndex&&info.compId!==p.compId)throw Error('RENDER_QUEUE_TARGET_MISMATCH');
        info.renderTemplates=matching(info.renderTemplates,p.query);
        info.outputModules=matching(info.outputModules,p.query);
        return {available:true,queueItems:q.numItems,templates:info};
    };
    api.actions.createRenderTarget=function(c){
        var q=c.project.renderQueue,before=q.numItems;
        if(q.rendering)throw Error('RENDER_QUEUE_BUSY');
        return c.change({compId:c.comp.id,addDisabledRow:true},function(){
            var row=q.items.add(c.comp);
            row.render=false;
            if(q.numItems!==before+1||q.item(before+1).comp.id!==c.comp.id||q.item(before+1).render)
                throw Error('RENDER_ROW_UNVERIFIED');
            return {templates:templates(q.item(before+1),before+1),saveRequired:true};
        });
    };
    function info(comp){
        var count=comp.motionGraphicsTemplateControllerCount,names=[];
        if(count===undefined)throw Error('TEMPLATE_CONTROLS_UNAVAILABLE');
        for(var i=1;i<=count;i++)names.push(comp.getMotionGraphicsTemplateControllerName(i));
        return {name:comp.motionGraphicsTemplateName,controls:names,count:count};
    }
    api.actions.mogrtInfo=function(c){return {template:info(c.comp)};};
    api.actions.nameTemplate=function(c){
        var p=c.input;
        return c.change({before:info(c.comp),name:p.name},function(){
            c.comp.motionGraphicsTemplateName=p.name;
            if(c.comp.motionGraphicsTemplateName!==p.name)throw Error('TEMPLATE_NAME_UNVERIFIED');
            return {template:info(c.comp)};
        });
    };
    api.actions.addTemplateControl=function(c){
        var p=c.input,prop=api.resolve(c),before=info(c.comp);
        for(var i=0;i<before.controls.length;i++)if(before.controls[i]===p.name)throw Error('TEMPLATE_CONTROL_NAME_EXISTS');
        if(!prop.canAddToMotionGraphicsTemplate||!prop.canAddToMotionGraphicsTemplate(c.comp))throw Error('TEMPLATE_CONTROL_UNSUPPORTED');
        return c.change({before:before,name:p.name},function(){
            if(!prop.addToMotionGraphicsTemplateAs(c.comp,p.name))throw Error('TEMPLATE_CONTROL_ADD_FAILED');
            var result=info(c.comp);
            if(result.count!==before.count+1||result.controls[before.count]!==p.name)throw Error('TEMPLATE_CONTROL_UNVERIFIED');
            return {template:result};
        });
    };
    api.actions.exportTemplate=function(c){
        var p=c.input,comp=c.comp,template=info(comp),dest=new File(p.outputPath),folder=dest.parent;
        if(!template.count)throw Error('ADD_TEMPLATE_CONTROL_FIRST');
        if(!folder.exists||dest.exists)throw Error('TEMPLATE_DESTINATION_UNAVAILABLE');
        if(File.decode(dest.name)!==template.name+'.mogrt')throw Error('TEMPLATE_FILENAME_MISMATCH');
        if(c.project.dirty!==false||!c.project.file)throw Error('SAVE_TEMPLATE_PROJECT_FIRST');
        if(c.preview)return {preview:true,diff:{template:template,outputPath:dest.fsName}};
        c.targetProject();
        if(!comp.exportAsMotionGraphicsTemplate(false,folder.fsName))throw Error('TEMPLATE_EXPORT_REJECTED');
        if(!dest.exists||dest.length<=0)throw Error('TEMPLATE_MISSING');
        return {template:template,outputPath:dest.fsName,bytes:dest.length};
    };
    function matching(values,query){
        if(!query)return values;
        var rows=[];
        for(var i=0;i<values.length;i++)if(values[i].toLowerCase().indexOf(query.toLowerCase())!==-1)rows.push(values[i]);
        return rows;
    }
    api.actions.probeRenderTemplates=function(c){
        var q=c.project.renderQueue,p=c.input,o=p.settings;
        if(q.rendering||q.numItems)throw Error('EMPTY_RENDER_QUEUE_REQUIRED');
        if(!o.disposable||!/[\\\/]One time use things[\\\/]/i.test(c.currentPath()))throw Error('DISPOSABLE_PROJECT_REQUIRED');
        if(c.project.dirty!==false)throw Error('SAVE_DISPOSABLE_PROJECT_FIRST');
        var kind=o.kind,offset=o.offset||0,limit=o.limit||10,query=p.query||'';
        return c.change({probe:kind,temporaryDisabledRow:true,query:query},function(){
            var row=q.items.add(c.comp),results=[],unavailable=[],names=[],i;
            try{
                row.render=false;
                if(q.numItems!==1||row.render||row.comp.id!==c.comp.id)throw Error('PROBE_ROW_UNVERIFIED');
                names=matching(list(kind==='render'?row.templates:row.outputModule(1).templates),query);
                for(i=offset;i<Math.min(names.length,offset+limit);i++){
                    var name=names[i],target=kind==='render'?row:row.outputModule(1);
                    try{
                        target.applyTemplate(name);
                        // Changing templates can invalidate the prior OutputModule wrapper.
                        target=kind==='render'?row:row.outputModule(1);
                        var values=target.getSettings(GetSettingsFormat.STRING),ok=true;
                        if(o.filter)for(var key in o.filter)if(o.filter.hasOwnProperty(key)&&String(values[key])!==o.filter[key])ok=false;
                        if(ok)results.push({name:name,settings:values});
                    }catch(error){unavailable.push({name:name,code:'TEMPLATE_INSPECTION_UNAVAILABLE'});}
                    if(row.render)row.render=false;
                }
            }finally{
                if(q.numItems===1&&row.comp.id===c.comp.id&&!q.rendering)row.remove();
                if(q.numItems!==0)throw Error('PROBE_CLEANUP_UNVERIFIED');
            }
            return {kind:kind,scanned:Math.max(0,i-offset),matches:results,unavailable:unavailable,nextOffset:i<names.length?i:null,
                temporaryRowRemoved:true,projectNeedsSave:c.project.dirty===true};
        });
    };
    api.actions.addMediaControl=function(c){
        var l=c.layer,p=c.input,prior=info(c.comp);
        if(!(l instanceof AVLayer)||!l.source||l.source.footageMissing||!l.canAddToMotionGraphicsTemplate||
           !l.canAddToMotionGraphicsTemplate(c.comp))throw Error('MEDIA_REPLACEMENT_UNAVAILABLE');
        for(var i=0;i<prior.count;i++)if(prior.controls[i]===p.name)throw Error('TEMPLATE_CONTROL_NAME_EXISTS');
        return c.change({before:prior,name:p.name,sourceItemId:l.source.id},function(){
            if(!l.addToMotionGraphicsTemplateAs(c.comp,p.name))throw Error('MEDIA_CONTROL_ADD_FAILED');
            var result=info(c.comp);
            if(result.count!==prior.count+1||result.controls[prior.count]!==p.name)throw Error('MEDIA_CONTROL_UNVERIFIED');
            return {template:result,sourceItemId:l.source.id,layerId:l.id};
        });
    };
    api.moduleCount++;
}($.global.SK_AE));
