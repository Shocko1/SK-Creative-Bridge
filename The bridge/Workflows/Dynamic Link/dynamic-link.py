"""Prepare or apply an After Effects picture link in Premiere."""

import argparse
import hashlib
import importlib.util
import json
import math
import os
import shutil
import subprocess
import uuid
from contextlib import contextmanager, nullcontext
from fractions import Fraction
from pathlib import Path
import re
import sys


TOOLBOX = Path(__file__).resolve().parents[3]
BRIDGE = TOOLBOX / "The bridge"
sys.path.insert(0, str(BRIDGE / "shared"))
try:
    from adobe_activity import ActivityBlocked, activity_guard
finally:
    sys.path.pop(0)
NATIVE_COMPONENTS = {"AE.ADBE Motion", "AE.ADBE Opacity", "AE.ADBE Time Remapping", "ADBE Motion", "ADBE Opacity", "ADBE Time Remapping"}
FOOTAGE_EXTENSIONS = {".mp4", ".mov", ".mxf", ".avi", ".m4v"}


def load_client(host):
    spec = importlib.util.spec_from_file_location(f"{host}_bridge_client", BRIDGE / host / "client.py")
    client = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(client)
    return client.request


def require(condition, code):
    if not condition:
        raise ValueError(code)


def checked(reply):
    require(isinstance(reply, dict) and reply.get("status") == "success",
            reply.get("code", "BRIDGE_REQUEST_FAILED") if isinstance(reply, dict) else "BRIDGE_REQUEST_FAILED")
    return reply


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True).encode("utf-8")).hexdigest()


def project_file(value, suffix, exists):
    require(isinstance(value, str) and len(value) <= 1024, "INVALID_PROJECT_PATH")
    filename = Path(value)
    require(filename.is_absolute() and filename.suffix.lower() == suffix, "INVALID_PROJECT_PATH")
    if exists:
        filename = filename.resolve(strict=True)
        require(filename.is_file() and filename.suffix.lower() == suffix, "INVALID_PROJECT_FILE")
    else:
        filename = filename.parent.resolve(strict=True) / filename.name
        require(filename.parent.is_dir(), "INVALID_OUTPUT_DIRECTORY")
        require(not filename.exists(), "OUTPUT_ALREADY_EXISTS")
    return filename


def pixel_aspect(value):
    match = re.fullmatch(r"(\d+(?:\.\d+)?)(?:\s*[:/]\s*(\d+(?:\.\d+)?))?", str(value).strip())
    require(match and (match.group(2) is None or float(match.group(2)) > 0), "PREMIERE_PIXEL_ASPECT_UNAVAILABLE")
    return float(match.group(1)) / float(match.group(2) or 1)


def version(health):
    major = str(health.get("appVersion", "")).split(".")[0]
    require(major.isdigit() and 26 <= int(major) <= 99, "UNSUPPORTED_ADOBE_VERSION")
    return major


def valid_text(value, length):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= length and not re.search(r"[\x00-\x1f]", value)


def picture_curve(recipe, clip, fps):
    """Create source-time keys without changing duration, adjacent clips or Premiere audio."""
    require(isinstance(recipe, dict) and recipe.get("mode") in ("freeze","reverse","speed","ramp"),
            "RETIME_MODE_REQUIRED")
    require(not (set(recipe) - {"mode","sourceTicks","rate","endRate","audio"}),
            "UNKNOWN_RETIME_SETTING")
    require(recipe.get("audio") == "keep", "CONFIRM_RETAINED_PREMIERE_AUDIO")
    a,b = clip["inPoint"],clip["outPoint"]
    length = clip["end"]-clip["start"]
    frames = round(fps*length)
    require(frames>0 and abs(length*fps-frames)<0.0001, "RETIME_FRAME_BOUNDARY_REQUIRED")
    mode=recipe["mode"]
    tick=recipe.get("sourceTicks")
    require(tick is None or (isinstance(tick,str) and re.fullmatch(r"[0-9]{1,19}",tick)),
            "INVALID_RETIME_SOURCE_TICKS")
    require(mode!="freeze" or tick is not None,"FREEZE_SOURCE_TICKS_REQUIRED")
    source=int(tick)/254016000000 if tick is not None else (max(a,b-1/fps) if mode=="reverse" else a)
    require(a-1e-7<=source<b, "RETIME_START_OUTSIDE_CLIP")
    source=max(a,source)
    rate=recipe.get("rate",1)
    last=recipe.get("endRate",rate)
    require(all(type(x) in (float,int) and math.isfinite(x) and 0<=x<=100 for x in (rate,last)),
            "INVALID_RETIME_SPEED")
    require(("endRate" not in recipe or mode=="ramp") and not (mode=="freeze" and "rate" in recipe)
            and (mode!="ramp" or "endRate" in recipe) and (rate>0 or mode in ("freeze","ramp")),
            "INVALID_RETIME_RECIPE")
    if mode=="freeze":
        return [{"at":0,"source":source},{"at":length,"source":source}]
    if mode=="reverse":
        # Reverse starts at the last *visible* frame. Repeat the final frame at the exclusive endpoint.
        end=source-rate*(frames-1)/fps
        require(end>=a-1e-7,"RETIME_REQUIRES_MORE_SOURCE")
        return ([{"at":0,"source":source}]+([{"at":(frames-1)/fps,"source":max(a,end)}] if frames>1 else [])
                +[{"at":length,"source":max(a,end)}])
    # Linear change in velocity gives a quadratic time map. Bound the interpolation
    # error to at most 1/32 frame, sampling at every frame for sharp short ramps.
    step=frames
    if mode=="ramp" and last!=rate:
        step=max(1,math.floor(math.sqrt(frames/(4*abs(last-rate)))))
    count=(frames+step-1)//step
    require(count<=3999,"SPLIT_LONG_RETIME_CURVE")
    points=[]
    for i in range(count+1):
        # Use composition frames. Some hosts quantize sub-frame key times on write.
        t=length if i==count else (i*step)/fps
        stamp=source+t*(rate+(last-rate)*t/(2*length))
        require(stamp<=b+1e-7 and (i==count or stamp<b), "RETIME_REQUIRES_MORE_SOURCE")
        points.append({"at":t,"source":min(b,stamp)})
    return points


def timing_selection(request, selected, fps=None):
    """Validate the complete set before a multi-shot request is split into groups."""
    if "retimeByNode" in request:
        require("timingByNode" not in request and request.get("mode")!="existing" and fps,
                "RETIME_PLAN_CONFLICT")
        recipes=request["retimeByNode"]
        by_id={row["nodeId"]:row for row in selected}
        require(isinstance(recipes,dict) and recipes and set(recipes)<=set(by_id),
                "TIME_MAP_TARGET_NOT_SELECTED")
        return {k:picture_curve(v,by_id[k],fps) for k,v in recipes.items()}
    if "timingByNode" not in request:
        return {}
    require(request["mode"] != "existing", "EXISTING_COMP_CANNOT_RETIME_SOURCES")
    curves = request["timingByNode"]
    require(isinstance(curves, dict) and curves and all(isinstance(v, list) and 2 <= len(v) <= 4000
                                                         for v in curves.values()), "INVALID_EDITABLE_TIME_MAP")
    require(set(curves) <= {clip["nodeId"] for clip in selected}, "TIME_MAP_TARGET_NOT_SELECTED")
    return curves


