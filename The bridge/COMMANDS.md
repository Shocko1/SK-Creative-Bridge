# SK action index

Use this reference on demand. Browse one topic with `adobe_help` first. For one exact action, its help includes a template, required fields and a live availability check. Use `live: false` or `help --offline` to suppress that check. An entry here indicates an available contract. Verify host support before editing.

The [shared catalog](shared/schemas/catalog.cjs) defines 208 actions behind four MCP tools and the CLI. Each write needs an operationId. A host write also needs the current sessionId, except for startup. Keep target and input separate. A trailing ? means an optional input. Use IDs and revisions returned by the host.

| Scope | Target |
| --- | --- |
| none | No document target |
| launch | Reuse the running editor or start the requested application. Use strict to refuse a cold start. |
| local | No Adobe session. Use authorized paths. Include the job target for local receipts. |
| project | projectPath plus documentId or revision where applicable |
| tree | projectPath and expectedRevision from the current tree |
| sequence | projectPath and sequenceId. For an AE file transcode use the .aep and AE-COMP- plus its numeric ID. |
| ae | projectPath plus compId, layerId and expectedRevision where applicable |

## Premiere Pro · 101

| Action | Scope | Access | Input |
| --- | --- | --- | --- |
| `pr.advanced.apply` | sequence | edit | `edit` `sourcePath?` `previewRevision` |
| `pr.advanced.inspect` | sequence | read | `mode` `nodeId?` `componentIndex?` `propertyIndex?` `locale?` |
| `pr.advanced.preview` | sequence | read | `edit` `sourcePath?` |
| `pr.advanced.proxy-status` | sequence | read | — |
| `pr.advanced.save-chain` | sequence | edit | `nodeId` `outputPath` `indices` |
| `pr.advanced.set-proxy` | sequence | edit | `expected` `enabled` |
| `pr.audio-transition.add` | sequence | edit | `nodeId` `edge` `frames` `adjacentNodeId?` `transitionName?` `previewRevision` |
| `pr.audio-transition.preview` | sequence | read | `nodeId` `edge` `frames` `adjacentNodeId?` `transitionName?` |
| `pr.audio-transition.preview-remove` | sequence | read | `nodeId` `edge` `frames` `adjacentNodeId?` `transitionName?` |
| `pr.audio-transition.remove` | sequence | edit | `nodeId` `edge` `frames` `adjacentNodeId?` `transitionName?` `previewRevision` |
| `pr.audio.duck-audio` | sequence | edit | `nodeId` `reductionDb` `intervals?` `dialogueTrack?` `attackMs?` `holdMs?` `releaseMs?` `mergeGapMs?` `previewRevision` |
| `pr.audio.preview-duck` | sequence | read | `nodeId` `reductionDb` `intervals?` `dialogueTrack?` `attackMs?` `holdMs?` `releaseMs?` `mergeGapMs?` |
| `pr.batch.insert` | sequence | edit | `clips` `destination` `markers?` `audio?` |
| `pr.batch.preflight` | sequence | read | `clips` `destination` `markers?` `audio?` |
| `pr.captions.insert` | sequence | edit | `sourcePath` `reviewPath` `revision` |
| `pr.control.apply` | sequence | edit | `operations` |
| `pr.control.inspect` | sequence | read | — |
| `pr.control.locks` | sequence | read | — |
| `pr.control.properties` | sequence | read | `nodeIds` |
| `pr.control.sequences` | sequence | read | — |
| `pr.control.workspaces` | sequence | read | — |
| `pr.edit.set` | sequence | edit | `operations` `revision` |
| `pr.effects.add` | sequence | edit | `clip` `matchName?` `displayName?` |
| `pr.effects.catalog` | none | read | `mediaType` `query` `offset?` `limit?` |
| `pr.effects.inspect` | sequence | read | `clip` |
| `pr.effects.parameters` | sequence | read | `clip` `componentIndex` `expectedMatchName` |
| `pr.effects.remove` | sequence | edit | `clip` `componentIndex` `expectedMatchName` |
| `pr.effects.saved-preset-status` | none | read | `name` |
| `pr.effects.set` | sequence | edit | `clip` `componentIndex` `expectedMatchName` `parameters` |
| `pr.export.start` | sequence | export | `outputPath` `presetPath` `range` `presetSha256?` `expect?` `engine?` |
| `pr.export.status` | sequence | read | `jobId` |
| `pr.frames.preview` | sequence | export | `frames?` `width?` `height?` `outputRoot?` `timeTicks?` `outputPath?` |
| `pr.geometry.trim` | sequence | edit | `operations` `revision` |
| `pr.history.create` | project | edit | — |
| `pr.history.inspect` | project | read | `checkpointId` |
| `pr.history.list` | project | read | `offset?` `limit?` |
| `pr.history.restore` | project | edit | `checkpointId` |
| `pr.host.launch` | launch | edit | `strict?` |
| `pr.items.clone-video` | sequence | edit | `nodeId` `start` `videoTrack` `previewRevision` |
| `pr.items.inspect` | sequence | read | `nodeIds` `sourceOnly?` |
| `pr.items.preview-clone-video` | sequence | read | `nodeId` `start` `videoTrack` |
| `pr.items.preview-remove` | sequence | read | `nodeIds` `mode` |
| `pr.items.preview-replace-video` | sequence | read | `replacementNodeId` `carryPicture?` |
| `pr.items.preview-ripple-delete` | sequence | read | `nodeIds` |
| `pr.items.remove` | sequence | edit | `nodeIds` `mode` `preservePeerIds?` `previewRevision` |
| `pr.items.ripple-delete` | sequence | edit | `nodeIds` `previewRevision` |
| `pr.library.attach-proxy` | tree | edit | `itemGuid` `sourcePath` `previewRevision` `projectGuid?` |
| `pr.library.create-preset` | tree | edit | `name` `presetPath` `projectGuid?` |
| `pr.library.duplicate-sequence` | tree | edit | `sequenceId` `projectGuid?` |
| `pr.library.extract-range` | tree | edit | `sequenceId` `inTicks` `outTicks` `projectGuid?` |
| `pr.library.focus-project` | tree | edit | `sourcePath` `otherGuid` `otherSequenceId` `projectGuid?` |
| `pr.library.import-sequences` | tree | edit | `sourcePath` `sequenceIds` `sourceGuid?` `projectGuid?` |
| `pr.library.index` | project | read | — |
| `pr.library.inspect` | project | read | `sequenceId` |
| `pr.library.list-media` | project | read | `offset?` `limit?` |
| `pr.library.list-offline` | project | read | `offset?` `limit?` |
| `pr.library.open-library` | tree | edit | `sourcePath` `projectGuid?` |
| `pr.library.preview-proxy` | project | read | `itemGuid` `sourcePath` |
| `pr.library.preview-relink` | project | read | `itemGuid` `sourcePath` `expectedSha256?` `allowContentChange?` |
| `pr.library.proxy-status` | project | read | `itemGuid` |
| `pr.library.relink` | tree | edit | `itemGuid` `sourcePath` `previewRevision` `expectedSha256?` `allowContentChange?` `projectGuid?` |
| `pr.library.save-as` | tree | edit | `outputPath` `projectGuid?` |
| `pr.library.update-settings` | tree | edit | `sequenceId` `settings` `projectGuid?` |
| `pr.linked.cut` | sequence | edit | `nodeId` `ticks` `previewRevision` |
| `pr.linked.inspect` | sequence | read | `nodeId` |
| `pr.linked.preview` | sequence | read | `nodeId` `ticks` |
| `pr.markers.add` | sequence | edit | `name` `startTicks` `values?` `nodeId?` `scope?` `sourceItemId?` |
| `pr.markers.change` | sequence | edit | `mode` `guid?` `values?` `fromTicks?` `toTicks?` `colorIndex?` `previewRevision` `scope?` `sourceItemId?` |
| `pr.markers.findOne` | sequence | read | `name` `scope?` `sourceItemId?` |
| `pr.markers.list` | sequence | read | `offset?` `limit?` `fromTicks?` `toTicks?` `colorIndex?` `guid?` `scope?` `sourceItemId?` |
| `pr.markers.preview-change` | sequence | read | `mode` `guid?` `values?` `fromTicks?` `toTicks?` `colorIndex?` `scope?` `sourceItemId?` |
| `pr.parameters.inspect` | sequence | read | `nodeId` `componentIndex?` `propertyIndex?` `offset?` `limit?` |
| `pr.precision.add-transition` | sequence | edit | `nodeId` `previewRevision` `edge` `cutTicks` `matchName` `neighborNodeId?` `singleSided` `alignment` `durationTicks` |
| `pr.precision.capabilities` | sequence | read | — |
| `pr.precision.captions` | sequence | read | `offset?` `limit?` |
| `pr.precision.discover-transitions` | sequence | read | `query?` `offset?` `limit?` |
| `pr.precision.inspect-keys` | sequence | read | `nodeId` `componentIndex` `propertyIndex` `propertyName` `expectedMatchName` |
| `pr.precision.inspect-speed` | sequence | read | `nodeId` |
| `pr.precision.inspect-transitions` | sequence | read | `nodeId` |
| `pr.precision.remove-transition` | sequence | edit | `nodeId` `previewRevision` `edge` `cutTicks` |
| `pr.precision.set-keys` | sequence | edit | `nodeId` `componentIndex` `propertyIndex` `propertyName` `expectedMatchName` `previewRevision` `keys` `range?` |
| `pr.precision.slip-video` | sequence | edit | `nodeId` `frames` `previewRevision` |
| `pr.precision.transcript` | sequence | read | `nodeId` `query?` `offset?` `limit?` |
| `pr.precision.update-transition` | sequence | edit | `nodeId` `previewRevision` `edge` `cutTicks` `matchName` `neighborNodeId?` `singleSided` `alignment` `durationTicks` |
| `pr.project.close` | project | edit | — |
| `pr.project.create` | project | edit | — |
| `pr.project.create-bin` | tree | edit | `name` `binId?` |
| `pr.project.import-comp` | tree | edit | `sourcePath` `compName` `binId?` |
| `pr.project.import-media` | tree | edit | `sources` `binId?` |
| `pr.project.move-item` | tree | edit | `itemId` `binId` |
| `pr.project.open` | project | edit | — |
| `pr.project.rename-item` | tree | edit | `itemId` `name` |
| `pr.project.save` | project | edit | `captureRevision?` |
| `pr.project.status` | none | read | — |
| `pr.project.tree` | project | read | `binId?` `offset?` `limit?` |
| `pr.sequence.activate` | sequence | edit | `expectedActiveSequenceId` |
| `pr.sequence.create-empty` | project | edit | `name` `sourcePath?` `presetPath?` `binId?` `expectedSettings?` |
| `pr.timeline.inspect` | sequence | read | `start?` `end?` `offset?` `limit?` |
| `pr.timeline.place` | sequence | edit | `kind` `sourcePath` `start` `duration` `videoTrack` `audioTrack` `in?` `revision?` |
| `pr.tracks.inspect` | sequence | read | — |
| `pr.tracks.move` | sequence | edit | `operations` `revision` |

