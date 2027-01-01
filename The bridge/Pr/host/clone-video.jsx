/* Guard and verify exact-instance video cloning without changing selections. ES3. */
var PrBridgeCloneVideo = {
    readable: function (value) {
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
        if (typeof value === 'number') return isFinite(value);
        if (value instanceof Array && value.length <= 16) {
            for (var i = 0; i < value.length; i++) {
                if (typeof value[i] !== 'number' || !isFinite(value[i])) return false;
            }
            return true;
        }
        return false;
    },

    detail: function (sequence, id, index) {
        var detail = PrBridgeTracks.detail(sequence, id, index);
        var capture = index[id].clip, count = 0;
        if (!capture.projectItem || !detail.info.sourcePath || !isFinite(detail.speed)) {
            throw new Error('CLONE_REQUIRES_SOURCE_MEDIA');
        }
        detail.itemId = String(capture.projectItem.nodeId);
        detail.allTicks = [String(capture.start.ticks), String(capture.end.ticks),
            String(capture.inPoint.ticks), String(capture.outPoint.ticks)];
        for (var c = 0; c < detail.components.length; c++) {
            var properties = detail.components[c].properties;
            count += properties.length;
            if (count > 1000) throw new Error('CLONE_TOO_MANY_PROPERTIES');
            for (var p = 0; p < properties.length; p++) {
                var value = properties[p].value;
                if (properties[p].animated) {
                    var nativeProperty = capture.components[c].properties[p];
                    if (typeof nativeProperty.getInterpolationTypeAtKey === 'function') {
                        var times = nativeProperty.getKeys();
                        if (!times || times.length !== value.length) throw new Error('CLONE_KEYFRAME_STATE_CHANGED');
                        for (var k = 0; k < times.length; k++) {
                            var interpolation = nativeProperty.getInterpolationTypeAtKey(times[k]);
                            if (!this.readable(interpolation)) throw new Error('CLONE_UNVERIFIABLE_INTERPOLATION');
                            value[k].interpolation = interpolation;
                        }
                    }
                    for (var j = 0; j < value.length; j++) {
                        if (!this.readable(value[j].value)) throw new Error('CLONE_UNVERIFIABLE_EFFECT_PROPERTY');
                    }
                } else if (!this.readable(value)) {
                    throw new Error('CLONE_UNVERIFIABLE_EFFECT_PROPERTY');
                }
            }
        }
        return detail;
    },

    prepare: function (p) {
        var sequence = PrBridgeHost.target(p.target), index = PrBridgeTracks.index(sequence), found = index[p.nodeId];
        if (!found || found.type !== 'video' || String(found.clip.nodeId) !== p.nodeId) {
            throw new Error('CLONE_VIDEO_NODE_NOT_FOUND');
        }
        var fps = 254016000000 / Number(sequence.timebase);
        if (!isFinite(fps) || fps <= 0 || p.videoTrack >= sequence.videoTracks.numTracks) {
            throw new Error('CLONE_DESTINATION_TRACK_UNAVAILABLE');
        }
        if (found.track === p.videoTrack) throw new Error('CLONE_DIFFERENT_VIDEO_TRACK_REQUIRED');

        var original = this.detail(sequence, p.nodeId, index);
        for (var i = 0; i < original.links.length; i++) {
            if (original.links[i] !== p.nodeId) throw new Error('CLONE_LINKED_SOURCE_UNVERIFIED');
        }
        if (original.speed !== 1 || original.reversed) throw new Error('CLONE_RETIMED_SOURCE_UNVERIFIED');

        var frame = Math.round(p.start * fps);
        var startTicks = frame * Number(sequence.timebase);
        var start = startTicks / 254016000000;
        var end = start + original.info.end - original.info.start;
        var qeSequence = PrBridgeTracks.qe(sequence);
        var from = PrBridgeTracks.track(qeSequence, 'video', found.track);
        var to = PrBridgeTracks.track(qeSequence, 'video', p.videoTrack);
        if (PrBridgeTracks.locked(from) || PrBridgeTracks.locked(to)) throw new Error('TRACK_LOCKED');
        PrBridgeTracks.transitions(from, original.info.start, original.info.end);
        PrBridgeTracks.transitions(to, start, end);

        var all = PrBridgeHost.all(sequence), sourceIndex = 0;
        for (var j = 0; j < all.length; j++) {
            var item = all[j];
            if (item.type !== 'video') continue;
            if (item.track === p.videoTrack && item.start < end - 0.0000001 && item.end > start + 0.0000001) {
                throw new Error('DESTINATION_OCCUPIED');
            }
        }
        var sourceTrack = sequence.videoTracks[found.track];
        while (sourceIndex < sourceTrack.clips.numItems && String(sourceTrack.clips[sourceIndex].nodeId) !== p.nodeId) {
            sourceIndex++;
        }
        if (sourceIndex >= sourceTrack.clips.numItems) throw new Error('CLONE_SOURCE_INDEX_UNAVAILABLE');
        return {
            ok:true, original:original, baseline:all, videoCount:sequence.videoTracks.numTracks,
            audioCount:sequence.audioTracks.numTracks, sourceIndex:sourceIndex, start:start, end:end,
            destinationTicks:String(startTicks)
        };
    },

    verifyNew: function (p) {
        var sequence = PrBridgeHost.target(p.target), prepared = p.prepared, all = PrBridgeHost.all(sequence);
        if (sequence.videoTracks.numTracks !== prepared.videoCount || sequence.audioTracks.numTracks !== prepared.audioCount) {
            throw new Error('CLONE_TRACK_COUNT_CHANGED');
        }
        var originalIds = {}, kept = [], added = [];
        for (var i = 0; i < prepared.baseline.length; i++) originalIds['$' + prepared.baseline[i].nodeId] = true;
        for (var j = 0; j < all.length; j++) {
            if (originalIds['$' + all[j].nodeId]) kept.push(all[j]);
            else added.push(all[j]);
        }
        if (added.length !== 1 || !PrBridgeTracks.same(kept, prepared.baseline)) {
            throw new Error('CLONE_CHANGED_UNRELATED_TIMELINE_ITEMS');
        }
        var item = added[0], index = PrBridgeTracks.index(sequence);
        var source = this.detail(sequence, prepared.original.info.nodeId, index);
        if (!PrBridgeTracks.same(source, prepared.original)) throw new Error('CLONE_CHANGED_SOURCE');
        if (item.type !== 'video' || item.track !== p.videoTrack ||
            Math.abs(item.start - prepared.start) > 0.0000001 ||
            Math.abs(item.end - prepared.end) > 0.0000001) throw new Error('CLONE_DESTINATION_MISMATCH');

        var copy = this.detail(sequence, item.nodeId, index);
        if (copy.allTicks[0] !== prepared.destinationTicks || copy.allTicks[2] !== source.allTicks[2] ||
            copy.allTicks[3] !== source.allTicks[3] || copy.itemId !== source.itemId ||
            copy.info.disabled !== source.info.disabled || copy.speed !== source.speed ||
            copy.reversed !== source.reversed || !PrBridgeTracks.same(copy.components, source.components)) {
            throw new Error('CLONE_CONTENT_NOT_PRESERVED');
        }
        for (var k = 0; k < copy.links.length; k++) {
            if (copy.links[k] !== item.nodeId) throw new Error('CLONE_UNEXPECTED_LINK');
        }
        return {ok:true,item:item,copy:copy};
    },

    verifyReplay: function (p) {
        var sequence = PrBridgeHost.target(p.target), id = p.copy.info.nodeId;
        var index = PrBridgeTracks.index(sequence);
        if (!index[id] || !PrBridgeTracks.same(this.detail(sequence, id, index), p.copy)) {
            throw new Error('CLONE_CHANGED_OR_MISSING');
        }
        return {ok:true,item:p.copy.info};
    }
};