def carry_picture(layer, clip, settings, timing=None):
    """Match source timing and sampled Premiere controls in a new editable layer."""
    rate = clip.get("speed")
    reversed_ = clip.get("reversed")
    length = clip["end"] - clip["start"]
    fps = settings["fps"]
    require(type(rate) in (int, float) and math.isfinite(rate) and 0 < rate <= 100 and
            type(reversed_) is bool, "INVALID_SOURCE_SPEED")
    a, b = clip["inPoint"], clip["outPoint"]
    require(a >= 0 and b > a, "SOURCE_TIMING_MISMATCH")
    data = clip.get("picture") or {}
    if timing is not None:
        require(isinstance(timing, list) and 2 <= len(timing) <= 4000, "INVALID_EDITABLE_TIME_MAP")
        prior = -1
        for i, v in enumerate(timing):
            # The source range is half open. Its out point can close a curve,
            # but must never be the picture held at an earlier instant.
            require(isinstance(v, dict) and all(type(v.get(k)) in (int, float) and math.isfinite(v[k]) for k in ("at","source"))
                    and prior < v["at"] <= length + 1e-7 and a <= v["source"] <= b
                    and (v["source"] < b or i == len(timing)-1), "INVALID_EDITABLE_TIME_MAP")
            prior = v["at"]
        require(timing[0]["at"] == 0 and abs(prior-length) < 1e-7, "TIME_MAP_MUST_COVER_CLIP")
        layer["sourceTimeMap"] = timing
    else:
        require(abs(b - a - length * rate) <= max(1,rate) * .51/fps, "SOURCE_TIMING_MISMATCH")
        if reversed_ or abs(rate-1) > 1e-7:
            start = max(a,b-rate/fps) if reversed_ else a
            layer["sourceTimeMap"] = [{"at":0,"source":start},{"at":length,"source":b}]
            if reversed_:
                if length > 1.01/fps:
                    layer["sourceTimeMap"].insert(1,{"at":length-1/fps,"source":a})
                layer["sourceTimeMap"][-1]["source"]=a
    if not data:
        require(set(clip.get("components", ())) <= NATIVE_COMPONENTS, "ADDITIONAL_PREMIERE_EFFECTS_PRESENT")
        return
    require(data.get("schema")==1 and isinstance(data.get("components"), list), "INVALID_TRANSFER_SNAPSHOT")
    effects=[]
    for effect in data["components"]:
        name=effect["matchName"]
        props=effect["properties"]
        if name in ("AE.ADBE Time Remapping", "ADBE Time Remapping"):
            # Time Remapping is an intrinsic layer property. It cannot be
            # appended to the AE effects parade as a plug-in.
            require(timing is not None or not any(p.get("animated") for p in props),
                    "ANIMATED_RETIME_REQUIRES_TIME_MAP")
            continue
        if name in ("AE.ADBE Motion","AE.ADBE Opacity"):
            fields={0:"opacity"} if name.endswith("Opacity") else {0:"position",1:"scale",4:"rotation",5:"anchorFraction"}
            for idx,key in fields.items():
                prop=props[idx]
                frames=prop.get("samples") if prop.get("animated") else [{"at":0,"value":prop["value"]}]
                if key=="opacity" and not prop.get("animated"):continue
                if key=="scale":
                    require(not props[3]["animated"] and not props[2]["animated"],"ANIMATED_NONUNIFORM_SCALE")
                rows=[]
                for f in frames:
                    value=f["value"]
                    if key=="position":value=[value[0]*settings["width"],value[1]*settings["height"]]
                    elif key=="scale":value=[value if props[3]["value"] else props[2]["value"],value]
                    rows.append({"at":f["at"],"value":value})
                if key=="anchorFraction":layer[key]=rows
                elif key=="position" and len(rows)==1:layer[key]=rows[0]["value"]
                else:layer.setdefault("animation",{})[key]=rows
        else:
            require(name.startswith("AE.ADBE ") and re.fullmatch(r"AE\.ADBE [A-Za-z0-9 ._-]+",name),
                    "NO_MATCHING_AE_EFFECT: "+name)
            effects.append({"matchName":name[3:],"controls":[{"name":p["name"],"frames":p.get("samples")
                            if p["animated"] else [{"at":0,"value":p["value"]}]} for p in props]})
    if effects:layer["mappedEffects"]=effects
    layer["easing"]="linear"


def source_layers(selected, start, settings, timing=None):
    fps = settings["fps"]
    layers = []
    for clip in sorted(selected, key=lambda item: (item["track"], item["start"], item["nodeId"])):
        source = Path(clip.get("sourcePath") or "")
        require(source.is_absolute() and source.suffix.lower() in FOOTAGE_EXTENSIONS, "UNSUPPORTED_SOURCE_FOOTAGE")
        source = source.resolve(strict=True)
        require(source.is_file(), "INVALID_SOURCE_FOOTAGE")
        length = clip["end"] - clip["start"]
        layers.append({
            "kind": "footage", "sourcePath": str(source), "start": clip["start"] - start,
            "position": [settings["width"] / 2, settings["height"] / 2],
            "end": clip["end"] - start, "sourceOffset": clip["inPoint"], "audioEnabled": False,
        })
        carry_picture(layers[-1],clip,settings,(timing or {}).get(clip["nodeId"]))
    return layers


def check_track(pr, target, revision, selected, track, start, end):
    known = {item["nodeId"] for item in selected}
    lowest = min(item["track"] for item in selected)
    offset = 0
    while offset is not None:
        page = checked(pr("/timeline", {"target": target, "start": start, "end": end, "offset": offset, "limit": 200}))
        require(page["revision"] == revision, "TIMELINE_CHANGED")
        for item in page["items"]:
            if item["type"] == "video" and lowest <= item["track"] <= track and item["nodeId"] not in known:
                raise ValueError("UNRELATED_VIDEO_INTRUDES_ON_OVERLAY_RANGE")
        offset = page["nextOffset"]


def inspect_composition(ae, aep, major, comp_id, settings, duration):
    response = checked(ae("composition", {"action": "compositions", "projectPath": str(aep)}, version=major))
    items = response.get("compositions", ())
    matching = [comp for comp in items if comp["id"] == comp_id]
    require(len(matching) == 1, "AE_COMPOSITION_NOT_FOUND")
    comp = matching[0]
    require(sum(item["name"] == comp["name"] for item in items) == 1, "AE_COMPOSITION_NAME_AMBIGUOUS")
    require(comp["width"] == settings["width"] and comp["height"] == settings["height"]
            and math.isclose(comp["fps"], settings["fps"], abs_tol=0.0001)
            and math.isclose(comp.get("pixelAspect", 1), settings["pixelAspect"], abs_tol=0.0001)
            and comp["duration"] + 0.5 / settings["fps"] >= duration, "AE_COMPOSITION_SETTINGS_MISMATCH")
    return comp


def premiere_state(pr):
    state = checked(pr("/state"))["state"]
    project = state.get("project") or {}
    if (state.get("status") == "success" and project.get("dirty") is None
            and not project.get("savedRevisionVerified")):
        state = checked(pr("/state?verifySaved=1"))["state"]
    return state