## After Effects · 90

| Action | Scope | Access | Input |
| --- | --- | --- | --- |
| `ae.composition.addComposition` | ae | edit | `composition` |
| `ae.composition.addGradient` | ae | edit | `name?` `settings` |
| `ae.composition.addMediaControl` | ae | edit | `name` |
| `ae.composition.addTemplateControl` | ae | edit | `path` `name` |
| `ae.composition.composition` | ae | read | — |
| `ae.composition.compositions` | ae | read | — |
| `ae.composition.createRenderTarget` | ae | edit | — |
| `ae.composition.duplicateComposition` | ae | edit | `name?` `deep?` |
| `ae.composition.editMarker` | ae | edit | `at` `mode` `expectedComment?` `values?` |
| `ae.composition.exportTemplate` | ae | export | `outputPath` |
| `ae.composition.markers` | ae | read | `offset?` `limit?` |
| `ae.composition.mogrtInfo` | ae | read | — |
| `ae.composition.nameTemplate` | ae | edit | `name` |
| `ae.composition.probeRenderTemplates` | ae | edit | `query?` `settings` |
| `ae.composition.renderTemplates` | ae | read | `queueIndex?` `query?` |
| `ae.composition.updateComposition` | ae | edit | `values` `settings?` |
| `ae.history.create` | ae | edit | — |
| `ae.history.inspect` | ae | read | `checkpointId` |
| `ae.history.list` | ae | read | `offset?` `limit?` |
| `ae.history.restore` | ae | edit | `checkpointId` |
| `ae.host.launch` | launch | edit | `strict?` |
| `ae.layer.addEffect` | ae | edit | `matchName` `name?` |
| `ae.layer.addItemLayer` | ae | edit | `itemId` |
| `ae.layer.addLayers` | ae | edit | `layers` |
| `ae.layer.applyMotionSolution` | ae | edit | `sourcePath` `solutionPath` `solutionSha256` `settings?` |
| `ae.layer.applyPreset` | ae | edit | `at` `presetPath` `presetSha256` `settings?` |
| `ae.layer.cameraRig` | ae | edit | `settings` |
| `ae.layer.cameraSamples` | ae | read | `times` |
| `ae.layer.cameraTrackStatus` | ae | read | — |
| `ae.layer.duplicateLayer` | ae | edit | `name?` |
| `ae.layer.editEffect` | ae | edit | `index` `expectedName` `matchName` `mode` `values?` `toIndex?` |
| `ae.layer.editMarker` | ae | edit | `at` `mode` `expectedComment?` `values?` |
| `ae.layer.effectCatalog` | ae | read | `offset?` `limit?` `query?` |
| `ae.layer.effects` | ae | read | — |
| `ae.layer.layer` | ae | read | — |
| `ae.layer.layerAction` | ae | edit | `mode` `settings?` |
| `ae.layer.markers` | ae | read | `offset?` `limit?` |
| `ae.layer.precompose` | ae | edit | `layerIds` `name` `moveAllAttributes` |
| `ae.layer.removeLayer` | ae | edit | `index` `expectedName` |
| `ae.layer.sequenceLayers` | ae | edit | `layerIds` `start` `overlap?` `settings?` |
| `ae.layer.setEffectControl` | ae | edit | `effectIndex` `parameterIndex` `effectMatchName` `effectName` `parameterMatchName` `keyframes?` `value` |
| `ae.layer.setLayerLock` | ae | edit | `expectedLocked` `locked` |
| `ae.layer.setParent` | ae | edit | `parentLayerId` `preserveWorldTransform?` |
| `ae.layer.setThreeD` | ae | edit | `threeD` |
| `ae.layer.setTrackMatte` | ae | edit | `matteLayerId` `matteType?` |
| `ae.layer.setTransform` | ae | edit | `values` `keyframes?` |
| `ae.layer.splitLayer` | ae | edit | `at` `name?` |
| `ae.layer.stabilizationStatus` | ae | read | `verifySource?` `expectedFingerprint?` `settings?` `sources?` |
| `ae.layer.stabilizeLayer` | ae | edit | `openViewer?` `settings?` |
| `ae.layer.timeRemap` | ae | edit | `enabled` `keys?` `discardKeys?` |
| `ae.layer.trackCamera` | ae | edit | `timeoutSeconds?` |
| `ae.layer.trackerOverlay` | ae | edit | `settings` |
| `ae.layer.updateLayer` | ae | edit | `values` |
| `ae.mask.addMask` | ae | edit | `geometry` `name?` `mode?` `inverted?` `feather?` `opacity?` `expansion?` `color?` `locked?` `rotoBezier?` |
| `ae.mask.editMask` | ae | edit | `index` `expectedName` `mode` `values?` `toIndex?` |
| `ae.mask.masks` | ae | read | `offset?` `limit?` `at?` |
| `ae.preview.frame` | ae | export | `at` `outputPath` |
| `ae.preview.frames` | ae | export | `frames` `stabilizationLayerId?` |
| `ae.project.close` | ae | edit | — |
| `ae.project.create` | ae | edit | — |
| `ae.project.createFolder` | ae | edit | `name` `folderId?` |
| `ae.project.footageInfo` | ae | read | `itemId` |
| `ae.project.importMedia` | ae | edit | `sources` `folderId?` |
| `ae.project.importProject` | ae | edit | `sourcePath` `compName?` |
| `ae.project.importSequence` | ae | edit | `sources` `folderId?` `frameRate?` |
| `ae.project.items` | ae | read | `offset?` `limit?` |
| `ae.project.manageFootage` | ae | edit | `itemId` `mode` `sourcePath?` `expectedSha256?` `settings?` |
| `ae.project.open` | ae | edit | — |
| `ae.project.previewRemoveFootage` | ae | read | `itemIds` |
| `ae.project.removeFootage` | ae | edit | `itemIds` |
| `ae.project.save` | ae | edit | — |
| `ae.project.status` | none | read | — |
| `ae.project.updateItem` | ae | edit | `itemId` `name?` `folderId?` |
| `ae.property.editKeys` | ae | edit | `path` `mode` `range` `keys?` |
| `ae.property.expressionTemplate` | ae | edit | `path` `mode` `expectedExpression?` `frequency?` `amplitude?` `frameRate?` |
| `ae.property.inspectExpression` | ae | read | `path` `at?` |
| `ae.property.inspectTree` | ae | read | `path?` `depth?` `offset?` `limit?` `query?` |
| `ae.property.readKeys` | ae | read | `path` `offset?` `limit?` |
| `ae.property.readProperty` | ae | read | `path` `at?` |
| `ae.property.separateDimensions` | ae | edit | `path` `enabled` |
| `ae.property.setProperty` | ae | edit | `path` `value` `expectedValue?` `expected?` `at?` |
| `ae.render.cancel` | ae | export | `jobId` |
| `ae.render.start` | ae | export | `outputPath` `outputModule` `renderSettings?` `queueIndex?` `startFrame?` `endFrame?` `imageSequence?` `expect?` |
| `ae.render.status` | ae | read | `jobId` |
| `ae.shape.addShape` | ae | edit | `geometry` `name?` `fill?` `stroke?` `strokeWidth?` `operators?` |
| `ae.shape.buildShape` | ae | edit | `settings` |
| `ae.text.addTextAnimator` | ae | edit | `name` `values` `selector` |
| `ae.text.fonts` | ae | read | `query?` `offset?` `limit?` |
| `ae.text.inspectText` | ae | read | `characterRange?` `at?` |
| `ae.text.updateText` | ae | edit | `values` `characterRange?` `at?` |

