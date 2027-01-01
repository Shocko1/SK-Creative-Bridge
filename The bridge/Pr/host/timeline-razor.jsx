/* Scoped native linked razor guard and independent timeline readback. ES3. */
var PrBridgeTimelineRazor = {
    tracks: function (s, type) {
        return type === 'video' ? s.videoTracks : s.audioTracks;
    },

    item: function (clip, type, track) {
        var id = String(clip.nodeId), links = PrBridgeTracks.links(clip), peers = [], components = [];
        for (var i = 0; i < links.length; i++) {
            if (links[i] !== id) peers.push(links[i]);
        }
        for (var j = 0; j < clip.components.numItems; j++) {
            components.push(String(clip.components[j].matchName));
        }
        var info = PrBridgeHost.info(clip, track, type);
        return {
            nodeId: id, type: type, track: track, links: peers, name: String(clip.name),
            projectItemId: clip.projectItem ? String(clip.projectItem.nodeId) : null,
            sourcePath: info.sourcePath, disabled: info.disabled, gain: info.gain,
            speed: Number(clip.getSpeed()), reversed: !!clip.isSpeedReversed(), components: components,
            ticks: [String(clip.start.ticks), String(clip.end.ticks), String(clip.inPoint.ticks), String(clip.outPoint.ticks)]
        };
    },

    snapshot: function (s) {
        var rows = [], groups = ['video', 'audio'];
        for (var g = 0; g < groups.length; g++) {
            var type = groups[g], tracks = this.tracks(s, type);
            for (var t = 0; t < tracks.numTracks; t++) {
                var clips = tracks[t].clips;
                for (var i = 0; i < clips.numItems; i++) rows.push(this.item(clips[i], type, t));
            }
        }
        return rows;
    },

    range: function (row) {
        var numbers = [];
        for (var i = 0; i < row.ticks.length; i++) {
            var ticks = Number(row.ticks[i]);
            if (!isFinite(ticks) || Math.floor(ticks) !== ticks || Math.abs(ticks) > 9007199254740991) {
                throw new Error('RAZOR_TIME_OUT_OF_RANGE');
            }
            numbers.push(ticks);
        }
        return numbers;
    },

    markers: function (s) {
        var collection = s.markers, result = [], marker = collection.getFirstMarker();
        while (marker) {
            result.push({
                guid: String(marker.guid), name: String(marker.name), comments: String(marker.comments),
                type: String(marker.type), start: String(marker.start.ticks), end: String(marker.end.ticks)
            });
            marker = collection.getNextMarker(marker);
        }
        return result;
    },


    resolve: function (s, nodeId) {
        var index = PrBridgeTracks.index(s), source = index[nodeId];
        if (!source || !source.clip || String(source.clip.nodeId) !== nodeId) throw new Error('CLIP_NOT_FOUND');
        var peers = PrBridgeTracks.links(source.clip), ids = [nodeId], members = [], i;
        for (i = 0; i < peers.length; i++) {
            if (!this.contains(ids, peers[i])) ids.push(peers[i]);
        }
        var group = ids.slice().sort();
        for (i = 0; i < ids.length; i++) {
            var current = index[ids[i]], clip = current && current.clip;
            if (!clip) throw new Error('RAZOR_LINKED_CLIP_NOT_FOUND');
            var links = PrBridgeTracks.links(clip), linksWithSelf = [ids[i]];
            for (var j = 0; j < links.length; j++) {
                if (!this.contains(linksWithSelf, links[j])) linksWithSelf.push(links[j]);
            }
            if (!PrBridgeTracks.same(linksWithSelf.sort(), group)) throw new Error('RAZOR_LINK_TOPOLOGY_UNSUPPORTED');
            members.push({
                nodeId: ids[i], type: current.type, track: current.track, name: String(clip.name),
                startTicks: String(clip.start.ticks), endTicks: String(clip.end.ticks),
                inTicks: String(clip.inPoint.ticks), outTicks: String(clip.outPoint.ticks)
            });
        }
        return { ok: true, linked: members.length > 1, items: members };
    },

    prepare: function (p) {
        var s = PrBridgeHost.target(p.target);
        if (p.action === 'resolve-linked-clips') return this.resolve(s, p.nodeId);
        var video = null, rows = this.snapshot(s);
        var cut = Number(p.ticks), frame = Number(s.timebase), byId = {}, selected = [], retained = [], lanes = {}, i, j;
        if (!isFinite(frame) || frame < 1 || cut % frame !== 0) throw new Error('RAZOR_CUT_MUST_BE_ON_VIDEO_FRAME');
        for (i = 0; i < rows.length; i++) byId['$' + rows[i].nodeId] = rows[i];
        video = byId['$' + p.nodeId];
        if (!video || video.type !== 'video') throw new Error('RAZOR_REQUIRES_VIDEO_NODE');
        if (!video.links.length) throw new Error('RAZOR_REQUIRES_LINKED_AUDIO');
        var linked = [video.nodeId].concat(video.links).sort(), q = PrBridgeTracks.qe(s);
        var ordered = [video.nodeId].concat(video.links);
        for (i = 0; i < ordered.length; i++) {
            var row = byId['$' + ordered[i]];
            if (!row || (i > 0 && row.type !== 'audio') ||
                !PrBridgeTracks.same([row.nodeId].concat(row.links).sort(), linked)) {
                throw new Error('RAZOR_LINK_TOPOLOGY_UNSUPPORTED');
            }
            var lane = row.type + ':' + row.track;
            if (lanes[lane]) throw new Error('RAZOR_REQUIRES_DISTINCT_TRACKS');
            lanes[lane] = true;
            var ticks = this.range(row);
            if (!(ticks[0] < cut && cut < ticks[1])) throw new Error('RAZOR_CUT_MUST_BE_INSIDE_EVERY_LINKED_CLIP');
            if (!row.sourcePath || !row.projectItemId || row.speed !== 1 || row.reversed ||
                ticks[1] - ticks[0] !== ticks[3] - ticks[2]) throw new Error('RAZOR_SOURCE_TIMING_UNSUPPORTED');
            var track = PrBridgeTracks.track(q, row.type, row.track);
            if (PrBridgeTracks.locked(track)) throw new Error('RAZOR_TRACK_LOCKED');
            PrBridgeTracks.transitions(track, ticks[0] / 254016000000, ticks[1] / 254016000000);
            selected.push(row);
        }

        for (j = 0; j < rows.length; j++) {
            var other = rows[j];
            if (this.contains(linked, other.nodeId)) continue;
            if (lanes[other.type + ':' + other.track] &&
                Number(other.ticks[0]) < cut && Number(other.ticks[1]) > cut) {
                throw new Error('RAZOR_OTHER_CLIP_CROSSES_CUT');
            }
            retained.push(other);
        }
        var prepared = {
            ok: true, cut: p.ticks, frame: String(s.timebase), selected: selected, retained: retained,
            videoTracks: s.videoTracks.numTracks, audioTracks: s.audioTracks.numTracks, markers: this.markers(s),
            adapter: p.adapter || 'uxp-native'
        };
        // New UXP APIs are probed only. Choose a validated path before any mutation.
        if (p.adapter === 'uxp-native' && !this.contains(this.nativeBuilds || [], this.hostBuild()))
            prepared.adapter = 'qe-relink';
        if (prepared.adapter === 'qe-relink') this.qePrepare(s, prepared, q);
        return prepared;
    },

    hostBuild: function () {
        return String(app.version) + '.' + String(app.build);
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

    qePrepare: function (s, prepared, q) {
        // The panel supplies exact builds for this dispatch. A family prefix never grants a QE write.
        if (!/^Windows/i.test($.os) || !this.validBuild(this.hostBuild(), false) ||
                !(this.contains(this.verifiedBuilds || [], this.hostBuild()) ||
                (typeof PrBridgeProject !== 'undefined' && PrBridgeProject.qualifiedBuild([],this.hostBuild(),String(app.project.path))))) {
            throw new Error('LINKED_RAZOR_HOST_BUILD_UNVERIFIED');
        }
        var zero = String(s.zeroPoint);
        if (zero !== '0' && !/^00:00:00[:;]00$/.test(zero)) throw new Error('RAZOR_QE_REQUIRES_ZERO_START');
        if (typeof s.linkSelection !== 'function') throw new Error('RAZOR_NATIVE_LINK_UNAVAILABLE');
        var index = PrBridgeTracks.index(s), video = prepared.selected[0], staticSettings = [];
        for (var i = 0; i < prepared.selected.length; i++) {
            var row = prepared.selected[i], track = PrBridgeTracks.track(q, row.type, row.track);
            if (!track || typeof track.razor !== 'function') throw new Error('RAZOR_QE_TRACK_API_UNAVAILABLE');
            if (row.projectItemId !== video.projectItemId || row.ticks[0] !== video.ticks[0] || row.ticks[1] !== video.ticks[1]) {
                throw new Error('RAZOR_QE_REQUIRES_MATCHING_SOURCE_AND_RANGES');
            }
            staticSettings.push(this.qeSettings(s, row, index));
        }
        var time = new Time();
        time.ticks = prepared.cut;
        var timecode = time.getFormatted(s.getSettings().videoFrameRate, s.videoDisplayFormat);
        if (!/^[0-9]+:[0-9][0-9]:[0-9][0-9][:;][0-9][0-9]$/.test(String(timecode))) {
            throw new Error('RAZOR_QE_REQUIRES_TIMECODE_DISPLAY');
        }
        prepared.hostBuild = this.hostBuild();
        prepared.timecode = timecode;
        prepared.staticSettings = staticSettings;
    },

    qeSettings: function (s, row, index) {
        var allow = row.type === 'video' ? ['AE.ADBE Opacity', 'AE.ADBE Motion'] :
            ['Internal Volume Stereo', 'Internal Channel Volume Stereo'];
        var clip = index[row.nodeId].clip;
        for (var i = 0; i < clip.components.numItems; i++) {
            var component = clip.components[i];
            if (!this.contains(allow, String(component.matchName))) throw new Error('RAZOR_QE_EFFECT_UNSUPPORTED');
            for (var j = 0; j < component.properties.numItems; j++) {
                if (component.properties[j].isTimeVarying()) throw new Error('RAZOR_QE_KEYFRAMES_UNSUPPORTED');
            }
        }
        return PrBridgeTracks.detail(s, row.nodeId, index).components;
    },

    firstDifference: function (left, right, path) {
        if (PrBridgeTracks.same(left,right)) return null;
        if (left && right && typeof left==='object' && typeof right==='object') {
            var k,child;
            for(k in left) if(Object.prototype.hasOwnProperty.call(left,k)) {
                if(!Object.prototype.hasOwnProperty.call(right,k)) return {field:path+'.'+k,reason:'missing'};
                child=this.firstDifference(left[k],right[k],path+'.'+k);
                if (child) return child;
            }
            for(k in right) if(Object.prototype.hasOwnProperty.call(right,k) && !Object.prototype.hasOwnProperty.call(left,k))
                return {field:path+'.'+k,reason:'extra'};
        }
        return {field:path,reason:'value',actual:left===null?'null':typeof left,expected:right===null?'null':typeof right};
    },

    compare: function (p) {
        var expected=p.prepared;
        var current=this.prepare({target:p.target,nodeId:expected.selected[0].nodeId,ticks:expected.cut,adapter:'qe-relink'});
        var delta=this.firstDifference(current,expected,'prepared');
        return {ok:true,match:!delta,difference:delta};
    },

    qeCut: function (p) {
        var s = PrBridgeHost.target(p.target);
        var expected = p.prepared;
        var current = this.prepare({ target: p.target, nodeId: expected.selected[0].nodeId, ticks: expected.cut, adapter: 'qe-relink' });
        if (!PrBridgeTracks.same(current, expected)) {
            var stale=new Error('RAZOR_PREVIEW_STALE');
            stale.diagnostics={beforeWrite:true,difference:this.firstDifference(current,expected,'prepared')};
            throw stale;
        }
        var q = PrBridgeTracks.qe(s), selected = PrBridgeAutomation.ids(s), renamed = {}, editError, i;
        try {
            for (i = 0; i < current.selected.length; i++) {
                var row = current.selected[i], track = this.tracks(s, row.type)[row.track];
                for (var j = 0; j < track.clips.numItems; j++) {
                    var clip = track.clips[j], cut = Number(current.cut);
                    if (Number(clip.start.ticks) < cut && Number(clip.end.ticks) > cut) {
                        if (PrBridgeTracks.track(q, row.type, row.track).razor(current.timecode) === false) {
                            throw new Error('RAZOR_QE_CUT_FAILED');
                        }
                        break;
                    }
                }
            }
            var parts = this.readParts(s, expected), groups = [parts.left, parts.right];
            for (i = 0; i < parts.left.length; i++) renamed['$' + current.selected[i].nodeId] = parts.left[i].nodeId;
            for (i = 0; i < groups.length; i++) {
                var group = groups[i], ids = [];
                if (this.linked(group)) continue;
                for (j = 0; j < group.length; j++) {
                    if (group[j].links.length) throw new Error('RAZOR_QE_PARTIAL_LINK_GROUP');
                    ids.push(group[j].nodeId);
                }
                PrBridgeTimelineItems.selectIds(s, ids);
                if (s.linkSelection() === false) throw new Error('RAZOR_QE_LINK_FAILED');
            }
            return this.verify(p);
        } catch (error) {
            editError = error;
            throw error;
        } finally {
            var index = PrBridgeTracks.index(s), restored = [];
            for (i = 0; i < selected.length; i++) {
                var id = renamed['$' + selected[i]] || selected[i];
                if (index[id]) restored.push(id);
            }
            try {
                PrBridgeTimelineItems.selectIds(s, restored);
                if (restored.length !== selected.length) throw new Error('RAZOR_QE_SELECTION_RESTORE_FAILED');
            } catch (restoreError) {
                if (!editError) throw restoreError;
                editError.diagnostics = { selection: 'RAZOR_QE_SELECTION_RESTORE_FAILED' };
            }
        }
    },

    contains: function (items, value) {
        for (var i = 0; i < items.length; i++) if (items[i] === value) return true;
        return false;
    },

    sameHalf: function (after, before, ticks) {
        return after.type === before.type && after.track === before.track &&
            after.projectItemId === before.projectItemId && after.sourcePath === before.sourcePath &&
            after.name === before.name && after.disabled === before.disabled &&
            after.speed === before.speed && after.reversed === before.reversed &&
            PrBridgeTracks.same(after.components, before.components) && PrBridgeTracks.same(after.ticks, ticks);
    },

    readParts: function (s, prior) {
        var rows = this.snapshot(s), untouched = {}, matched = {}, first = [], second = [];
        var cut = Number(prior.cut), i, j;
        if (String(s.timebase) !== prior.frame || s.videoTracks.numTracks !== prior.videoTracks ||
            s.audioTracks.numTracks !== prior.audioTracks ||
            !PrBridgeTracks.same(this.markers(s), prior.markers) ||
            rows.length !== prior.retained.length + 2 * prior.selected.length) {
            throw new Error('RAZOR_RESULT_SCOPE_CHANGED');
        }
        for (i = 0; i < prior.retained.length; i++) untouched['$' + prior.retained[i].nodeId] = prior.retained[i];
        for (i = 0; i < prior.selected.length; i++) {
            var before = prior.selected[i], ticks = this.range(before);
            var sourceCut = String(ticks[2] + cut - ticks[0]), left = null, right = null;
            var leftTicks = [before.ticks[0], prior.cut, before.ticks[2], sourceCut];
            var rightTicks = [prior.cut, before.ticks[1], sourceCut, before.ticks[3]];
            for (j = 0; j < rows.length; j++) {
                var row = rows[j];
                if (untouched['$' + row.nodeId]) continue;
                if (this.sameHalf(row, before, leftTicks)) {
                    if (left) throw new Error('RAZOR_RESULT_AMBIGUOUS');
                    left = row;
                } else if (this.sameHalf(row, before, rightTicks)) {
                    if (right) throw new Error('RAZOR_RESULT_AMBIGUOUS');
                    right = row;
                }
            }
            if (!left || !right) throw new Error('RAZOR_RESULT_TIMING_MISMATCH');
            first.push(left);
            second.push(right);
            matched['$' + left.nodeId] = matched['$' + right.nodeId] = true;
        }
        for (i = 0; i < rows.length; i++) {
            var current = rows[i], key = '$' + current.nodeId;
            if (!matched[key] && !PrBridgeTracks.same(current, untouched[key])) {
                throw new Error('RAZOR_RESULT_CHANGED_OTHER_CLIP');
            }
        }
        return { left: first, right: second };
    },

    linked: function (parts) {
        var ids = [], i;
        for (i = 0; i < parts.length; i++) ids.push(parts[i].nodeId);
        ids.sort();
        for (i = 0; i < parts.length; i++) {
            if (!PrBridgeTracks.same([parts[i].nodeId].concat(parts[i].links).sort(), ids)) return false;
        }
        return true;
    },

    verify: function (p) {
        var s = PrBridgeHost.target(p.target), parts = this.readParts(s, p.prepared);
        if (!this.linked(parts.left) || !this.linked(parts.right)) throw new Error('RAZOR_RESULT_LINKAGE_MISMATCH');
        var left = [], right = [], index = p.prepared.staticSettings ? PrBridgeTracks.index(s) : null;
        for (var i = 0; i < parts.left.length; i++) {
            if (index && (!PrBridgeTracks.same(this.qeSettings(s, parts.left[i], index), p.prepared.staticSettings[i]) ||
                !PrBridgeTracks.same(this.qeSettings(s, parts.right[i], index), p.prepared.staticSettings[i]))) {
                throw new Error('RAZOR_QE_EFFECT_STATE_CHANGED');
            }
            left.push(parts.left[i].nodeId);
            right.push(parts.right[i].nodeId);
        }
        return { ok: true, ticks: p.prepared.cut, left: left, right: right, preservedCount: p.prepared.retained.length };
    }
};