def prepare(request, pr, ae):
    mode = request.get("mode")
    require(mode in ("footage", "existing", "append"), "INVALID_DYNAMIC_LINK_MODE")
    require(valid_text(request.get("operationId"), 160), "INVALID_OPERATION_ID")
    require(type(request.get("testOnly", False)) is bool, "INVALID_TEST_MODE")
    target = {"projectPath": str(project_file(request["target"]["projectPath"], ".prproj", True)),
              "sequenceId": request["target"]["sequenceId"]}
    require(valid_text(target["sequenceId"], 200), "INVALID_SEQUENCE_ID")
    aep = project_file(request.get("aepPath"), ".aep", mode != "footage")
    in_toolbox = aep.is_relative_to(TOOLBOX)
    if request.get("testOnly"):
        require(aep.is_relative_to(TOOLBOX / "One time use things"), "AEP_TEST_PATH_OUTSIDE_SCRATCH")
    else:
        require(not in_toolbox, "AEP_OUTPUT_INSIDE_TOOLBOX")

    major = version(checked(pr("/health")))
    after_effects = checked(ae("state", version=major))
    require(version(after_effects) == major, "DYNAMIC_LINK_VERSION_MISMATCH")
    require(after_effects.get("readiness") not in ("busy", "needsFileAccess"), "AFTER_EFFECTS_SESSION_BUSY")
    if mode != "footage":
        require(after_effects.get("projectPath") and Path(after_effects["projectPath"]).resolve() == aep
                and clean_project(after_effects), "OPEN_SAVED_AFTER_EFFECTS_PROJECT_REQUIRED")
    if mode == "existing":
        offset = 0
        while offset is not None:
            inventory = checked(ae("project", {"action": "items", "projectPath": str(aep), "offset": offset,
                                   "limit": 250, "expectedRevision": after_effects["revision"]}, version=major))
            for row in inventory["items"]:
                if row.get("sourcePath"):
                    source = Path(row["sourcePath"]).resolve()
                    require(source != Path(target["projectPath"]), "CIRCULAR_DYNAMIC_LINK_RISK")
            offset = inventory["nextOffset"]
    state = premiere_state(pr)
    require(state.get("status") == "success", "ACTIVE_PREMIERE_SEQUENCE_REQUIRED")
    sequence = state["activeSequence"]
    require(sequence["sequenceID"] == target["sequenceId"] and Path(state["project"]["path"]).resolve() == Path(target["projectPath"]),
            "PREMIERE_TARGET_MISMATCH")
    require(sequence["timebaseTicks"] > 0 and sequence["width"] and sequence["height"], "PREMIERE_SEQUENCE_SETTINGS_UNAVAILABLE")
    settings = {"width": sequence["width"], "height": sequence["height"],
                "fps": 254016000000 / sequence["timebaseTicks"], "pixelAspect": pixel_aspect(sequence["pixelAspect"])}
    placement = request.get("picturePlacement", "overlay")
    require(placement in ("overlay", "replace"), "INVALID_DYNAMIC_LINK_PLACEMENT")
    track = request.get("videoTrack")
    if placement == "overlay":
        require(type(track) is int and 0 <= track < min(sequence["videoTrackCount"], 64), "INVALID_OVERLAY_VIDEO_TRACK")
    else:
        require(track is None, "REPLACEMENT_USES_ORIGINAL_VIDEO_TRACK")
    node_ids = request.get("nodeIds")
    if node_ids is None:
        node_ids = checked(pr("/control", {"action": "inspect", "target": target}))["selectedNodeIds"]
    require(isinstance(node_ids, list) and 0 < len(node_ids) <= 100
            and all(valid_text(value, 200) for value in node_ids)
            and len(set(node_ids)) == len(node_ids), "INVALID_SELECTED_CLIP_IDS")
    clips = checked(pr("/timeline-items", {"action": "inspect", "target": target, "nodeIds": node_ids, "sourceOnly": mode != "existing"}))
    selected = [item for item in clips["items"] if item["type"] == "video"]
    require(selected and all(not item["disabled"] and item["end"] > item["start"] for item in selected), "ENABLED_VIDEO_SELECTION_REQUIRED")
    curves = timing_selection(request, selected, settings["fps"])
    replacement = None
    if placement == "replace":
        if len(selected) > 1:
            return prepare_many(request, pr, ae, selected, target, clips["revision"], node_ids)
        node = selected[0]
        replacement = checked(pr("/timeline-items", {"action": "preview-replace-video", "target": target,
                                                     "replacementNodeId": node["nodeId"], "carryPicture": mode != "existing"}))
        if replacement.get("picture"):node["picture"]=replacement["picture"]
        require(replacement["timelineRevision"] == clips["revision"], "TIMELINE_CHANGED")
        allowed_ids = {node["nodeId"], *(item["nodeId"] for item in replacement["linkedAudio"])}
        require(set(node_ids) <= allowed_ids, "REPLACEMENT_SELECTION_INCLUDES_UNRELATED_AUDIO")
        track = node["track"]
    else:
        require(all(item["track"] < track for item in selected), "OVERLAY_TRACK_MUST_BE_ABOVE_SELECTION")
    start, end = min(item["start"] for item in selected), max(item["end"] for item in selected)
    require(start >= 0, "INVALID_SELECTION_TIME_RANGE")
    duration = end - start
    revision = clips["revision"]
    if placement == "overlay":
        check_track(pr, target, revision, selected, track, start, end)
        if mode != "existing":
            for source in selected:
                preview = checked(pr("/timeline-items", {"action": "preview-replace-video", "target": target,
                                     "replacementNodeId": source["nodeId"], "carryPicture": True}))
                if preview.get("picture"):source["picture"]=preview["picture"]
                require(preview["timelineRevision"] == revision, "TIMELINE_CHANGED")
                # The original remains visible below an overlay. The external
                # blend snapshot alone excludes opacity transferred into AE.
                animated_opacity = any(c["matchName"] in ("AE.ADBE Opacity", "ADBE Opacity")
                                       and any(p.get("animated") for p in c["properties"])
                                       for c in (preview.get("picture") or {}).get("components", []))
                require(not animated_opacity and preview.get("external") in (None, {"opacity": 100, "blend": 18}),
                        "OVERLAY_WOULD_CHANGE_COMPOSITING")
    tree = checked(pr("/project", {"action": "tree", "projectPath": target["projectPath"], "limit": 1}))
    if request.get("binId") is not None:
        require(valid_text(request["binId"], 200), "INVALID_IMPORT_BIN_ID")

    normalized = {**request, "target": target, "nodeIds": node_ids, "aepPath": str(aep)}
    plan = None
    handles = None
    comp = None
    require(not request.get("mergeAcrossCuts") or (placement=="overlay" and mode!="existing"),
            "MERGED_CUTS_REQUIRE_OVERLAY")
    if request.get("handles"):
        require(placement == "replace" and mode != "existing", "HANDLES_REQUIRE_FOOTAGE_REPLACEMENT")
        handles = verified_handles(selected[0], request["handles"], settings["fps"])
    if mode != "existing":
        if mode == "footage":
            require(after_effects.get("readiness") == "emptyProject", "EMPTY_AFTER_EFFECTS_PROJECT_REQUIRED")
        name = request.get("compName")
        require(valid_text(name, 120), "INVALID_AE_COMPOSITION_NAME")
        preview = aep.with_suffix(".preview.png")
        if mode == "footage":
            require(not preview.exists(), "PREVIEW_ALREADY_EXISTS")
        else:
            listing = checked(ae("composition", {"action": "compositions", "projectPath": str(aep)}, version=major))
            require(all(item["name"].casefold() != name.casefold() for item in listing["compositions"]),
                    "AE_COMPOSITION_NAME_AMBIGUOUS")
        plan = {**settings, "duration": duration, "outputDir": str(aep.parent), "projectName": aep.name,
                "compName": name, "previewPath": str(preview), "transparent": True,
                "layers": source_layers(selected, start, settings, curves)}
        if handles:
            require(not (plan["layers"][0].get("sourceTimeMap") or any(p.get("animated") for c in (selected[0].get("picture") or {}).get("components",[]) for p in c["properties"])), "ANIMATED_HANDLES_REQUIRE_REVIEW")
            plan["duration"] = handles["compDuration"]
            plan["workArea"] = {"start": handles["start"], "duration": duration}
            plan["layers"][0]["end"] = plan["duration"]
            plan["layers"][0]["sourceOffset"] = max(0.0, selected[0]["inPoint"] - handles["start"])
    else:
        comp_id = request.get("compId")
        require(type(comp_id) is int and comp_id > 0, "INVALID_AE_COMPOSITION_ID")
        comp = inspect_composition(ae, aep, major, comp_id, settings, duration)
        name = comp["name"]
    snapshot = {"appMajor": major, "timelineRevision": revision, "projectTreeRevision": tree["revision"],
                "clips": selected, "aeRevision": after_effects.get("revision"), "request": normalized,
                "compName": name, "selectionStart": start, "selectionDuration": duration, "settings": settings,
                "authorPlan": plan, "videoTrack": track, "replacement": replacement}
    snapshot.update(prDocumentId=state["project"].get("documentId"),
                    prClean=clean_project(state["project"]), prFile=file_hash(target["projectPath"]),
                    handles=handles, comp=comp, aeVersion=after_effects["appVersion"],
                    sourceFiles=source_stamps(plan))
    if mode != "footage":
        snapshot["aepFile"] = file_hash(aep)
    return {"status": "success", "mode": "linkedPictureReplace" if replacement else "linkedPictureOverlay",
            "snapshotId": fingerprint(snapshot), **snapshot}