## Media Encoder · 9

| Action | Scope | Access | Input |
| --- | --- | --- | --- |
| `me.export.composition` | sequence | export | `aeSessionId` `aeRevision` `format` `presetPath` `presetSha256` `outputPath` `expect` `enqueueOnly` `dedicated?` |
| `me.export.enqueue` | sequence | export | `outputPath` `presetPath` `range` `presetSha256?` `expect?` |
| `me.export.status` | sequence | read | `jobId` |
| `me.export.transcode` | sequence | export | `sourcePath` `presetPath` `presetSha256` `outputPath` `sourceSha256?` `expect?` |
| `me.host.launch` | launch | edit | `strict?` |
| `me.queue.capabilities` | none | read | — |
| `me.queue.presets` | none | read | `name?` `offset?` `limit?` |
| `me.queue.status` | none | read | — |
| `me.transfer.plan` | none | read | `clips` `nodeIds` `singleCompRequired?` |

## Local processing · 8

| Action | Scope | Access | Input |
| --- | --- | --- | --- |
| `local.analysis.tiles` | local | export | `sourcePath` `outputRoot` `start?` `end?` |
| `local.camera.solve` | local | export | `sourcePath` `outputPath` `surfacesPath?` `first?` `frameCount?` `focalPx?` `maxDrift?` `k1?` `shutterAngle?` `groundHint?` `surfaceIndex?` `sources?` `overlayTimes?` |
| `local.media.inspect-mix` | local | read | `sourcePath` `streamIndex?` `expect?` |
| `local.media.pack-frames` | project | export | `renderOperationId` `compId` `outputPath` `sourceSha256?` |
| `local.media.probe` | local | read | `sourcePath` |
| `local.media.timing` | local | read | `sourcePath` `times?` `map?` |
| `local.media.verify-sync` | local | read | `groups` |
| `local.motion.stabilize` | local | export | `sourcePath` `outputPath` `first?` `frameCount?` `maxDrift?` `maxCrop?` `smoothingSeconds?` |
