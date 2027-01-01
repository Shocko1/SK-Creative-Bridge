'use strict';

const guid = value => String(value).replace(/[{}]/g, '').toLowerCase();
function normalize(value) {
  let file = String(value).replace(/\\/g, '/');
  if (/^\/\/\?\/UNC\//i.test(file)) file = '//' + file.slice(8);
  else if (file.startsWith('//?/')) file = file.slice(4);
  return file.toLowerCase();
}

async function ripple(api, request) {
  const project = await api.Project.getActiveProject();
  if (!project || normalize(project.path) !== normalize(request.target.projectPath)) throw Error('PROJECT_TARGET_MISMATCH');
  const sequence = await project.getActiveSequence();
  if (!sequence || guid(sequence.guid) !== guid(request.target.sequenceId)) throw Error('SEQUENCE_TARGET_MISMATCH');
  if (await sequence.getCaptionTrackCount() !== 0) throw Error('RIPPLE_CAPTIONS_UNSUPPORTED');
  const editor = api.SequenceEditor.getEditor(sequence);
  if (typeof editor?.createRemoveItemsAction !== 'function' || typeof api.TrackItemSelection?.createEmptySelection !== 'function') {
    throw Error('NATIVE_RIPPLE_UNAVAILABLE');
  }
  if (request.preview) return { available: true };
  const chosen = [];
  for (const entry of request.items) {
    const track = entry.type === 'video' ? await sequence.getVideoTrack(entry.track) : await sequence.getAudioTrack(entry.track);
    if (!track) throw Error('RIPPLE_TARGET_TRACK_CHANGED');
    const candidates = await track.getTrackItems(api.Constants.TrackItemType.CLIP, false);
    const item = candidates[entry.index];
    if (!item) throw Error('RIPPLE_TARGET_CHANGED');
    const times = [await item.getStartTime(), await item.getEndTime(), await item.getInPoint(), await item.getOutPoint()];
    const clip = await api.ClipProjectItem.cast(await item.getProjectItem());
    if (!clip || normalize(await clip.getMediaFilePath()) !== normalize(entry.sourcePath) ||
        times.some((time, index) => String(time.ticks) !== entry.ticks[index])) throw Error('RIPPLE_TARGET_CHANGED');
    chosen.push(item);
  }
  let committed = false;
  project.lockedAccess(() => {
    api.TrackItemSelection.createEmptySelection(selection => {
      for (const item of chosen) {
        if (!selection.addItem(item, false)) throw Error('RIPPLE_SELECTION_FAILED');
      }
      committed = project.executeTransaction(transaction => {
        const removal = editor.createRemoveItemsAction(selection, true, api.Constants.MediaType.VIDEO, false);
        if (!removal) throw Error('NATIVE_RIPPLE_ACTION_MISSING');
        transaction.addAction(removal);
      }, 'SK Ripple Delete');
    });
  });
  if (!committed) throw Error('NATIVE_RIPPLE_NOT_COMMITTED');
  return { committed };
}

module.exports = { ripple };

