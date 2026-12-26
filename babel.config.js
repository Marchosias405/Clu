module.exports = function (api) {
  api.cache(true);
  // Expo resolves @/* and src/* from tsconfig.json on all platforms.
  return { presets: ['babel-preset-expo'] };
};
