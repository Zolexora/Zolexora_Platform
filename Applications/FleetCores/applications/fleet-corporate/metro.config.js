const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");
const fs = require("fs");

const projectRoot = __dirname;
let monorepoRoot = projectRoot;
while (monorepoRoot !== path.dirname(monorepoRoot)) {
  if (fs.existsSync(path.join(monorepoRoot, "pnpm-workspace.yaml"))) {
    break;
  }
  monorepoRoot = path.dirname(monorepoRoot);
}

const config = getDefaultConfig(projectRoot);
config.watchFolders = Array.from(
  new Set([
    ...(config.watchFolders || []),
    path.join(monorepoRoot, "WorkSpace"),
    path.resolve(projectRoot, "../../packages"),
    path.join(monorepoRoot, "node_modules"),
  ].filter((dir) => fs.existsSync(dir)))
);
const existingBlockList = Array.isArray(config.resolver.blockList)
  ? config.resolver.blockList
  : config.resolver.blockList
  ? [config.resolver.blockList]
  : [];
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const monorepoRootPrefix = escapeRegex(monorepoRoot);
const sep = "[/\\\\]";

config.resolver.blockList = [
  ...existingBlockList,
  new RegExp(`${sep}\\.venv${sep}`),
  new RegExp(`^${monorepoRootPrefix}${sep}Applications${sep}(?!FleetCores${sep})`),
  new RegExp(`^${monorepoRootPrefix}${sep}(SystemOps|TestRunner|Documents|CmdHelper)${sep}`),
];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(monorepoRoot, "node_modules"),
];
config.resolver.disableHierarchicalLookup = false;

const sdkExpoNodeModules = path.dirname(
  fs.realpathSync(path.join(projectRoot, "node_modules/expo"))
);
const sdkRnNodeModules = path.dirname(
  fs.realpathSync(path.join(projectRoot, "node_modules/react-native"))
);

// Pin Expo SDK 54 & RN 0.81.5 singletons so transitive lookups (e.g. expo-asset -> expo-modules-core)
// never resolve older hoisted copies in root node_modules/.pnpm/node_modules.
const pinnedOriginBases = {
  expo: sdkExpoNodeModules,
  "expo-modules-core": sdkExpoNodeModules,
  "expo-asset": sdkExpoNodeModules,
  "expo-constants": sdkExpoNodeModules,
  "expo-file-system": sdkExpoNodeModules,
  "expo-font": sdkExpoNodeModules,
  "expo-keep-awake": sdkExpoNodeModules,
  react: sdkExpoNodeModules,
  "react-native": sdkRnNodeModules,
  "@react-native/assets-registry": sdkRnNodeModules,
  "@react-native/normalize-colors": sdkRnNodeModules,
  "@react-native/virtualized-lists": sdkRnNodeModules,
  "@react-native/js-polyfills": sdkRnNodeModules,
};

const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const pkgRoot = Object.keys(pinnedOriginBases).find(
    (pkg) => moduleName === pkg || moduleName.startsWith(`${pkg}/`)
  );
  if (pkgRoot) {
    const nextContext = {
      ...context,
      originModulePath: path.join(pinnedOriginBases[pkgRoot], "__metro_pinned__.js"),
    };
    return defaultResolveRequest
      ? defaultResolveRequest(nextContext, moduleName, platform)
      : context.resolveRequest(nextContext, moduleName, platform);
  }
  return defaultResolveRequest
    ? defaultResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
