/**
 * SK Premiere Pro host
 * Read-only state reader for Adobe Premiere Pro.
 */

// One private wire codec. Other CEP extensions can replace the global JSON object.
// Keep true, false and null as explicit returns even in older ExtendScript engines.
var PrBridgeJSON = {
        stringify: function(obj) {
            if (obj === null || obj === undefined) return "null";
            if (typeof obj === "number") return isFinite(obj) ? String(obj) : "null";
            if (typeof obj === "boolean") return String(obj);
            if (typeof obj === "string") {
                if (obj.length > 8192) {
                    // Bound the cost of escaping long, already-serialized snapshots in ES3.
                    var blocks=[];
                    for (var pos=0;pos<obj.length;pos+=4096) blocks.push(PrBridgeJSON.stringify(obj.slice(pos,pos+4096)).slice(1,-1));
                    return '"'+blocks.join('')+'"';
                }
                return '"' + obj.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\x00-\x1f]/g, function(c){return '\\u'+('000'+c.charCodeAt(0).toString(16)).slice(-4);}) + '"';
            }
            if (obj instanceof Array || Object.prototype.toString.call(obj) === "[object Array]") {
                var arr = [];
                for (var i = 0; i < obj.length; i++) {
                    arr.push(PrBridgeJSON.stringify(obj[i]));
                }
                return "[" + arr.join(",") + "]";
            }
            if (typeof obj === "object") {
                var props = [];
                for (var k in obj) {
                    if (Object.prototype.hasOwnProperty.call(obj, k)) {
                        props.push(PrBridgeJSON.stringify(k) + ':' + PrBridgeJSON.stringify(obj[k]));
                    }
                }
                return "{" + props.join(",") + "}";
            }
            return "null";
        },
        parse: function(str) {
            var i=0, s=String(str);
            function invalid() {throw new Error('INVALID_JSON');}
            function skip() {while(i<s.length && /[ \t\r\n]/.test(s.charAt(i))) i++;}
            function stringValue() {
                if(s.charAt(i++)!=='"') invalid();
                var out='', esc='"\\/bfnrt', codes='"\\/\b\f\n\r\t', c, hex, pos;
                while(i<s.length) {
                    c=s.charAt(i++);
                    if(c==='"') return out;
                    if(c<' ') invalid();
                    if(c!=='\\') {out+=c;continue;}
                    c=s.charAt(i++);
                    if(c==='u') {
                        hex=s.substr(i,4);
                        if(!/^[0-9a-fA-F]{4}$/.test(hex)) invalid();
                        out+=String.fromCharCode(parseInt(hex,16)); i+=4;
                    } else {
                        pos=esc.indexOf(c); if(!c || pos<0) invalid();
                        out+=codes.charAt(pos);
                    }
                }
                invalid();
            }
            function parseValue(depth) {
                if(depth>100) invalid();
                skip();
                var c=s.charAt(i), obj, key, end;
                if(c==='"') return stringValue();
                if(c==='[' || c==='{') {
                    obj=c==='[' ? [] : {}; end=c==='[' ? ']' : '}';
                    i++; skip();
                    if(s.charAt(i)===end) {i++;return obj;}
                    while(i<s.length) {
                        if(c==='[') obj.push(parseValue(depth+1));
                        else {
                            key=stringValue(); skip();
                            if(key==='__proto__' || Object.prototype.hasOwnProperty.call(obj,key) || s.charAt(i++)!==':') invalid();
                            obj[key]=parseValue(depth+1);
                        }
                        skip();
                        if(s.charAt(i)===end) {i++;return obj;}
                        if(s.charAt(i++)!==',') invalid();
                        skip();
                    }
                    invalid();
                }
                if(c==='t' && s.substr(i,4)==='true'){i+=4;return true;}
                if(c==='f' && s.substr(i,5)==='false'){i+=5;return false;}
                if(c==='n' && s.substr(i,4)==='null'){i+=4;return null;}
                // Consume only this number. Rescanning the rest of a large timeline
                // once for every number makes growing snapshots progressively slower.
                var start=i, digits, v;
                if(c==='-')i++;
                if(s.charAt(i)==='0')i++;
                else{
                    digits=i;
                    while(i<s.length && s.charAt(i)>='0' && s.charAt(i)<='9')i++;
                    if(i===digits) invalid();
                }
                if(s.charAt(i)==='.'){
                    i++;digits=i;
                    while(i<s.length && s.charAt(i)>='0' && s.charAt(i)<='9')i++;
                    if(i===digits) invalid();
                }
                c=s.charAt(i);
                if(c==='e'||c==='E'){
                    i++;c=s.charAt(i);if(c==='-'||c==='+')i++;
                    digits=i;
                    while(i<s.length && s.charAt(i)>='0' && s.charAt(i)<='9')i++;
                    if(i===digits) invalid();
                }
                v=Number(s.slice(start,i));
                if(!isFinite(v))invalid();
                return v;
            }
            var value=parseValue(0);skip();if(i!==s.length)invalid();return value;
        }
    };
