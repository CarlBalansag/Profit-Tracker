import React, { Suspense, useEffect, useRef } from 'react';
import usePageStagger from './hooks/usePageStagger';
import { prefetchAllPageCode, prefetchSharedData } from './data/pagePrefetch';
import { useOptionalQueryClient } from './hooks/usePageCache';
import { Toaster } from 'sonner';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import Shell from './components/Layout/Shell';
import TransactionDetailsProvider from './components/TransactionDetails/TransactionDetailsProvider';

// Pages (lazy, and preloadable by hover/idle prefetch)
import {
  Dashboard, AddTransaction, Inventory, Expenses, Receipts, Invoices, Transactions, Analytics,
  CashFlow, CreditCard, Settings, AddSale, TaxExempt, Guide, Login, Goals, Calendar, Cashout,
  Shipping, Statuses, ScheduleC, Landing, Activity, Automation, Todos, ReportIssue, Friends, FriendPerson, FriendJoin,
} from './pages/lazyPages';
import { notePage } from './utils/errorReporter';
import { AuthProvider } from './context/AuthContext';
import { TutorialProvider } from './context/TutorialContext';
import ProtectedRoute from './components/Auth/ProtectedRoute';
import { usePendingFriendInvite } from './hooks/usePendingFriendInvite';
import { SCHEDULE_C_ENABLED } from './config/features';
import ThemeSwitch from './components/UI/ThemeSwitch';
import { PageLoader } from './components/PageLoader';


function App() {
  return (
    <AuthProvider>
      <TutorialProvider>
      <Toaster
        position="bottom-right"
        mobileOffset={{ bottom: 72 }}
        theme="light"
        richColors
        expand={false}
        duration={3500}
        toastOptions={{
          style: {
            background: 'var(--toast-bg)',
            border: '1px solid var(--toast-border)',
            backdropFilter: 'blur(12px)',
            color: 'var(--toast-text)',
            boxShadow: 'var(--toast-shadow)',
          },
        }}
      />
      <Router>
        <Routes>
          <Route path="/login" element={<><ThemeSwitch /><Suspense fallback={null}><Login /></Suspense></>} />
          <Route path="/welcome" element={<Suspense fallback={null}><Landing /></Suspense>} />
          <Route path="*" element={
            <ProtectedRoute publicHome={<Suspense fallback={null}><Landing /></Suspense>}>
              <Shell>
              <TransactionDetailsProvider>
              <AppPages />
              </TransactionDetailsProvider>
          </Shell>
            </ProtectedRoute>
        } />
      </Routes>
    </Router>
      </TutorialProvider>
    </AuthProvider>
  );
}

// Page change: the old and new pages crossfade over each other (the old one
// drifting up a little, the new one rising in from a little below), so there's
// never an empty frame between them. Only the content area moves; the
// sidebar, header and bottom nav stay put. Keyed on the pathname, so a
// query-string change on the same page doesn't replay it. With reduced motion
// it's the same crossfade with no movement.
const PAGE_EASE = [0.2, 0.8, 0.2, 1];
const MotionDiv = motion.div;

// Each page's sections and cards fade up one after another (desktop only;
// see hooks/usePageStagger.js). Mounted once per page, inside its crossfade.
function StaggerIn({ children }) {
  const ref = useRef(null);
  usePageStagger(ref);
  return <div ref={ref} className="h-full min-h-0">{children}</div>;
}

function AppPages() {
  const location = useLocation();
  const reduceMotion = useReducedMotion();
  const shift = reduceMotion ? 0 : 1;
  // "Report an issue" names the page the person was on before it.
  useEffect(() => { notePage(location.pathname); }, [location.pathname]);
  // An invite link opened before signing in opens now.
  usePendingFriendInvite();

  // Once the first page is up and the browser is idle, load every other
  // page's code, then (a little later, so the first page's own data goes
  // first) the cheap data several pages share. Heavy data waits for hover.
  const queryClient = useOptionalQueryClient();
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 1500));
    const cancel = window.cancelIdleCallback ?? clearTimeout;
    let dataTimer;
    const handle = idle(() => {
      prefetchAllPageCode();
      dataTimer = setTimeout(() => prefetchSharedData(queryClient), 2000);
    }, { timeout: 5000 });
    return () => { cancel(handle); clearTimeout(dataTimer); };
  }, [queryClient]);

  return (
    <div className="relative h-full min-h-0">
    <AnimatePresence initial={false}>
      <MotionDiv
        key={location.pathname}
        className="absolute inset-0 min-h-0"
        initial={{ opacity: 0, y: 10 * shift, zIndex: 1 }}
        animate={{ opacity: 1, y: 0, zIndex: 1, transition: { duration: reduceMotion ? 0.2 : 0.3, ease: PAGE_EASE } }}
        exit={{ opacity: 0, y: -6 * shift, zIndex: 0, transition: { duration: 0.2, ease: 'easeOut' } }}
      >
        <StaggerIn>
        <Suspense fallback={<PageLoader />}>
          <Routes location={location}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/add-transaction" element={<AddTransaction />} />
          <Route path="/add-sale" element={<AddSale />} />
          <Route path="/transactions" element={<Transactions />} />
          <Route path="/inventory" element={<Inventory />} />
          <Route path="/shipping" element={<Shipping />} />
          <Route path="/statuses" element={<Statuses />} />
          <Route path="/expenses" element={<Expenses />} />
          {SCHEDULE_C_ENABLED && <Route path="/schedule-c" element={<ScheduleC />} />}
          <Route path="/receipts" element={<Receipts />} />
          <Route path="/invoices" element={<Invoices />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/cashflow" element={<CashFlow />} />
          <Route path="/creditcard" element={<CreditCard />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/activity" element={<Activity />} />
          <Route path="/automation" element={<Automation />} />
          <Route path="/todos" element={<Todos />} />
          <Route path="/tax-exempt" element={<TaxExempt />} />
          <Route path="/guide" element={<Guide />} />
          <Route path="/report-issue" element={<ReportIssue />} />
          <Route path="/goals" element={<Goals />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/friends" element={<Friends />} />
          <Route path="/friends/join/:token" element={<FriendJoin />} />
          <Route path="/friends/preview/:followerId" element={<FriendPerson />} />
          <Route path="/friends/:handle" element={<FriendPerson />} />
          <Route path="/cashout" element={<Cashout />} />
          <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
        </StaggerIn>
      </MotionDiv>
    </AnimatePresence>
    </div>
  );
}

export default App;