def clean_project(value):
    return value.get("dirty") is False or (value.get("dirty") is None and value.get("savedRevisionVerified") is True)


def file_hash(path):
    path = Path(path)
    before = path.stat()
    require(before.st_size > 0 and path.is_file(), "EMPTY_OR_MISSING_PROJECT")
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    after = path.stat()
    require((before.st_size, before.st_mtime_ns, before.st_ino) ==
            (after.st_size, after.st_mtime_ns, after.st_ino), "FILE_CHANGED_DURING_READ")
    return digest.hexdigest()


def source_stamps(plan):
    result = {}
    for layer in (plan or {}).get("layers", []):
        source = Path(layer["sourcePath"])
        disk = source.stat()
        result[str(source)] = [disk.st_size, disk.st_mtime_ns, disk.st_ino]
    return result


def verified_handles(clip, request, fps):
    require(isinstance(request, dict) and set(request) == {"pre", "post"}, "INVALID_HANDLE_REQUEST")
    pre, post = request["pre"], request["post"]
    require(all(type(x) in (float, int) and math.isfinite(x) and 0 <= x <= 10800 and
                abs(x * fps - round(x * fps)) < 0.00001 for x in (pre, post)), "HANDLES_MUST_BE_FRAME_ALIGNED")
    config = json.loads((TOOLBOX / "Tools/tools.json").read_text(encoding="utf-8-sig"))
    executable = TOOLBOX / config["ffprobe"]
    require(executable.resolve().is_file(), "FFPROBE_REQUIRED_FOR_HANDLES")
    args = [str(executable), "-v", "error", "-select_streams", "v:0", "-show_entries",
            "stream=duration,start_time,avg_frame_rate,r_frame_rate", "-of", "json", str(Path(clip["sourcePath"]).resolve(strict=True))]
    result = subprocess.run(args, capture_output=True, check=True, timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    streams = json.loads(result.stdout)["streams"]
    require(len(streams) == 1, "SOURCE_TIMING_UNKNOWN")
    stream = streams[0]
    rates = (Fraction(stream["avg_frame_rate"]), Fraction(stream["r_frame_rate"]))
    require(all(abs(float(x) - fps) < .0001 for x in rates) and abs(float(stream["start_time"])) < .000001,
            "HANDLES_REQUIRE_MATCHING_SOURCE_TIMING")
    available = float(stream["duration"])
    require(math.isfinite(available) and clip["inPoint"] + .000001 >= pre and
            clip["outPoint"] + post <= available + .000001, "INSUFFICIENT_SOURCE_HANDLES")
    visible = clip["end"] - clip["start"]
    return {"start": pre, "duration": visible, "compDuration": pre + visible + post,
            "availablePre": clip["inPoint"], "availablePost": available - clip["outPoint"]}


def prepare_many(request, pr, ae, selected, target, revision, node_ids):
    require(request.get("mode") != "existing", "MULTI_REPLACE_NEEDS_SEPARATE_COMPOSITIONS")
    require(valid_text(request.get("compName"), 108), "INVALID_AE_COMPOSITION_NAME")
    require(valid_text(request["operationId"], 140), "OPERATION_ID_TOO_LONG_FOR_GROUPS")
    selected = sorted(selected, key=lambda c: (c["track"], c["start"], c["nodeId"]))
    intervening = set()
    offset = 0
    while offset is not None:
        page = checked(pr("/timeline", {"target": target, "offset": offset, "limit": 200,
            "start": min(c["start"] for c in selected), "end": max(c["end"] for c in selected)}))
        require(page["revision"] == revision, "TIMELINE_CHANGED")
        for item in page["items"]:
            if item["type"] != "video" or item["nodeId"] in node_ids:
                continue
            for low in selected:
                for high in selected:
                    if low["track"] < item["track"] < high["track"] and max(low["start"], high["start"], item["start"]) < min(low["end"], high["end"], item["end"]):
                        intervening.add(item["nodeId"])
        offset = page["nextOffset"]
    if request.get("singleCompRequired"):
        return {"status": "error", "code": "Z_ORDER_SANDWICH_CONFLICT" if intervening else "SEPARATE_LINK_GROUPS_REQUIRED",
                "interveningNodeIds": sorted(intervening)}
    groups, allowed = [], set()
    for i, node in enumerate(selected, 1):
        sub = {**request, "target": target, "nodeIds": [node["nodeId"]],
               "operationId": request["operationId"] + f"-shot-{i}", "compName": request["compName"] + f"_{i}"}
        for field in ("timingByNode","retimeByNode"):
            curves = sub.pop(field, {})
            if node["nodeId"] in curves:
                sub[field] = {node["nodeId"]: curves[node["nodeId"]]}
        group = checked(prepare(sub, pr, ae))
        require(group["timelineRevision"] == revision, "TIMELINE_CHANGED")
        member_ids = {node["nodeId"], *(item["nodeId"] for item in group["replacement"]["linkedAudio"])}
        require(not allowed.intersection(member_ids), "OVERLAPPING_LINK_GROUPS")
        allowed.update(member_ids)
        groups.append(group)
    require(set(node_ids) <= allowed, "REPLACEMENT_SELECTION_INCLUDES_UNRELATED_AUDIO")
    snapshot = {"request": {**request, "target": target, "nodeIds": node_ids}, "groups": groups,
                "interveningNodeIds": sorted(intervening), "timelineRevision": revision}
    return {"status": "success", "mode": "linkedPictureGroupReplacement", "snapshotId": fingerprint(snapshot), **snapshot}


# State lives outside bridge temp files. Each operation retains an independent pinned copy.
_locations = {}


def job_location(request, create=False):
    key = fingerprint(request["operationId"])
    project = request.get("target", {}).get("projectPath")
    cache = (BRIDGE, key, project)
    if cache in _locations and not create:
        return _locations[cache]
    registry = TOOLBOX / "Tools/tools.json"
    node = TOOLBOX / json.loads(registry.read_text(encoding="utf-8-sig"))["node"]
    router = BRIDGE / "shared/workspace.cjs"
    if node.is_file() and router.is_file():
        args = [node, router, "transfer" if create else "lookup", key]
        if project:
            args.append(str(project))
        proc = subprocess.run(args, capture_output=True, timeout=30,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        result = json.loads(proc.stdout.decode("utf-8-sig"))
        require(not result.get("code"), result.get("code", "JOB_LOOKUP_FAILED"))
        require(result.get("file"), "TRANSFER_NOT_FOUND")
        row = {k: Path(v) for k, v in result.items() if v}
    else:
        # Standalone fixtures can use the same layout before the runtime is wired up.
        if not project:
            return _locations[(BRIDGE, key, None)]
        root = Path(project).resolve(strict=True).parent
        row = {"root": root, "file": root / "SK Runtime/Dynamic Link" / key / "receipt.json",
               "checkpoint": root / "SK Checkpoints/Dynamic Link" / key}
        for location in row.values():
            require(location.resolve() == location, "UNSAFE_JOB_DIRECTORY")
    _locations[cache] = row
    _locations[(BRIDGE, key, None)] = row
    return row


def record_path(request, create=False):
    require(valid_text(request["operationId"], 160), "INVALID_OPERATION_ID")
    legacy = BRIDGE / "Me/runtime/transfers" / fingerprint(request["operationId"]) / "receipt.json"
    if legacy.is_file():
        return legacy
    return job_location(request, create)["file"]


def persist(file, state, stage):
    state["stage"] = stage
    temp = file.with_name(uuid.uuid4().hex + ".tmp")
    with temp.open("x", encoding="utf-8") as output:
        json.dump(state, output, ensure_ascii=True, allow_nan=False)
        output.flush()
        os.fsync(output.fileno())
    os.replace(temp, file)


@contextmanager
def exclusive(file):
    file.parent.mkdir(parents=True, exist_ok=True)
    lock = file.with_suffix(".lock")
    # The kernel releases this byte-range lock even if the process dies between two stages.
    with lock.open("a+b") as owner:
        owner.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(owner.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(owner.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise ValueError("TRANSFER_BUSY") from None
        yield


def copy_verified(source, dest, sha):
    with Path(source).open("rb") as inp, dest.open("xb") as out:
        shutil.copyfileobj(inp, out, length=1024 * 1024)
        out.flush()
        os.fsync(out.fileno())
    require(file_hash(dest) == sha == file_hash(source), "CHECKPOINT_MISMATCH")


def checkpoint(snapshot, file, state):
    req = snapshot["request"]
    require(snapshot["prClean"] and snapshot["prDocumentId"], "OPEN_SAVED_PREMIERE_PROJECT_REQUIRED")
    state["checkpoints"] = {}
    state["pinned"] = True
    persist(file, state, "checkpointing")
    for label, source, digest in (("premiere", req["target"]["projectPath"], snapshot["prFile"]),
                                  ("afterEffects", req["aepPath"], snapshot.get("aepFile"))):
        if digest:
            folder = file.parent if BRIDGE in file.parents else job_location(req)["checkpoint"]
            folder.mkdir(exist_ok=True, parents=True)
            require(folder.resolve() == folder, "UNSAFE_JOB_DIRECTORY")
            dest = folder / ("before" + Path(source).suffix)
            if dest.exists():
                # A process can stop between the verified copy and its receipt. Do not overwrite a partial copy.
                require(dest.resolve() == dest and dest.is_file() and dest.stat().st_nlink == 1 and
                        file_hash(dest) == digest == file_hash(source), "CHECKPOINT_MISMATCH")
            else:
                copy_verified(source, dest, digest)
            state["checkpoints"][label] = {"path": str(dest), "sha256": digest}
    persist(file, state, "pre_import_checkpoint")


def inspect_pr(snapshot, pr, revision=None, project_sha=None, tree_revision=None):
    target = snapshot["request"]["target"]
    state = premiere_state(pr)
    require(state["project"]["documentId"] == snapshot["prDocumentId"] and clean_project(state["project"])
            and Path(state["project"]["path"]).resolve() == Path(target["projectPath"])
            and state["activeSequence"]["sequenceID"] == target["sequenceId"], "PREMIERE_TARGET_OR_SAVE_STATE_CHANGED")
    timeline = checked(pr("/timeline", {"target": target, "limit": 1}))
    tree = checked(pr("/project", {"action": "tree", "projectPath": target["projectPath"], "limit": 1}))
    disk = file_hash(target["projectPath"])
    if revision is not None:
        require(timeline["revision"] == revision, "TIMELINE_CHANGED")
    if project_sha is not None:
        require(project_sha == disk, "PREMIERE_FILE_CHANGED")
    if tree_revision is not None:
        require(tree_revision == tree["revision"], "PREMIERE_TREE_CHANGED")
    return {"revision": timeline["revision"], "prFile": disk, "treeRevision": tree["revision"]}


def inspect_ae(snapshot, ae, expected=None, clean=True):
    state = checked(ae("state", version=snapshot["appMajor"]))
    require(state["appVersion"] == snapshot["aeVersion"] and state.get("projectPath")
            and Path(state["projectPath"]).resolve() == Path(snapshot["request"]["aepPath"]), "AE_TARGET_CHANGED")
    if clean:
        require(clean_project(state), "AE_SAVE_UNVERIFIED")
    if expected is not None:
        require(state["revision"] == expected, "AE_REVISION_CHANGED")
    return state["revision"]


def author_comp(snapshot, file, state, ae):
    req, plan, major = snapshot["request"], snapshot["authorPlan"], snapshot["appMajor"]
    aep, op = Path(req["aepPath"]), req["operationId"]
    persist(file, state, "authoring")
    if req["mode"] == "footage":
        result = checked(ae("author", {"operationId": op + "-ae", "plan": plan}, version=major))
        require(Path(result["projectPath"]).resolve() == aep and result["compName"] == snapshot["compName"],
                "AUTHORED_AEP_MISMATCH")
        comp_id = result["compId"]
    elif req["mode"] == "append":
        require(file_hash(aep) == snapshot["aepFile"], "AE_FILE_CHANGED")
        rev = inspect_ae(snapshot, ae, snapshot["aeRevision"])
        base = {"projectPath": str(aep)}
        spec = {**snapshot["settings"], "duration": plan["duration"], "name": snapshot["compName"]}
        if plan.get("workArea"):
            spec["workArea"] = plan["workArea"]
        created = checked(ae("composition", {**base, "action": "addComposition", "composition": spec,
                    "expectedRevision": rev, "operationId": op + "-comp"}, version=major))
        comp_id = created["composition"]["id"]
        state["compId"] = comp_id
        persist(file, state, "adding_layers")
        rev = inspect_ae(snapshot, ae, created["afterRevision"], clean=False)
        layers = checked(ae("layer", {**base, "action": "addLayers", "compId": comp_id, "layers": plan["layers"],
                           "operationId": op + "-layers", "expectedRevision": rev}, version=major))
        require(len(layers["layerIds"]) == len(plan["layers"]), "AE_LAYER_COUNT_MISMATCH")
        persist(file, state, "saving_composition")
        rev = inspect_ae(snapshot, ae, layers["afterRevision"], clean=False)
        require(file_hash(aep) == snapshot["aepFile"], "AE_FILE_CHANGED")
        checked(ae("project", {**base, "action": "save", "expectedRevision": rev, "operationId": op + "-save"}, version=major))
    else:
        comp_id = req["compId"]
        inspect_ae(snapshot, ae, snapshot["aeRevision"])
        require(file_hash(aep) == snapshot["aepFile"], "AE_FILE_CHANGED")
    state["aeRevision"] = inspect_ae(snapshot, ae)
    comp = inspect_composition(ae, aep, major, comp_id, snapshot["settings"], snapshot["selectionDuration"])
    require(comp["name"] == snapshot["compName"], "AUTHORED_COMPOSITION_NAME_MISMATCH")
    if snapshot["handles"]:
        work = comp.get("workArea", {})
        require(abs(comp["duration"] - plan["duration"]) < .000001 and
                all(abs(work.get(k, -1) - v) < .000001 for k, v in plan["workArea"].items()), "AE_HANDLES_UNVERIFIED")
    state["aepFile"] = file_hash(aep)
    state["afterEffects"] = {"projectPath": str(aep), "compId": comp_id, "compName": comp["name"],
                            "dynamicLinkGUID": comp.get("dynamicLinkGUID")}
    persist(file, state, "composition_saved")


def verify_pair(snapshot, state, pr, ae):
    require(file_hash(snapshot["request"]["aepPath"]) == state["aepFile"], "AE_FILE_CHANGED")
    inspect_ae(snapshot, ae, state["aeRevision"])
    require(source_stamps(snapshot["authorPlan"]) == snapshot["sourceFiles"], "SOURCE_FOOTAGE_CHANGED")
    saved = state["premiere"]
    inspect_pr(snapshot, pr, saved["revision"], saved["prFile"], saved["treeRevision"])


def confirmed_save(record, snapshot, timeline, evidence, actual):
    """Accept only an intentional follow-up save, bound to the exact reviewed timeline."""
    request = snapshot["request"]
    target = request["target"]
    op = request["operationId"] + "-confirm-" + timeline
    required = {"action": "save", "projectPath": target["projectPath"], "documentId": snapshot["prDocumentId"],
                "captureRevision": True, "operationId": op}
    result = record.get("result") or {}
    saved = result.get("saveEvidence") or {}
    require(record.get("kind") == "project-save" and record.get("status") == "complete"
            and record.get("request") == required and result.get("ok") is True
            and result.get("activeSequenceId") == target["sequenceId"]
            and result.get("documentId") == snapshot["prDocumentId"]
            and saved.get("documentId") == snapshot["prDocumentId"]
            and saved.get("revisionCaptured") is True and saved.get("treeRevision") == evidence["treeRevision"]
            and saved.get("before", {}).get("sha256") == evidence["after"]["sha256"]
            and saved.get("after", {}).get("sha256") == actual, "CONFIRMATION_RECEIPT_MISMATCH")
    return {"operationId": op, "before": evidence["after"]["sha256"], "after": actual}


def reconcile_receipt(snapshot, file, state, pr, ae):
    # Never invoke a mutation to discover whether its acknowledgement was lost.
    request = snapshot["request"]
    target = request["target"]
    placement = state["stage"] == "timeline_mutating"
    seq = target["sequenceId"] if placement else "project-panel"
    op = request["operationId"] + ("-place" if placement else "-import")
    digest = lambda value: hashlib.sha256(json.dumps(value, ensure_ascii=False).encode("utf-8")).hexdigest()
    project = digest(target["projectPath"].replace("\\", "/").lower())[:24]
    receipt_file = BRIDGE / "Pr/runtime/operations" / project / digest(seq)[:24] / (digest(op) + ".json")
    if not receipt_file.is_file():
        root = job_location(request)["root"]
        receipt_file = root / "SK Runtime/Premiere/operations" / project / digest(seq)[:24] / (digest(op) + ".json")
        require(receipt_file.resolve() == receipt_file, "UNSAFE_JOB_DIRECTORY")
    require(receipt_file.is_file(), "RECONCILIATION_REQUIRED")
    rec = json.loads(receipt_file.read_text(encoding="utf-8"))
    evidence = rec.get("saveEvidence") or {}
    require(rec.get("status") == "complete" and rec.get("request", {}).get("operationId") == op and
            rec.get("kind") == ("place-project-item" if placement else "project-import-comp")
            and evidence.get("documentId") == snapshot["prDocumentId"]
            and evidence.get("before", {}).get("sha256") == state["premiere"]["prFile"], "RECONCILIATION_REQUIRED")
    digest_after = evidence.get("after", {}).get("sha256")
    require(digest_after and digest_after != state["premiere"]["prFile"], "RECONCILIATION_REQUIRED")
    now = inspect_pr(snapshot, pr, tree_revision=evidence["treeRevision"])
    if now["prFile"] != digest_after:
        # Resume itself never writes a project to work around a failed save proof.
        # Only a separate, explicit reviewed SK save can extend the byte-for-byte chain.
        confirm_op = request["operationId"] + "-confirm-" + now["revision"]
        confirm = receipt_file.parents[1] / digest("project-panel")[:24] / (digest(confirm_op) + ".json")
        require(confirm.resolve() == confirm and confirm.is_file(), "PREMIERE_FILE_CHANGED")
        record = json.loads(confirm.read_text(encoding="utf-8"))
        state["confirmedSave"] = confirmed_save(record, snapshot, now["revision"], evidence, now["prFile"])
    inspect_ae(snapshot, ae, state["aeRevision"])
    require(file_hash(request["aepPath"]) == state["aepFile"], "AE_FILE_CHANGED")
    if placement:
        require(rec["request"] == state["pending"] and now["revision"] != snapshot["timelineRevision"],
                "PLACEMENT_RECEIPT_MISMATCH")
        state["placement"] = rec["item"]
    else:
        require(rec["request"]["compName"] == snapshot["compName"] and
                Path(rec["request"]["sourcePath"]).resolve() == Path(request["aepPath"]) and
                now["revision"] == snapshot["timelineRevision"], "IMPORT_RECEIPT_MISMATCH")
        state["imported"] = rec["result"]["item"]
    state["premiere"] = now
    persist(file, state, "placement_saved" if placement else "comp_imported_saved")


def placement_request(snapshot, state):
    op, target = snapshot["request"]["operationId"], snapshot["request"]["target"]
    pending = {"target": target, "kind": "project-item", "itemId": state["imported"]["id"],
               "revision": snapshot["timelineRevision"], "operationId": op + "-place",
               "start": snapshot["selectionStart"], "duration": snapshot["selectionDuration"], "videoTrack": snapshot["videoTrack"]}
    replacement = snapshot["replacement"]
    if replacement:
        pending.update(replacementNodeId=replacement["source"]["nodeId"], carryPicture=bool(replacement.get("picture")),
                       replacementPreviewRevision=replacement["previewRevision"])
    if snapshot["handles"]:
        pending.update({"in": snapshot["handles"]["start"], "dynamicLinkWorkArea": snapshot["handles"]})
    return pending


def historical_placement(state, file):
    """Read the old completed placement envelope without changing its journal."""
    if (state.get("stage") != "timeline_saved_verified" or state.get("pinned") is not False
            or "completedPlacementRequest" in state or not isinstance(state.get("pending"), dict)):
        return False
    try:
        snapshot = state["snapshot"]
        req = snapshot["request"]
        return ("groups" not in snapshot and valid_text(req["operationId"], 160)
                and file.parent.name == fingerprint(req["operationId"])
                and state["pending"] == placement_request(snapshot, state)
                and bool(state["placement"]["nodeId"]) and bool(state["premiere"]["revision"])
                and bool(state["afterEffects"]["compId"])
                and Path(state["afterEffects"]["projectPath"]) == Path(req["aepPath"])
                and state["premiere"]["revision"] != snapshot["timelineRevision"]
                and all(re.fullmatch("[a-f0-9]{64}", digest) for digest in
                        (state["aepFile"], state["premiere"]["prFile"])))
    except (TypeError, KeyError, ValueError):
        return False


def apply_group(snapshot, file, state, pr, ae):
    request, target = snapshot["request"], snapshot["request"]["target"]
    op = request["operationId"]
    if state["stage"] in ("comp_importing", "timeline_mutating"):
        reconcile_receipt(snapshot, file, state, pr, ae)
    if state["stage"] in ("prepared", "checkpointing"):
        require(snapshot["prClean"] and snapshot["prDocumentId"], "OPEN_SAVED_PREMIERE_PROJECT_REQUIRED")
        inspect_pr(snapshot, pr, snapshot["timelineRevision"], snapshot["prFile"], snapshot["projectTreeRevision"])
        if snapshot.get("aepFile"):
            require(file_hash(request["aepPath"]) == snapshot["aepFile"], "AE_FILE_CHANGED")
            inspect_ae(snapshot, ae, snapshot["aeRevision"])
        checkpoint(snapshot, file, state)
    if state["stage"] == "pre_import_checkpoint":
        inspect_pr(snapshot, pr, snapshot["timelineRevision"], snapshot["prFile"], snapshot["projectTreeRevision"])
        require(source_stamps(snapshot["authorPlan"]) == snapshot["sourceFiles"], "SOURCE_FOOTAGE_CHANGED")
        author_comp(snapshot, file, state, ae)
    if state["stage"] == "composition_saved":
        verify_pair(snapshot, state, pr, ae)
        payload = {"action": "import-comp", "projectPath": target["projectPath"], "sourcePath": request["aepPath"],
                   "compName": snapshot["compName"], "expectedRevision": snapshot["projectTreeRevision"],
                   "operationId": op + "-import"}
        if request.get("binId") is not None:
            payload["binId"] = request["binId"]
        persist(file, state, "comp_importing")
        imported = checked(pr("/project", payload))
        state["imported"] = imported["item"]
        state["premiere"] = inspect_pr(snapshot, pr, snapshot["timelineRevision"])
        if not imported.get("existing"):
            require(state["premiere"]["prFile"] != snapshot["prFile"] and
                    state["premiere"]["treeRevision"] != snapshot["projectTreeRevision"], "IMPORT_SAVE_UNVERIFIED")
        else:
            require(state["premiere"]["treeRevision"] == snapshot["projectTreeRevision"], "IMPORT_TREE_CHANGED")
        persist(file, state, "comp_imported_saved")
    if state["stage"] == "comp_imported_saved":
        verify_pair(snapshot, state, pr, ae)
        pending = placement_request(snapshot, state)
        state["pending"] = pending
        persist(file, state, "timeline_mutating")
        placed = checked(pr("/place", pending))
        require(placed.get("verified"), "LINKED_PLACEMENT_NOT_VERIFIED")
        state["placement"] = placed["item"]
        now = inspect_pr(snapshot, pr)
        require(now["prFile"] != state["premiere"]["prFile"] and now["revision"] != snapshot["timelineRevision"],
                "TIMELINE_SAVE_UNVERIFIED")
        state["premiere"] = now
        persist(file, state, "placement_saved")
    if state["stage"] == "placement_saved":
        verify_pair(snapshot, state, pr, ae)
        placement = state["placement"]
        result = checked(pr("/timeline-items", {"action": "inspect", "nodeIds": [placement["nodeId"]], "target": target}))
        require(len(result["items"]) == 1 and result["revision"] == state["premiere"]["revision"]
                and all(result["items"][0][key] == placement[key] for key in ("nodeId", "track", "start", "end", "inPoint", "outPoint")),
                "LINKED_PLACEMENT_CHANGED")
        # Retain the verified request for audit, not as outstanding work.
        require(state.get("pending") == placement_request(snapshot, state), "PLACEMENT_RECEIPT_MISMATCH")
        state["completedPlacementRequest"] = state.pop("pending")
        state["pinned"] = False
        persist(file, state, "timeline_saved_verified")
    require(state["stage"] == "timeline_saved_verified", "RECONCILIATION_REQUIRED")
    verify_pair(snapshot, state, pr, ae)
    return {"status": "success", "mode": snapshot["mode"], "operationId": op, "stage": state["stage"],
            "afterEffects": state["afterEffects"], "imported": state["imported"], "premiere": state["premiere"],
            "aepFile": state["aepFile"], "aeRevision": state["aeRevision"],
            ("replacement" if snapshot["replacement"] else "overlay"): state["placement"]}


def apply_many(snapshot, file, state, pr, ae):
    groups = snapshot["groups"]
    completed = state.setdefault("completed", [])
    if state.get("pending"):
        result = checked(_apply(state["pending"], pr, ae))
        completed.append(result)
        del state["pending"]
        persist(file, state, "group_verified")
    for i in range(len(completed), len(groups)):
        group = groups[i]
        if i:
            previous = completed[-1]
            new_request = {**group["request"], "mode": "append"}
            next_plan = checked(prepare(new_request, pr, ae))
            require(next_plan["prFile"] == previous["premiere"]["prFile"]
                    and next_plan["projectTreeRevision"] == previous["premiere"]["treeRevision"]
                    and next_plan["timelineRevision"] == previous["premiere"]["revision"]
                    and next_plan["aepFile"] == previous["aepFile"] and next_plan["aeRevision"] == previous["aeRevision"]
                    and all(next_plan[k] == group[k] for k in ("clips", "settings", "sourceFiles", "prDocumentId", "handles"))
                    and all(next_plan["replacement"].get(k) == group["replacement"].get(k)
                            for k in ("source", "linkedAudio", "controlRevision", "external")),
                    "GROUP_CHANGED_SINCE_PREPARATION")
            group = next_plan
        state["pending"] = group
        persist(file, state, "group_pending")
        result = checked(_apply(group, pr, ae))
        completed.append(result)
        del state["pending"]
        persist(file, state, "group_verified")
    last = completed[-1]
    verify_pair(groups[-1], last, pr, ae)
    persist(file, state, "groups_verified")
    return {"status": "success", "operationId": snapshot["request"]["operationId"], "groups": completed,
            "interveningNodeIds": snapshot["interveningNodeIds"], "stage": state["stage"]}


def apply(prepared, pr, ae):
    with activity_guard(retire=False):
        return _apply(prepared, pr, ae)


def _apply(prepared, pr, ae):
    require(isinstance(prepared, dict) and "request" in prepared, "DYNAMIC_LINK_PREPARE_REQUIRED")
    request = prepared["request"]
    file = record_path(request, create=True)
    with exclusive(file):
        existing = file.exists()
        if existing:
            state = json.loads(file.read_text(encoding="utf-8"))
            snapshot = state["snapshot"]
            require(snapshot["snapshotId"] == prepared.get("snapshotId") and snapshot["request"] == request, "OPERATION_CONFLICT")
        else:
            snapshot = checked(prepare(request, pr, ae))
            require(snapshot["snapshotId"] == prepared.get("snapshotId"), "DYNAMIC_LINK_PREPARE_STALE")
            state = {"snapshot": snapshot, "stage": "prepared"}
            if "groups" not in snapshot:
                state["premiere"] = {"revision": snapshot["timelineRevision"], "prFile": snapshot["prFile"],
                                     "treeRevision": snapshot["projectTreeRevision"]}
        try:
            fn = apply_many if "groups" in snapshot else apply_group
            result = fn(snapshot, file, state, pr, ae)
            return {**result, "replayed": existing, "journal": str(file)}
        except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
            return {"status": "partial" if file.exists() else "error", "failedPhase": state["stage"],
                    "code": str(error), "operationId": request["operationId"], "aepPath": request["aepPath"],
                    "journal": str(file), "checkpoints": state.get("checkpoints", {}),
                    "completedGroups": len(state.get("completed", []))}


def review_links(payload, pr, ae, apply_change=False):
    """Recover the link step of a known partial replacement. No insert or import is allowed."""
    with activity_guard(retire=False) if apply_change else nullcontext():
        return _review_links(payload, pr, ae, apply_change)


def _review_links(payload, pr, ae, apply_change):
    request = payload.get("request", payload)
    file = record_path(request)
    require(file.is_file(), "TRANSFER_NOT_FOUND")
    with exclusive(file):
        current = json.loads(file.read_text(encoding="utf-8"))
        snapshot = current["snapshot"]
        require(snapshot["request"] == request and current["stage"] == "timeline_mutating"
                and snapshot.get("replacement"), "NO_PENDING_PICTURE_REPLACEMENT")
        require(current["pending"]["operationId"] == request["operationId"] + "-place", "PLACEMENT_RECEIPT_MISMATCH")
        inspect_ae(snapshot, ae, current["aeRevision"])
        require(file_hash(request["aepPath"]) == current["aepFile"] and
                file_hash(request["target"]["projectPath"]) == current["premiere"]["prFile"] and
                source_stamps(snapshot["authorPlan"]) == snapshot["sourceFiles"], "RECOVERY_SOURCE_CHANGED")
        args = {"action": "repair-placement-links" if apply_change else "preview-placement-links",
                "target": request["target"], "originalOperationId": current["pending"]["operationId"],
                "documentId": snapshot["prDocumentId"], "projectSha256": current["premiere"]["prFile"],
                "treeRevision": current["premiere"]["treeRevision"], "aepSha256": current["aepFile"]}
        if apply_change:
            proof = payload.get("previewRevision", "")
            require(bool(re.fullmatch(r"[0-9a-f]{64}", proof)), "REVIEW_LINKS_FIRST")
            args["previewRevision"] = proof
        reply = checked(pr("/timeline-items", args))
        if apply_change:
            require(reply["verified"], "REPAIR_POSTCONDITION_FAILED")
            reconcile_receipt(snapshot, file, current, pr, ae)
        return {**reply, "stage": current["stage"], "operationId": request["operationId"]}


def recovery(payload, copy=False):
    request = payload.get("request", payload)
    file = record_path(request)
    state = json.loads(file.read_text(encoding="utf-8"))
    original = state["snapshot"]["request"]
    require(request["operationId"] == original["operationId"], "OPERATION_CONFLICT")
    outstanding = {} if historical_placement(state, file) else state.get("pending", {})
    result = {"status": "success", "operationId": original["operationId"], "stage": state["stage"],
              "checkpoints": state.get("checkpoints", {}), "pinned": state.get("pinned", False),
              "completedGroups": [group["operationId"] for group in state.get("completed", [])],
              "pendingOperationId": outstanding.get("request", {}).get("operationId") or outstanding.get("operationId"), "journal": str(file)}
    if copy:
        require(result["checkpoints"], "NO_RECOVERY_CHECKPOINT")
        restored = {}
        for label, record in result["checkpoints"].items():
            origin = Path(original["target"]["projectPath"] if label == "premiere" else original["aepPath"])
            dest = origin.with_name(origin.stem + ".recovered-" + file.parent.name[:12] + origin.suffix)
            require(file_hash(record["path"]) == record["sha256"], "CHECKPOINT_MISMATCH")
            if dest.exists():
                require(not dest.is_symlink() and file_hash(dest) == record["sha256"], "RECOVERY_OUTPUT_OCCUPIED")
            else:
                copy_verified(record["path"], dest, record["sha256"])
            restored[label] = str(dest)
        result.update(restored=restored, linksVerified=False)
    return result


def dispatch(action, payload):
    # Reserve shared admission before looking up an interrupted transfer or
    # probing a host. Keep the same lock through all groups and final readback.
    mutating = action in ("apply", "resume", "repair-links")
    with activity_guard(retire=False) if mutating else nullcontext():
        if action in ("status", "recover-copy"):
            return recovery(payload, action == "recover-copy")
        if action == "resume":
            record = record_path(payload.get("request", payload))
            payload = json.loads(record.read_text(encoding="utf-8"))["snapshot"]
        if mutating:
            sys.path.insert(0, str(BRIDGE / "shared"))
            try:
                import quiet_launch as ql
            finally:
                sys.path.pop(0)
            for host_app in ("pr", "ae"):
                pid = ql.discover(host_app).get("pid")
                if pid and ql.hidden_desktop_view(pid) is None:
                    block = ql.ready_for_change()
                    require(not block, block or "DESKTOP_IN_USE")
        if action in ("review-links", "repair-links"):
            return _review_links(payload, load_client("Pr"), load_client("Ae"), action == "repair-links")
        require(action in ("prepare", "apply", "resume"), "INVALID_TRANSFER_ACTION")
        return (prepare if action == "prepare" else _apply)(payload, load_client("Pr"), load_client("Ae"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "apply", "resume", "status", "recover-copy", "review-links", "repair-links"))
    parser.add_argument("request", type=Path)
    args = parser.parse_args()
    try:
        payload = json.loads(args.request.read_text(encoding="utf-8-sig"))
        reply = dispatch(args.action, payload)
    except ActivityBlocked as error:
        reply = {"status": "blocked", "code": str(error), "dispatched": False}
    except (ValueError, KeyError, OSError, TypeError, ArithmeticError, subprocess.SubprocessError) as error:
        reply = {"status": "error", "code": str(error)}
    print(json.dumps(reply, ensure_ascii=True, allow_nan=False))
    sys.exit(0 if reply.get("status") == "success" else 1)
