/* eslint-disable @typescript-eslint/no-require-imports */
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if ((platform === "android" || platform === "ios") && moduleName === "@noble/hashes/crypto") {
    // Noble's browser field redirects this export to the unexported "./crypto.js".
    // Let Metro use the package's native-compatible export for this import.
    return context.resolveRequest({
      ...context,
      mainFields: context.mainFields.filter((field) => field !== "browser"),
    }, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};
module.exports = config;
