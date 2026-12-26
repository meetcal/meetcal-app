const path = require("path");

const STUBS = path.join(__dirname, "native-stubs");
const TRANSPORT = path.resolve(__dirname, "../src/lib/api/transport.ts");
const CONVEX_HTTP_MODULES = new Map([
  ["convex/browser", "http_client.js"],
  ["convex/server", "api.js"],
]);

const NATIVE_STUBS = [
  {
    from: /react-native-purchases[\\/]dist[\\/]purchases\.js$/,
    request: "./browser/nativeModule",
    stub: "purchases-browser.js",
  },
  {
    from: /react-native-purchases-ui[\\/]src[\\/]index\.tsx$/,
    request: "./preview/nativeModules",
    stub: "purchases-ui-preview.js",
  },
  {
    from: /react-native-purchases-ui[\\/]src[\\/]index\.tsx$/,
    request: "./preview/previewComponents",
    stub: "purchases-ui-preview.js",
  },
  { from: /@clerk[\\/]react[\\/]/, request: "react-dom", stub: "react-dom.js" },
  { from: /@clerk[\\/]react[\\/]/, request: "react-dom/client", stub: "react-dom.js" },
];

function nativeStubFor(originModulePath, moduleName, platform) {
  if (platform !== "ios" && platform !== "android") return null;
  const match = NATIVE_STUBS.find((entry) => entry.request === moduleName && entry.from.test(originModulePath));
  return match ? path.join(STUBS, match.stub) : null;
}

function withNativeOnlyResolver(config) {
  const upstream = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    const stub = nativeStubFor(context.originModulePath, moduleName, platform);
    if (stub) return { type: "sourceFile", filePath: stub };
    const resolved = upstream ? upstream(context, moduleName, platform) : context.resolveRequest(context, moduleName, platform);
    if (platform === "ios" && context.originModulePath === TRANSPORT && resolved.type === "sourceFile") {
      const file = CONVEX_HTTP_MODULES.get(moduleName);
      if (file) return { type: "sourceFile", filePath: path.join(path.dirname(resolved.filePath), file) };
    }
    return resolved;
  };
  return config;
}

module.exports = { nativeStubFor, withNativeOnlyResolver, NATIVE_STUBS };
