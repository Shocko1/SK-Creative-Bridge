'use strict';

function normalize(value) {
  let result = String(value).replace(/\\/g, '/');
  if (/^\/\/\?\/UNC\//i.test(result)) result = '//' + result.slice(8);
  else if (result.startsWith('//?/')) result = result.slice(4);
  return result.toLowerCase();
}
const guid = value => String(value).replace(/[{}]/g, '').toLowerCase();
const ticks = value => String(value.ticks);

function requireTarget(condition, code) {
  if (!condition) throw Error(code);
}

async function clipTicks(item) {
  return [await item.getStartTime(), await item.getEndTime(), await item.getInPoint(), await item.getOutPoint()].map(ticks);
}

async function verifyEmpty(track, trackType, start, end) {
  const items = await track.getTrackItems(trackType, false);
  for (const item of items) {
    const itemStart = BigInt(ticks(await item.getStartTime()));
    const itemEnd = BigInt(ticks(await item.getEndTime()));
    requireTarget(itemStart >= end || itemEnd <= start, 'CLONE_DESTINATION_OCCUPIED');
  }
}

async function cloneVideo(api, p) {
  const project = await api.Project.getActiveProject();
  requireTarget(project && normalize(await project.path) === normalize(p.target.projectPath), 'PROJECT_TARGET_MISMATCH');
  const sequence = await project.getActiveSequence();
  requireTarget(sequence && guid(await sequence.guid) === guid(p.target.sequenceId), 'SEQUENCE_TARGET_MISMATCH');
  const sourceTrack = await sequence.getVideoTrack(p.fromTrack);
  const destination = await sequence.getVideoTrack(p.toTrack);
  requireTarget(sourceTrack && destination && p.fromTrack !== p.toTrack, 'CLONE_DESTINATION_TRACK_UNAVAILABLE');

  const { CLIP, TRANSITION } = api.Constants.TrackItemType;
  const items = await sourceTrack.getTrackItems(CLIP, false);
  const source = items[p.index];
  requireTarget(source, 'CLONE_SOURCE_CHANGED');
  const observed = await clipTicks(source);
  requireTarget(observed.every((tick, index) => tick === p.sourceTicks[index]), 'CLONE_SOURCE_CHANGED');
  const projectItem = await api.ClipProjectItem.cast(await source.getProjectItem());
  requireTarget(projectItem && normalize(await projectItem.getMediaFilePath()) === normalize(p.sourcePath), 'CLONE_SOURCE_CHANGED');
  requireTarget(await source.getSpeed() === 1 && !await source.isSpeedReversed(), 'CLONE_RETIMED_SOURCE_UNVERIFIED');

  const start = BigInt(p.destinationTicks), sourceStart = BigInt(observed[0]);
  const end = start + BigInt(observed[1]) - sourceStart;
  requireTarget(start >= 0n && start < end, 'INVALID_CLONE_DESTINATION');
  await verifyEmpty(destination, CLIP, start, end);
  await verifyEmpty(destination, TRANSITION, start, end);
  const editor = api.SequenceEditor.getEditor(sequence);
  requireTarget(editor && typeof editor.createCloneTrackItemAction === 'function', 'NATIVE_CLONE_UNAVAILABLE');
  const offset = api.TickTime.createWithTicks(String(start - sourceStart));
  let committed = false;
  project.lockedAccess(() => {
    committed = project.executeTransaction(transaction => {
      const action = editor.createCloneTrackItemAction(source, offset, p.toTrack - p.fromTrack, 0, true, false);
      requireTarget(action, 'NATIVE_CLONE_ACTION_MISSING');
      transaction.addAction(action);
    }, 'SK Clone Video');
  });
  requireTarget(committed, 'NATIVE_CLONE_NOT_COMMITTED');
  return { committed: true };
}

module.exports = { cloneVideo };
