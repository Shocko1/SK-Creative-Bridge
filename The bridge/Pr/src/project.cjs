'use strict';

const fs = require('fs');
const path = require('path');
const { atomic, hash, read } = require('./store.cjs');

const projectActions = ['reconcile', 'status', 'create', 'open', 'save', 'close'];
const panelActions = ['tree', 'create-bin', 'remove-empty-bin', 'import-media', 'import-comp', 'rename-item', 'move-item', 'preview-remove-sequence', 'remove-sequence', 'preview-remove-media', 'remove-media'];

function text(value, code, cap = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > cap || /[\x00-\x1f]/.test(value)) {
    throw Error(code);
  }
  return value;
}

function projectFilename(value, create) {
  text(value, 'INVALID_PROJECT_PATH', 1024);
  if (!path.isAbsolute(value) || path.extname(value).toLowerCase() !== '.prproj') {
    throw Error('INVALID_PROJECT_PATH');
  }
  const parent = fs.realpathSync(path.dirname(value));
  if (!fs.statSync(parent).isDirectory()) throw Error('PROJECT_PARENT_NOT_DIRECTORY');
  const filename = path.join(parent, path.basename(value));
  if (create) return filename;
  return existingFile(filename);
}

function existingFile(value, extensions) {
  text(value, 'INVALID_FILE_PATH', 1024);
  if (!path.isAbsolute(value) || (extensions && !extensions.includes(path.extname(value).toLowerCase()))) {
    throw Error('INVALID_FILE_PATH');
  }
  const resolved = fs.realpathSync(value);
  if (!fs.statSync(resolved).isFile() || (extensions && !extensions.includes(path.extname(resolved).toLowerCase()))) {
    throw Error('NOT_A_FILE');
  }
  return resolved;
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function requireName(value) {
  return text(value, 'INVALID_PROJECT_ITEM_NAME', 120);
}

function checked(result) {
  if (!result?.ok) throw Object.assign(Error(result?.code || 'PROJECT_HOST_ERROR'),{diagnostics:result?.diagnostics});
  return result;
}

function snapshotFromDisk(project, action) {
  if (!project.projectPath) return { ...project, lastSavedAt: null };
  try {
    const disk = fs.statSync(project.projectPath);
    if (!disk.isFile() || !disk.size) throw Error('PROJECT_FILE_INVALID');
    return { ...project, lastSavedAt: disk.mtime.toISOString() };
  } catch (error) {
    if (action !== 'status') throw error;
    return { ...project, lastSavedAt: null };
  }
}

function operationResult(result, replayed) {
  return { status: result.partial ? 'partial' : 'success', ...result, replayed };
}

async function withJournal(store, p, kind, apply, verify, persist, initial) {
  text(p.operationId, 'INVALID_OPERATION_ID');
  const target = { projectPath: p.projectPath, sequenceId: 'project-panel' };
  const file = store.journal(target, p.operationId);
  const fingerprint = hash(p);
  const old = read(file);
  if (old) {
    if (old.kind !== kind || old.fingerprint !== fingerprint) throw Error('OPERATION_CONFLICT');
    if (old.status !== 'complete') throw Error('RECOVERY_REQUIRED');
    await verify(old.result);
    return operationResult(old.result, true);
  }
  const journal = { schemaVersion:2, kind, fingerprint, request: p, status: 'applying', operationId:p.operationId, target };
  if (initial && store.checkpoint && ['remove-media','remove-sequence','remove-empty-bin'].includes(p.action)) {
    journal.checkpointId = store.checkpoint(p.projectPath,p.operationId,initial).checkpointId;
  }
  atomic(file, journal);
  const result = await apply();
  journal.result = result;
  journal.stage = 'appliedInMemory';
  atomic(file, journal);
  await verify(result);
  if (persist) {
    const save = await persist(result,journal,()=>atomic(file,journal));
    journal.saveEvidence = save.saveEvidence || null;
    journal.stage = save.saveEvidence ? 'savedVerified' : 'hostAcknowledged';
    atomic(file, journal);
    await verify(result);
  }
  journal.status = 'complete';
  atomic(file, journal);
  return operationResult(result, false);
}

function verifyTreeResult(tree, result) {
  const byId = new Map(tree.items.map(item => [item.id, item]));
  if (result.removedId && byId.has(result.removedId)) throw Error('BIN_REMOVE_NOT_VERIFIED');
  for (const expected of [result.item, ...(result.items || []).map(entry => entry.item)].filter(Boolean)) {
    const actual = byId.get(expected.id);
    if (!actual || Object.keys(expected).some(key => actual[key] !== expected[key])) throw Error('PROJECT_ITEM_CHANGED');
  }
}

async function openFromHome(host,uxp,p){
  const identical=(x,y)=>x&&y&&path.relative(path.resolve(x),path.resolve(y))==='';
  const before=checked(await host('projectStatus',{}));
  if(before.unsavedDocument)throw Error('CLOSE_EXISTING_PROJECT_FIRST');
  if(before.projectPath){
    if(!identical(before.projectPath,p.projectPath)||!before.documentId)throw Error('PROJECT_TARGET_MISMATCH');
    return {status:'success',...snapshotFromDisk(before,'open'),attached:true,adapter:'warm-attach'};
  }
  const stamp=require('./persistence.cjs').snapshot(p.projectPath);
  let opened,issue;
  try{opened=await uxp.call('library',{action:'open-from-home',projectPath:p.projectPath})}
  catch(e){issue=e}
  // Once the worker has been called, never fall through to a second open.
  const after=checked(await host('projectStatus',{}));
  if(!identical(after.projectPath,p.projectPath)||after.unsavedDocument||!after.documentId)
    throw issue||Error('PROJECT_OPEN_UNVERIFIED');
  if(opened&&(!identical(opened.projectPath,p.projectPath)||String(after.documentId).toLowerCase()!==opened.documentId))
    throw Error('PROJECT_OPEN_ID_MISMATCH');
  if(require('./persistence.cjs').snapshot(p.projectPath).sha256!==stamp.sha256)throw Error('PROJECT_CHANGED_DURING_OPEN');
  return {status:'success',...snapshotFromDisk(after,'open'),adapter:'UXP.Project.open',confirmedByReadback:!opened};
}

async function lifecycle(store, host, action, input, uxp) {
  if (action === 'reconcile') return reconcile(store,host,input);
  if (action === 'status') return { status: 'success', ...snapshotFromDisk(checked(await host('projectStatus', {})), action) };
  const p = { action, projectPath: projectFilename(input.projectPath, action === 'create') };
  // Premiere 27.0.1.7 twice lost CEP after the last UXP-opened linked project closed.
  // An adapter must have explicit qualification. A caller cannot enable it in a request.
  if(action==='open'&&uxp){
    const worker=uxp.heartbeat?.()?.workerVersion;
    if(worker==='0.5.4'&&uxp.qualifiedHomeOpen===true||worker==='0.5.5'&&uxp.compareHomeOpen?.(p.projectPath)===true)
      return openFromHome(host,uxp,p);
  }
  if (action==='save'&&input.captureRevision!==undefined){
    if(typeof input.captureRevision!=='boolean')throw Error('INVALID_REVISION_MODE');
    p.captureRevision=input.captureRevision;
  }
  if (input.documentId !== undefined && ['save', 'close'].includes(action)) p.documentId = text(input.documentId, 'INVALID_DOCUMENT_ID');
  if (action === 'create') {
    const root = fs.realpathSync(store.root);
    if (inside(root, p.projectPath)) {
      if (input.testOnly !== true || !inside(fs.realpathSync(path.join(root, 'One time use things')), p.projectPath)) {
        throw Error('PROJECT_PATH_INSIDE_TOOLBOX');
      }
    } else if (input.testOnly === true) {
      throw Error('TEST_PATH_OUTSIDE_SCRATCH');
    }
    const existing = fs.readdirSync(path.dirname(p.projectPath)).some(entry => entry.toLowerCase() === path.basename(p.projectPath).toLowerCase());
    if (existing) throw Error('PROJECT_ALREADY_EXISTS');
  }
  if (input.operationId !== undefined && action==='save') {
    p.operationId=text(input.operationId,'INVALID_OPERATION_ID');
    const tree=checked(await host('projectTree',p));
    p.documentId=text(tree.project.documentId,'INVALID_DOCUMENT_ID');
    const verify=async result=>{
      const current=checked(await host('projectTree',p));
      if(hash(current.items)!==result.revision||current.project.dirty===true)throw Error('PROJECT_TREE_CHANGED');
      if(result.saveEvidence&&require('./persistence.cjs').snapshot(p.projectPath).sha256!==result.saveEvidence.after.sha256)throw Error('PROJECT_DISK_CHANGED');
    };
    return withJournal(store,p,'project-save',async()=>{
      const result=snapshotFromDisk(checked(await host('projectLifecycle',{...p,noChange:tree.project.dirty!==true})),action);
      return {...result,revision:hash(tree.items)};
    },verify);
  }
  return { status: 'success', ...snapshotFromDisk(checked(await host('projectLifecycle', p)), action) };
}

function targeted(input) {
  const p = { action: input.action, projectPath: projectFilename(input.projectPath, false) };
  if (input.documentId !== undefined) p.documentId = text(input.documentId, 'INVALID_DOCUMENT_ID');
  if (input.binId !== undefined) p.binId = text(input.binId, 'INVALID_BIN_ID');
  return p;
}

const ordinaryMedia = /\.(avi|flac|jpeg|jpg|m4a|m4v|mkv|mov|mp3|mp4|mpeg|mpg|mts|mxf|png|wav|webm)$/i;

function mediaSourceStamp(filename) {
  const file = fs.statSync(existingFile(filename));
  return { size: file.size, mtimeMs: file.mtimeMs, dev: file.dev, ino: file.ino };
}

async function inspectMedia(host, uxp, p, tree) {
  const item = tree.items.find(row => row.id === p.itemId);
  if (!item || item.type !== 'item' || typeof item.mediaPath !== 'string' || !ordinaryMedia.test(item.mediaPath)) {
    throw Error('PROJECT_MEDIA_FILE_REQUIRED');
  }
  const sameSource = tree.items.filter(row => typeof row.mediaPath === 'string' && path.resolve(row.mediaPath).toLowerCase() === path.resolve(item.mediaPath).toLowerCase());
  if (sameSource.length !== 1) throw Error('PROJECT_MEDIA_IDENTITY_AMBIGUOUS');
  const source = mediaSourceStamp(item.mediaPath);
  const preflight = checked(await host('projectReferencePreview', { ...p, action: 'preview-remove-media' }));
  if (!uxp?.ready()) throw Error('UXP_PANEL_NOT_CONNECTED');
  const native = await uxp.call('project-media', {
    action: 'preview', projectPath: p.projectPath, sourcePath: item.mediaPath, name: item.name,
  });
  if (!native?.projectGuid || !native.itemGuid || !Array.isArray(native.references)) throw Error('PROJECT_MEDIA_PREVIEW_NOT_VERIFIED');
  const references = { cep: preflight.references, uxp: native.references };
  const revision = hash(tree.items);
  const previewId = hash({ item, revision, source, references, projectGuid: native.projectGuid, itemGuid: native.itemGuid });
  return { item, source, references, revision, previewId, projectGuid: native.projectGuid, itemGuid: native.itemGuid,
    removable: preflight.removable && native.references.length === 0 };
}

async function removeMedia(store, host, uxp, p, input, inspect) {
  p.itemId = text(input.itemId, 'INVALID_PROJECT_ITEM_ID');
  const tree = await inspect();
  if (p.action === 'preview-remove-media') {
    const preview = await inspectMedia(host, uxp, p, tree);
    const { item, references, revision, previewId, removable } = preview;
    return { status: 'success', item, references, revision, previewId, removable };
  }
  p.operationId = text(input.operationId, 'INVALID_OPERATION_ID');
  p.expectedRevision = text(input.expectedRevision, 'EXPECTED_PROJECT_REVISION_REQUIRED');
  p.previewId = text(input.previewId, 'EXPECTED_PROJECT_MEDIA_PREVIEW_REQUIRED');
  p.documentId = text(tree.project.documentId, 'INVALID_DOCUMENT_ID');
  const target = { projectPath: p.projectPath, sequenceId: 'project-panel' };
  const prior = read(store.journal(target, p.operationId));
  let preview;
  if (!prior) {
    if (hash(tree.items) !== p.expectedRevision) throw Error('PROJECT_TREE_CHANGED');
    preview = await inspectMedia(host, uxp, p, tree);
    if (!preview.removable) throw Error('PROJECT_MEDIA_USED_IN_TIMELINE');
    if (preview.previewId !== p.previewId) throw Error('PROJECT_MEDIA_PREVIEW_CHANGED');
  }
  return withJournal(store, p, 'project-remove-media', async () => {
    const result = await uxp.call('project-media', { action: 'remove', operationId:p.operationId, projectPath: p.projectPath,
      sourcePath: preview.item.mediaPath, name: preview.item.name, projectGuid: preview.projectGuid, itemGuid: preview.itemGuid });
    if (!result?.removed || result.projectGuid !== preview.projectGuid || result.itemGuid !== preview.itemGuid) {
      throw Error('PROJECT_MEDIA_REMOVE_NOT_VERIFIED');
    }
    const after = await inspect();
    if (hash(after.items) !== hash(tree.items.filter(item => item.id !== p.itemId))) {
      throw Error('PROJECT_TREE_CHANGED_BY_MEDIA_REMOVAL');
    }
    if (hash(mediaSourceStamp(preview.item.mediaPath)) !== hash(preview.source)) throw Error('PROJECT_MEDIA_SOURCE_CHANGED');
    return { ok: true, removedId: p.itemId, mediaPath: preview.item.mediaPath, sourcePreserved: true };
  }, async result => {
    if ((await inspect()).items.some(item => item.id === result.removedId)) throw Error('PROJECT_MEDIA_REMOVE_NOT_VERIFIED');
  },async ()=>checked(await host('projectLifecycle',{...p,action:'save'})),tree);
}

function verifyImport(tree,result,p) {
  if(!Array.isArray(result.items)||result.items.length!==p.sources.length)throw Error('IMPORT_RECEIPT_INCOMPLETE');
  const bin=p.binId??tree.items.find(row=>row.parentId===null)?.id;
  for(const [i,row] of result.items.entries()){
    const pathKey=p.sources[i].toLowerCase();
    if(row.path?.toLowerCase()!==pathKey||!['existing','imported','failed'].includes(row.status))throw Error('IMPORT_RECEIPT_CHANGED');
    const matches=tree.items.filter(item=>item.parentId===bin&&item.mediaPath&&path.resolve(item.mediaPath).toLowerCase()===pathKey);
    if(row.status==='failed'?matches.length!==0:matches.length!==1||matches[0].id!==row.item?.id)throw Error('IMPORT_IDENTITY_UNVERIFIED');
  }
}

async function reconcile(store,host,input){
  const p=targeted(input),operationId=text(input.operationId,'INVALID_OPERATION_ID');
  const file=store.journal({projectPath:p.projectPath,sequenceId:'project-panel'},operationId),record=read(file);
  if(!record||record.kind!=='project-import-media'||!record.result||!record.afterRevision)throw Error('RECOVERY_EVIDENCE_REQUIRED');
  if(record.request.projectPath!==p.projectPath||p.documentId&&record.request.documentId!==p.documentId)throw Error('PROJECT_DOCUMENT_MISMATCH');
  const inspect=async()=>{
    const tree=checked(await host('projectTree',record.request));
    if(hash(tree.items)!==record.afterRevision)throw Error('PROJECT_TREE_CHANGED');
    verifyTreeResult(tree,record.result);verifyImport(tree,record.result,record.request);
  };
  await inspect();
  if(record.status==='complete')return operationResult(record.result,true);
  if(input.retrySave!==true)return {status:'pending',stage:record.stage,operationId,revision:record.afterRevision,items:record.result.items};
  if(input.expectedRevision!==record.afterRevision)throw Error('EXPECTED_PROJECT_REVISION_REQUIRED');
  const saved=checked(await host('projectLifecycle',{...record.request,action:'save'}));
  await inspect();record.saveEvidence=saved.saveEvidence||null;
  record.stage=saved.saveEvidence?'savedVerified':'hostAcknowledged';record.status='complete';atomic(file,record);
  return operationResult(record.result,true);
}

async function panel(store, host, action, input, uxp) {
  const p = targeted(input);
  const inspect = async () => checked(await host('projectTree', p));
  if (action === 'preview-remove-media' || action === 'remove-media') return removeMedia(store, host, uxp, p, input, inspect);
  if (action === 'tree') {
    const tree = await inspect();
    const offset = input.offset === undefined ? 0 : input.offset;
    const limit = input.limit === undefined ? 200 : input.limit;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw Error('INVALID_PROJECT_PAGE');
    }
    const items = p.binId === undefined ? tree.items : tree.items.filter(item => item.parentId === p.binId);
    return {
      status: 'success', project: snapshotFromDisk(tree.project, 'status'), revision: hash(tree.items),
      items: items.slice(offset, offset + limit), totalItems: items.length,
      nextOffset: offset + limit < items.length ? offset + limit : null,
    };
  }
  if (action === 'preview-remove-sequence') {
    p.sequenceId = text(input.sequenceId, 'INVALID_SEQUENCE_ID');
    const tree = await inspect();
    const result = checked(await host('projectReferencePreview', p));
    return { status: 'success', ...result, revision: hash(tree.items) };
  }
  p.operationId = text(input.operationId, 'INVALID_OPERATION_ID');
  p.expectedRevision = text(input.expectedRevision, 'EXPECTED_PROJECT_REVISION_REQUIRED');
  if (action === 'create-bin' || action === 'rename-item') p.name = requireName(input.name);
  if (['rename-item', 'move-item', 'remove-sequence'].includes(action)) p.itemId = text(input.itemId, 'INVALID_PROJECT_ITEM_ID');
  if (action === 'remove-sequence') p.sequenceId = text(input.sequenceId, 'INVALID_SEQUENCE_ID');
  if (action === 'remove-empty-bin' && p.binId === undefined) throw Error('INVALID_BIN_ID');
  if (action === 'import-comp') {
    p.sourcePath = existingFile(input.sourcePath, ['.aep', '.aepx']);
    p.compName = requireName(input.compName);
  }
  if (action === 'import-media') {
    if (!Array.isArray(input.sources) || !input.sources.length || input.sources.length > 500) throw Error('INVALID_IMPORT_SOURCES');
    p.sources = input.sources.map(source => existingFile(source));
    if (new Set(p.sources.map(filename => filename.toLowerCase())).size !== p.sources.length) throw Error('DUPLICATE_IMPORT_SOURCE');
  }
  const tree = await inspect();
  const prior = read(store.journal({ projectPath: p.projectPath, sequenceId: 'project-panel' }, p.operationId));
  if (!prior || prior.request?.documentId) p.documentId = text(tree.project.documentId,'INVALID_DOCUMENT_ID');
  if (!prior && hash(tree.items) !== p.expectedRevision) throw Error('PROJECT_TREE_CHANGED');
  return withJournal(store, p, 'project-' + action, async () => {
    const result = checked(await host('projectPanelEdit', p));
    if (action === 'import-media') result.partial = result.items.some(item => item.status === 'failed');
    return result;
  }, async result => verifyTreeResult(await inspect(), result), async (result,journal,flush)=>{
    const current=await inspect();
    if(action==='import-media')verifyImport(current,result,p);
    journal.afterRevision=hash(current.items);result.afterRevision=journal.afterRevision;
    journal.stage='saving';flush();
    const noChange=!!result.existing||action==='import-media'&&result.items.every(row=>row.status!=='imported');
    return checked(await host('projectLifecycle', { ...p, action: 'save', noChange }));
  },tree);
}

