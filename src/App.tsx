import { Router, Route } from 'preact-router';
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

function Dashboard() {
  return (
    <DashboardLayout
      header={<Header />}
      photoSlideshow={<PhotoSlideshow />}
      calendar={<WeekCalendar />}
      electricity={<Electricity />}
      transport={<Transport />}
    />
  );
}

function App() {
  // Check for version updates and reload when new version deployed
  useVersionCheck();

  // Hidden for a long time (background tab) -> reload for a clean start.
  usePageVisibility({ reloadAfterHiddenMs: RELOAD_AFTER_HIDDEN_MS });

  return (
    <Router>
      <Route path="/" component={Dashboard} />
      <Route path="/admin/:rest*" component={AdminRouter} />
    </Router>
  );
}

export default App;
