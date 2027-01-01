/* Premiere project operations do not require an active sequence. ES3. */
var PrBridgeProject = {
    retireEmptyTest: function () {
        if (app.production || !app.projects || app.projects.numProjects !== 0 || this.path() ||
            (app.project && app.project.activeSequence) ||
            this.status().unsavedDocument || typeof app.quit !== 'function') {
            throw new Error('EMPTY_EDITOR_REQUIRED');
        }
        app.quit();
        return {ok:true,requested:true};
    },

    path: function () {
        return app.project && app.project.path ? String(app.project.path) : null;
    },

    target: function (p) {
        var current = this.path();
        if (!current || PrBridgeBase._normPath(current) !== PrBridgeBase._normPath(p.projectPath)) {
            throw new Error('PROJECT_TARGET_MISMATCH');
        }
        if (p.documentId && String(app.project.documentID) !== p.documentId) {
            throw new Error('PROJECT_DOCUMENT_MISMATCH');
        }
        return app.project;
    },

    status: function () {
        var projectPath = this.path();
        if (!projectPath) {
            var count=null;
            try { if (app.projects && typeof app.projects.numProjects==='number') count=app.projects.numProjects; } catch (ignoreOpen) {}
            return {ok:true,projectPath:null,production:!!app.production,projectCount:count,dirty:null,unsavedDocument:count===null?null:count>0};
        }
        var project = app.project, sequence = project.activeSequence, dirty = null;
        try {
            var value = typeof project.isDirty === 'function' ? project.isDirty() : project.isDirty;
            if (typeof value === 'boolean') dirty = value;
        } catch (ignore) {}
        return {
            ok:true,
            projectPath:projectPath,
            documentId:String(project.documentID),
            name:String(project.name),
            projectCount:app.projects ? app.projects.numProjects : null,
            sequenceCount:project.sequences.numSequences,
            activeSequenceId:sequence ? String(sequence.sequenceID) : null,
            dirty:dirty
        };
    },

    lifecycle: function (p) {
        var current = this.path(), file = new File(p.projectPath);
        if (p.action === 'create') {
            if (file.exists) throw new Error('PROJECT_ALREADY_EXISTS');
            if (current || this.status().unsavedDocument) throw new Error('CLOSE_EXISTING_PROJECT_FIRST');
            if (!app.newProject(file.fsName)) throw new Error('PROJECT_CREATE_FAILED');
            return this.save(p);
        }
        if (p.action === 'open') {
            if (current) return this.target(p) && this.status();
            if (this.status().unsavedDocument) throw new Error('CLOSE_EXISTING_PROJECT_FIRST');
            if (!file.exists || !app.openDocument(file.fsName, true, true, true, true)) {
                throw new Error('PROJECT_OPEN_FAILED');
            }
            this.target(p);
            return this.status();
        }
        var saved = this.save(p);
        if (p.action !== 'close') return saved;
        return this.closeSaved(saved);
    },

    closeSaved: function (p) {
        this.target(p);
        var saved=this.status();
        if(saved.dirty===true)throw new Error('PROJECT_CHANGED_BEFORE_CLOSE');
        // The caller has already saved, checked the file and re-bound the document.
        // A new user edit between those calls must be allowed to trigger the native prompt.
        if (app.project.closeDocument(false, true) === false) throw new Error('PROJECT_CLOSE_FAILED');
        if (app.projects) {
            for (var i = 0; i < app.projects.numProjects; i++) {
                if (PrBridgeBase._normPath(app.projects[i].path) === PrBridgeBase._normPath(p.projectPath)) {
                    throw new Error('PROJECT_STILL_OPEN');
                }
            }
        }
        if (this.path() && PrBridgeBase._normPath(this.path()) === PrBridgeBase._normPath(p.projectPath)) {
            throw new Error('PROJECT_STILL_OPEN');
        }
        saved.closed = true;
        return saved;
    },

    validBuild: function (value, family) {
        // Use bounded, elementary ES3 string operations in the host's script engine.
        if (typeof value !== 'string' || value.length > 43) return false;
        var parts = value.split('.'), j, k, piece, code;
        if (family && parts.pop() !== '*') return false;
        if (family ? (parts.length < 1 || parts.length > 3) : parts.length !== 4) return false;
        for (j = 0; j < parts.length; j++) {
            piece = parts[j];
            if (!piece.length || piece.length > 10 || (piece.length > 1 && piece.charAt(0) === '0')) return false;
            for (k = 0; k < piece.length; k++) {
                code = piece.charCodeAt(k);
                if (code < 48 || code > 57) return false;
            }
        }
        return true;
    },

    qualifiedBuild: function (builds, build, projectPath) {
        if (!this.validBuild(build, false)) return false;
        for (var j=0; builds && j<builds.length; j++) {
            var rule = String(builds[j] || '');
            if (rule === build) return true;
            if (this.validBuild(rule, true)) {
                var prefix = rule.substr(0, rule.length - 1);
                if (String(build).indexOf(prefix) === 0) return true;
            }
        }
        var scope=this.testScope;
        return !!(scope && scope.build===build && scope.until>=new Date().getTime() &&
            scope.file===projectPath && this.path() &&
            PrBridgeBase._normPath(this.path())===PrBridgeBase._normPath(scope.file));
    },

    save: function (p) {
        var project = this.target(p);
        var id = String(project.documentID), result;
        try { result = project.save(); } catch (err) { throw new Error('PROJECT_SAVE_FAILED'); }
        if (result === false || (typeof result === 'number' && result !== 0) ||
            !(new File(p.projectPath)).exists) throw new Error('PROJECT_SAVE_FAILED');
        this.target({projectPath:p.projectPath,documentId:id});
        var status=this.status();
        var fullBuild=String(app.version)+'.'+String(app.build);
        var booleanRoute=result===true && this.qualifiedBuild(this.booleanSaveBuilds,fullBuild,p.projectPath);
        if ((result !== 0 && !booleanRoute) || status.dirty === true) {
            var issue = new Error('SAVE_UNVERIFIED');
            issue.diagnostics = {resultType:typeof result, resultText:String(result).substr(0,20),dirty:status.dirty};
            throw issue;
        }
        status.saveResult = result;
        status.saveReturnType = typeof result;
        status.booleanRoute = booleanRoute;
        return status;
    },

    describe: function (item, parentId) {
        var isBin = parentId === null || Number(item.type) === 2;
        var mediaPath = null, sequence = false;
        if (!isBin) {
            try { mediaPath = String(item.getMediaPath() || '') || null; } catch (ignore) {}
            try { sequence = item.isSequence() === true; } catch (ignore) {}
        }
        return {
            id:String(item.nodeId), parentId:parentId, name:String(item.name),
            type:isBin ? 'bin' : (sequence ? 'sequence' : 'item'), mediaPath:mediaPath
        };
    },

    tree: function (p) {
        var project = this.target(p), root = project.rootItem, result = [];
        var sequenceIds = {}, sequences = project.sequences;
        for (var s = 0; s < sequences.numSequences; s++) {
            var sequence = sequences[s];
            if (sequence.projectItem) sequenceIds['id-' + String(sequence.projectItem.nodeId)] = String(sequence.sequenceID);
        }
        var pending = [{item:root,parentId:null}];
        while (pending.length) {
            var next = pending.pop(), row = this.describe(next.item, next.parentId);
            if (result.length >= 30000) throw new Error('PROJECT_TREE_TOO_LARGE');
            if (row.type === 'sequence') row.sequenceId = sequenceIds['id-' + row.id] || null;
            result.push(row);
            if (row.type !== 'bin') continue;
            var children = next.item.children;
            for (var i = children.numItems - 1; i >= 0; i--) {
                pending.push({item:children[i],parentId:row.id});
            }
        }
        return {ok:true,items:result,project:this.status()};
    },

    bin: function (p) {
        var root = this.target(p).rootItem;
        if (p.binId === undefined || String(root.nodeId) === p.binId) return root;
        var pending = [root];
        while (pending.length) {
            var current = pending.pop(), children = current.children;
            for (var i = 0; i < children.numItems; i++) {
                var child = children[i];
                if (Number(child.type) !== 2) continue;
                if (String(child.nodeId) === p.binId) return child;
                pending.push(child);
            }
        }
        throw new Error('PROJECT_BIN_NOT_FOUND');
    },

    binRows: function (bin) {
        var result = [];
        for (var i = 0; i < bin.children.numItems; i++) {
            result.push(this.describe(bin.children[i],String(bin.nodeId)));
        }
        return result;
    },

    find: function (project, id) {
        var items = [project.rootItem];
        while (items.length) {
            var item = items.pop();
            if (String(item.nodeId) === id) return item;
            if (String(item.nodeId) !== String(project.rootItem.nodeId) && Number(item.type) !== 2) continue;
            for (var i = 0; i < item.children.numItems; i++) items.push(item.children[i]);
        }
        throw new Error('PROJECT_ITEM_NOT_FOUND');
    },

    referencePreview: function (p) {
        var project = this.target(p), target = null, sequences = project.sequences;
        if (!app.projects || app.projects.numProjects !== 1) throw new Error('REQUIRE_ONE_OPEN_PROJECT');
        var media = p.action === 'preview-remove-media';
        var itemId, mediaPath = null, active = project.activeSequence;
        if (media) {
            if (app.production) throw new Error('PROJECT_MEDIA_PRODUCTIONS_UNSUPPORTED');
            target = this.find(project,p.itemId);
            mediaPath = target.getMediaPath();
            if (!mediaPath || target.isSequence() || target.isMergedClip() || target.isMulticamClip() || target.isOffline()) {
                throw new Error('PROJECT_MEDIA_FILE_REQUIRED');
            }
            itemId = p.itemId;
        } else {
            for (var i = 0; i < sequences.numSequences; i++) {
                if (String(sequences[i].sequenceID) === p.sequenceId) target = sequences[i];
            }
            if (!target || !target.projectItem) throw new Error('SEQUENCE_NOT_FOUND');
            itemId = String(target.projectItem.nodeId);
        }
        var references = [];
        for (var j = 0; j < sequences.numSequences; j++) {
            var sequence = sequences[j];
            if (!media && String(sequence.sequenceID) === p.sequenceId) continue;
            var groups = [sequence.videoTracks,sequence.audioTracks];
            for (var g = 0; g < groups.length; g++) {
                for (var track = 0; track < groups[g].numTracks; track++) {
                    var clips = groups[g][track].clips;
                    for (var clip = 0; clip < clips.numItems; clip++) {
                        var current = clips[clip], source = current.projectItem;
                        if (source && (String(source.nodeId) === itemId || (media && typeof source.getMediaPath === "function" && PrBridgeBase._normPath(source.getMediaPath()) === PrBridgeBase._normPath(mediaPath)))) {
                            references.push({
                                sequenceId:String(sequence.sequenceID), sequenceName:String(sequence.name),
                                type:g ? 'audio' : 'video', track:track, nodeId:String(current.nodeId)
                            });
                        }
                    }
                }
            }
        }
        var isActive = !media && !!active && String(active.sequenceID) === p.sequenceId;
        return {
            ok:true, sequenceId:p.sequenceId, itemId:itemId, name:String(target.name),
            active:isActive, references:references, removable:!isActive && references.length === 0
        };
    },

    panelEdit: function (p) {
        var project = this.target(p), bin = this.bin(p), before = this.binRows(bin);
        if (p.action === 'remove-sequence') {
            var preview = this.referencePreview(p);
            if (!preview.removable) throw new Error(preview.active ? 'ACTIVE_SEQUENCE_CANNOT_BE_REMOVED' : 'SEQUENCE_USED_IN_TIMELINE');
            if (preview.itemId !== p.itemId) throw new Error('SEQUENCE_IDENTITY_CHANGED');
            for (var sequenceIndex = 0; sequenceIndex < project.sequences.numSequences; sequenceIndex++) {
                var original = project.sequences[sequenceIndex];
                if (String(original.sequenceID) === p.sequenceId) {
                    if (project.deleteSequence(original) !== true) throw new Error('SEQUENCE_REMOVE_FAILED');
                    return {ok:true,removedId:p.itemId};
                }
            }
            throw new Error('SEQUENCE_NOT_FOUND');
        }
        if (p.action === 'rename-item' || p.action === 'move-item') {
            var item = this.find(project,p.itemId);
            if (String(item.nodeId) === String(project.rootItem.nodeId)) throw new Error('ROOT_BIN_REQUIRED');
            if (p.action === 'rename-item') {
                item.name = p.name;
                if (String(item.name) !== p.name) throw new Error('PROJECT_RENAME_NOT_VERIFIED');
            } else {
                var rows = this.tree(p).items, parents = {};
                for (var rowIndex = 0; rowIndex < rows.length; rowIndex++) {
                    parents['id-' + rows[rowIndex].id] = rows[rowIndex].parentId;
                }
                var parentId = String(bin.nodeId);
                while (parentId !== null && parentId !== undefined) {
                    if (parentId === p.itemId) throw new Error('PROJECT_BIN_CYCLE');
                    parentId = parents['id-' + parentId];
                }
                if (item.moveBin(bin) === false) throw new Error('PROJECT_MOVE_FAILED');
            }
            var currentTree = this.tree(p).items;
            for (var currentIndex = 0; currentIndex < currentTree.length; currentIndex++) {
                var updated = currentTree[currentIndex];
                if (updated.id === p.itemId) {
                    if (p.action === 'move-item' && updated.parentId !== String(bin.nodeId)) throw new Error('PROJECT_MOVE_NOT_VERIFIED');
                    if (p.action === 'rename-item' && updated.name !== p.name) throw new Error('PROJECT_RENAME_NOT_VERIFIED');
                    return {ok:true,item:updated};
                }
            }
            throw new Error('PROJECT_ITEM_NOT_FOUND');
        }
        if (p.action === 'create-bin') {
            for (var i = 0; i < before.length; i++) {
                if (before[i].type === 'bin' && before[i].name === p.name) throw new Error('BIN_NAME_EXISTS');
            }
            var created = bin.createBin(p.name);
            if (!created || Number(created.type) !== 2) throw new Error('BIN_CREATE_FAILED');
            return {ok:true,item:this.describe(created,String(bin.nodeId))};
        }
        if (p.action === 'remove-empty-bin') {
            if (String(bin.nodeId) === String(project.rootItem.nodeId)) throw new Error('ROOT_BIN_REQUIRED');
            if (before.length) throw new Error('BIN_NOT_EMPTY');
            var result = bin.deleteBin();
            if (result === false || (typeof result === 'number' && result !== 0)) throw new Error('BIN_REMOVE_FAILED');
            return {ok:true,removedId:p.binId};
        }
        if (p.action === 'import-comp') {
            var ids = {}, matched = [], sourceFile = new File(p.sourcePath).displayName;
            var compName = p.compName, sourcePath = PrBridgeBase._normPath(p.sourcePath);
            function matches(row) {
                return row.type === 'item' && PrBridgeBase._normPath(row.mediaPath) === sourcePath &&
                    (row.name === compName || row.name === compName + '/' + sourceFile);
            }
            for (var j = 0; j < before.length; j++) {
                ids['id-' + before[j].id] = true;
                if (matches(before[j])) matched.push(before[j]);
            }
            if (matched.length > 1) throw new Error('DYNAMIC_LINK_IDENTITY_AMBIGUOUS');
            if (matched.length === 1) return {ok:true,item:matched[0],compName:compName,sourcePath:p.sourcePath,existing:true};
            var imported = project.importAEComps(p.sourcePath, [compName], bin);
            var currentRows = this.binRows(bin), added = [];
            for (var k = 0; k < currentRows.length; k++) {
                if (!ids['id-' + currentRows[k].id]) added.push(currentRows[k]);
            }
            if (added.length !== 1 || !matches(added[0])) {
                throw new Error(imported === false ? 'DYNAMIC_LINK_IMPORT_FAILED' : 'DYNAMIC_LINK_IDENTITY_NOT_VERIFIED');
            }
            return {ok:true,item:added[0],compName:compName,sourcePath:p.sourcePath,existing:false};
        }
        var existing = {}, results = [], missing = [];
        for (var n = 0; n < before.length; n++) {
            if (before[n].mediaPath) existing[PrBridgeBase._normPath(before[n].mediaPath)] = before[n];
        }
        for (var m = 0; m < p.sources.length; m++) {
            var source = p.sources[m], key = PrBridgeBase._normPath(source);
            if (!existing[key]) missing.push(source);
        }
        var importReturned = missing.length ? project.importFiles(missing,true,bin,false) : true;
        var current = {}, rows = this.binRows(bin);
        for (var r = 0; r < rows.length; r++) {
            if (rows[r].mediaPath) current[PrBridgeBase._normPath(rows[r].mediaPath)] = rows[r];
        }
        for (var s = 0; s < p.sources.length; s++) {
            var requested = p.sources[s], normalized = PrBridgeBase._normPath(requested);
            results.push({
                path:requested,
                status:existing[normalized] ? 'existing' : (current[normalized] ? 'imported' : 'failed'),
                item:current[normalized] || null
            });
        }
        return {ok:true,items:results,importReturned:importReturned};
    },

    sequenceDescription: function (sequence) {
        return {
            name:String(sequence.name), sequenceId:String(sequence.sequenceID),
            itemId:String(sequence.projectItem.nodeId),
            width:Number(sequence.frameSizeHorizontal), height:Number(sequence.frameSizeVertical),
            timebase:String(sequence.timebase), videoTracks:sequence.videoTracks.numTracks,
            audioTracks:sequence.audioTracks.numTracks, clipCount:PrBridgeHost.all(sequence).length
        };
    },

    emptySequence: function (p) {
        var project = this.target(p), bin = this.bin(p), sequences = project.sequences, ids = {};
        // Premiere removes the final dot suffix from names passed to createNewSequenceFromClips.
        // Give the seed a distinct name, then restore the exact name on the verified new item.
        var seedName = p.sourcePath && p.name.indexOf('.') >= 0 ? 'SK_seed_' + String(new Date().getTime()) : p.name;
        for (var i = 0; i < sequences.numSequences; i++) {
            if (String(sequences[i].name) === p.name || String(sequences[i].name) === seedName) throw new Error('SEQUENCE_NAME_EXISTS');
            ids['id-' + String(sequences[i].sequenceID)] = true;
        }
        if (p.sourcePath) {
            var projectItem = PrBridgeBase._findProjectItemByPath(project.rootItem,p.sourcePath);
            if (!projectItem) {
                if (!project.importFiles([p.sourcePath],true,bin,false)) throw new Error('IMPORT_FAILED');
                projectItem = PrBridgeBase._findProjectItemByPath(bin,p.sourcePath);
            }
            if (!projectItem || !project.createNewSequenceFromClips(seedName,[projectItem],bin)) {
                throw new Error('SEQUENCE_CREATE_FAILED');
            }
        } else if (p.presetPath) {
            app.enableQE();
            if (typeof qe === 'undefined' || !qe.project || typeof qe.project.newSequence !== 'function') {
                throw new Error('SEQUENCE_PRESET_NOT_AVAILABLE');
            }
            qe.project.newSequence(p.name, p.presetPath);
        } else {
            project.createNewSequence(p.name,p.placeholderId);
        }
        var sequence = null;
        for (var j = 0; j < project.sequences.numSequences; j++) {
            var candidate = project.sequences[j];
            if (!ids['id-' + String(candidate.sequenceID)] && String(candidate.name) === seedName) {
                if (sequence) throw new Error('AMBIGUOUS_NEW_SEQUENCE');
                sequence = candidate;
            }
        }
        if (!sequence || !sequence.projectItem) throw new Error('SEQUENCE_CREATE_NOT_VERIFIED');
        if (seedName !== p.name) {
            sequence.projectItem.name = p.name;
            if (String(sequence.name) !== p.name || String(sequence.projectItem.name) !== p.name)
                throw new Error('SEQUENCE_NAME_NOT_VERIFIED');
        }
        if (!p.sourcePath && String(bin.nodeId) !== String(project.rootItem.nodeId) &&
            sequence.projectItem.moveBin(bin) === false) throw new Error('SEQUENCE_BIN_MOVE_FAILED');
        if (p.sourcePath) {
            var groups = [sequence.videoTracks,sequence.audioTracks];
            for (var g = 0; g < groups.length; g++) {
                for (var track = 0; track < groups[g].numTracks; track++) {
                    var clips = groups[g][track].clips;
                    while (clips.numItems) {
                        var count = clips.numItems;
                        clips[count-1].remove(false,false);
                        if (clips.numItems >= count) throw new Error('SEQUENCE_SEED_REMOVE_FAILED');
                    }
                }
            }
        }
        var description = this.sequenceDescription(sequence);
        if (description.clipCount !== 0) throw new Error('SEQUENCE_NOT_EMPTY');
        var binItems = this.binRows(bin), verified = false;
        for (var k = 0; k < binItems.length; k++) if (binItems[k].id === description.itemId) verified = true;
        if (!verified) throw new Error('SEQUENCE_BIN_NOT_VERIFIED');
        return {ok:true,sequence:description,target:{projectPath:project.path,sequenceId:description.sequenceId}};
    },

    sequenceVerify: function (p) {
        var project = this.target(p), bin = this.bin(p), rows = this.binRows(bin), found = false;
        for (var i = 0; i < rows.length; i++) if (rows[i].id === p.itemId) found = true;
        if (!found) throw new Error('SEQUENCE_BIN_NOT_VERIFIED');
        for (var j = 0; j < project.sequences.numSequences; j++) {
            var sequence = project.sequences[j];
            if (String(sequence.sequenceID) === p.sequenceId) return {ok:true,sequence:this.sequenceDescription(sequence)};
        }
        throw new Error('CREATED_SEQUENCE_CHANGED');
    }
};
