// ES3 host code. No action can supply script source, method names or menu IDs.
$.global.SK_AE = {
    actions:{}, moduleCount:0,
    named:['ADBE Transform Group','ADBE Time Remapping','ADBE Marker','ADBE Text Properties',
        'ADBE Root Vectors Group','ADBE Camera Options Group','ADBE Light Options Group',
        'ADBE Material Options Group','ADBE Geometry Options Group','ADBE Audio Group','ADBE Layer Styles',
        'ADBE Extrsn Options Group','ADBE Plane Options Group','ADBE Layer Overrides'],
    dispatch:function(action,c){
        var p=c.input, project=c.project;
        c.preview=p.phase==='preview';
        if(p.compId!==undefined)c.comp=c.composition(project);
        if(p.layerId!==undefined)c.layer=c.layerById(c.comp,p.layerId);
        c.change=function(diff,commit){
            if(c.layer&&action!=='setLayerLock')c.requireUnlocked(c.layer);
            if(c.preview)return {preview:true,diff:diff};
            if(p.expectedRevision===undefined)throw Error('EXPECTED_PROJECT_REVISION_REQUIRED');
            c.targetProject();
            return c.withUndo('SK '+action,commit);
        };
        var pathBefore=action==='exportTemplate'?c.currentPath():null;
        var result=this.actions[action](c);
        result.projectPath=c.currentPath();
        if(action==='exportTemplate'&&!c.preview){
            // AE can replace native wrappers during MOGRT packaging. Resolve by path and ID again.
            if(result.projectPath!==pathBefore)throw Error('TEMPLATE_PROJECT_CHANGED');
            project=app.project;
            c.comp=c.composition(project);
            if(c.comp.id!==p.compId||c.comp.motionGraphicsTemplateName!==result.template.name||
               c.comp.motionGraphicsTemplateControllerCount!==result.template.count)throw Error('TEMPLATE_TARGET_CHANGED');
            if(p.layerId!==undefined)c.layer=c.layerById(c.comp,p.layerId);
            result.projectNeedsSave=project.dirty!==false;
        }
        result.revision=project.revision;
        if(c.comp)result.compId=c.comp.id;
        if(c.layer)result.layerId=c.layer.id;
        return result;
    }
};
