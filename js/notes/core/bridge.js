// Access to the notes folder: the preload bridge in the desktop app, js/demo/bridge.js in the browser demo.

/** @returns {Promise<{ vault: object, settings: object, graph: object, demo?: boolean }>} */
export const getBridge = async () => window.notepelago;
