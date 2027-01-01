// Expo can wrap the asset path in ?export_path= before it runs Metro plugins.
// Use a fresh URL for both the file and the bundle to bypass cached HTML fallbacks.
module.exports = function webAssetPath(asset) {
  return {
    ...asset,
    httpServerLocation: asset.httpServerLocation.replaceAll('/node_modules/', '/vendor/'),
  };
};
