
import React, { Suspense, lazy, useState, useEffect, useCallback, useRef } from 'react';
import EntryScreen from './components/EntryScreen';
import LoginScreen from './components/LoginScreen';
import { User, UserRole, Order, Customer } from './types';
import { dataService } from './services/dataService';

const Dashboard = lazy(() => import('./components/Dashboard'));
const InventoryModule = lazy(() => import('./components/InventoryModule').then((m) => ({ default: m.InventoryModule })));
const CustomerModule = lazy(() => import('./components/CustomerModule').then((m) => ({ default: m.CustomerModule })));
const ReminderModule = lazy(() => import('./components/ReminderModule').then((m) => ({ default: m.ReminderModule })));
const OrderModule = lazy(() => import('./components/OrderModule').then((m) => ({ default: m.OrderModule })));
const StaffModule = lazy(() => import('./components/StaffModule').then((m) => ({ default: m.StaffModule })));
const CustomerPortal = lazy(() => import('./components/CustomerPortal').then((m) => ({ default: m.CustomerPortal })));
const TransactionsModule = lazy(() => import('./components/TransactionsModule').then((m) => ({ default: m.TransactionsModule })));

type AppState = 'ENTRY' | 'MAIN' | 'TRACK_ORDER' | 'LOGIN';
type NavSnapshot = {
  appState: AppState;
  activeTab?: string;
  targetLoginRole?: UserRole | 'CUSTOMER';
  initialPhone?: string;
  initialOrderRef?: string;
  trackedOrderNumber?: string;
};

const NAV_STATE_KEY = '__optillio_nav_v1__';

const ScreenLoader: React.FC = () => (
  <div className="flex min-h-[40vh] items-center justify-center px-6">
    <div className="rounded-[28px] border border-slate-200 bg-white px-6 py-5 text-center shadow-sm">
      <p className="text-[11px] font-black uppercase tracking-[0.18em] text-slate-400">Loading workspace...</p>
    </div>
  </div>
);

type WorkspaceContentProps = {
  activeTab: string;
  user: User;
  setBackAction: React.Dispatch<React.SetStateAction<(() => void) | null>>;
  preselectedCustomer: Customer | null;
  onInitializeOrder: (customer: Customer) => void;
  onOrderFinished: () => void;
};

