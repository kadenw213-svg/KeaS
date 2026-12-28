// Part of window.api, the page's side of Kea's IPC (scripts/preload.cjs joins every *.preload.cjs into electron/preload.cjs).
module.exports = ({ ipcRenderer }) => ({
  // Spaces (electron/core/vault/spaces.cjs, Kea 0.184): Media, Club…, one folder each; which one is picked; moving things in.
  spaces: (op, args) => ipcRenderer.invoke('spaces:op', op, args)
});
