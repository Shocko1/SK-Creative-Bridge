/* Exact full-range ripple delete, with a whole-timeline verification. ES3. */
var PrBridgeRipple = {
    prepare: function (p) {
        var s = PrBridgeHost.target(p.target);
        var scoped = PrBridgeTimelineItems.prepare(p), markers = s.markers;
        if (!markers || typeof markers.numMarkers !== 'number' || markers.numMarkers !== 0) {
            throw new Error('RIPPLE_SEQUENCE_MARKERS_UNSUPPORTED');
        }
        if (scoped.peerIds.length) throw new Error('RIPPLE_REQUIRES_ALL_LINKED_CLIPS');
        var all = PrBridgeJSON.parse(scoped.baseline), first = scoped.items[0];
        var start = first.start, end = first.end, delta = end - start, found = {}, nativeItems = [];
        if (delta <= 0 || start < 0) throw new Error('RIPPLE_INVALID_RANGE');
        var q = PrBridgeTracks.qe(s), targets = [], maxEnd = end;
        for (var i = 0; i < scoped.items.length; i++) {
            var row = scoped.items[i], key = '$' + row.nodeId;
            if (Math.abs(row.start - start) > 0.0000001 || Math.abs(row.end - end) > 0.0000001) {
                throw new Error('RIPPLE_CLIPS_MUST_SHARE_EXACT_RANGE');
            }
            if (!row.sourcePath) throw new Error('RIPPLE_REQUIRES_SOURCE_MEDIA');
            found[key] = true;
            var ref = PrBridgeEditing.find(s, row.nodeId), clip = ref.clip, collection = ref.type === 'video' ? s.videoTracks : s.audioTracks;
            var clips = collection[ref.track].clips, ci = 0;
            while (ci < clips.numItems && String(clips[ci].nodeId) !== row.nodeId) ci++;
            if (ci === clips.numItems) throw new Error('CLIP_NOT_FOUND');
            nativeItems.push({
                type:row.type, track:row.track, index:ci, sourcePath:row.sourcePath,
                ticks:[String(clip.start.ticks), String(clip.end.ticks), String(clip.inPoint.ticks), String(clip.outPoint.ticks)]
            });
        }
        var affected = {}, shifted = [], links = {}, index = PrBridgeTracks.index(s);
        for (var j = 0; j < all.length; j++) {
            var item = all[j];
            if (found['$' + item.nodeId]) continue;
            if (item.start < end - 0.0000001 && item.end > start + 0.0000001) {
                throw new Error('RIPPLE_OVERLAPPING_CLIP_NOT_SELECTED');
            }
            if (item.start >= end - 0.0000001) {
                affected[item.type + ':' + item.track] = item;
                shifted.push(item.nodeId);
                maxEnd = Math.max(maxEnd, item.end);
                item.start -= delta;
                item.end -= delta;
            }
            links['$' + item.nodeId] = PrBridgeTracks.links(index[item.nodeId].clip);
            targets.push(item);
        }
        if (!shifted.length) throw new Error('RIPPLE_REQUIRES_FOLLOWING_CLIPS');
        for (var media = 0; media < 2; media++) {
            var kind = media ? 'audio' : 'video';
            var group = media ? s.audioTracks : s.videoTracks;
            for (var t = 0; t < group.numTracks; t++) {
                var track = PrBridgeTracks.track(q, kind, t);
                PrBridgeTracks.transitions(track, start, maxEnd + 1);
                if (!affected[kind + ':' + t]) continue;
                if (PrBridgeTracks.locked(track)) throw new Error('RIPPLE_FOLLOWING_TRACK_LOCKED');
                if (typeof track.isSyncLocked !== 'function' || track.isSyncLocked() !== true) {
                    throw new Error('RIPPLE_REQUIRES_SYNC_LOCKED_TRACKS');
                }
            }
        }
        return {ok:true, start:start, end:end, seconds:delta, selected:scoped.items, shifted:shifted, nativeItems:nativeItems,
                expected:targets, links:links, baseline:scoped.baseline, videoTracks:s.videoTracks.numTracks, audioTracks:s.audioTracks.numTracks};
    },

    verify: function (p) {
        var s = PrBridgeHost.target(p.target), expected = p.prepared;
        if (s.videoTracks.numTracks !== expected.videoTracks ||
            s.audioTracks.numTracks !== expected.audioTracks ||
            !PrBridgeTracks.same(PrBridgeHost.all(s), expected.expected)) {
            throw new Error('RIPPLE_RESULT_MISMATCH');
        }
        if (expected.links) {
            var index = PrBridgeTracks.index(s);
            for (var i = 0; i < expected.expected.length; i++) {
                var item = expected.expected[i], row = index[item.nodeId];
                if (!row || !PrBridgeTracks.same(PrBridgeTracks.links(row.clip), expected.links['$' + item.nodeId])) {
                    throw new Error('RIPPLE_RESULT_LINKAGE_MISMATCH');
                }
            }
        }
        return {ok:true, removedCount:expected.selected.length, shiftedCount:expected.shifted.length};
    }
};

