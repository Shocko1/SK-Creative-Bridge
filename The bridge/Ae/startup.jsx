// local.editwithai.aftereffects.bridge -- managed After Effects Startup script
(function () {
    if (app.isRenderEngine || app.isWatchFolder) return;
    var attempts = 0;
    $.global.SKAfterEffectsWake = function () {
        if (app.isRenderEngine || app.isWatchFolder || $.global.SKAfterEffectsPanelConnected || ++attempts > 24) return;
        try {
            if (!$.global.SKAfterEffectsPlugPlug)
                $.global.SKAfterEffectsPlugPlug = new ExternalObject('lib:PlugPlugExternalObject');
            var event = new CSXSEvent();
            event.type = 'local.editwithai.aftereffects.wake';
            event.data = 'wake';
            event.dispatch();
        } catch (ignore) {}
        if (attempts < 24) app.scheduleTask('$.global.SKAfterEffectsWake()', 1500, false);
    };
    app.scheduleTask('$.global.SKAfterEffectsWake()', 1500, false);
})();
