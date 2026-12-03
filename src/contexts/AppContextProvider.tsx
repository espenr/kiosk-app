import type { ReactNode } from 'react';
import type { ComponentChildren } from 'preact';
import { ConfigProvider } from './ConfigContext';

/**
 * Central context provider that combines all application contexts.
 *
 * Takes Preact children because main.tsx mounts with Preact's render().
 * ConfigProvider is typed with React's ReactNode (react is aliased to
 * preact/compat at build time, but the types still come from @types/react),
 * so the children are re-typed once here.
 */
export function AppContextProvider({ children }: { children: ComponentChildren }) {
  return <ConfigProvider>{children as ReactNode}</ConfigProvider>;
}