const LensRecommendation: React.FC = () => {
  const lensAppUrl = 'https://ai.studio/apps/736e45c5-f5a1-44f3-aa0c-9fbd8f97c740';

  return (
    <section className="flex min-h-[70dvh] items-center justify-center rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
      <div className="w-full max-w-xl text-center">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#41436a] text-white" aria-hidden="true">
          <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.5 12s3.2-5.5 9.5-5.5 9.5 5.5 9.5 5.5-3.2 5.5-9.5 5.5S2.5 12 2.5 12Z" />
            <circle cx="12" cy="12" r="2.5" />
          </svg>
        </div>
        <p className="text-[11px] font-black uppercase tracking-[0.18em] text-[#8b8ea9]">OPTILLIO tool</p>
        <h2 className="mt-2 text-2xl font-black uppercase tracking-tight text-slate-900">Lens Recommendation</h2>
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-slate-600">
          Open the lens recommendation app in its own full browser tab. The AI Studio app does not allow itself to be embedded inside OPTILLIO.
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <a href={lensAppUrl} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-[#41436a] px-5 py-3 text-xs font-black uppercase tracking-wide text-white shadow-sm transition hover:bg-[#343653] focus:outline-none focus:ring-2 focus:ring-[#41436a] focus:ring-offset-2">
            Launch lens app
          </a>
          <a href={lensAppUrl} className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-xs font-black uppercase tracking-wide text-slate-700 transition hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-slate-400 focus:ring-offset-2">
            Open in this tab
          </a>
        </div>
      </div>
    </section>
  );
};

// Keep the loaded workspace insulated from lightweight app-shell updates such
// as profile input. This avoids reconciling large lists while a modal is used.
const WorkspaceContent = React.memo(({
  activeTab,
  user,
  setBackAction,
  preselectedCustomer,
  onInitializeOrder,
  onOrderFinished,
}: WorkspaceContentProps) => {
  switch (activeTab) {
    case 'dashboard': return <Dashboard user={user} />;
    case 'staff': return <StaffModule user={user} setBackAction={setBackAction} />;
    case 'inventory': return <InventoryModule user={user} setBackAction={setBackAction} />;
    case 'orders':
      return <OrderModule user={user} setBackAction={setBackAction} preselectedCustomer={preselectedCustomer} onOrderFinished={onOrderFinished} />;
    case 'transactions':
      return user.role === UserRole.STAFF ? <Dashboard user={user} /> : <TransactionsModule user={user} />;
    case 'customers':
      return <CustomerModule user={user} setBackAction={setBackAction} onInitializeOrder={onInitializeOrder} />;
    case 'reminders': return <ReminderModule user={user} setBackAction={setBackAction} />;
    case 'lens-recommendation': return <LensRecommendation />;
    case 'eye-care':
      return <CustomerModule user={user} setBackAction={setBackAction} mode="eyeCare" onInitializeOrder={onInitializeOrder} />;
    default: return <Dashboard user={user} />;
  }
});

const App: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [appState, setAppState] = useState<AppState>('ENTRY');
  const [targetLoginRole, setTargetLoginRole] = useState<UserRole | 'CUSTOMER'>(UserRole.STAFF);
  const [initialPhone, setInitialPhone] = useState('');
  const [initialOrderRef, setInitialOrderRef] = useState('');
  const [activeTab, setActiveTab] = useState('dashboard');
  const [backAction, setBackAction] = useState<(() => void) | null>(null);
  const [trackedOrder, setTrackedOrder] = useState<Order | null>(null);
  const [preselectedCustomer, setPreselectedCustomer] = useState<Customer | null>(null);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState({ name: '', phone: '' });

  const appStateRef = useRef(appState);
  const activeTabRef = useRef(activeTab);
  const targetLoginRoleRef = useRef(targetLoginRole);
  const initialPhoneRef = useRef(initialPhone);
  const initialOrderRefRef = useRef(initialOrderRef);
  const trackedOrderRef = useRef<Order | null>(trackedOrder);
  const backActionRef = useRef<(() => void) | null>(backAction);
  const skipNextPushRef = useRef(false);
  const historyInitializedRef = useRef(false);

  useEffect(() => { appStateRef.current = appState; }, [appState]);
  useEffect(() => { activeTabRef.current = activeTab; }, [activeTab]);
  useEffect(() => { targetLoginRoleRef.current = targetLoginRole; }, [targetLoginRole]);
  useEffect(() => { initialPhoneRef.current = initialPhone; }, [initialPhone]);
  useEffect(() => { initialOrderRefRef.current = initialOrderRef; }, [initialOrderRef]);
  useEffect(() => { trackedOrderRef.current = trackedOrder; }, [trackedOrder]);
  useEffect(() => { backActionRef.current = backAction; }, [backAction]);

  const buildNavSnapshot = useCallback((): NavSnapshot => ({
    appState: appStateRef.current,
    activeTab: activeTabRef.current,
    targetLoginRole: targetLoginRoleRef.current,
    initialPhone: initialPhoneRef.current,
    initialOrderRef: initialOrderRefRef.current,
    trackedOrderNumber: trackedOrderRef.current?.orderNumber
  }), []);

  const applyNavSnapshot = useCallback(async (snapshot: NavSnapshot) => {
    if (snapshot.appState === 'TRACK_ORDER') {
      if (snapshot.trackedOrderNumber) {
        const sameOrder = trackedOrderRef.current?.orderNumber === snapshot.trackedOrderNumber;
        const order = sameOrder ? trackedOrderRef.current : await dataService.getOrderByNumber(snapshot.trackedOrderNumber);
        if (order) {
          setTrackedOrder(order);
          setTargetLoginRole('CUSTOMER');
          setInitialPhone(order.customerPhone || snapshot.initialPhone || '');
          setInitialOrderRef((order.orderNumber || '').slice(-6));
          setAppState('TRACK_ORDER');
          return;
        }
      }
      setTargetLoginRole('CUSTOMER');
      setInitialPhone(snapshot.initialPhone || '');
      setInitialOrderRef(snapshot.initialOrderRef || '');
      setAppState('LOGIN');
      return;
    }

    if (snapshot.appState === 'MAIN') {
      setAppState('MAIN');
      setActiveTab(snapshot.activeTab || 'dashboard');
      return;
    }

    if (snapshot.appState === 'LOGIN') {
      setTargetLoginRole(snapshot.targetLoginRole || UserRole.STAFF);
      setInitialPhone(snapshot.initialPhone || '');
      setInitialOrderRef(snapshot.initialOrderRef || '');
      setTrackedOrder(null);
      setAppState('LOGIN');
      return;
    }

    setTrackedOrder(null);
    setAppState('ENTRY');
  }, []);

  useEffect(() => {
    dataService.initialize();

    const checkHash = () => {
      const hash = window.location.hash;
      if (hash.startsWith('#/order/')) {
        const orderNo = hash.split('/order/')[1];
        dataService.getOrderByNumber(orderNo).then(order => {
          if (order) {
            setTrackedOrder(order);
            setTargetLoginRole('CUSTOMER');
            setInitialPhone(order.customerPhone || '');
            setInitialOrderRef((order.orderNumber || '').slice(-6));
            setAppState('TRACK_ORDER');
          }
        });
      } else if (hash.startsWith('#/login/customer')) {
        const [routePart, queryPart] = hash.split('?');
        const routeSegments = routePart.split('/');
        const pathPhone = routeSegments[3] ? decodeURIComponent(routeSegments[3]) : '';
        const pathRef = routeSegments[4] ? decodeURIComponent(routeSegments[4]) : '';

        let phone = pathPhone;
        let ref = pathRef;
        let exactOrderNumber = '';

        if (queryPart) {
          const params = new URLSearchParams(queryPart);
          phone = params.get('phone') || phone;
          exactOrderNumber =
            params.get('orderNumber') ||
            params.get('order_number') ||
            params.get('orderNo') ||
            '';
          ref =
            exactOrderNumber ||
            params.get('ref') ||
            params.get('orderRef') ||
            params.get('order') ||
            params.get('orderNo') ||
            ref;
        }

        if (phone) setInitialPhone(phone);
        if (ref) {
          const normalizedRef = exactOrderNumber
            ? ref.trim()
            : ref.replace(/\D/g, '').slice(-6);
          setInitialOrderRef(normalizedRef);
        }
        setTargetLoginRole('CUSTOMER');
        setAppState('LOGIN');
      }
    };

    window.addEventListener('hashchange', checkHash);
    checkHash();
    return () => window.removeEventListener('hashchange', checkHash);
  }, []);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const nestedBack = backActionRef.current;
      if (nestedBack) {
        nestedBack();
        window.history.pushState({ [NAV_STATE_KEY]: buildNavSnapshot() }, '');
        return;
      }

      const snapshot = event.state?.[NAV_STATE_KEY] as NavSnapshot | undefined;
      if (snapshot) {
        skipNextPushRef.current = true;
        void applyNavSnapshot(snapshot);
        return;
      }

      if (appStateRef.current === 'MAIN' && activeTabRef.current !== 'dashboard') {
        skipNextPushRef.current = true;
        setActiveTab('dashboard');
        return;
      }

      if (appStateRef.current === 'TRACK_ORDER') {
        skipNextPushRef.current = true;
        setTargetLoginRole('CUSTOMER');
        setInitialPhone(trackedOrderRef.current?.customerPhone || '');
        setInitialOrderRef((trackedOrderRef.current?.orderNumber || '').slice(-6));
        setAppState('LOGIN');
        return;
      }

      if (appStateRef.current === 'LOGIN') {
        skipNextPushRef.current = true;
        setAppState('ENTRY');
        return;
      }

      // Keep users inside app shell instead of closing the webview/page abruptly.
      window.history.pushState({ [NAV_STATE_KEY]: buildNavSnapshot() }, '');
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [applyNavSnapshot, buildNavSnapshot]);

  const navSignature = `${appState}|${activeTab}|${targetLoginRole}|${initialPhone}|${initialOrderRef}|${trackedOrder?.orderNumber || ''}`;
  useEffect(() => {
    const snapshot = buildNavSnapshot();
    if (!historyInitializedRef.current) {
      window.history.replaceState({ [NAV_STATE_KEY]: snapshot }, '');
      historyInitializedRef.current = true;
      return;
    }
    if (skipNextPushRef.current) {
      skipNextPushRef.current = false;
      window.history.replaceState({ [NAV_STATE_KEY]: snapshot }, '');
      return;
    }
    window.history.pushState({ [NAV_STATE_KEY]: snapshot }, '');
  }, [buildNavSnapshot, navSignature]);

  const handleOpenLogin = (role: UserRole | 'CUSTOMER') => {
    setInitialPhone('');
    setInitialOrderRef('');
    setTargetLoginRole(role);
    setAppState('LOGIN');
  };

  const handleLoginSuccess = async (user: User, order?: Order) => {
    setCurrentUser(user);

    if (targetLoginRole === 'CUSTOMER') {
      if (order) {
        setTrackedOrder(order);
        setAppState('TRACK_ORDER');
      } else {
        alert("Verification failed. Please re-check your order reference.");
        setAppState('ENTRY');
      }
    } else {
      setAppState('MAIN');
      setActiveTab('dashboard');
    }
  };

  const handleLogout = () => {
    setCurrentUser(null);
    setTrackedOrder(null);
    setInitialPhone('');
    setInitialOrderRef('');
    setAppState('ENTRY');
    window.location.hash = '';
  };

  const handleInitializeOrder = useCallback((customer: Customer) => {
    setPreselectedCustomer(customer);
    setActiveTab('orders');
  }, []);

  const handleOrderFinished = useCallback(() => {
    setPreselectedCustomer(null);
  }, []);

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    
    try {
      const nextName = profileDraft.name.trim();
      const nextPhone = profileDraft.phone.trim();
      const res = await dataService.updateStaff(currentUser.user_id, nextName, nextPhone, currentUser.role);
      if (res.success) {
        setCurrentUser({ ...currentUser, name: nextName, phone: nextPhone });
        setIsProfileOpen(false);
        alert("Profile updated successfully. Please use your new phone number for next login.");
      } else {
        alert(res.message);
      }
    } catch (err) {
      alert("Failed to sync profile updates.");
    }
  };

  if (appState === 'TRACK_ORDER' && trackedOrder) {
    return (
      <Suspense fallback={<ScreenLoader />}>
        <CustomerPortal
          initialOrder={trackedOrder}
          onExit={() => {
            if (window.history.length > 1) {
              window.history.back();
            } else {
              setTargetLoginRole('CUSTOMER');
              setInitialPhone(trackedOrder.customerPhone || '');
              setInitialOrderRef((trackedOrder.orderNumber || '').slice(-6));
              setAppState('LOGIN');
            }
          }}
        />
      </Suspense>
    );
  }

  if (appState === 'LOGIN') {
    return (
      <LoginScreen 
        targetRole={targetLoginRole}
        onLoginSuccess={handleLoginSuccess} 
        onBack={() => {
          if (window.history.length > 1) window.history.back();
          else setAppState('ENTRY');
        }}
        initialPhone={initialPhone}
        initialOrderRef={initialOrderRef}
      />
    );
  }

  if (appState === 'ENTRY') {
    return (
      <EntryScreen 
        onSelectAdmin={() => handleOpenLogin(UserRole.ADMIN)} 
        onSelectStaff={() => handleOpenLogin(UserRole.STAFF)} 
        onSelectCustomer={() => handleOpenLogin('CUSTOMER')}
        onGoToLogin={() => handleOpenLogin(UserRole.STAFF)}
        onGoToSetup={() => {}} 
      />
    );
  }

  if (!currentUser || appState !== 'MAIN') return null;

  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: 'M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF] },
    { id: 'staff', label: 'Staff', icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN] },
    { id: 'inventory', label: 'Inventory', icon: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF] },
    { id: 'orders', label: 'Orders', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF] },
    { id: 'transactions', label: 'Transactions', icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN] },
    { id: 'eye-care', label: 'Eye Care', icon: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF] },
    { id: 'customers', label: 'Customers', icon: 'M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF] },
    { id: 'reminders', label: 'Reminders', icon: 'M9 11h6M9 15h6M7 3h10a2 2 0 012 2v16l-7-4-7 4V5a2 2 0 012-2z', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF] },
    { id: 'lens-recommendation', label: 'Lens Recommendation', icon: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zm10-3a3 3 0 100 6 3 3 0 000-6z', roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF] }
  ];

  const filteredNav = navItems.filter(item => item.roles.includes(currentUser.role));
  const activeLabel = filteredNav.find(item => item.id === activeTab)?.label || activeTab;

  return (
    <div className="min-h-[100dvh] md:h-[100dvh] bg-slate-50 flex flex-col md:flex-row overflow-x-hidden">
      {/* Sidebar / Top Nav */}
      <nav className="sticky top-0 w-full md:w-20 lg:w-64 md:h-[100dvh] bg-[#1e3a8a] text-white flex flex-row md:flex-col shrink-0 z-50">
        <div className="p-4 lg:p-6 hidden md:block">
          <div className="flex items-center gap-3">
             <div className="w-8 h-8 lg:w-10 lg:h-10 shrink-0">
                <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full">
                  <circle cx="50" cy="50" r="50" fill="white"/><circle cx="34" cy="40" r="11" stroke="#1e3a8a" strokeWidth="5"/><circle cx="66" cy="40" r="11" stroke="#1e3a8a" strokeWidth="5"/><path d="M45 40C48 38 52 38 55 40" stroke="#1e3a8a" strokeWidth="5" strokeLinecap="round"/><text x="50" y="78" textAnchor="middle" fill="#1e3a8a" fontFamily="Inter" fontWeight="900" fontSize="15" fontStyle="italic">OPTILLIO</text>
                </svg>
             </div>
             <div className="hidden lg:block overflow-hidden">
                <p className="font-black text-sm uppercase italic truncate">OPTILLIO</p>
                <p className="text-[8px] font-bold text-blue-200 uppercase tracking-widest truncate">{currentUser.store_name}</p>
             </div>
          </div>
        </div>

        <div className="flex-1 flex flex-row md:flex-col md:pt-4 overflow-x-auto no-scrollbar md:overflow-visible">
          {filteredNav.map(item => (
            <button
              key={item.id}
              onClick={() => { setActiveTab(item.id); }}
              className={`flex-1 md:flex-none flex flex-col lg:flex-row items-center gap-1 lg:gap-4 px-4 py-3 lg:px-6 lg:py-4 transition-all relative ${activeTab === item.id ? 'bg-white text-[#1e3a8a] font-black' : 'text-blue-100 hover:bg-white/10 opacity-60 hover:opacity-100'}`}
            >
              <svg className="w-5 h-5 lg:w-6 lg:h-6 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d={item.icon} /></svg>
              <span className="text-[9px] lg:text-xs font-black uppercase tracking-widest italic">{item.label}</span>
              {activeTab === item.id && <div className="hidden lg:block absolute right-0 top-1/2 -translate-y-1/2 w-1.5 h-8 bg-[#1e3a8a] rounded-l-full"></div>}
            </button>
          ))}
        </div>

        <button 
          onClick={handleLogout}
          className="p-4 lg:p-6 text-blue-200 hover:text-white flex items-center gap-4 transition-all opacity-60 hover:opacity-100"
        >
          <svg className="w-5 h-5 lg:w-6 lg:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
          <span className="hidden lg:block text-xs font-black uppercase tracking-widest italic">Sign Out</span>
        </button>
      </nav>

      {/* Main Container */}
      <main className="flex-1 flex flex-col min-w-0 min-h-0 relative">
        {/* Header Bar */}
        <header className="h-16 lg:h-20 bg-white border-b border-slate-200 flex items-center justify-between gap-3 px-4 sm:px-6 lg:px-10 shrink-0">
          <div className="flex min-w-0 items-center gap-4">
             {backAction && (
                <button onClick={() => backAction()} className="p-2 -ml-2 text-slate-400 hover:text-[#1e3a8a] transition-colors"><svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15 19l-7-7 7-7" /></svg></button>
             )}
              <h2 className="truncate text-sm lg:text-base font-black text-slate-900 uppercase italic tracking-widest">
                 {activeLabel} <span className="text-slate-300 mx-2 text-[10px]">-</span> <span className="hidden sm:inline text-[10px] text-slate-400 font-bold">{currentUser.name}</span>
             </h2>
          </div>
          
          <div className="flex items-center gap-3">
             <button 
               onClick={() => {
                 setProfileDraft({ name: currentUser.name, phone: currentUser.phone });
                 setIsProfileOpen(true);
               }}
               className="w-8 h-8 lg:w-10 lg:h-10 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center text-[#1e3a8a] font-black italic text-xs uppercase shadow-sm hover:border-[#1e3a8a] transition-all"
             >
                {currentUser.name.charAt(0)}
             </button>
          </div>
        </header>

        {/* Dynamic Content */}
        <div className={`flex-1 min-h-0 overflow-visible md:overflow-y-auto no-scrollbar scroll-smooth ${activeTab === 'lens-recommendation' ? 'p-2 sm:p-3 lg:p-4' : 'p-4 sm:p-6 lg:p-10'}`}>
          <Suspense fallback={<ScreenLoader />}>
            <WorkspaceContent
              activeTab={activeTab}
              user={currentUser}
              setBackAction={setBackAction}
              preselectedCustomer={preselectedCustomer}
              onInitializeOrder={handleInitializeOrder}
              onOrderFinished={handleOrderFinished}
            />
          </Suspense>
        </div>
      </main>

      {/* Profile Settings Modal */}
      {isProfileOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[200] flex items-center justify-center p-4">
          <div className="bg-white rounded-[40px] w-full max-w-lg shadow-2xl overflow-hidden animate-in zoom-in duration-300">
            <div className="p-8 border-b border-slate-50 bg-[#1e3a8a] text-white flex justify-between items-center">
              <div>
                <h2 className="text-2xl font-black italic uppercase leading-none">Account Settings</h2>
                <p className="text-[10px] font-black text-blue-200 uppercase tracking-widest mt-1 italic">Enterprise Admin Profile</p>
              </div>
              <button onClick={() => setIsProfileOpen(false)} className="p-2 hover:bg-white/10 rounded-full transition-colors">
                <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <form onSubmit={handleUpdateProfile} className="p-8 space-y-6">
              <div className="space-y-1">
                <label className="text-[10px] font-black text-slate-500 uppercase ml-1 tracking-widest italic">Display Name</label>
                <input 
                  required 
                  className="w-full p-4 bg-slate-50 border border-slate-200 rounded-2xl outline-none focus:ring-4 focus:ring-[#1e3a8a]/10 font-bold text-sm italic" 
                  value={profileDraft.name}
                  onChange={e => setProfileDraft(prev => ({ ...prev, name: e.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-black text-slate-500 uppercase ml-1 tracking-widest italic">Login Phone (Login ID)</label>
                <input 
                  required 
                  maxLength={10} 
                  className="w-full p-4 bg-slate-50 border border-slate-200 rounded-2xl outline-none focus:ring-4 focus:ring-[#1e3a8a]/10 font-bold text-sm italic" 
                  value={profileDraft.phone}
                  onChange={e => setProfileDraft(prev => ({ ...prev, phone: e.target.value.replace(/\D/g, '') }))}
                />
                <p className="text-[8px] text-slate-400 font-bold ml-1 italic">Updating this will change your login credentials immediately.</p>
              </div>
              
              <div className="pt-4">
                <button type="submit" className="w-full py-5 bg-[#1e3a8a] text-white rounded-[24px] font-black text-[10px] uppercase tracking-[0.3em] shadow-2xl shadow-blue-100 hover:bg-slate-900 transition-all italic">
                  Update Identity
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
