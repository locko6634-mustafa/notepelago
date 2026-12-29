'use strict';
// Runs one regular expression search outside the main thread; vault.js ends the worker when it takes too long.
const { parentPort, workerData } = require('node:worker_threads');
const { createVault } = require('./vault.js');

const { root, recoveryDir, query, options } = workerData;
createVault({ root, recoveryDir, inWorker: true }).search(query, options).then((r) => parentPort.postMessage(r));
