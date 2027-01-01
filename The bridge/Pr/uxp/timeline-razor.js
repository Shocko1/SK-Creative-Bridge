'use strict';

const guid = value => String(value).replace(/[{}]/g, '').toLowerCase();

function normalize(value) {
  let file = String(value).replace(/\\/g, '/');
  if (/^\/\/\?\/UNC\//i.test(file)) file = '//' + file.slice(8);
  else if (file.startsWith('//?/')) file = file.slice(4);
  return file.toLowerCase();
}

async function checkTrack(api, sequence, expected, cut) {
  const track = expected.type === 'video'
    ? await sequence.getVideoTrack(expected.track)
    : await sequence.getAudioTrack(expected.track);
  if (!track) throw Error('RAZOR_TARGET_TRACK_CHANGED');
  const candidates = await track.getTrackItems(api.Constants.TrackItemType.CLIP, false);
  let found = false;
  for (const item of candidates) {
    const start = String((await item.getStartTime()).ticks);
    const end = String((await item.getEndTime()).ticks);
    if (Number(start) >= cut || Number(end) <= cut) continue;
    if (found || start !== expected.ticks[0] || end !== expected.ticks[1] ||
        String((await item.getInPoint()).ticks) !== expected.ticks[2] ||
        String((await item.getOutPoint()).ticks) !== expected.ticks[3]) {
      throw Error('RAZOR_TARGET_CHANGED');
    }
    const clip = await api.ClipProjectItem.cast(await item.getProjectItem());
    if (!clip || normalize(await clip.getMediaFilePath()) !== normalize(expected.sourcePath)) {
      throw Error('RAZOR_TARGET_CHANGED');
    }
    found = true;
  }
  if (!found) throw Error('RAZOR_TARGET_CHANGED');
}

async function razor(api, request) {
  const project = await api.Project.getActiveProject();
  if (!project || normalize(await project.path) !== normalize(request.target.projectPath)) {
    throw Error('PROJECT_TARGET_MISMATCH');
  }
  const sequence = await project.getActiveSequence();
  if (!sequence || guid(await sequence.guid) !== guid(request.target.sequenceId)) {
    throw Error('SEQUENCE_TARGET_MISMATCH');
  }
  const editor = api.SequenceEditor.getEditor(sequence);
  if (typeof editor?.createRazorTrackAction !== 'function') {
    throw Error('NATIVE_LINKED_RAZOR_UNAVAILABLE');
  }
  if (request.preview) return { available: true, adapter: 'uxp-native' };

  for (const item of request.selected) {
    await checkTrack(api, sequence, item, Number(request.ticks));
  }
  const [video] = request.selected;
  const cut = api.TickTime.createWithTicks(request.ticks);
  const kind = api.Constants.MediaType;
  let committed = false;
  project.lockedAccess(() => {
    committed = project.executeTransaction(compound => {
      // Premiere cuts the selected track and its linked peers in the same native action.
      const edit = editor.createRazorTrackAction(kind.VIDEO, video.track, cut, true, kind.VIDEO);
      if (!edit) throw Error('NATIVE_LINKED_RAZOR_ACTION_MISSING');
      compound.addAction(edit);
    }, 'SK Split Linked Clips');
  });
  if (!committed) throw Error('NATIVE_LINKED_RAZOR_NOT_COMMITTED');
  return { committed };
}

module.exports = { razor };
