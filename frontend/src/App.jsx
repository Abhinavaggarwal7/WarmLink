import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  ClipboardList,
  Clock3,
  GitCompareArrows,
  HeartHandshake,
  LayoutDashboard,
  Leaf,
  MapPin,
  Map as MapIcon,
  LogOut,
  Menu,
  PackageCheck,
  Plus,
  Search,
  Sparkles,
  ShieldCheck,
  SlidersHorizontal,
  Truck,
  UserRound,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  addDonation,
  addRequest,
  categories,
  getSnapshot,
  localities,
  markDelivered,
  parseDonation,
  parseRequest,
  reserveMatch,
} from './services/api.js';
import {
  clearSession,
  cognitoConfig,
  completeAuthorizationCode,
  expireSession,
  hostedLoginUrl,
  logoutUrl,
  readSession,
  resolveAuthMode,
  sessionRole,
} from './auth/cognito.js';

const NAV_ITEMS = [
  ['/', 'Overview', LayoutDashboard],
  ['/donations', 'Donations', HeartHandshake],
  ['/requests', 'NGO requests', ClipboardList],
  ['/matches', 'Smart matches', GitCompareArrows],
  ['/map', 'Relief map', MapIcon],
  ['/deliveries', 'Delivery tracker', Truck],
];

const ALL_DATA_KEYS = ['dashboard', 'donations', 'requests', 'matches', 'deliveries'];
const NAV_BY_ROLE = {
  DONOR: new Set(['/', '/donations', '/deliveries']),
  NGO: new Set(['/', '/requests', '/deliveries']),
  COORDINATOR: new Set(NAV_ITEMS.map(([path]) => path)),
};
const LazyReliefMap = lazy(() => import('./map/ReliefMap.jsx'));

class ReliefMapErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <section className="panel relief-route-error" role="alert"><MapIcon size={22} /><h2>Relief map could not load</h2><p>Reload this page to try loading the interactive map again. Your WarmLink data and other sections remain available.</p></section>;
    }
    return this.props.children;
  }
}

