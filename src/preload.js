const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  updateConfig: (config) => ipcRenderer.invoke('update-config', config),
  testGesture: (points) => ipcRenderer.invoke('test-gesture', points),
  getSelectedFile: () => ipcRenderer.invoke('get-selected-file'),
  moveFile: (source, destDir) => ipcRenderer.invoke('move-file', source, destDir),
  copyFile: (source, destDir) => ipcRenderer.invoke('copy-file', source, destDir),

  startRecording: (config) => ipcRenderer.invoke('start-recording', config),
  stopRecording: () => ipcRenderer.invoke('stop-recording'),
  cancelRecording: () => ipcRenderer.invoke('cancel-recording'),
  processTemplate: (points) => ipcRenderer.invoke('process-gesture-template', points),
  saveGesture: (data) => ipcRenderer.invoke('save-gesture', data),
  deleteGesture: (id) => ipcRenderer.invoke('delete-gesture', id),
  updateThreshold: (t) => ipcRenderer.invoke('update-dtw-threshold', t),
  matchGesture: (points) => ipcRenderer.invoke('match-gesture', points),

  onConfigUpdate: (callback) => {
    ipcRenderer.on('config-update', (_event, config) => callback(config));
  },
  onGestureLog: (callback) => {
    ipcRenderer.on('gesture-log', (_event, data) => callback(data));
  },
  onRecordingProgress: (callback) => {
    ipcRenderer.on('recording-progress', (_event, data) => callback(data));
  },
});
