import { useSyncExternalStore } from 'react';
import { readMobileAccessSignals, subscribeCustomerMobileAccess } from '../app/mobileAccess';
import { installPromptSnapshot, subscribeInstallPrompt } from './installPrompt';

// Installation is initiated from More or the browser's own UI.
export function InstallPromptHost() {
  return null;
}

export function useInstallPromptAvailable() {
  const prompt = useSyncExternalStore(subscribeInstallPrompt, installPromptSnapshot, () => ({ available: false, installed: false }));
  const standalone = useSyncExternalStore(subscribeCustomerMobileAccess, () => readMobileAccessSignals().standalone, () => false);
  return prompt.available && !standalone;
}

