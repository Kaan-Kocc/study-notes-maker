const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  info: call('app:info'),
  settings: { get: call('settings:get'), save: call('settings:save') },
  ai: { status: call('ai:status'), download: call('ai:download'), cancelDownload: call('ai:cancelDownload'), remove: call('ai:remove') },
  library: {
    list: call('library:list'), shelf: call('library:shelf'), pick: call('library:pick'), add: call('library:add'), get: call('library:get'),
    rename: call('library:rename'), remove: call('library:remove'),
  },
  pdf: { open: call('pdf:open'), read: call('pdf:read'), close: call('pdf:close'), asset: call('pdf:asset'), pages: call('pdf:pages') },
  reading: { get: call('reading:get'), save: call('reading:save') },
  ownFile: call('app:file'),
  gpu: { state: call('gpu:state'), starting: call('gpu:starting'), fine: call('gpu:fine') },
  notes: {
    estimate: call('notes:estimate'), start: call('notes:start'), cancel: call('notes:cancel'),
    remove: call('notes:delete'), markdown: call('notes:markdown'),
  },
  quiz: {
    estimate: call('quiz:estimate'), create: call('quiz:create'), cancel: call('quiz:cancel'),
    save: call('quiz:save'), remove: call('quiz:delete'),
  },
  exportPdf: call('export:pdf'),
  exportMarkdown: call('export:markdown'),
  copyRich: call('clipboard:rich'),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  onEvent: (cb) => {
    const listener = (_e, channel, payload) => cb(channel, payload);
    ipcRenderer.on('event', listener);
    return () => ipcRenderer.removeListener('event', listener);
  },
});