async function emptySequence(store, host, input) {
  const p = {
    ...targeted(input), name: requireName(input.name),
    operationId: text(input.operationId, 'INVALID_OPERATION_ID'),
    placeholderId: hash([input.projectPath, input.operationId]).slice(0, 32),
  };
  if (input.sourcePath !== undefined && input.presetPath !== undefined) throw Error('PICK_SOURCE_OR_PRESET');
  if (input.sourcePath !== undefined) {
    p.sourcePath = existingFile(input.sourcePath, ['.mp4', '.mov', '.mxf', '.mkv']);
    const media = await require('./media.cjs').probeFile(store.root, p.sourcePath);
    const video = media.streams.filter(stream => stream.codec_type === 'video');
    const audio = media.streams.filter(stream => stream.codec_type === 'audio');
    if (video.length !== 1) throw Error('EMPTY_SEQUENCE_REQUIRES_ONE_VIDEO_STREAM');
    if (audio.length > 1) throw Error('MULTISTREAM_SOURCE_REQUIRES_SEQUENCE_PRESET');
  }
  if (input.presetPath !== undefined) p.presetPath = existingFile(input.presetPath, ['.sqpreset']);
  const limits = { width: [1, 32768], height: [1, 32768], audioTracks: [0, 256], videoTracks: [1, 256] };
  if (input.expectedSettings !== undefined) {
    const settings = input.expectedSettings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error('INVALID_SEQUENCE_SETTINGS');
    for (const [property, value] of Object.entries(settings)) {
      if (property === 'timebase' && typeof value === 'string' && /^[1-9][0-9]{0,17}$/.test(value)) continue;
      if (!Object.hasOwn(limits, property) || !Number.isInteger(value) || value < limits[property][0] || value > limits[property][1]) {
        throw Error('INVALID_SEQUENCE_SETTINGS');
      }
    }
    p.expectedSettings = settings;
  }
  const checkSettings = sequence => {
    if (sequence.clipCount !== 0 || !sequence.sequenceId || !sequence.itemId ||
        !(sequence.width > 0 && sequence.height > 0 && sequence.videoTracks > 0)) throw Error('EMPTY_SEQUENCE_NOT_VERIFIED');
    for (const [property, value] of Object.entries(p.expectedSettings || {})) {
      if (sequence[property] !== value) throw Error('SEQUENCE_SETTING_MISMATCH_' + property.toUpperCase());
    }
  };
  return withJournal(store, p, 'project-empty-sequence', async () => {
    const result = checked(await host('projectEmptySequence', p));
    checkSettings(result.sequence);
    return result;
  }, async result => {
    const current = checked(await host('projectSequenceVerify', { ...p, ...result.sequence }));
    checkSettings(current.sequence);
    if (hash(current.sequence) !== hash(result.sequence)) throw Error('CREATED_SEQUENCE_CHANGED');
  },async ()=>checked(await host('projectLifecycle',{...p,action:'save'})));
}

async function execute(store, host, input, sequence = false, uxp) {
  let release;
  try {
    if (!input || typeof input !== 'object') throw Error('INVALID_PROJECT_REQUEST');
    if (sequence ? input.action !== 'create-empty' : !projectActions.includes(input.action) && !panelActions.includes(input.action)) {
      throw Error('UNKNOWN_PROJECT_ACTION');
    }
    release = store.lock();
    if (sequence) return await emptySequence(store, host, input);
    if (projectActions.includes(input.action)) return await lifecycle(store, host, input.action, input, uxp);
    return await panel(store, host, input.action, input, uxp);
  } catch (error) {
    return { status: 'error', code: error.code === 'BRIDGE_LOCKED' ? error.code : error.message, diagnostics: error.diagnostics };
  } finally {
    if (release) release();
  }
}

module.exports = { execute };
