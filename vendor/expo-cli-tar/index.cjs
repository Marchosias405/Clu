'use strict';

// Expo CLI 54 passes extract() either a file or the final stage of a Node
// pipeline. Tar 8 accepts that pipeline's async iterable directly. Returning
// the extraction promise makes pipeline wait for disk writes and errors.
const tar = require('tar-reader');

exports.extract = function extract(options, files) {
  if (options.file || options.input) return tar.extract(options, files);
  return async input => {
    await tar.extract({ ...options, input }, files);
  };
};
