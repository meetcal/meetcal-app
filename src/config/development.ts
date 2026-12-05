import { validateChaosConfig, type ChaosConfig } from '@/lib/api/dev-chaos';
import { isMaestroE2E } from '@/lib/e2e';

export const DEV_CONFIG = {
  SIMULATE_SUBSCRIPTION: true,

  SIMULATE_OFFLINE: false as boolean,

  CHAOS: null as ChaosConfig | null,
};

export function getSimulatedSubscriptionStatus(): boolean | null {
  if (__DEV__ && DEV_CONFIG.SIMULATE_SUBSCRIPTION !== undefined) {
    return DEV_CONFIG.SIMULATE_SUBSCRIPTION;
  }
  return null;
}

export function isOfflineModeSimulated(): boolean {
  return __DEV__ && DEV_CONFIG.SIMULATE_OFFLINE === true;
} 

export function getChaosConfig(): ChaosConfig | null {
  if (!__DEV__ || isMaestroE2E() || DEV_CONFIG.CHAOS === null) return null;
  try {
    return validateChaosConfig(DEV_CONFIG.CHAOS);
  } catch (error) {
    console.error(error);
    throw error;
  }
}
