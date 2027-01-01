'use strict';

const { Readable } = require('node:stream');
const glob = require('glob-reader');

// Expo CLI 54's anyMatchAsync aborts on the first result. Keep the walk lazy
// and pass its AbortSignal to glob 15, which now exposes an iterator.
function globStream(pattern, options) {
  return Readable.from(glob.globIterate(pattern, options));
}

module.exports = { ...glob, globStream };
