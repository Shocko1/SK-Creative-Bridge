/* Experimental QE named audio fade with strict native geometry readback. ES3. */
var PrBridgeAudioTransition = {
    ticksPerSecond:254016000000,
    transitionName:'Constant Power',

    ticks:function (time) {
        var value = time && time.ticks;
        var number = Number(value);
        if (value === undefined || value === null || !isFinite(number) ||
            Math.floor(number) !== number || Math.abs(number) > 9007199254740991) {
            throw new Error('AUDIO_TRANSITION_TIME_UNREADABLE');
        }
        return number;
    },

    trackTransitions:function (track, type, index, domTrack, preferQE) {
        var dom = !preferQE && domTrack && domTrack.transitions;
        if (dom && typeof dom.numItems === 'number') {
            var domRows = [];
            for (var j = 0; j < dom.numItems; j++) domRows.push(this.transitionRow(dom[j],type,index));
            return domRows;
        }
        var qeRows = [];
        if (!track || typeof track.numItems !== 'number' || typeof track.getItemAt !== 'function') {
            throw new Error('AUDIO_TRANSITION_TRACK_UNREADABLE');
        }
        for (var i = 0; i < track.numItems; i++) {
            var item = track.getItemAt(i);
            if (!item || String(item.type) !== 'Transition') continue;
            qeRows.push(this.transitionRow(item,type,index));
        }
        return qeRows;
    },

    transitionRow:function (item, type, index) {
        var name = item && (item.name || item.displayName);
        if (!name) throw new Error('AUDIO_TRANSITION_NAME_UNREADABLE');
        var start = this.ticks(item.start), end = this.ticks(item.end);
        if (start < 0 || end <= start) throw new Error('AUDIO_TRANSITION_RANGE_UNREADABLE');
        return {type:type,track:index,name:String(name),startTicks:start,endTicks:end};
    },
    transitions:function (sequence, q) {
        var groups = [sequence.videoTracks, sequence.audioTracks], rows = [];
        for (var g = 0; g < groups.length; g++) {
            var type = g ? 'audio' : 'video';
            for (var t = 0; t < groups[g].numTracks; t++) {
                var track = PrBridgeTracks.track(q,type,t);
                rows = rows.concat(this.trackTransitions(track,type,t,groups[g][t]));
            }
        }
        return rows;
    },

    resolveClip:function (track, clip) {
        var match = null, start = this.ticks(clip.start), end = this.ticks(clip.end);
        for (var i = 0; i < track.numItems; i++) {
            var candidate = track.getItemAt(i);
            if (!candidate || String(candidate.type) !== 'Clip') continue;
            if (this.ticks(candidate.start) !== start || this.ticks(candidate.end) !== end) continue;
            if (match) throw new Error('AMBIGUOUS_QE_AUDIO_CLIP');
            match = candidate;
        }
        if (!match || typeof match.addTransition !== 'function') throw new Error('NATIVE_AUDIO_TRANSITION_UNAVAILABLE');
        return match;
    },

    resolveTransition:function (name) {
        if (typeof qe.project.getAudioTransitionByName !== 'function') throw new Error('NATIVE_AUDIO_TRANSITION_UNAVAILABLE');
        var adapter = qe.project.getAudioTransitionByName(name||this.transitionName);
        if (!adapter) throw new Error(name&&name!==this.transitionName?'AUDIO_TRANSITION_UNAVAILABLE':'CONSTANT_POWER_UNAVAILABLE');
        return adapter;
    },

    sourceHandles:function (left, right, half, tolerance) {
        var clips = [left,right];
        for (var i = 0; i < clips.length; i++) {
            var clip = clips[i];
            if (!clip.projectItem || typeof clip.projectItem.getMediaPath !== 'function' || !clip.projectItem.getMediaPath() ||
                typeof clip.getSpeed !== 'function' || Math.abs(clip.getSpeed() - 1) > 0.000001 ||
                typeof clip.isSpeedReversed !== 'function' || clip.isSpeedReversed() ||
                Math.abs(this.ticks(clip.outPoint) - this.ticks(clip.inPoint) -
                    (this.ticks(clip.end) - this.ticks(clip.start))) > tolerance) {
                throw new Error('AUDIO_CROSSFADE_SOURCE_HANDLES_UNVERIFIABLE');
            }
        }
        if (typeof left.projectItem.getOutPoint !== 'function') throw new Error('AUDIO_CROSSFADE_SOURCE_HANDLES_UNVERIFIABLE');
        // The master clip audio Out is a conservative bound when the user has narrowed it.
        var masterAudioOut = this.ticks(left.projectItem.getOutPoint(2));
        if (masterAudioOut - this.ticks(left.outPoint) < half || this.ticks(right.inPoint) < half) {
            throw new Error('INSUFFICIENT_AUDIO_CROSSFADE_SOURCE_HANDLES');
        }
    },

    placementMatches:function (actual, expected, tolerance) {
        return actual && actual.type === expected.type && actual.track === expected.track &&
            actual.name === expected.name && Math.abs(actual.startTicks - expected.startTicks) <= tolerance &&
            Math.abs(actual.endTicks - expected.endTicks) <= tolerance;
    },

    resolveRemoval:function (domTrack, expected) {
        var dom = domTrack && domTrack.transitions, match = null;
        if (!dom || typeof dom.numItems !== 'number') throw new Error('NATIVE_AUDIO_TRANSITION_REMOVE_UNAVAILABLE');
        for (var i = 0; i < dom.numItems; i++) {
            var row = this.transitionRow(dom[i],'audio',expected.track);
            if (!this.placementMatches(row,expected,0)) continue;
            if (match) throw new Error('NATIVE_AUDIO_TRANSITION_NOT_UNIQUE');
            match = dom[i];
        }
        if (!match || typeof match.remove !== 'function') throw new Error('NATIVE_AUDIO_TRANSITION_REMOVE_UNAVAILABLE');
        return match;
    },

    prepare:function (p) {
        var sequence = PrBridgeHost.target(p.target);
        var found = PrBridgeTracks.index(sequence)[p.nodeId];
        if (!found || found.type !== 'audio' || String(found.clip.nodeId) !== p.nodeId) {
            throw new Error('AUDIO_TRANSITION_REQUIRES_AUDIO_CLIP');
        }
        var q = PrBridgeTracks.qe(sequence);
        var track = PrBridgeTracks.track(q,'audio',found.track);
        if (PrBridgeTracks.locked(track)) throw new Error('TRACK_LOCKED');
        var frameTicks = Number(sequence.timebase);
        var nominalFps = Math.round(this.ticksPerSecond / frameTicks);
        if (!isFinite(frameTicks) || frameTicks < 1 || nominalFps < 1 || nominalFps > 120) {
            throw new Error('AUDIO_TRANSITION_FRAME_RATE_UNAVAILABLE');
        }
        var clip = PrBridgeHost.info(found.clip,found.track,found.type);
        var clipStart = this.ticks(found.clip.start), clipEnd = this.ticks(found.clip.end);
        var duration = frameTicks * p.frames;
        var requiredDuration = p.edge === 'center' ? duration / 2 : duration;
        if (clip.disabled || clipEnd - clipStart < requiredDuration) throw new Error('AUDIO_TRANSITION_CLIP_TOO_SHORT_OR_DISABLED');
        var atHead = p.edge === 'start', center = p.edge === 'center';
        var edge = atHead ? clipStart : clipEnd;
        var start = atHead ? edge : edge - duration, end = atHead ? edge + duration : edge;
        var timeline = PrBridgeHost.all(sequence), adjacent = null, i;
        var edgeTolerance = 10584000; // Two samples at 48 kHz.
        var removal = p.action === 'preview-remove' || p.action === 'remove';
        if (center) {
            var right = PrBridgeTracks.index(sequence)[p.adjacentNodeId];
            if (!right || right.type !== 'audio' || right.track !== found.track ||
                String(right.clip.nodeId) !== p.adjacentNodeId || this.ticks(right.clip.start) !== edge) {
                throw new Error('AUDIO_CROSSFADE_REQUIRES_EXACT_SAME_TRACK_CUT');
            }
            adjacent = PrBridgeHost.info(right.clip,right.track,right.type);
            var half = duration / 2;
            start = edge - half;
            end = edge + half;
            if (adjacent.disabled || this.ticks(right.clip.end) < end) {
                throw new Error('AUDIO_TRANSITION_CLIP_TOO_SHORT_OR_DISABLED');
            }
            if (!removal) this.sourceHandles(found.clip,right.clip,half,edgeTolerance);
        }
        for (i = 0; i < timeline.length; i++) {
            var other = timeline[i];
            if (other.type !== 'audio' || other.track !== found.track || other.nodeId === p.nodeId ||
                (adjacent && other.nodeId === adjacent.nodeId)) continue;
            var neighborEdge = Math.round((atHead ? other.end : other.start) * this.ticksPerSecond);
            if ((!center && Math.abs(neighborEdge - edge) <= edgeTolerance) ||
                (other.start * this.ticksPerSecond < end && other.end * this.ticksPerSecond > start)) {
                throw new Error('ADJACENT_AUDIO_REQUIRES_CROSSFADE');
            }
        }
        var expected = {type:'audio',track:found.track,name:p.transitionName||this.transitionName,startTicks:start,endTicks:end};
        var transitions = this.transitions(sequence,q), exact = [];
        for (i = 0; i < transitions.length; i++) {
            var existing = transitions[i];
            if (existing.type !== 'audio' || existing.track !== found.track) continue;
            if (removal) {
                if (this.placementMatches(existing,expected,edgeTolerance)) exact.push(existing);
            } else if (existing.startTicks < end + edgeTolerance && existing.endTicks > start - edgeTolerance) {
                throw new Error('AUDIO_TRANSITION_REGION_OCCUPIED');
            }
        }
        if (removal) {
            if (exact.length !== 1) throw new Error('NATIVE_AUDIO_TRANSITION_NOT_UNIQUE');
            expected = exact[0];
            this.resolveRemoval(sequence.audioTracks[found.track],expected);
        } else {
            this.resolveClip(track,found.clip);
            this.resolveTransition(expected.name);
        }

        var seconds = Math.floor(p.frames / nominalFps), frame = p.frames % nominalFps;
        return {
            ok:true, clip:clip, adjacent:adjacent, timeline:timeline, transitions:transitions,
            audioCount:sequence.audioTracks.numTracks, videoCount:sequence.videoTracks.numTracks,
            atHead:atHead, nativeDuration:String(seconds)+'.'+(frame < 10 ? '0' : '')+String(frame),
            expected:expected, removal:removal,
            toleranceTicks:edgeTolerance
        };
    },

    apply:function (p) {
        var prepared = this.prepare(p);
        if (!PrBridgeTracks.same(prepared,p.prepared)) throw new Error('STALE_AUDIO_TRANSITION_PREVIEW');
        var sequence = PrBridgeHost.target(p.target), q = PrBridgeTracks.qe(sequence);
        var track = PrBridgeTracks.track(q,'audio',prepared.expected.track);
        var found = PrBridgeTracks.index(sequence)[p.nodeId];
        var nativeError = null, expected = prepared.expected;
        try {
            if (prepared.removal) {
                this.resolveRemoval(sequence.audioTracks[expected.track],expected).remove(false,false);
            } else {
                this.resolveClip(track,found.clip).addTransition(this.resolveTransition(expected.name),prepared.atHead,prepared.nativeDuration);
            }
        } catch (error) {
            nativeError = String(error.message || error);
        }

        if (sequence.audioTracks.numTracks !== prepared.audioCount ||
            sequence.videoTracks.numTracks !== prepared.videoCount ||
            !PrBridgeTracks.same(PrBridgeHost.all(sequence),prepared.timeline)) {
            throw new Error('AUDIO_TRANSITION_CHANGED_TIMELINE');
        }
        var freshQE = PrBridgeTracks.qe(sequence);
        var transitions = this.transitions(sequence,freshQE), extra = transitions.slice(0);
        for (var i = 0; i < prepared.transitions.length; i++) {
            if (prepared.removal && this.placementMatches(prepared.transitions[i],expected,0)) continue;
            var match = -1;
            for (var j = 0; j < extra.length; j++) {
                if (PrBridgeTracks.same(prepared.transitions[i],extra[j])) { match = j; break; }
            }
            if (match < 0) throw new Error('AUDIO_TRANSITION_CHANGED_EXISTING_TRANSITION');
            extra.splice(match,1);
        }
        var actual = extra.length === 1 ? extra[0] : null;
        var verified = prepared.removal ? extra.length === 0 : this.placementMatches(actual,expected,prepared.toleranceTicks);
        if (!verified || nativeError) {
            var issue = new Error('AUDIO_TRANSITION_NATIVE_READBACK_MISMATCH');
            var qeRows;
            try {
                var refreshedTrack = PrBridgeTracks.track(freshQE,'audio',expected.track);
                qeRows = this.trackTransitions(refreshedTrack,'audio',expected.track,null,true);
            } catch (ignored) {
                qeRows = {error:String(ignored.message || ignored)};
            }
            issue.diagnostics = {
                expected:expected, observed:extra, qeRows:qeRows,
                durationArgument:prepared.nativeDuration, qeAtHead:prepared.atHead,
                toleranceTicks:prepared.toleranceTicks, nativeError:nativeError
            };
            throw issue;
        }
        return {ok:true,transition:prepared.removal ? expected : actual};
    },

    verify:function (p) {
        var sequence = PrBridgeHost.target(p.target), q = PrBridgeTracks.qe(sequence);
        var found = PrBridgeTracks.index(sequence)[p.clip.nodeId];
        if (!found || !PrBridgeTracks.same(PrBridgeHost.info(found.clip,found.track,found.type),p.clip)) {
            throw new Error('AUDIO_TRANSITION_CLIP_CHANGED');
        }
        if (p.adjacent) {
            var right = PrBridgeTracks.index(sequence)[p.adjacent.nodeId];
            if (!right || !PrBridgeTracks.same(PrBridgeHost.info(right.clip,right.track,right.type),p.adjacent)) {
                throw new Error('AUDIO_TRANSITION_CLIP_CHANGED');
            }
        }
        var track = PrBridgeTracks.track(q,'audio',p.transition.track);
        var rows = this.trackTransitions(track,'audio',p.transition.track,sequence.audioTracks[p.transition.track]), count = 0;
        for (var i = 0; i < rows.length; i++) if (PrBridgeTracks.same(rows[i],p.transition)) count++;
        if (count !== (p.removal ? 0 : 1)) throw new Error('AUDIO_TRANSITION_CHANGED_OR_MISSING');
        return {ok:true,transition:p.transition};
    }
};
