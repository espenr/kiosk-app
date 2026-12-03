import type { VNode } from 'preact';
import { Router, Route } from 'preact-router';
import type { ReactNode } from 'react';
import { DashboardLayout } from './components/layout/DashboardLayout';
import { Header } from './components/sections/Header/Header';
import { PhotoSlideshow } from './components/sections/PhotoSlideshow/PhotoSlideshow';
import { WeekCalendar } from './components/sections/Calendar/WeekCalendar';
import { Electricity } from './components/sections/Electricity/Electricity';
import { Transport } from './components/sections/Transport/Transport';
import AdminRouter from './components/admin/AdminRouter';
import { useVersionCheck } from './hooks/useVersionCheck';
import { usePageVisibility } from './hooks/usePageVisibility';

const RELOAD_AFTER_HIDDEN_MS = 5 * 60 * 1000;

// DashboardLayout types its slots as React's ReactNode, while JSX here is compiled
// by Preact. They are the same thing at runtime; this keeps the type bridge in one
// typed place instead of an `any` cast per slot.
const slot = (node: VNode): ReactNode => node as unknown as ReactNode;

function Dashboard() {
  return (
    <DashboardLayout
      header={slot(<Header />)}
      photoSlideshow={slot(<PhotoSlideshow />)}
      calendar={slot(<WeekCalendar />)}
      electricity={slot(<Electricity />)}
      transport={slot(<Transport />)}
    />
  );
}

function App() {
  // Check for version updates and reload when new version deployed
  useVersionCheck();

  // Hidden for a long time (TV asleep, tab in background) -> reload for a clean start.
  // The Tibber socket reconnects itself on wake (see useLiveMeasurement).
  usePageVisibility({ reloadAfterHiddenMs: RELOAD_AFTER_HIDDEN_MS });

  return (
    <Router>
      <Route path="/" component={Dashboard} />
      <Route path="/admin/:rest*" component={AdminRouter} />
    </Router>
  );
}

export default App;
