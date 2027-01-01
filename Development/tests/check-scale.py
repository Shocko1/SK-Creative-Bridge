"""Independently verify the on-disk fixture's timing, handles, native links and clip identity."""
import gzip
import hashlib
import json
import sys
from pathlib import Path
import xml.etree.ElementTree as ET

TPS = 254016000000


def check(file, expected=2612):
    if not __debug__ or file.name != "Vertical.prproj" or not 2 <= expected <= 2612:
        raise ValueError("INVALID_FIXTURE")
    sha = hashlib.sha256(file.read_bytes()).hexdigest()
    clips, subs, sources, groups = {}, {}, {}, []
    with gzip.open(file, "rb") as stream:
        context = ET.iterparse(stream, events=("start", "end"))
        start, root = next(context)
        assert root.tag == "PremiereData"
        depth = 1
        for event, elem in context:
            if event == "start":
                depth += 1
                continue
            depth -= 1
            if elem.tag == "TrackItemGroup":
                groups.append([n.get("ObjectRef") for n in elem.findall("TrackItems/TrackItem")])
            if depth != 1:
                continue
            key = elem.get("ObjectID")
            if elem.tag in ("VideoClipTrackItem", "AudioClipTrackItem"):
                item = elem.find("ClipTrackItem/TrackItem")
                clips[key] = (elem.tag[0], int(item.findtext("Start", "0")), int(item.findtext("End")),
                              elem.find("ClipTrackItem/SubClip").get("ObjectRef"), item.findtext("Node/ID"))
            elif elem.tag == "SubClip":
                subs[key] = (elem.find("Clip").get("ObjectRef"), elem.findtext("Name"))
            elif elem.tag in ("AudioClip", "VideoClip"):
                sources[key] = (int(elem.findtext("Clip/InPoint", "0")), int(elem.findtext("Clip/OutPoint", "0")))
            elem.clear()
            root.clear()
    assert len(clips) == expected*2, len(clips)
    assert len(groups) == expected, len(groups)
    assert len(set(c[4] for c in clips.values())) == len(clips)
    assert sorted(x for g in groups for x in g) == sorted(clips)
    cursor = 0
    for i, group in enumerate(sorted(groups, key=lambda g: clips[g[0]][1])):
        rows = [clips[key] for key in group]
        assert sorted(row[0] for row in rows) == ["A", "V"]
        assert len(set((row[1], row[2]) for row in rows)) == 1
        assert rows[0][1] == cursor
        cursor = rows[0][2]
        handles = []
        for row in rows:
            original, name = subs[row[3]]
            assert name == "SK-60.mp4", name
            handles.append(sources[original])
        assert handles[0] == handles[1]
        assert handles[0][1]-handles[0][0] == rows[0][2]-rows[0][1]
        if i >= 612:
            assert handles[0] == ((i-612) % 8 * TPS//4, ((i-612) % 8+1)*TPS//4), (i, handles)
    assert cursor == 3*TPS+(expected-2)*TPS//4
    assert hashlib.sha256(file.read_bytes()).hexdigest() == sha
    return {"verified": True, "items": len(clips), "linkedPairs": len(groups),
            "endSeconds": cursor/TPS, "sha256": sha}


if __name__ == "__main__":
    print(json.dumps(check(Path(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 2612)))