(function (wire) {
    var check=wire.parse('{"ok":true,"data":[false,null,1,0,-1.2e1,"true"]}');
    if(check.ok!==true||check.data[0]!==false||check.data[1]!==null||check.data[2]!==1||
       check.data[3]!==0||check.data[4]!==-12||check.data[5]!=='true'||
       wire.stringify([true,false,null,1,0])!=='[true,false,null,1,0]')throw new Error('SK_JSON_TYPES_UNVERIFIED');
})(PrBridgeJSON);

var PrBridgeBase = {
    TICKS_PER_SECOND: 254016000000,

    /**
     * Read-only state extraction from active Premiere Pro environment.
     * Guaranteed not to insert, trim, rename, mute, set levels, save, or modify content.
     */
    getPremiereState: function() {
        try {
            // Premiere may keep an empty app.project object while the Home surface is blank.
            // Project count describes open documents only. It says nothing about pixels.
            var openCount = null;
            try {
                var count = app.projects && app.projects.numProjects;
                if (typeof count === "number" && isFinite(count) && count >= 0 && Math.floor(count) === count) openCount = count;
            } catch (ignoreProjectCount) {}
            var openProjects = openCount === null ? null : [];
            try {
                for (var ix = 0; ix < openCount; ix++) {
                    var doc = app.projects[ix];
                    openProjects.push({projectPath:doc.path ? String(doc.path) : null,
                        documentId:String(doc.documentID),name:String(doc.name || "Untitled")});
                }
            } catch (unavailable) { openProjects = null; }
            if (!app.project || (openCount === 0 && !app.project.path && !app.project.activeSequence)) {
                return PrBridgeJSON.stringify({
                    status: "error",
                    workspace: openCount === 0 ? "empty" : "unknown",
                    openProjects: openProjects, production:!!app.production,
                    code: "NO_PROJECT",
                    message: "No project is currently open in Premiere Pro."
                });
            }

            var projectName = app.project.name || "Untitled";
            var projectPath = app.project.path || null;

            var seq = app.project.activeSequence;
            if (!seq) {
                return PrBridgeJSON.stringify({
                    status: "error",
                    openProjects: openProjects, production:!!app.production,
                    code: "NO_ACTIVE_SEQUENCE",
                    workspace: projectPath ? "projectWithoutSequence" : (openCount > 0 ? "unsavedDocument" : "unknown"),
                    message: "A project is open, but there is no active sequence.",
                    project: {
                        documentId: String(app.project.documentID),
                        dirty: typeof PrBridgeProject === 'undefined' ? null : PrBridgeProject.status().dirty,
                        name: projectName,
                        path: projectPath
                    }
                });
            }

            // Sequence frame rate and timebase conversion
            // timebase in Premiere is ticks per frame.
            var timebaseTicks = Number(seq.timebase);
            var fps = null;
            if (timebaseTicks > 0) {
                fps = Math.round((PrBridgeBase.TICKS_PER_SECOND / timebaseTicks) * 1000) / 1000;
            }
            var pixelAspect = null;
            try {
                var settings = seq.getSettings();
                if (settings && settings.videoPixelAspectRatio !== undefined) {
                    pixelAspect = String(settings.videoPixelAspectRatio);
                }
            } catch (ignoreSettings) {}

            // Playhead position
            var playerPos = seq.getPlayerPosition();
            var playheadSeconds = playerPos ? Number(playerPos.seconds) : 0;
            var playheadTicks = playerPos ? String(playerPos.ticks) : "0";

            // Track counts
            var vTracksCount = seq.videoTracks ? seq.videoTracks.numTracks : 0;
            var aTracksCount = seq.audioTracks ? seq.audioTracks.numTracks : 0;

            // Audio tracks metadata (read-only)
            var audioTracksInfo = [];
            for (var a = 0; a < aTracksCount; a++) {
                var aTrack = seq.audioTracks[a];
                var aName = aTrack.name || ("Audio " + (a + 1));
                var isMuted = false;
                try {
                    if (typeof aTrack.isMuted === "function") {
                        isMuted = aTrack.isMuted();
                    } else if (typeof aTrack.isMuted === "boolean") {
                        isMuted = aTrack.isMuted;
                    }
                } catch (eMute) {
                    isMuted = false;
                }

                var clipCount = 0;
                try {
                    if (aTrack.clips) {
                        clipCount = aTrack.clips.numItems;
                    }
                } catch (eClips) {
                    clipCount = 0;
                }

                audioTracksInfo.push({
                    index: a,
                    name: aName,
                    muted: Boolean(isMuted),
                    clipCount: isFinite(Number(clipCount)) ? Number(clipCount) : null
                });
            }

            // Video tracks metadata (read-only)
            var videoTracksInfo = [];
            for (var v = 0; v < vTracksCount; v++) {
                var vTrack = seq.videoTracks[v];
                var vName = vTrack.name || ("Video " + (v + 1));
                var vClipCount = 0;
                try {
                    if (vTrack.clips) {
                        vClipCount = vTrack.clips.numItems;
                    }
                } catch (eVClips) {
                    vClipCount = 0;
                }

                videoTracksInfo.push({
                    index: v,
                    name: vName,
                    clipCount: isFinite(Number(vClipCount)) ? Number(vClipCount) : null
                });
            }

            var stateData = {
                status: "success",
                openProjects: openProjects, production:!!app.production,
                workspace: "activeSequence",
                appVersion: app.version,
                project: {
                    documentId: String(app.project.documentID),
                    dirty: typeof PrBridgeProject === 'undefined' ? null : PrBridgeProject.status().dirty,
                    name: projectName,
                    path: projectPath
                },
                activeSequence: {
                    name: seq.name,
                    sequenceID: seq.sequenceID ? String(seq.sequenceID) : null,
                    fps: fps,
                    timebaseTicks: isFinite(timebaseTicks) ? timebaseTicks : null,
                    width: Number(seq.frameSizeHorizontal) || null,
                    height: Number(seq.frameSizeVertical) || null,
                    pixelAspect: pixelAspect,
                    playhead: {
                        seconds: isFinite(playheadSeconds) ? playheadSeconds : null,
                        ticks: playheadTicks
                    },
                    videoTrackCount: vTracksCount,
                    audioTrackCount: aTracksCount,
                    videoTracks: videoTracksInfo,
                    audioTracks: audioTracksInfo
                }
            };

            return PrBridgeJSON.stringify(stateData);

        } catch (err) {
            return PrBridgeJSON.stringify({
                status: "error",
                code: "EXCEPTION",
                message: String(err && err.message ? err.message : err)
            });
        }
    },

    /**
     * Helper to normalize paths for safe comparison
     */
    _normPath: function(p) {
        if (!p) return "";
        return String(p).replace(/\\/g, "/").toLowerCase();
    },

    /**
     * Locate existing project item for a given media file path
     */
    _findProjectItemByPath: function(bin, mediaPath) {
        var targetNorm = PrBridgeBase._normPath(mediaPath);
        for (var i = 0; i < bin.children.numItems; i++) {
            var child = bin.children[i];
            if (child.type === 2) { // Bin
                var nested = PrBridgeBase._findProjectItemByPath(child, mediaPath);
                if (nested) return nested;
            } else {
                try {
                    if (PrBridgeBase._normPath(child.getMediaPath()) === targetNorm) {
                        return child;
                    }
                } catch (ignored) {}
            }
        }
        return null;
    },

    /**
     * ISO Date formatter for ExtendScript ES3
     */
    _toISOString: function(d) {
        var dt = d || new Date();
        function pad(n) { return (n < 10 ? '0' : '') + n; }
        return dt.getUTCFullYear() + '-' +
            pad(dt.getUTCMonth() + 1) + '-' +
            pad(dt.getUTCDate()) + 'T' +
            pad(dt.getUTCHours()) + ':' +
            pad(dt.getUTCMinutes()) + ':' +
            pad(dt.getUTCSeconds()) + 'Z';
    },

    /**
     * Focus-independent project save via Premiere ExtendScript API.
     * Enforces target project path and sequence ID validation to prevent saving wrong project.
     */
    saveProject: function(targetSeqId, targetProjectPath) {
        try {
            if (!app.project) {
                return PrBridgeJSON.stringify({ status: "error", code: "NO_PROJECT", message: "No project opened." });
            }
            if (targetProjectPath && PrBridgeBase._normPath(app.project.path) !== PrBridgeBase._normPath(targetProjectPath)) {
                return PrBridgeJSON.stringify({
                    status: "error",
                    code: "PROJECT_TARGET_MISMATCH",
                    message: "Current project path (" + app.project.path + ") does not match target (" + targetProjectPath + ")."
                });
            }
            var seq = app.project.activeSequence;
            if (targetSeqId && seq && String(seq.sequenceID) !== String(targetSeqId)) {
                return PrBridgeJSON.stringify({
                    status: "error",
                    code: "SEQUENCE_TARGET_MISMATCH",
                    message: "Active sequence ID (" + seq.sequenceID + ") does not match target (" + targetSeqId + ")."
                });
            }

            PrBridgeProject.save({projectPath:targetProjectPath});

            return PrBridgeJSON.stringify({
                status: "success",
                timestamp: PrBridgeBase._toISOString(),
                projectPath: app.project.path,
                projectName: app.project.name
            });
        } catch (err) {
            return PrBridgeJSON.stringify({
                status: "error",
                code: "SAVE_FAILED",
                message: String(err && err.message ? err.message : err)
            });
        }
    },

};