function ReliefMapLoading() {
  return <section className="panel relief-loading" role="status" aria-live="polite"><span className="relief-loading-icon"><MapIcon size={20} /></span><b>Preparing the relief map</b><p>Loading map tools and the current snapshot…</p><div className="relief-loading-bar" /></section>;
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function formatToday(options) {
  return new Date().toLocaleDateString('en-IN', options);
}

function App() {
  const mode = resolveAuthMode();
  const location = useLocation();
  const navigate = useNavigate();
  const [session, setSession] = useState(() => mode === 'cognito' ? readSession() : null);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const authCallbackStarted = useRef(false);
  let config = null;
  let configurationMessage = '';
  try {
    if (mode === 'cognito') config = cognitoConfig();
  } catch (error) {
    configurationMessage = error.message;
  }

  useEffect(() => {
    if (mode !== 'cognito') return undefined;
    const expired = () => { setSession(null); setAuthError('Your session has expired. Sign in again to continue.'); };
    globalThis.addEventListener('warmlink:auth-expired', expired);
    const timer = session?.expiresAt ? window.setTimeout(() => expireSession(), Math.max(0, session.expiresAt - Date.now())) : null;
    return () => {
      globalThis.removeEventListener('warmlink:auth-expired', expired);
      if (timer) window.clearTimeout(timer);
    };
  }, [mode, session?.expiresAt]);

  useEffect(() => {
    if (mode !== 'cognito' || location.pathname !== '/auth/callback' || !config || authCallbackStarted.current) return;
    authCallbackStarted.current = true;
    setAuthBusy(true);
    const callbackUrl = window.location.href;
    window.history.replaceState(window.history.state, '', location.pathname);
    completeAuthorizationCode(callbackUrl, config).then(({ session: nextSession, returnTo }) => {
      setSession(nextSession);
      setAuthError('');
      navigate(returnTo, { replace: true });
    }).catch((error) => {
      setAuthError(error.message || 'Sign-in could not be completed.');
    }).finally(() => setAuthBusy(false));
    return undefined;
  }, [mode, location.pathname, config?.clientId, navigate]);

  if (mode === 'misconfigured') return <AuthMessage title="WarmLink sign-in is unavailable" message="Production authentication is not configured. Contact the WarmLink administrator." />;
  if (mode === 'cognito' && !config) return <AuthMessage title="WarmLink sign-in is unavailable" message={configurationMessage || 'Cognito settings are incomplete. Contact the WarmLink administrator.'} />;
  if (mode === 'cognito' && location.pathname === '/auth/callback') return <AuthMessage title={authError ? 'Sign-in could not be completed' : 'Completing secure sign-in'} message={authError || (authBusy ? 'Verifying your WarmLink session…' : 'Please wait…')} action={authError ? <button className="btn btn-primary" onClick={() => navigate('/', { replace: true })}>Return to WarmLink</button> : null} />;
  if (mode === 'cognito' && !session) return <LandingPage config={config} error={authError} onStart={async (intent) => {
    setAuthError('');
    try {
      const returnTo = location.pathname.startsWith('/auth/') ? '/' : `${location.pathname}${location.search}`;
      window.location.assign(await hostedLoginUrl(intent, config, { returnTo }));
    }
    catch { setAuthError('Sign-in could not be started. Please try again or contact the administrator.'); }
  }} />;
  if (mode === 'local') return <Workspace role="COORDINATOR" authMode="local" session={null} onLogout={null} />;
  return <Workspace role={sessionRole(session)} authMode="cognito" session={session} onLogout={() => {
    clearSession();
    setSession(null);
    window.location.assign(logoutUrl(config));
  }} />;
}

function AuthMessage({ title, message, action }) {
  return <main className="auth-shell"><section className="auth-card"><span className="brand-mark"><Leaf size={21} /></span><p className="auth-eyebrow">WARMLINK · LUCKNOW</p><h1>{title}</h1><p>{message}</p>{action}</section></main>;
}

function LandingPage({ config, error, onStart }) {
  return <main className="auth-shell">
    <nav className="landing-nav"><span className="brand-mark"><Leaf size={21} /></span><span><b>WarmLink</b><small>COMMUNITY NETWORK</small></span><button className="btn btn-outline" onClick={() => onStart('login')}>Sign in</button></nav>
    <section className="landing-hero"><div><p className="auth-eyebrow">WINTER RELIEF · LUCKNOW</p><h1>Warmth travels farther when a community moves together.</h1><p>WarmLink connects people sharing winter essentials with local organizations supporting neighbors through the cold.</p><div className="landing-actions"><button className="btn btn-primary" onClick={() => onStart('signup')}>Create donor account <ArrowRight size={16} /></button><button className="text-button" onClick={() => onStart('login')}>Already have an account? Sign in</button></div>{error && <p className="auth-error" role="alert">{error}</p>}</div><div className="landing-illustration" aria-label="WarmLink community winter relief"><span className="landing-sun"><Leaf size={28} /></span><b>Share warmth.<br />Meet a need.</b><span>Lucknow · Uttar Pradesh</span></div></section>
    <section className="landing-features" aria-label="WarmLink features">
      {[[HeartHandshake, 'Donate winter essentials', 'Offer blankets, jackets, sweaters, gloves and socks to people nearby.'], [ClipboardList, 'Request community assistance', 'NGOs can share clear, local needs and track fulfillment.'], [GitCompareArrows, 'Smart multi-donor matching', 'A deterministic allocation plan connects available units with open needs.'], [MapIcon, 'Geographic relief coordination', 'Coordinators see anonymized locality-level supply, demand and deliveries.'], [Sparkles, 'Multilingual AI assistance', 'Optional English, Hindi and Hinglish extraction helps prepare forms for review.']].map(([Icon, title, description]) => <article key={title}><span><Icon size={19} /></span><h2>{title}</h2><p>{description}</p></article>)}
    </section>
    <footer className="landing-footer"><span>NGO and coordinator access is assigned by a WarmLink administrator.</span><button className="text-button" onClick={() => onStart('forgotPassword')}>Forgot password?</button></footer>
  </main>;
}

function Workspace({ role, authMode, session, onLogout }) {
  const [data, setData] = useState(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [initialError, setInitialError] = useState('');
  const [refreshIssue, setRefreshIssue] = useState(null);
  const [retryingRefresh, setRetryingRefresh] = useState(false);
  const [connected, setConnected] = useState(false);
  const [mutation, setMutation] = useState('');
  const [toast, setToast] = useState(null);
  const [modal, setModal] = useState(null);
  const [mobile, setMobile] = useState(false);
  const location = useLocation();
  const initialLoadId = useRef(0);
  const mutationLock = useRef(false);
  const toastTimer = useRef(null);

  const markConnected = useCallback(() => setConnected(true), []);

  const notify = useCallback((text, type = 'success') => {
    window.clearTimeout(toastTimer.current);
    setToast({ text, type });
    toastTimer.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const refreshKeys = useCallback(async (keys) => {
    const snapshot = await getSnapshot(markConnected);
    const updates = Object.fromEntries(keys.map((key) => [key, snapshot[key]]));
    setData((current) => ({ ...current, ...updates }));
    setRefreshIssue(null);
  }, [markConnected]);

  const loadInitial = useCallback(async () => {
    const requestId = ++initialLoadId.current;
    setInitialLoading(true);
    setInitialError('');
    try {
      const snapshot = await getSnapshot(markConnected);
      if (requestId === initialLoadId.current) {
        setData(snapshot);
        setInitialError('');
      }
    } catch (error) {
      if (requestId === initialLoadId.current) {
        setInitialError(error.message || 'WarmLink could not load the latest data.');
      }
    } finally {
      if (requestId === initialLoadId.current) setInitialLoading(false);
    }
  }, [markConnected]);

  useEffect(() => {
    void loadInitial();
    return () => {
      initialLoadId.current += 1;
    };
  }, [loadInitial]);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  useEffect(() => setMobile(false), [location]);

  const retryRefresh = async () => {
    if (!refreshIssue || retryingRefresh) return;
    setRetryingRefresh(true);
    try {
      await refreshKeys(refreshIssue.keys);
      notify('The latest community data is loaded.');
    } catch (error) {
      setRefreshIssue((current) => current && {
        ...current,
        message: error.message || 'The latest community data could not be loaded.',
      });
    } finally {
      setRetryingRefresh(false);
    }
  };

  const runMutation = async ({ kind, operation, refresh, success, conflict }) => {
    if (mutationLock.current) return false;
    mutationLock.current = true;
    setMutation(kind);
    try {
      await operation();
      setModal(null);
      try {
        await refreshKeys(refresh);
        notify(success);
      } catch {
        setRefreshIssue({
          keys: refresh,
          message: 'Your change was saved, but the latest data could not be loaded.',
        });
        notify('Saved successfully. Retry the data refresh to see the latest changes.', 'error');
      }
      return true;
    } catch (error) {
      if (error.status === 409) {
        setModal(null);
        try {
          await refreshKeys(refresh);
        } catch {
          setRefreshIssue({
            keys: refresh,
            message: 'The record changed, but the latest data could not be loaded.',
          });
        }
        notify(conflict || 'This record changed. The latest data has been refreshed.', 'error');
        return false;
      }
      notify(error.message || 'The request could not be completed.', 'error');
      throw error;
    } finally {
      mutationLock.current = false;
      setMutation('');
    }
  };

  const submitForm = async (formData) => {
    if (modal?.type === 'donation') {
      return runMutation({
        kind: 'donation',
        operation: () => addDonation(formData, markConnected),
        refresh: ['dashboard', 'donations', 'matches'],
        success: 'Donation added successfully.',
      });
    }
    return runMutation({
      kind: 'request',
      operation: () => addRequest(formData, markConnected),
      refresh: ['dashboard', 'requests', 'matches'],
      success: 'NGO request created successfully.',
    });
  };

  const reserve = (match, operationId) => runMutation({
    kind: 'reserve',
    operation: () => reserveMatch(
      match.request.id,
      match.allocations.map(({ donationId, allocatedQuantity }) => ({ donationId, quantity: allocatedQuantity })),
      operationId,
      markConnected,
    ),
    refresh: ALL_DATA_KEYS,
    success: 'Allocation reserved. Track each donor delivery in Delivery tracker.',
    conflict: 'That match is no longer available. The latest data has been refreshed.',
  });

  const deliver = (deliveryId, quantity, operationId) => runMutation({
    kind: 'deliver',
    operation: () => markDelivered(deliveryId, quantity, operationId, markConnected),
    refresh: ['dashboard', 'donations', 'requests', 'deliveries'],
    success: 'Delivered quantity confirmed.',
    conflict: 'This delivery has already changed. The latest data has been refreshed.',
  });

  const stats = data?.dashboard?.stats ?? {};
  const matches = data?.matches?.matches ?? [];
  const visibleNav = NAV_ITEMS.filter(([path]) => NAV_BY_ROLE[role].has(path));

  if (initialLoading) return <LoadingScreen />;
  if (initialError || !data) {
    return <LoadFailure message={initialError} retry={loadInitial} />;
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobile ? 'show' : ''}`}>
        <div className="brand">
          <span className="brand-mark"><Leaf size={21} /></span>
          <div><b>WarmLink</b><small>COMMUNITY NETWORK</small></div>
          <button className="icon-btn close-mobile" onClick={() => setMobile(false)} aria-label="Close menu">
            <X size={19} />
          </button>
        </div>
        <div className="workspace"><span className="workspace-dot" />Winter response <ChevronDown size={14} /></div>
        <p className="nav-label">WORKSPACE</p>
        <nav>
          {visibleNav.map(([path, name, Icon]) => (
            <NavLink end={path === '/'} to={path} key={path} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <Icon size={18} />
              <span>{name}</span>
              {path === '/matches' && matches.length > 0 && <i className="nav-count">{matches.length}</i>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="season-card">
            <div className="season-icon"><Leaf size={17} /></div>
            <div><b>Winter, together.</b><p>Every warm hand makes a difference.</p></div>
          </div>
          <div className="profile">
            <div className="avatar">{role.slice(0, 2)}</div>
            <div><b>{role === 'COORDINATOR' ? 'Community coordinator' : role === 'NGO' ? 'NGO workspace' : 'Donor workspace'}</b><small>{session?.email || (authMode === 'local' ? 'Local demo mode' : 'WarmLink account')}</small></div>
            <span className="online-dot" />
          </div>
        </div>
      </aside>
      {mobile && <div className="scrim" onClick={() => setMobile(false)} />}

      <main className="main">
        <header className="topbar">
          <button className="icon-btn mobile-menu" onClick={() => setMobile(true)} aria-label="Open menu"><Menu /></button>
          <div className="crumb">Lucknow <span>/</span> <b>{visibleNav.find((item) => item[0] === location.pathname)?.[1] || 'Overview'}</b></div>
          <div className="top-right">
            {connected && <span className="connected-tag"><span /> AWS CONNECTED</span>}
            <span className="today"><CalendarDays size={15} />{formatToday({ weekday: 'short', day: 'numeric', month: 'short' })}</span>
            {authMode === 'cognito' ? <details className="profile-menu"><summary aria-label="Open profile menu"><UserRound size={16} /><span>{session?.name || role}</span><ChevronDown size={13} /></summary><div className="profile-menu-card"><b>{session?.name || 'WarmLink account'}</b><small>{session?.email}</small><small className="role-label">{role}</small><button onClick={onLogout}><LogOut size={14} />Sign out</button></div></details> : <span className="demo-tag"><span /> LOCAL DEMO</span>}
          </div>
        </header>

        <div className="page">
          {refreshIssue && (
            <div className="api-banner" role="alert">
              <span>{refreshIssue.message}</span>
              <button className="btn btn-outline btn-sm" onClick={retryRefresh} disabled={retryingRefresh}>
                {retryingRefresh ? 'Retrying…' : 'Retry'}
              </button>
            </div>
          )}
          <Routes>
            <Route path="/" element={<Overview role={role} dashboard={data.dashboard} donations={data.donations?.donations ?? []} requests={data.requests?.requests ?? []} open={setModal} />} />
            {NAV_BY_ROLE[role].has('/donations') && <Route path="/donations" element={<Donations donations={data.donations?.donations ?? []} open={setModal} />} />}
            {NAV_BY_ROLE[role].has('/requests') && <Route path="/requests" element={<Requests requests={data.requests?.requests ?? []} open={setModal} />} />}
            {role === 'COORDINATOR' && <Route path="/matches" element={<Matches matches={matches} open={setModal} mutating={mutation === 'reserve'} action={reserve} />} />}
            {role === 'COORDINATOR' && <Route path="/map" element={<ReliefMapErrorBoundary><Suspense fallback={<ReliefMapLoading />}><LazyReliefMap donations={data.donations?.donations ?? []} requests={data.requests?.requests ?? []} matches={matches} deliveries={data.deliveries?.deliveries ?? []} /></Suspense></ReliefMapErrorBoundary>} />}
            <Route path="/deliveries" element={<Deliveries deliveries={data.deliveries?.deliveries ?? []} open={setModal} mutating={mutation === 'deliver'} action={deliver} canManage={role === 'COORDINATOR'} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          <footer>
            WarmLink <span>•</span> Built for community winter response
            <span className="footer-right">{authMode === 'local' ? 'Fictional sample data · Lucknow, India' : 'Lucknow, India'}</span>
          </footer>
        </div>
      </main>

      {modal && (role === 'COORDINATOR' || (role === 'DONOR' && modal.type === 'donation') || (role === 'NGO' && modal.type === 'request') || ['delivery', 'confirm'].includes(modal.type)) && <Modal modal={modal} close={() => setModal(null)} submit={submitForm} extract={(type, text) => (type === 'donation' ? parseDonation(text, markConnected) : parseRequest(text, markConnected))} />}
      {toast && (
        <div className={`toast ${toast.type}`} role={toast.type === 'error' ? 'alert' : 'status'}>
          <span>{toast.type === 'error' ? <AlertCircle size={17} /> : <Check size={17} />}</span>
          {toast.text}
        </div>
      )}
    </div>
  );
}

function LoadingScreen() {
  return (
    <div className="loading-screen" aria-live="polite" aria-label="Loading WarmLink data">
      <div className="loading-brand"><span className="brand-mark"><Leaf size={21} /></span><b>WarmLink</b></div>
      <div className="loading-content">
        <div className="skeleton skeleton-eyebrow" />
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-subtitle" />
        <div className="skeleton-stats">{[1, 2, 3, 4].map((item) => <div className="skeleton-card" key={item} />)}</div>
        <div className="skeleton-panels"><div className="skeleton-panel" /><div className="skeleton-panel" /></div>
      </div>
      <p>Loading the latest community data…</p>
    </div>
  );
}

function LoadFailure({ message, retry }) {
  return (
    <div className="load-failure">
      <span className="brand-mark"><Leaf size={21} /></span>
      <h1>WarmLink could not load</h1>
      <p>{message || 'Check the local AWS integration and try again.'}</p>
      <button className="btn btn-primary" onClick={retry}>Retry loading data <ArrowRight size={15} /></button>
      <small>Fictional sample data · Lucknow, India</small>
    </div>
  );
}

function Heading({ eyebrow, title, sub, action }) {
  return (
    <div className="heading">
      <div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{sub}</p></div>
      {action}
    </div>
  );
}

function Overview({ role, dashboard, donations, requests, open }) {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const stats = dashboard.stats;
  const chartData = dashboard.categoryBreakdown.map((category) => ({
    name: category.category,
    Donated: category.donatedUnits,
    Requested: category.requestedUnits,
  }));
  const urgent = dashboard.urgentRequirements;
  const activities = dashboard.recentActivities;
  const openRequestCount = requests.filter((request) => request.remainingQuantity > 0).length;
  const createLabel = role === 'NGO' ? 'New request' : 'Add donation';
  const donorBalances = donations.reduce((totals, donation) => ({
    available: totals.available + (donation.availableQuantity ?? donation.quantity ?? 0),
    reserved: totals.reserved + (donation.reservedQuantity ?? 0),
    delivered: totals.delivered + (donation.deliveredQuantity ?? 0),
  }), { available: 0, reserved: 0, delivered: 0 });
  const ngoBalances = requests.reduce((totals, request) => ({
    remaining: totals.remaining + (request.remainingQuantity ?? request.quantity ?? 0),
    reserved: totals.reserved + (request.reservedQuantity ?? 0),
    delivered: totals.delivered + (request.fulfilledQuantity ?? 0),
  }), { remaining: 0, reserved: 0, delivered: 0 });

  return (
    <>
      <Heading
        eyebrow={`${formatToday({ weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase()} · LUCKNOW`}
        title={`${greeting}, community.`}
        sub="Here’s how warmth is moving through Lucknow today."
        action={<button className="btn btn-primary" onClick={() => open({ type: role === 'NGO' ? 'request' : 'donation' })}><Plus size={17} /> {createLabel}</button>}
      />
      {role === 'COORDINATOR' ? <section className="stat-grid">
        <Stat label="Available to give" value={stats.availableDonationUnits} unit="units" hint="Across 6 localities" icon={HeartHandshake} tone="green" />
        <Stat label="Still needed" value={stats.outstandingRequestedUnits} unit="units" hint={`${openRequestCount} open NGO ${openRequestCount === 1 ? 'request' : 'requests'}`} icon={ClipboardList} tone="orange" />
        <Stat label="Reserved for delivery" value={stats.reservedUnits} unit="units" hint="On the way to a shelter" icon={Truck} tone="blue" />
        <Stat label="Delivered" value={stats.deliveredUnits} unit="units" hint="Warmth, hand to hand" icon={PackageCheck} tone="gold" />
        <Stat label="Fully fulfilled" value={stats.fullyFulfilledRequests} unit={stats.fullyFulfilledRequests === 1 ? 'request' : 'requests'} hint="All requested units delivered" icon={Check} tone="green" />
        <Stat label="Partially fulfilled" value={stats.partiallyFulfilledRequests} unit={stats.partiallyFulfilledRequests === 1 ? 'request' : 'requests'} hint="Some units delivered; more needed" icon={ClipboardList} tone="orange" />
      </section> : role === 'DONOR' ? <section className="stat-grid">
        <Stat label="My available donations" value={donorBalances.available} unit="units" hint={`${donations.length} ${donations.length === 1 ? 'donation' : 'donations'}`} icon={HeartHandshake} tone="green" />
        <Stat label="Community need" value={stats.outstandingRequestedUnits} unit="units" hint="Anonymized Lucknow total" icon={ClipboardList} tone="orange" />
        <Stat label="My units reserved" value={donorBalances.reserved} unit="units" hint="Assigned to active deliveries" icon={Truck} tone="blue" />
        <Stat label="My units delivered" value={donorBalances.delivered} unit="units" hint="Confirmed by a coordinator" icon={PackageCheck} tone="gold" />
      </section> : <section className="stat-grid">
        <Stat label="Community supply" value={stats.availableDonationUnits} unit="units" hint="Anonymized Lucknow total" icon={HeartHandshake} tone="green" />
        <Stat label="My outstanding needs" value={ngoBalances.remaining} unit="units" hint={`${openRequestCount} open ${openRequestCount === 1 ? 'request' : 'requests'}`} icon={ClipboardList} tone="orange" />
        <Stat label="My units reserved" value={ngoBalances.reserved} unit="units" hint="Allocated for delivery" icon={Truck} tone="blue" />
        <Stat label="My units received" value={ngoBalances.delivered} unit="units" hint="Confirmed by a coordinator" icon={PackageCheck} tone="gold" />
      </section>}

      <div className="overview-grid">
        <section className="panel chart-panel">
          <div className="panel-heading"><div><h2>Donations & demand</h2><p>Units by winter essential category</p></div><span className="chart-period">All time <ChevronDown size={14} /></span></div>
          <div className="chart">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 14, right: 8, left: -18, bottom: 0 }} barGap={5}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#eeece6" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#777a73', fontSize: 11 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: '#898b85', fontSize: 11 }} />
                <Tooltip cursor={{ fill: '#f8f7f3' }} contentStyle={{ border: '1px solid #eeece6', borderRadius: 12, fontSize: 12 }} />
                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
                <Bar dataKey="Donated" fill="#174c3c" radius={[5, 5, 0, 0]} maxBarSize={29} />
                <Bar dataKey="Requested" fill="#e8a076" radius={[5, 5, 0, 0]} maxBarSize={29} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {role === 'COORDINATOR' ? <section className="panel urgent-panel">
          <div className="panel-heading"><div><h2>Needs attention</h2><p>High urgency, still looking for warmth</p></div><span className="urgent-total">{urgent.length} open</span></div>
          {urgent.length ? urgent.slice(0, 3).map((request) => (
            <div className="urgent-row" key={request.id}>
              <span className="urgent-symbol"><AlertCircle size={17} /></span>
              <div className="urgent-info"><b>{request.ngo}</b><span>{request.remainingQuantity} more {request.category.toLowerCase()} · {request.locality}</span></div>
              <ArrowUpRight size={15} className="muted" />
            </div>
          )) : <Empty icon={Check} title="No urgent needs" sub="All high priority needs are covered." />}
          <NavLink className="text-link" to="/requests">View all NGO requests <ArrowRight size={15} /></NavLink>
        </section> : <section className="panel urgent-panel community-summary"><span className="callout-icon"><ShieldCheck size={20} /></span><div><b>Community statistics</b><p>These totals are shared across Lucknow. Names and activity details are only available to coordinators.</p></div></section>}
      </div>

      <div className="overview-grid lower-grid">
        {role === 'COORDINATOR' ? <section className="panel activity-panel">
          <div className="panel-heading"><div><h2>Recent activity</h2><p>Small acts making a warmer city</p></div><span className="feed-indicator">LIVE FEED</span></div>
          {activities.length ? (
            <div className="activity-list">
              {activities.slice(0, 4).map((activity, index) => (
                <div className="activity-row" key={activity.id}>
                  <span className={`activity-icon a${index}`}><Check size={15} /></span>
                  <div><b>{activity.text}</b><small><Clock3 size={12} />{formatDate(activity.at)}</small></div>
                </div>
              ))}
            </div>
          ) : <Empty icon={Clock3} title="No recent activity" sub="New community activity will appear here." />}
        </section> : <section className="panel activity-panel community-summary"><span className="callout-icon"><MapPin size={20} /></span><div><b>Local winter relief</b><p>Donations, requests and deliveries help WarmLink understand where support is moving.</p></div></section>}
        <section className="panel quick-panel">
          <div className="panel-heading"><div><h2>Make a difference</h2><p>Connect what you can give with what’s needed</p></div></div>
          <div className="quick-cards">
            {(role === 'DONOR' || role === 'COORDINATOR') && <button onClick={() => open({ type: 'donation' })}><span className="quick-icon q-green"><HeartHandshake size={19} /></span><b>Give essentials</b><small>Share a donation</small><ArrowUpRight size={16} className="quick-arrow" /></button>}
            {(role === 'NGO' || role === 'COORDINATOR') && <button onClick={() => open({ type: 'request' })}><span className="quick-icon q-orange"><ClipboardList size={19} /></span><b>Request support</b><small>For an NGO or shelter</small><ArrowUpRight size={16} className="quick-arrow" /></button>}
          </div>
        </section>
      </div>
    </>
  );
}

function Stat({ label, value, unit, hint, icon: Icon, tone }) {
  return <div className="stat-card"><div className={`stat-icon ${tone}`}><Icon size={18} /></div><span className="stat-label">{label}</span><div className="stat-value">{value ?? '—'}<small>{unit}</small></div><span className="stat-hint">{hint}</span></div>;
}

function Status({ value, label = value }) {
  const style = ['AVAILABLE', 'OPEN'].includes(value) ? 'available' : ['RESERVED', 'IN TRANSIT'].includes(value) ? 'reserved' : ['DELIVERED', 'FULFILLED'].includes(value) ? 'delivered' : 'neutral';
  return <span className={`status ${style}`}><i />{label}</span>;
}

function Progress({ value, label }) {
  const progress = Math.max(0, Math.min(100, Number(value) || 0));
  return <div className="progress-wrap" aria-label={label}>
    <div className="progress-track" role="progressbar" aria-label={label} aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress}>
      <span className="progress-fill" style={{ width: `${progress}%` }} />
    </div>
    <span className="progress-value">{progress}%</span>
  </div>;
}

function TableHeader({ title, sub, button, onClick }) {
  return <div className="table-heading"><div><h2>{title}</h2><p>{sub}</p></div>{button && <button className="btn btn-primary" onClick={onClick}><Plus size={16} />{button}</button>}</div>;
}

function Donations({ donations, open }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All');
  const rows = donations.filter((donation) => (`${donation.donor} ${donation.category} ${donation.locality}`.toLowerCase().includes(query.toLowerCase())) && (filter === 'All' || donation.status === filter));

  return (
    <>
      <Heading eyebrow="COMMUNITY CONTRIBUTIONS" title="Donations" sub="Every contribution brings a warmer night within reach." action={<button className="btn btn-primary" onClick={() => open({ type: 'donation' })}><Plus size={17} /> Add donation</button>} />
      <section className="panel table-panel">
        <TableHeader title="All donations" sub={`${donations.length} ${donations.length === 1 ? 'contribution' : 'contributions'} in the network`} button="Add donation" onClick={() => open({ type: 'donation' })} />
        <div className="toolbar">
          <label className="search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search donors, items or localities" /></label>
          <label className="filter"><SlidersHorizontal size={15} /><select value={filter} onChange={(event) => setFilter(event.target.value)}><option>All</option><option>AVAILABLE</option><option>RESERVED</option><option>DELIVERED</option></select></label>
        </div>
        <div className="table-scroll">
          <table><thead><tr><th>DONOR</th><th>ITEM</th><th>ORIGINAL</th><th>AVAILABLE</th><th>RESERVED</th><th>DELIVERED</th><th>INVENTORY</th><th>LOCALITY</th><th>STATUS</th></tr></thead>
            <tbody>{rows.map((donation) => <tr key={donation.id}><td><span className="person"><span className="table-avatar">{donation.donor.split(' ').map((part) => part[0]).slice(0, 2).join('')}</span><b>{donation.donor}</b></span></td><td>{donation.category}</td><td><b>{donation.originalQuantity ?? donation.quantity}</b> units</td><td>{donation.availableQuantity ?? donation.quantity}</td><td>{donation.reservedQuantity ?? donation.allocatedQuantity ?? 0}</td><td>{donation.deliveredQuantity ?? 0}</td><td><Progress value={((donation.reservedQuantity ?? 0) + (donation.deliveredQuantity ?? 0)) * 100 / (donation.originalQuantity ?? donation.quantity)} label={`Inventory allocated for ${donation.donor}`} /></td><td><span className="place"><MapPin size={14} />{donation.locality}</span></td><td><Status value={donation.status} /></td></tr>)}</tbody>
          </table>
          {!rows.length && <Empty icon={Search} title="No donations found" sub={donations.length ? 'Try another search or filter.' : 'New community donations will appear here.'} />}
        </div>
      </section>
    </>
  );
}

function Requests({ requests, open }) {
  const [category, setCategory] = useState('All');
  const [locality, setLocality] = useState('All');
  const [urgency, setUrgency] = useState('All');
  const rows = requests.filter((request) => (category === 'All' || request.category === category) && (locality === 'All' || request.locality === locality) && (urgency === 'All' || request.urgency === urgency));
  const openCount = requests.filter((request) => (request.remainingQuantity ?? request.quantity) > 0).length;

  return (
    <>
      <Heading eyebrow="NEEDS FROM THE FIELD" title="NGO requests" sub="Clear, local needs help the community respond with care." action={<button className="btn btn-primary" onClick={() => open({ type: 'request' })}><Plus size={17} /> New request</button>} />
      <section className="panel table-panel">
        <div className="table-heading"><div><h2>Community needs</h2><p>{openCount} open {openCount === 1 ? 'request' : 'requests'} · {requests.length} total</p></div></div>
        <div className="toolbar"><span className="filter-label"><SlidersHorizontal size={15} /> Filter by</span><Filter value={category} set={setCategory} options={['All', ...categories]} /><Filter value={locality} set={setLocality} options={['All', ...localities]} title="Localities" /><Filter value={urgency} set={setUrgency} options={['All', 'HIGH', 'MEDIUM', 'LOW']} title="Urgency" /></div>
        <div className="table-scroll">
          <table><thead><tr><th>NGO / SHELTER</th><th>NEED</th><th>REQUESTED</th><th>RESERVED</th><th>DELIVERED</th><th>REMAINING</th><th>FULFILMENT</th><th>LOCALITY</th><th>URGENCY</th><th>STATUS</th></tr></thead>
            <tbody>{rows.map((request) => <tr key={request.id}><td><span className="person"><span className="table-avatar ngo-avatar">{request.ngo.split(' ').map((part) => part[0]).slice(0, 2).join('')}</span><b>{request.ngo}</b></span></td><td>{request.category}</td><td><b>{request.requestedQuantity ?? request.quantity}</b></td><td>{request.reservedQuantity ?? request.allocatedQuantity ?? 0}</td><td>{request.fulfilledQuantity ?? 0}</td><td><b>{request.remainingQuantity ?? request.quantity}</b></td><td><Progress value={(request.fulfilledQuantity ?? 0) * 100 / (request.requestedQuantity ?? request.quantity)} label={`Delivered fulfilment for ${request.ngo}`} /></td><td><span className="place"><MapPin size={14} />{request.locality}</span></td><td><span className={`urgency ${request.urgency.toLowerCase()}`}><i />{request.urgency}</span></td><td><Status value={request.status} /></td></tr>)}</tbody>
          </table>
          {!rows.length && <Empty icon={Search} title="No requests match" sub={requests.length ? 'Adjust the filters to see more needs.' : 'New NGO requests will appear here.'} />}
        </div>
      </section>
    </>
  );
}

function Filter({ value, set, options, title }) {
  return <label className="filter"><select value={value} onChange={(event) => set(event.target.value)} aria-label={title || 'Category'}>{options.map((option) => <option key={option} value={option}>{option === 'All' ? `All ${(title || 'categories').toLowerCase()}` : option}</option>)}</select><ChevronDown size={14} /></label>;
}

function Matches({ matches, action, open, mutating }) {
  const location = useLocation();
  useEffect(() => {
    const requestId = location.state?.requestId;
    if (!requestId) return;
    const target = [...document.querySelectorAll('[data-match-request]')]
      .find((element) => element.dataset.matchRequest === requestId);
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [location.key, location.state, matches]);

  return (
    <>
      <Heading eyebrow="RULE-BASED RECOMMENDATIONS" title="Smart matches" sub="Thoughtful pairings based on urgency, quantity and locality." />
      <div className="match-callout"><div className="callout-icon"><GitCompareArrows size={21} /></div><div><b>How matching works</b><p>Requests are planned by urgency, creation time and ID. For each request, the deterministic greedy allocator prefers same-locality stock, then an exact quantity, the smallest sufficient donation, or the largest partial contribution. Available balances are consumed once in this snapshot; the plan is explainable, not globally optimal.</p></div><span className="match-count">{matches.length} compatible {matches.length === 1 ? 'match' : 'matches'}</span></div>
      {matches.length ? (
        <div className="match-grid">
          {matches.map((match, index) => {
            const { request } = match;
            const allocations = match.allocations || [{ donation: match.donation, donationId: match.donation.id, allocatedQuantity: match.allocatedQuantity, explanation: 'Compatible category and quantity' }];
            const totalAllocated = match.totalAllocatedQuantity ?? match.allocatedQuantity;
            const donorNames = allocations.map(({ donation }) => donation.donor).join(' + ');
            return (
              <article className="panel match-card" key={request.id} data-match-request={request.id}>
                <div className="match-card-top"><span className="match-index">RECOMMENDATION {String(index + 1).padStart(2, '0')}</span><div className="match-badges"><span className={`match-status ${match.status === 'FULL_MATCH' ? 'full' : 'partial'}`}>{match.status === 'FULL_MATCH' ? 'FULL MATCH' : 'PARTIAL MATCH'}</span><span className={`urgency ${request.urgency.toLowerCase()}`}><i />{request.urgency}</span></div></div>
                <div className="match-pair">
                  <div className="pair-side"><span className="pair-label">CONTRIBUTING DONORS · {allocations.length}</span><b>{donorNames}</b><span>{totalAllocated} {request.category.toLowerCase()} allocated</span><small><PackageCheck size={13} />{allocations.length} independent {allocations.length === 1 ? 'allocation' : 'allocations'}</small></div>
                  <span className="pair-arrow"><ArrowRight size={17} /></span>
                  <div className="pair-side"><span className="pair-label">NGO REQUIREMENT</span><b>{request.ngo}</b><span>{request.requestedQuantity} requested · {request.remainingQuantity} still unreserved</span><small><MapPin size={13} />{request.locality}</small></div>
                </div>
                <div className="match-progress"><div><b>{match.fulfillmentPercentage}%</b><span>projected coverage including existing reservations</span></div><Progress value={match.fulfillmentPercentage} label={`Projected fulfilment for ${request.ngo}`} /></div>
                <details className="allocation-details"><summary><ChevronDown size={14} /> Allocation breakdown ({allocations.length} {allocations.length === 1 ? 'donor' : 'donors'})</summary><div className="allocation-list">{allocations.map((allocation) => <div className="allocation-row" key={allocation.donationId}><span><b>{allocation.donation.donor}</b><small>{allocation.donation.locality} · {allocation.explanation}</small></span><strong>{allocation.allocatedQuantity} units</strong></div>)}</div></details>
                <div className="reason-list">{match.explanations.map((reason) => <span key={reason}><Check size={14} />{reason}</span>)}</div>
                <div className="match-footer">
                  <span className="surplus">{match.remainingRequirement ? `${match.remainingRequirement} units remain after this plan` : 'All remaining units are covered'}</span>
                  <button className="btn btn-primary btn-sm" disabled={mutating} onClick={() => {
                    const operationId = window.crypto.randomUUID();
                    open({
                      type: 'confirm',
                      title: 'Reserve this allocation?',
                      body: `Reserve ${totalAllocated} ${request.category.toLowerCase()} across ${allocations.length} donor${allocations.length === 1 ? '' : 's'} for ${request.ngo}? The backend will recheck every quantity before saving the allocation.`,
                      summary: allocations.map(({ donation, allocatedQuantity }) => ({ label: donation.donor, quantity: allocatedQuantity })),
                      confirmLabel: 'Reserve allocation',
                      action: () => action(match, operationId),
                    });
                  }}>{mutating ? 'Reserving…' : 'Reserve allocation'} <ArrowRight size={15} /></button>
                </div>
              </article>
            );
          })}
        </div>
      ) : <section className="panel empty-panel"><Empty icon={GitCompareArrows} title="No compatible matches yet" sub="New donations and NGO requests will appear here when category and quantity line up." /></section>}
    </>
  );
}

function Deliveries({ deliveries, action, open, mutating, canManage }) {
  const inTransit = deliveries.filter((delivery) => delivery.status === 'RESERVED').length;
  const completed = deliveries.filter((delivery) => delivery.status === 'DELIVERED').length;
  return (
    <>
      <Heading eyebrow="FROM PICKUP TO WARM HANDS" title="Delivery tracker" sub="Keep every reserved donation moving toward the people who need it." />
      <section className="panel table-panel">
        <div className="table-heading"><div><h2>Deliveries</h2><p>{inTransit} in transit · {completed} completed</p></div><div className="delivery-legend"><span><i className="legend-dot transit" />In transit</span><span><i className="legend-dot done" />Delivered</span></div></div>
        <div className="table-scroll">
          <table><thead><tr><th>DONOR → NGO</th><th>ALLOCATED</th><th>DELIVERED</th><th>REMAINING</th><th>PROGRESS</th><th>ROUTE</th><th>RESERVED</th><th>STATUS</th>{canManage && <th>ACTION</th>}</tr></thead>
            <tbody>{deliveries.map((delivery) => <tr key={delivery.id}><td><div className="route-people"><b>{delivery.donor}</b><ArrowRight size={13} /><b>{delivery.ngo}</b></div></td><td><b>{delivery.allocatedQuantity ?? delivery.quantity}</b> {delivery.category.toLowerCase()}</td><td>{delivery.deliveredQuantity ?? (delivery.status === 'DELIVERED' ? delivery.quantity : 0)}</td><td><b>{delivery.remainingDeliveryQuantity ?? (delivery.status === 'DELIVERED' ? 0 : delivery.quantity)}</b></td><td><Progress value={(delivery.deliveredQuantity ?? (delivery.status === 'DELIVERED' ? delivery.quantity : 0)) * 100 / (delivery.allocatedQuantity ?? delivery.quantity)} label={`Delivery progress for ${delivery.donor} to ${delivery.ngo}`} /></td><td><span className="place">{delivery.pickupLocality}</span><span className="route-line">→ {delivery.destinationLocality}</span></td><td>{formatDate(delivery.reservedAt)}</td><td><Status value={delivery.status} label={delivery.status === 'RESERVED' ? 'IN TRANSIT' : delivery.status} /></td>{canManage && <td>{delivery.status === 'RESERVED' ? <button className="btn btn-outline btn-sm" disabled={mutating} onClick={() => {
              const operationId = window.crypto.randomUUID();
              open({
                type: 'delivery',
                title: 'Confirm delivered units',
                body: `${delivery.ngo} has received this ${delivery.category.toLowerCase()} allocation in ${delivery.destinationLocality}. Enter the units delivered in this confirmation.`,
                maxQuantity: delivery.remainingDeliveryQuantity ?? delivery.quantity,
                defaultQuantity: delivery.remainingDeliveryQuantity ?? delivery.quantity,
                confirmLabel: 'Confirm delivery',
                action: (quantity) => action(delivery.id, quantity, operationId),
              });
            }}><Check size={14} /> {mutating ? 'Saving…' : 'Confirm units'}</button> : <span className="completed-label"><Check size={14} /> Complete</span>}</td>}</tr>)}</tbody>
          </table>
          {!deliveries.length && <Empty icon={Truck} title="No deliveries yet" sub="Reserve a smart match to start tracking its journey." />}
        </div>
      </section>
      <div className="delivery-note"><PackageCheck size={17} /><span>Each donor allocation can be confirmed separately or in partial quantities. An NGO request is fulfilled only when every requested unit is delivered.</span></div>
    </>
  );
}

function Empty({ icon: Icon, title, sub }) {
  return <div className="empty"><span><Icon size={20} /></span><b>{title}</b><p>{sub}</p></div>;
}

function Modal({ modal, close, submit, extract }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState(categories[0]);
  const [quantity, setQuantity] = useState('');
  const [locality, setLocality] = useState(localities[0]);
  const [urgency, setUrgency] = useState('MEDIUM');
  const [missingFields, setMissingFields] = useState([]);
  const [aiExpanded, setAiExpanded] = useState(false);
  const [aiText, setAiText] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiNotice, setAiNotice] = useState('');
  const aiFilledFields = useRef(new Set());
  const manuallyEditedFields = useRef(new Set());

  function invalidateAiFields() {
    const clear = {
      category: () => setCategory(''),
      quantity: () => setQuantity(''),
      locality: () => setLocality(''),
      urgency: () => setUrgency(''),
    };
    for (const field of aiFilledFields.current) {
      if (!manuallyEditedFields.current.has(field)) clear[field]?.();
    }
    aiFilledFields.current.clear();
    setMissingFields([]);
    setAiNotice('');
  }

  function markManualEdit(field) {
    manuallyEditedFields.current.add(field);
    aiFilledFields.current.delete(field);
    clearMissing(field);
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const completed = await modal.action();
      if (completed) close();
    } catch (requestError) {
      setError(requestError.message || 'The request could not be completed.');
    } finally {
      setBusy(false);
    }
  }

  function clearMissing(field) {
    setMissingFields((current) => current.filter((item) => item !== field));
  }

  async function extractDetails() {
    if (aiBusy || !aiText.trim()) return;
    invalidateAiFields();
    setAiBusy(true);
    setAiError('');
    setAiNotice('');
    try {
      const result = await extract(modal.type, aiText.trim());
      const extracted = {
        category: result.category ?? '',
        quantity: result.quantity == null ? '' : String(result.quantity),
        locality: result.locality ?? '',
        ...(modal.type === 'request' ? { urgency: result.urgency ?? '' } : {}),
      };
      const setters = { category: setCategory, quantity: setQuantity, locality: setLocality, urgency: setUrgency };
      for (const [field, value] of Object.entries(extracted)) {
        if (manuallyEditedFields.current.has(field)) continue;
        setters[field](value);
        if (value !== '') aiFilledFields.current.add(field);
      }
      setMissingFields(result.missingFields ?? []);
      setAiNotice(result.clarificationRequired
        ? 'Please clarify one item category per donation or request, then extract again.'
        : 'Review the extracted fields below and complete any highlighted information before submitting.');
    } catch (requestError) {
      setAiError(requestError.message || 'AI extraction is unavailable. You can enter the form manually.');
    } finally {
      setAiBusy(false);
    }
  }

  async function send(event) {
    event.preventDefault();
    setError('');
    const form = new FormData(event.currentTarget);
    const quantity = Number(form.get('quantity'));
    if (modal.type === 'delivery') {
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > modal.maxQuantity) {
        setError(`Enter a whole number between 1 and ${modal.maxQuantity}.`);
        return;
      }
      setBusy(true);
      try {
        const completed = await modal.action(quantity);
        if (completed) close();
      } catch (requestError) {
        setError(requestError.message || 'The request could not be completed.');
      } finally {
        setBusy(false);
      }
      return;
    }
    const submittedName = String(form.get('name') || '').trim();
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) {
      setError('Enter a whole number between 1 and 10,000.');
      return;
    }
    if (!submittedName || submittedName.length > (modal.type === 'donation' ? 80 : 100)) {
      setError(`Enter a name of at most ${modal.type === 'donation' ? 80 : 100} characters.`);
      return;
    }

    const payload = modal.type === 'donation'
      ? { donor: submittedName, category: form.get('category'), quantity, locality: form.get('locality') }
      : { ngo: submittedName, category: form.get('category'), quantity, locality: form.get('locality'), urgency: form.get('urgency') };

    setBusy(true);
    try {
      await submit(payload);
      close();
    } catch (requestError) {
      setError(requestError.message || 'The request could not be completed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && !aiBusy && close()}>
      <section className={`modal ${modal.type === 'donation' || modal.type === 'request' ? 'modal-ai' : ''}`} role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <button className="icon-btn modal-close" onClick={close} aria-label="Close" disabled={busy || aiBusy}><X size={19} /></button>
        {modal.type === 'confirm' ? (
          <>
            <span className="modal-symbol warning"><AlertCircle size={21} /></span>
            <h2 id="modal-title">{modal.title}</h2>
            <p className="modal-copy">{modal.body}</p>
            {modal.summary && <div className="confirm-summary">{modal.summary.map((row, index) => <div key={`${row.label}-${index}`}><span>{row.label}</span><b>{row.quantity} units</b></div>)}</div>}
            {error && <p className="form-error"><AlertCircle size={15} />{error}</p>}
            <div className="modal-actions"><button className="btn btn-outline" onClick={close} disabled={busy}>Cancel</button><button className="btn btn-danger" onClick={confirm} disabled={busy}>{busy ? 'Saving…' : modal.confirmLabel || 'Confirm'}</button></div>
          </>
        ) : modal.type === 'delivery' ? (
          <>
            <span className="modal-symbol warning"><PackageCheck size={21} /></span>
            <h2 id="modal-title">{modal.title}</h2>
            <p className="modal-copy">{modal.body}</p>
            <form onSubmit={send}>
              <label className="field-label">Units delivered<input name="quantity" type="number" min="1" max={modal.maxQuantity} step="1" defaultValue={modal.defaultQuantity} required /></label>
              {error && <p className="form-error"><AlertCircle size={15} />{error}</p>}
              <div className="modal-actions"><button type="button" className="btn btn-outline" onClick={close} disabled={busy}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : modal.confirmLabel} <Check size={15} /></button></div>
            </form>
          </>
        ) : (
          <>
            <span className={`modal-symbol ${modal.type === 'donation' ? 'give' : 'need'}`}>{modal.type === 'donation' ? <HeartHandshake size={21} /> : <ClipboardList size={21} />}</span>
            <h2 id="modal-title">{modal.type === 'donation' ? 'Add a donation' : 'Create an NGO request'}</h2>
            <p className="modal-copy">{modal.type === 'donation' ? 'Tell the community what you can share.' : 'Let nearby donors know what your community needs.'}</p>
            <form onSubmit={send}>
              <section className="ai-assist" aria-label="AI assisted form filling">
                <button type="button" className="ai-assist-toggle" aria-expanded={aiExpanded} onClick={() => setAiExpanded((value) => !value)}>
                  <span className="ai-sparkle"><Sparkles size={16} /></span><span><b>Fill with AI</b><small>English, Hindi or Hinglish</small></span><ChevronDown className={aiExpanded ? 'expanded' : ''} size={16} />
                </button>
                {aiExpanded && <div className="ai-assist-content">
                  <p>Describe one item and locality. Avoid names, phone numbers, or address details; only recognized form cues are sent for extraction.</p>
                  <div className="ai-examples" aria-label="Example descriptions">
                    {(modal.type === 'donation' ? [
                      ['English donation', 'I want to donate 20 blankets in Gomti Nagar.'],
                      ['Hinglish donation', 'Mere paas 15 kambal hain Chowk mein.'],
                    ] : [
                      ['Hindi request', 'हमें अलीगंज में 30 जैकेट की जरूरत है।'],
                      ['English request', 'Our shelter urgently needs 25 sweaters in Hazratganj.'],
                    ]).map(([label, example]) => <button type="button" key={label} onClick={() => { invalidateAiFields(); setAiText(example); setAiError(''); }}>{label}</button>)}
                  </div>
                  <label className="ai-text-label" htmlFor="ai-description">Short description</label>
                  <textarea id="ai-description" value={aiText} maxLength={500} rows={3} placeholder="Describe the item, quantity and locality…" onChange={(event) => { invalidateAiFields(); setAiText(event.target.value); setAiError(''); }} />
                  <div className="ai-action-row"><small>{aiText.length}/500 characters · No automatic submission</small><button type="button" className="btn btn-primary btn-sm" onClick={extractDetails} disabled={aiBusy || !aiText.trim()}><Sparkles size={14} />{aiBusy ? 'Extracting…' : 'Extract details'}</button></div>
                  {aiBusy && <p className="ai-loading" role="status" aria-live="polite"><span />Reading the description…</p>}
                  {aiError && <p className="ai-error" role="alert"><AlertCircle size={14} />{aiError}</p>}
                  {aiNotice && <p className="ai-notice" role="status">{aiNotice}</p>}
                </div>}
              </section>
              <label className="field-label">{modal.type === 'donation' ? 'Donor display name' : 'NGO / shelter name'}<input name="name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={modal.type === 'donation' ? 80 : 100} placeholder={modal.type === 'donation' ? 'e.g. Asha Verma' : 'e.g. Sahara Community Shelter'} /></label>
              <div className="form-row"><label className={`field-label ${missingFields.includes('category') ? 'ai-missing' : ''}`}>Item category<select name="category" value={category} onChange={(event) => { setCategory(event.target.value); markManualEdit('category'); }} required><option value="">Select a category</option>{categories.map((item) => <option key={item}>{item}</option>)}</select></label><label className={`field-label ${missingFields.includes('quantity') ? 'ai-missing' : ''}`}>Quantity (units)<input name="quantity" type="number" min="1" max="10000" step="1" value={quantity} onChange={(event) => { setQuantity(event.target.value); markManualEdit('quantity'); }} required placeholder="e.g. 12" /></label></div>
              <label className={`field-label ${missingFields.includes('locality') ? 'ai-missing' : ''}`}>Locality<select name="locality" value={locality} onChange={(event) => { setLocality(event.target.value); markManualEdit('locality'); }} required><option value="">Select a locality</option>{localities.map((item) => <option key={item}>{item}</option>)}</select></label>
              {modal.type === 'request' && <label className={`field-label ${missingFields.includes('urgency') ? 'ai-missing' : ''}`}>Urgency<select name="urgency" value={urgency} onChange={(event) => { setUrgency(event.target.value); markManualEdit('urgency'); }} required><option value="">Select urgency</option><option>HIGH</option><option>MEDIUM</option><option>LOW</option></select></label>}
              {error && <p className="form-error"><AlertCircle size={15} />{error}</p>}
              <div className="modal-actions"><button type="button" className="btn btn-outline" onClick={close} disabled={busy}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : modal.type === 'donation' ? 'Add donation' : 'Create request'} <ArrowRight size={15} /></button></div>
            </form>
          </>
        )}
      </section>
    </div>
  );
}

export default App;
