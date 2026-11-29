const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && location.href === 'app://bundle/') {
  let latestWrite = Promise.resolve(true);
  let closing = false;

  ipcRenderer.on('save:flush', async () => {
    closing = true;
    ipcRenderer.send('save:flushed', await latestWrite);
  });

  contextBridge.exposeInMainWorld('desktopSave', {
    read: () => ipcRenderer.invoke('save:read'),
    write: (json) => {
      if (closing) return Promise.reject(new Error('The game is closing'));
      const pending = ipcRenderer.invoke('save:write', json);
      latestWrite = pending.then(() => true, () => false);
      return pending;
    },
  });
}