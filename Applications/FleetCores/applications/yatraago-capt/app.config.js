// Runtime values come from Infisical when Expo/EAS runs (CmdHelper/setup/with-infisical.sh);
// there are no defaults. Same key names as fleet-webapp/fleet-admin.
module.exports = ({ config }) => {
  const projectId = config.extra?.eas?.projectId;
  const plugins = [...(config.plugins || [])];
  const isExpoGoDev =
    process.env.EXPO_NO_REDIRECT_PAGE === '1' ||
    process.argv.includes('--go') ||
    (process.argv.includes('start') && !process.argv.includes('--dev-client'));

  if (!plugins.includes('expo-secure-store')) {
    plugins.push('expo-secure-store');
  }

  return {
    ...config,
    ...(!isExpoGoDev
      ? {
          runtimeVersion: {
            policy: 'appVersion',
          },
          ...(projectId
            ? {
                updates: {
                  url: `https://u.expo.dev/${projectId}`,
                },
              }
            : {}),
        }
      : {}),
    ios: {
      ...config.ios,
      infoPlist: {
        ...config.ios?.infoPlist,
        UIBackgroundModes: ['location'],
        NSLocationWhenInUseUsageDescription:
          'YatraaGo Captain uses your location to stamp trip start/end coordinates and share live transit updates.',
        NSLocationAlwaysAndWhenInUseUsageDescription:
          'YatraaGo Captain continues sharing trip GPS updates in the background while your duty is in transit, even during turn-by-turn navigation.',
        NSCameraUsageDescription:
          'YatraaGo Captain uses the camera to capture Proof of Delivery (POD) and expense receipts.',
        NSPhotoLibraryUsageDescription:
          'YatraaGo Captain accesses your photos so you can attach existing receipts or POD documents.',
      },
    },
    plugins,
    extra: {
      ...config.extra,
      ...(projectId ? { eas: { projectId } } : {}),
      apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL,
      authServiceUrl: process.env.FLEETCORES_AUTH_SERVICE_PUBLIC_URL,
      turnstileSiteKey: process.env.FLEETCORES_TURNSTILE_SITE_KEY,
    },
  };
};
