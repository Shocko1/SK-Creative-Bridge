'use strict';

const { norm, transaction } = require('./operations.js');

function guid(value) {
  const id = String(value).replace(/[{}]/g, '').toLowerCase();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || !/[1-9a-f]/.test(id)) {
    throw Error('PROJECT_MEDIA_IDENTITY_UNAVAILABLE');
  }
  return id;
}

const itemGuid = (api, item) => guid(api.UniqueSerializeable.cast(item).getUniqueID());
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function asFolder(api, item) {
  const types = api.Constants.ProjectItemType;
  if (types && item.type !== types.BIN && item.type !== types.ROOT) return null;
  if (types) return api.FolderItem.cast(item);
  try { return api.FolderItem.cast(item); }
  catch (error) { return null; }
}

async function projectInventory(api, project, request) {
  const root = await project.getRootItem();
  const pending = [root];
  const inventory = [];
  let candidate = null;
  while (pending.length) {
    const folder = pending.pop();
    const folderId = itemGuid(api, folder);
    for (const child of await folder.getItems()) {
      const id = itemGuid(api, child);
      inventory.push([id, folderId, child.name, child.type]);
      if (inventory.length > 30000) throw Error('PROJECT_TREE_TOO_LARGE');
      const bin = asFolder(api, child);
      if (bin) {
        pending.push(bin);
        continue;
      }
      const clip = api.ClipProjectItem.cast(child);
      if (!clip) continue;
      if (await clip.isMergedClip() || await clip.isMulticamClip()) throw Error('PROJECT_MEDIA_COMPOUND_DEPENDENCY_UNSUPPORTED');
      if (await clip.isSequence()) continue;
      const mediaPath = await clip.getMediaFilePath();
      if (!mediaPath || norm(mediaPath) !== norm(request.sourcePath)) continue;
      if (candidate || child.name !== request.name) throw Error('PROJECT_MEDIA_IDENTITY_AMBIGUOUS');
      if (await clip.isOffline()) throw Error('PROJECT_MEDIA_OFFLINE');
      if (typeof clip.getOriginatingProjectPath === 'function') {
        const origin = await clip.getOriginatingProjectPath();
        if (origin && norm(origin) !== norm(request.projectPath)) throw Error('PROJECT_MEDIA_EXTERNAL_ORIGIN');
      }
      candidate = { id, folder, child };
    }
  }
  inventory.sort((left, right) => left[0].localeCompare(right[0]));
  return { inventory, candidate };
}

async function timelineInventory(api, project, candidateId) {
  const sequences = await project.getSequences();
  const snapshot = [];
  const references = [];
  let count = 0;
  for (const sequence of sequences) {
    const sequenceId = guid(sequence.guid);
    for (const type of ['Video', 'Audio', 'Caption']) {
      const tracks = await sequence['get' + type + 'TrackCount']();
      if (!Number.isInteger(tracks) || tracks < 0) throw Error('PROJECT_MEDIA_TRACK_SCAN_UNAVAILABLE');
      for (let trackIndex = 0; trackIndex < tracks; trackIndex++) {
        const track = await sequence['get' + type + 'Track'](trackIndex);
        const clips = await track.getTrackItems(api.Constants.TrackItemType.CLIP, false);
        const rows = [];
        for (const clip of clips) {
          if (++count > 30000) throw Error('PROJECT_TIMELINE_TOO_LARGE');
          if (typeof clip.getProjectItem !== 'function') {
            throw Error('PROJECT_MEDIA_TRACK_REFERENCES_UNAVAILABLE');
          }
          const source = await clip.getProjectItem();
          const sourceId = source ? itemGuid(api, source) : null;
          const start = (await clip.getStartTime()).seconds;
          const end = (await clip.getEndTime()).seconds;
          rows.push([sourceId, start, end]);
          if (sourceId === candidateId) {
            references.push({ sequenceId, sequenceName: sequence.name, type: type.toLowerCase(), trackIndex, start, end });
          }
        }
        snapshot.push([sequenceId, type, trackIndex, rows]);
      }
    }
  }
  return { snapshot, references };
}

async function projectMedia(api, request) {
  if (!request || !['preview', 'remove'].includes(request.action) ||
      typeof request.projectPath !== 'string' || typeof request.sourcePath !== 'string' ||
      typeof request.name !== 'string' || !request.name) {
    throw Error('INVALID_PROJECT_MEDIA_REQUEST');
  }
  const project = await api.Project.getActiveProject();
  if (!project || norm(project.path) !== norm(request.projectPath)) throw Error('PROJECT_TARGET_MISMATCH');
  const projectGuid = guid(project.guid);
  const { inventory, candidate } = await projectInventory(api, project, request);
  if (!candidate) throw Error('PROJECT_MEDIA_NOT_FOUND');
  const { snapshot, references } = await timelineInventory(api, project, candidate.id);
  if (request.action === 'preview') return { projectGuid, itemGuid: candidate.id, references };
  if (projectGuid !== request.projectGuid || candidate.id !== request.itemGuid) {
    throw Error('PROJECT_MEDIA_IDENTITY_CHANGED');
  }
  if (references.length) throw Error('PROJECT_MEDIA_USED_IN_TIMELINE');
  transaction(project, () => [candidate.folder.createRemoveItemAction(candidate.child)], 'SK Remove Unused Project Media');
  const after = await projectInventory(api, project, request);
  if (after.candidate || !same(after.inventory, inventory.filter(row => row[0] !== candidate.id))) {
    throw Error('PROJECT_MEDIA_REMOVE_NOT_VERIFIED');
  }
  const timelineAfter = await timelineInventory(api, project, candidate.id);
  if (!same(timelineAfter.snapshot, snapshot)) throw Error('PROJECT_TIMELINE_CHANGED_BY_MEDIA_REMOVAL');
  return { removed: true, projectGuid, itemGuid: candidate.id };
}

module.exports = { projectMedia, itemGuid, asFolder, timelineInventory };
