/**
 * Background GPS task for active driver trips (Option B).
 *
 * IMPORTANT: TaskManager.defineTask MUST execute at module top-level when the
 * native JS bundle initializes. Import this module once in app/_layout.tsx.
 * Native Expo modules are loaded lazily via require() only when Platform.OS !== 'web'
 * so Web bundles never execute native-only ExpoLocation / ExpoTaskManager initializers.
 */

import type * as LocationTypes from 'expo-location';
import type * as TaskManagerTypes from 'expo-task-manager';
import { Platform } from 'react-native';
import { deliverWithQueue, recordForegroundLocationPing } from './locationQueue';
import { storage } from './storage';

export { recordForegroundLocationPing };

export const DRIVER_LOCATION_TASK = 'zolexora-driver-trip-location';

function getNativeLocation(): typeof LocationTypes | null {
  if (Platform.OS === 'web') return null;
  return require('expo-location') as typeof LocationTypes;
}

function getNativeTaskManager(): typeof TaskManagerTypes | null {
  if (Platform.OS === 'web') return null;
  return require('expo-task-manager') as typeof TaskManagerTypes;
}

const nativeTaskManager = getNativeTaskManager();
if (nativeTaskManager && !nativeTaskManager.isTaskDefined(DRIVER_LOCATION_TASK)) {
  nativeTaskManager.defineTask(DRIVER_LOCATION_TASK, async ({ data, error }) => {
    if (error || !data) return;
    const tripId = await storage.getActiveTrackingTripId();
    if (!tripId) return;

    const locations = (data as { locations?: LocationTypes.LocationObject[] }).locations ?? [];
    if (locations.length === 0) return;

    const latest = locations[locations.length - 1];
    await deliverWithQueue([
      {
        tripId,
        latitude: latest.coords.latitude,
        longitude: latest.coords.longitude,
        timestamp: new Date(latest.timestamp || Date.now()).toISOString(),
      },
    ]);
  });
}

export async function isBackgroundTrackingActive(): Promise<boolean> {
  const Location = getNativeLocation();
  if (!Location) return false;
  try {
    return await Location.hasStartedLocationUpdatesAsync(DRIVER_LOCATION_TASK);
  } catch {
    return false;
  }
}

export async function startBackgroundTripTracking(tripId: string): Promise<boolean> {
  await storage.setActiveTrackingTripId(tripId);
  const Location = getNativeLocation();
  if (!Location) return false;

  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return false;

  const bg = await Location.requestBackgroundPermissionsAsync().catch(() => ({ status: 'denied' }));
  const alreadyRunning = await isBackgroundTrackingActive();
  if (alreadyRunning) return true;

  if (bg.status === 'granted') {
    await Location.startLocationUpdatesAsync(DRIVER_LOCATION_TASK, {
      accuracy: Location.Accuracy.Balanced,
      timeInterval: 30_000,
      distanceInterval: 50,
      deferredUpdatesInterval: 30_000,
      showsBackgroundLocationIndicator: true,
      pausesUpdatesAutomatically: false,
      foregroundService: {
        notificationTitle: 'Zolexora Fleetcores Corporate — Live Trip Tracking',
        notificationBody: 'Sharing GPS location while your trip is in transit.',
        notificationColor: '#1A56DB',
      },
    });
    return true;
  }

  return false;
}

export async function stopBackgroundTripTracking(): Promise<void> {
  await storage.setActiveTrackingTripId(null);
  const Location = getNativeLocation();
  if (!Location) return;
  try {
    if (await Location.hasStartedLocationUpdatesAsync(DRIVER_LOCATION_TASK)) {
      await Location.stopLocationUpdatesAsync(DRIVER_LOCATION_TASK);
    }
  } catch {
    // Ignore if task was already torn down by OS
  }
}
