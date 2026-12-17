import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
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
  Menu,
  PackageCheck,
  Plus,
  Search,
  SlidersHorizontal,
  Truck,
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
  getDashboard,
  getDeliveries,
  getDonations,
  getMatches,
  getRequests,
  localities,
  markDelivered,
  reserveMatch,
} from './services/api.js';

const NAV_ITEMS = [
  ['/', 'Overview', LayoutDashboard],
  ['/donations', 'Donations', HeartHandshake],
  ['/requests', 'NGO requests', ClipboardList],
  ['/matches', 'Smart matches', GitCompareArrows],
  ['/deliveries', 'Delivery tracker', Truck],
];

const READERS = {
  dashboard: getDashboard,
  donations: getDonations,
  requests: getRequests,
  matches: getMatches,
  deliveries: getDeliveries,
};

const ALL_DATA_KEYS = Object.keys(READERS);

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function formatToday(options) {
  return new Date().toLocaleDateString('en-IN', options);
}

function App() {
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
    const updates = await Promise.all(keys.map(async (key) => [
      key,
      await READERS[key](markConnected),
    ]));
    setData((current) => ({ ...current, ...Object.fromEntries(updates) }));
    setRefreshIssue(null);
  }, [markConnected]);

  const loadInitial = useCallback(async () => {
    const requestId = ++initialLoadId.current;
    setInitialLoading(true);
    setInitialError('');
    try {
      const values = await Promise.all(ALL_DATA_KEYS.map(async (key) => [
        key,
        await READERS[key](markConnected),
      ]));
      if (requestId === initialLoadId.current) {
        setData(Object.fromEntries(values));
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

  const reserve = (match) => runMutation({
    kind: 'reserve',
    operation: () => reserveMatch(match.donation.id, match.request.id, markConnected),
    refresh: ALL_DATA_KEYS,
    success: 'Donation reserved. Track it in Delivery tracker.',
    conflict: 'That match is no longer available. The latest data has been refreshed.',
  });

  const deliver = (deliveryId) => runMutation({
    kind: 'deliver',
    operation: () => markDelivered(deliveryId, markConnected),
    refresh: ['dashboard', 'donations', 'requests', 'deliveries'],
    success: 'Delivery marked as complete.',
    conflict: 'This delivery has already changed. The latest data has been refreshed.',
  });

  const stats = data?.dashboard?.stats ?? {};
  const matches = data?.matches?.matches ?? [];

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
          {NAV_ITEMS.map(([path, name, Icon]) => (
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
            <div className="avatar">WL</div>
            <div><b>Community coordinator</b><small>WarmLink workspace</small></div>
            <span className="online-dot" />
          </div>
        </div>
      </aside>
      {mobile && <div className="scrim" onClick={() => setMobile(false)} />}

      <main className="main">
        <header className="topbar">
          <button className="icon-btn mobile-menu" onClick={() => setMobile(true)} aria-label="Open menu"><Menu /></button>
          <div className="crumb">Lucknow <span>/</span> <b>{NAV_ITEMS.find((item) => item[0] === location.pathname)?.[1] || 'Overview'}</b></div>
          <div className="top-right">
            {connected && <span className="connected-tag"><span /> AWS CONNECTED</span>}
            <span className="today"><CalendarDays size={15} />{formatToday({ weekday: 'short', day: 'numeric', month: 'short' })}</span>
            <div className="avatar top-avatar">WL</div>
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
            <Route path="/" element={<Overview dashboard={data.dashboard} requests={data.requests?.requests ?? []} open={setModal} />} />
            <Route path="/donations" element={<Donations donations={data.donations?.donations ?? []} open={setModal} />} />
            <Route path="/requests" element={<Requests requests={data.requests?.requests ?? []} open={setModal} />} />
            <Route path="/matches" element={<Matches matches={matches} open={setModal} mutating={mutation === 'reserve'} action={reserve} />} />
            <Route path="/deliveries" element={<Deliveries deliveries={data.deliveries?.deliveries ?? []} open={setModal} mutating={mutation === 'deliver'} action={deliver} />} />
          </Routes>
          <footer>
            WarmLink <span>•</span> Built for community winter response
            <span className="footer-right">Fictional sample data · Lucknow, India</span>
          </footer>
        </div>
      </main>

      {modal && <Modal modal={modal} close={() => setModal(null)} submit={submitForm} />}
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

function Overview({ dashboard, requests, open }) {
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

  return (
    <>
      <Heading
        eyebrow={`${formatToday({ weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase()} · LUCKNOW`}
        title={`${greeting}, community.`}
        sub="Here’s how warmth is moving through Lucknow today."
        action={<button className="btn btn-primary" onClick={() => open({ type: 'donation' })}><Plus size={17} /> Add donation</button>}
      />
      <section className="stat-grid">
        <Stat label="Available to give" value={stats.availableDonationUnits} unit="units" hint="Across 6 localities" icon={HeartHandshake} tone="green" />
        <Stat label="Still needed" value={stats.outstandingRequestedUnits} unit="units" hint={`${requests.filter((request) => request.status === 'OPEN').length} open NGO requests`} icon={ClipboardList} tone="orange" />
        <Stat label="Reserved for delivery" value={stats.reservedUnits} unit="units" hint="On the way to a shelter" icon={Truck} tone="blue" />
        <Stat label="Delivered" value={stats.deliveredUnits} unit="units" hint="Warmth, hand to hand" icon={PackageCheck} tone="gold" />
      </section>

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

        <section className="panel urgent-panel">
          <div className="panel-heading"><div><h2>Needs attention</h2><p>High urgency, still looking for warmth</p></div><span className="urgent-total">{urgent.length} open</span></div>
          {urgent.length ? urgent.slice(0, 3).map((request) => (
            <div className="urgent-row" key={request.id}>
              <span className="urgent-symbol"><AlertCircle size={17} /></span>
              <div className="urgent-info"><b>{request.ngo}</b><span>{request.quantity} {request.category.toLowerCase()} · {request.locality}</span></div>
              <ArrowUpRight size={15} className="muted" />
            </div>
          )) : <Empty icon={Check} title="No urgent needs" sub="All high priority needs are covered." />}
          <NavLink className="text-link" to="/requests">View all NGO requests <ArrowRight size={15} /></NavLink>
        </section>
      </div>

      <div className="overview-grid lower-grid">
        <section className="panel activity-panel">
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
        </section>
        <section className="panel quick-panel">
          <div className="panel-heading"><div><h2>Make a difference</h2><p>Connect what you can give with what’s needed</p></div></div>
          <div className="quick-cards">
            <button onClick={() => open({ type: 'donation' })}><span className="quick-icon q-green"><HeartHandshake size={19} /></span><b>Give essentials</b><small>Share a donation</small><ArrowUpRight size={16} className="quick-arrow" /></button>
            <button onClick={() => open({ type: 'request' })}><span className="quick-icon q-orange"><ClipboardList size={19} /></span><b>Request support</b><small>For an NGO or shelter</small><ArrowUpRight size={16} className="quick-arrow" /></button>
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
        <TableHeader title="All donations" sub={`${donations.length} contributions in the network`} button="Add donation" onClick={() => open({ type: 'donation' })} />
        <div className="toolbar">
          <label className="search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search donors, items or localities" /></label>
          <label className="filter"><SlidersHorizontal size={15} /><select value={filter} onChange={(event) => setFilter(event.target.value)}><option>All</option><option>AVAILABLE</option><option>RESERVED</option><option>DELIVERED</option></select></label>
        </div>
        <div className="table-scroll">
          <table><thead><tr><th>DONOR</th><th>ITEM</th><th>QUANTITY</th><th>LOCALITY</th><th>DATE ADDED</th><th>STATUS</th></tr></thead>
            <tbody>{rows.map((donation) => <tr key={donation.id}><td><span className="person"><span className="table-avatar">{donation.donor.split(' ').map((part) => part[0]).slice(0, 2).join('')}</span><b>{donation.donor}</b></span></td><td>{donation.category}</td><td><b>{donation.quantity}</b> units</td><td><span className="place"><MapPin size={14} />{donation.locality}</span></td><td>{formatDate(donation.createdAt)}</td><td><Status value={donation.status} /></td></tr>)}</tbody>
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
  const openCount = requests.filter((request) => request.status === 'OPEN').length;

  return (
    <>
      <Heading eyebrow="NEEDS FROM THE FIELD" title="NGO requests" sub="Clear, local needs help the community respond with care." action={<button className="btn btn-primary" onClick={() => open({ type: 'request' })}><Plus size={17} /> New request</button>} />
      <section className="panel table-panel">
        <div className="table-heading"><div><h2>Community needs</h2><p>{openCount} open requests · {requests.length} total</p></div></div>
        <div className="toolbar"><span className="filter-label"><SlidersHorizontal size={15} /> Filter by</span><Filter value={category} set={setCategory} options={['All', ...categories]} /><Filter value={locality} set={setLocality} options={['All', ...localities]} title="Localities" /><Filter value={urgency} set={setUrgency} options={['All', 'HIGH', 'MEDIUM', 'LOW']} title="Urgency" /></div>
        <div className="table-scroll">
          <table><thead><tr><th>NGO / SHELTER</th><th>NEED</th><th>QUANTITY</th><th>LOCALITY</th><th>URGENCY</th><th>STATUS</th></tr></thead>
            <tbody>{rows.map((request) => <tr key={request.id}><td><span className="person"><span className="table-avatar ngo-avatar">{request.ngo.split(' ').map((part) => part[0]).slice(0, 2).join('')}</span><b>{request.ngo}</b></span></td><td>{request.category}</td><td><b>{request.quantity}</b> units</td><td><span className="place"><MapPin size={14} />{request.locality}</span></td><td><span className={`urgency ${request.urgency.toLowerCase()}`}><i />{request.urgency}</span></td><td><Status value={request.status} /></td></tr>)}</tbody>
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
  return (
    <>
      <Heading eyebrow="RULE-BASED RECOMMENDATIONS" title="Smart matches" sub="Thoughtful pairings based on urgency, quantity and locality." />
      <div className="match-callout"><div className="callout-icon"><GitCompareArrows size={21} /></div><div><b>How matching works</b><p>Available donations are paired to open requests by category and quantity. High urgency and nearby localities rise to the top.</p></div><span className="match-count">{matches.length} compatible {matches.length === 1 ? 'match' : 'matches'}</span></div>
      {matches.length ? (
        <div className="match-grid">
          {matches.map((match, index) => {
            const { donation, request } = match;
            return (
              <article className="panel match-card" key={`${donation.id}${request.id}`}>
                <div className="match-card-top"><span className="match-index">RECOMMENDATION {String(index + 1).padStart(2, '0')}</span><span className={`urgency ${request.urgency.toLowerCase()}`}><i />{request.urgency}</span></div>
                <div className="match-pair">
                  <div className="pair-side"><span className="pair-label">DONATION</span><b>{donation.donor}</b><span>{donation.quantity} {donation.category.toLowerCase()}</span><small><MapPin size={13} />{donation.locality}</small></div>
                  <span className="pair-arrow"><ArrowRight size={17} /></span>
                  <div className="pair-side"><span className="pair-label">REQUEST</span><b>{request.ngo}</b><span>{match.allocatedQuantity} {request.category.toLowerCase()}</span><small><MapPin size={13} />{request.locality}</small></div>
                </div>
                <div className="reason-list">{match.explanations.map((reason) => <span key={reason}><Check size={14} />{reason}</span>)}</div>
                <div className="match-footer">
                  <span className="surplus">{match.surplusQuantity === 0 ? 'Exact fit' : `${match.surplusQuantity} surplus units remain`}</span>
                  <button className="btn btn-primary btn-sm" disabled={mutating} onClick={() => open({
                    type: 'confirm',
                    title: 'Reserve this donation?',
                    body: `${donation.donor}’s ${donation.category.toLowerCase()} donation will be reserved for ${request.ngo}. This donation and request will leave the available matches.`,
                    confirmLabel: 'Reserve donation',
                    action: () => action(match),
                  })}>{mutating ? 'Reserving…' : 'Reserve donation'} <ArrowRight size={15} /></button>
                </div>
              </article>
            );
          })}
        </div>
      ) : <section className="panel empty-panel"><Empty icon={GitCompareArrows} title="No compatible matches yet" sub="New donations and NGO requests will appear here when category and quantity line up." /></section>}
    </>
  );
}

function Deliveries({ deliveries, action, open, mutating }) {
  const inTransit = deliveries.filter((delivery) => delivery.status === 'RESERVED').length;
  const completed = deliveries.filter((delivery) => delivery.status === 'DELIVERED').length;
  return (
    <>
      <Heading eyebrow="FROM PICKUP TO WARM HANDS" title="Delivery tracker" sub="Keep every reserved donation moving toward the people who need it." />
      <section className="panel table-panel">
        <div className="table-heading"><div><h2>Deliveries</h2><p>{inTransit} in transit · {completed} completed</p></div><div className="delivery-legend"><span><i className="legend-dot transit" />In transit</span><span><i className="legend-dot done" />Delivered</span></div></div>
        <div className="table-scroll">
          <table><thead><tr><th>DONOR → NGO</th><th>ITEM</th><th>ROUTE</th><th>RESERVED</th><th>STATUS</th><th>ACTION</th></tr></thead>
            <tbody>{deliveries.map((delivery) => <tr key={delivery.id}><td><div className="route-people"><b>{delivery.donor}</b><ArrowRight size={13} /><b>{delivery.ngo}</b></div></td><td><b>{delivery.quantity}</b> {delivery.category.toLowerCase()}</td><td><span className="place">{delivery.pickupLocality}</span><span className="route-line">→ {delivery.destinationLocality}</span></td><td>{formatDate(delivery.reservedAt)}</td><td><Status value={delivery.status} label={delivery.status === 'RESERVED' ? 'IN TRANSIT' : delivery.status} /></td><td>{delivery.status === 'RESERVED' ? <button className="btn btn-outline btn-sm" disabled={mutating} onClick={() => open({
              type: 'confirm',
              title: 'Mark this delivery complete?',
              body: `Confirm that ${delivery.quantity} ${delivery.category.toLowerCase()} have reached ${delivery.ngo} in ${delivery.destinationLocality}. This will fulfill the request and update totals.`,
              confirmLabel: 'Mark delivered',
              action: () => action(delivery.id),
            })}><Check size={14} /> {mutating ? 'Saving…' : 'Mark delivered'}</button> : <span className="completed-label"><Check size={14} /> Complete</span>}</td></tr>)}</tbody>
          </table>
          {!deliveries.length && <Empty icon={Truck} title="No deliveries yet" sub="Reserve a smart match to start tracking its journey." />}
        </div>
      </section>
      <div className="delivery-note"><PackageCheck size={17} /><span>Marking a delivery complete updates the donation, fulfills the NGO request and refreshes dashboard totals.</span></div>
    </>
  );
}

function Empty({ icon: Icon, title, sub }) {
  return <div className="empty"><span><Icon size={20} /></span><b>{title}</b><p>{sub}</p></div>;
}

function Modal({ modal, close, submit }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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

  async function send(event) {
    event.preventDefault();
    setError('');
    const form = new FormData(event.currentTarget);
    const quantity = Number(form.get('quantity'));
    const name = String(form.get('name') || '').trim();
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) {
      setError('Enter a whole number between 1 and 10,000.');
      return;
    }
    if (!name || name.length > (modal.type === 'donation' ? 80 : 100)) {
      setError(`Enter a name of at most ${modal.type === 'donation' ? 80 : 100} characters.`);
      return;
    }

    const payload = modal.type === 'donation'
      ? { donor: name, category: form.get('category'), quantity, locality: form.get('locality') }
      : { ngo: name, category: form.get('category'), quantity, locality: form.get('locality'), urgency: form.get('urgency') };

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
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && close()}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <button className="icon-btn modal-close" onClick={close} aria-label="Close" disabled={busy}><X size={19} /></button>
        {modal.type === 'confirm' ? (
          <>
            <span className="modal-symbol warning"><AlertCircle size={21} /></span>
            <h2 id="modal-title">{modal.title}</h2>
            <p className="modal-copy">{modal.body}</p>
            {error && <p className="form-error"><AlertCircle size={15} />{error}</p>}
            <div className="modal-actions"><button className="btn btn-outline" onClick={close} disabled={busy}>Cancel</button><button className="btn btn-danger" onClick={confirm} disabled={busy}>{busy ? 'Saving…' : modal.confirmLabel || 'Confirm'}</button></div>
          </>
        ) : (
          <>
            <span className={`modal-symbol ${modal.type === 'donation' ? 'give' : 'need'}`}>{modal.type === 'donation' ? <HeartHandshake size={21} /> : <ClipboardList size={21} />}</span>
            <h2 id="modal-title">{modal.type === 'donation' ? 'Add a donation' : 'Create an NGO request'}</h2>
            <p className="modal-copy">{modal.type === 'donation' ? 'Tell the community what you can share.' : 'Let nearby donors know what your community needs.'}</p>
            <form onSubmit={send}>
              <label className="field-label">{modal.type === 'donation' ? 'Donor display name' : 'NGO / shelter name'}<input name="name" required maxLength={modal.type === 'donation' ? 80 : 100} placeholder={modal.type === 'donation' ? 'e.g. Asha Verma' : 'e.g. Sahara Community Shelter'} /></label>
              <div className="form-row"><label className="field-label">Item category<select name="category" required>{categories.map((category) => <option key={category}>{category}</option>)}</select></label><label className="field-label">Quantity (units)<input name="quantity" type="number" min="1" max="10000" step="1" required placeholder="e.g. 12" /></label></div>
              <label className="field-label">Locality<select name="locality" required>{localities.map((locality) => <option key={locality}>{locality}</option>)}</select></label>
              {modal.type === 'request' && <label className="field-label">Urgency<select name="urgency" defaultValue="MEDIUM"><option>HIGH</option><option>MEDIUM</option><option>LOW</option></select></label>}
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
