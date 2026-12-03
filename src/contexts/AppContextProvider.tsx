import type { ComponentChildren } from 'preact';
import { ConfigProvider } from './ConfigContext';

/**
 * Central context provider that combines all application contexts.
 */
export function AppContextProvider({ children }: { children: ComponentChildren }) {
  return <ConfigProvider>{children}</ConfigProvider>;
}
