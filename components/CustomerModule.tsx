
import React, { useState, useDeferredValue, useEffect, useMemo } from 'react';
import { dataService } from '../services/dataService';
import { Customer, Prescription, User, Order } from '../types';
import { subscribeToCustomers } from '../services/realtimeService';
import { getOrderNumberDisplay } from '../utils/orderLabel';
import { generateInvoicePDF } from '../utils/pdfGenerator';
import { calculateInclusiveTaxForItems, getGstBreakdownForItems } from '../utils/tax';
import { PHONE_COUNTRY_CODES, formatPhoneDisplay, formatWhatsAppPhone, getPhoneLocalLimit } from '../utils/phone';

interface CustomerModuleProps {
  user: User;
  setBackAction?: (action: (() => void) | null) => void;
  onInitializeOrder?: (customer: Customer) => void;
  mode?: 'customers' | 'eyeCare';
}

export const CustomerModule: React.FC<CustomerModuleProps> = ({ user, setBackAction, mode = 'customers' }) => {
  const isEyeCare = mode === 'eyeCare';
  const [customers, setCustomers] = useState<Customer[]>(() => (dataService as any).peekCachedCustomers?.() || []);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [isAddingCustomer, setIsAddingCustomer] = useState(false);
  const [rxHistory, setRxHistory] = useState<Prescription[]>([]);
  const [orderHistory, setOrderHistory] = useState<Order[]>([]);
  const [showRxForm, setShowRxForm] = useState(false);
  const [showOutreachHub, setShowOutreachHub] = useState(false);
  const [previewOrder, setPreviewOrder] = useState<Order | null>(null);
  const [sharingTemplate, setSharingTemplate] = useState<'WELCOME' | 'RX' | 'REMINDER' | null>(null);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>([]);
  const [dueCustomerIds, setDueCustomerIds] = useState<string[]>([]);
  const [contactLensCustomerIds, setContactLensCustomerIds] = useState<string[]>([]);
  const [stockDueCustomerIds, setStockDueCustomerIds] = useState<string[]>([]);
  const [eyeCareCustomerIds, setEyeCareCustomerIds] = useState<string[]>([]);
  const [latestRxDateByCustomer, setLatestRxDateByCustomer] = useState<Record<string, string>>({});
  const [isAnalyzingEyeCare, setIsAnalyzingEyeCare] = useState(false);
  const [isSelectingDue, setIsSelectingDue] = useState(false);
  const [eyeCareFilter, setEyeCareFilter] = useState<'ALL' | 'CONTACT_LENS' | 'STOCK_DUE' | 'CHECKUP_DUE'>('ALL');
  const [eyeCareDateFrom, setEyeCareDateFrom] = useState('');
  const [eyeCareDateTo, setEyeCareDateTo] = useState('');
  const [profileTab, setProfileTab] = useState<'rx' | 'orders'>('rx');
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileDraft, setProfileDraft] = useState({ name: '', phone: '', age: '', gender: '' });
  const [editingRxId, setEditingRxId] = useState<string | null>(null);

  const [newCust, setNewCust] = useState({
    name: '',
    phone: '',
    countryCode: '91',
    age: '',
    gender: 'Male',
    entryDate: new Date().toISOString().slice(0, 10)
  });
  const [newRx, setNewRx] = useState({
    pd: '', notes: '', type: 'Spectacle',
    rightEye: { sph: '', cyl: '', axis: '', add: '', prism: '', va: '' },
    leftEye: { sph: '', cyl: '', axis: '', add: '', prism: '', va: '' }
  });

  const resetRxForm = () => {
    setNewRx({
      pd: '',
      notes: '',
      type: 'Spectacle',
      rightEye: { sph: '', cyl: '', axis: '', add: '', prism: '', va: '' },
      leftEye: { sph: '', cyl: '', axis: '', add: '', prism: '', va: '' }
    });
    setEditingRxId(null);
  };

  useEffect(() => {
    let mounted = true;
    dataService.getCustomers().then(data => { if (mounted) setCustomers(data); });
    
    // Multi-device sync
    const unsubscribe = subscribeToCustomers((data) => {
      if (mounted) setCustomers(data);
    });

    return () => {
      mounted = false;
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (setBackAction) {
      if (showOutreachHub) setBackAction(() => () => setShowOutreachHub(false));
      else if (previewOrder) setBackAction(() => () => setPreviewOrder(null));
      else if (selectedCustomer) setBackAction(() => () => setSelectedCustomer(null));
      else if (isAddingCustomer) setBackAction(() => () => setIsAddingCustomer(false));
      else setBackAction(null);
    }
  }, [selectedCustomer, isAddingCustomer, showOutreachHub, previewOrder, setBackAction]);

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await dataService.createCustomer({
      name: newCust.name.trim(),
      phone: `${newCust.countryCode}${newCust.phone}`.trim(),
      age: newCust.age.trim(),
      dob: newCust.entryDate,
      salutation: newCust.gender
    });
    setIsAddingCustomer(false);
    setNewCust({
      name: '',
      phone: '',
      countryCode: '91',
      age: '',
      gender: 'Male',
      entryDate: new Date().toISOString().slice(0, 10)
    });
    setSelectedCustomer(created);
  };

  const handleSelectCustomer = async (cust: Customer) => {
    setSelectedCustomer(cust);
    const history = await dataService.getCustomerFullHistory(cust.id);
    setRxHistory(history.prescriptions);
    setOrderHistory([...history.orders].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
    setEditingProfile(false);
    setProfileDraft({
      name: cust.name || '',
      phone: cust.phone || '',
      age: cust.age || '',
      gender: cust.gender || cust.salutation || ''
    });
    setProfileTab('rx');
  };

  const handleSaveRx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomer) return;
    if (editingRxId) {
      const updated = await (dataService as any).updatePrescription(editingRxId, {
        ...newRx,
        recordedBy: user.name
      });
      setRxHistory(prev => prev.map(rx => rx.id === editingRxId ? updated : rx));
    } else {
      const saved = await dataService.savePrescription({
        ...newRx,
        customerId: selectedCustomer.id,
        recordedBy: user.name
      });
      setRxHistory(prev => [saved, ...prev]);
    }
    setShowRxForm(false);
    resetRxForm();
  };

  useEffect(() => {
    let alive = true;
    const runEyeCareAnalysis = async () => {
      if (!isEyeCare || customers.length === 0) {
        if (alive) {
          setDueCustomerIds([]);
          setContactLensCustomerIds([]);
          setStockDueCustomerIds([]);
          setEyeCareCustomerIds([]);
          setLatestRxDateByCustomer({});
        }
        return;
      }
      setIsAnalyzingEyeCare(true);
      const oneYearMs = 365 * 24 * 60 * 60 * 1000;
      const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
      try {
        const [allOrders, allPrescriptions] = await Promise.all([
          dataService.getOrders(user.store_id).catch(() => []),
          (dataService as any).getAllPrescriptions?.().catch(() => []) || Promise.resolve([])
        ]);

        const ordersByCustomer = new Map<string, Order[]>();
        for (const order of allOrders || []) {
          const bucket = ordersByCustomer.get(order.customerId) || [];
          bucket.push(order);
          ordersByCustomer.set(order.customerId, bucket);
        }
        for (const [customerId, bucket] of ordersByCustomer.entries()) {
          bucket.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          ordersByCustomer.set(customerId, bucket);
        }

        const prescriptionsByCustomer = new Map<string, Prescription[]>();
        for (const rx of allPrescriptions || []) {
          const bucket = prescriptionsByCustomer.get(rx.customerId) || [];
          bucket.push(rx);
          prescriptionsByCustomer.set(rx.customerId, bucket);
        }

        const results = customers.map((cust) => {
          const prescriptions = prescriptionsByCustomer.get(cust.id) || [];
          const orders = ordersByCustomer.get(cust.id) || [];

          const latestRxMs = prescriptions.length > 0
            ? Math.max(...prescriptions.map(rx => new Date(rx.date).getTime()).filter(v => Number.isFinite(v)))
            : NaN;
          const isCheckupDue = Number.isFinite(latestRxMs) ? (Date.now() - latestRxMs) >= oneYearMs : false;

          const contactLensOrders = orders.filter(order =>
            (order.items || []).some(item =>
              item.type === 'Contact Lens' || String(item.productName || '').toLowerCase().includes('contact lens')
            )
          );
          const isContactLensUser = contactLensOrders.length > 0;

          let isStockDue = false;
          if (contactLensOrders.length > 0) {
            const latestLensOrder = contactLensOrders[0];
            const lensItemsWithExplicitCycle = (latestLensOrder.items || []).filter(item =>
              item.type === 'Contact Lens' || String(item.productName || '').toLowerCase().includes('contact lens')
            ).filter(item => Number.isFinite(item.lensCycleMonths) && (item.lensCycleMonths || 0) > 0);
            if (lensItemsWithExplicitCycle.length > 0) {
              const coverageMonths = Math.max(1 / 30, ...lensItemsWithExplicitCycle.map(item => Number(item.lensCycleMonths || 1)));
              const coverageDays = Math.max(1, Math.ceil(coverageMonths * 30));
              const cycleEnd = new Date(latestLensOrder.createdAt);
              cycleEnd.setDate(cycleEnd.getDate() + coverageDays);
              isStockDue = (cycleEnd.getTime() - Date.now()) <= sevenDaysMs;
            }
          }

          return {
            customerId: cust.id,
            hasEyeCheck: prescriptions.length > 0,
            latestRxDate: Number.isFinite(latestRxMs) ? new Date(latestRxMs).toISOString().slice(0, 10) : '',
            isCheckupDue,
            isContactLensUser,
            isStockDue
          };
        });

        if (!alive) return;
        setEyeCareCustomerIds(results.filter(r => r.hasEyeCheck).map(r => r.customerId));
        setDueCustomerIds(results.filter(r => r.isCheckupDue).map(r => r.customerId));
        setContactLensCustomerIds(results.filter(r => r.isContactLensUser).map(r => r.customerId));
        setStockDueCustomerIds(results.filter(r => r.isStockDue).map(r => r.customerId));
        setLatestRxDateByCustomer(results.reduce<Record<string, string>>((acc, item) => {
          if (item.latestRxDate) acc[item.customerId] = item.latestRxDate;
          return acc;
        }, {}));
        const validIds = new Set(customers.map(c => c.id));
        setSelectedCustomerIds(prev => prev.filter(id => validIds.has(id)));
      } finally {
        if (alive) setIsAnalyzingEyeCare(false);
      }
    };

    runEyeCareAnalysis();
    return () => { alive = false; };
  }, [isEyeCare, customers, user.store_id]);

  const sendWhatsApp = async (templateType: 'WELCOME' | 'RX' | 'REMINDER') => {
    if (!selectedCustomer) return;
    setSharingTemplate(templateType);
    const phoneWithCountry = formatWhatsAppPhone(selectedCustomer.phone);
    let message = '';
    const storeName = user.store_name || "OPTILLIO";
    const latestOrder = orderHistory[0];

    if (templateType === 'WELCOME') {
      message = `Hello ${selectedCustomer.name},\n\nWelcome to ${storeName}! Your patient profile has been successfully created.\n\nRegards,\nTeam OPTILLIO`;
    } else if (templateType === 'RX') {
      const latest = rxHistory[0];
      if (!latest) {
        setSharingTemplate(null);
        return alert("No RX record found.");
      }
      message = `Hello ${selectedCustomer.name},\n\nLatest RX from ${storeName}:\n\nOD: SPH ${latest.rightEye.sph || '0'} | CYL ${latest.rightEye.cyl || '0'}\nOS: SPH ${latest.leftEye.sph || '0'} | CYL ${latest.leftEye.cyl || '0'}\n\nRegards,\nTeam OPTILLIO`;
    } else if (templateType === 'REMINDER') {
      message = `Hello ${selectedCustomer.name},\n\nGreetings from ${storeName}! Time for your annual eye checkup.\n\nRegards,\nTeam OPTILLIO`;
    }

    const captureId = `optillio-wa-template-${templateType.toLowerCase()}`;
    const pdfFormat: 'a4' | 'a5' | 'a6' | 'a7' = isEyeCare ? (templateType === 'RX' ? 'a5' : 'a6') : 'a4';
    const safeName = selectedCustomer.name.replace(/[^a-zA-Z0-9]+/g, '_');
    const encodedMessage = encodeURIComponent(message);
    if (!phoneWithCountry) {
      setSharingTemplate(null);
      return alert("Customer phone number is missing.");
    }
    const whatsappDeepLink = `whatsapp://send?phone=${phoneWithCountry}&text=${encodedMessage}`;
    const whatsappWebLink = `https://wa.me/${phoneWithCountry}?text=${encodedMessage}`;

    try {
      await new Promise(r => setTimeout(r, 120));
      const pdf = await generateInvoicePDF(captureId, pdfFormat);
      const blob = pdf.output("blob");
      const file = new File([blob], `OPTILLIO_${templateType}_${safeName}_${new Date().toISOString().slice(0, 10)}.pdf`, { type: 'application/pdf' });
      const pdfUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = pdfUrl;
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(pdfUrl), 1000);

      window.location.href = whatsappDeepLink;
      setTimeout(() => {
        window.open(whatsappWebLink, '_blank', 'noopener,noreferrer');
      }, 250);
    } catch {
      window.open(whatsappWebLink, '_blank', 'noopener,noreferrer');
    } finally {
      setSharingTemplate(null);
      setShowOutreachHub(false);
    }
  };

  const filteredCustomers = useMemo(() => customers.filter(c => {
    if (isEyeCare && !eyeCareCustomerIds.includes(c.id)) return false;
    const term = deferredSearch.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const tokens = term.split(' ').filter(Boolean);
    const digits = deferredSearch.replace(/\D/g, '').slice(-10);
    const nameBlob = [c.name, c.salutation, c.gender].filter(Boolean).join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const phoneDigits = c.phone.replace(/\D/g, '').slice(-10);
    const gstMatch = (c.gstin || '').replace(/\W+/g, '').toLowerCase().includes(deferredSearch.replace(/\W+/g, '').toLowerCase());
    const nameMatch = !term || tokens.every(token => nameBlob.includes(token));
    const phoneMatch = !digits || phoneDigits.includes(digits);
    return nameMatch || phoneMatch || gstMatch;
  }), [customers, isEyeCare, eyeCareCustomerIds, deferredSearch]);

  const visibleCustomers = useMemo(() => filteredCustomers.filter(c => {
    if (!isEyeCare) return true;
    const latestRxDate = latestRxDateByCustomer[c.id];
    if (eyeCareDateFrom && (!latestRxDate || latestRxDate < eyeCareDateFrom)) return false;
    if (eyeCareDateTo && (!latestRxDate || latestRxDate > eyeCareDateTo)) return false;
    if (eyeCareFilter === 'CONTACT_LENS') return contactLensCustomerIds.includes(c.id);
    if (eyeCareFilter === 'STOCK_DUE') return stockDueCustomerIds.includes(c.id);
    if (eyeCareFilter === 'CHECKUP_DUE') return dueCustomerIds.includes(c.id);
    return true;
  }), [filteredCustomers, isEyeCare, latestRxDateByCustomer, eyeCareDateFrom, eyeCareDateTo, eyeCareFilter, contactLensCustomerIds, stockDueCustomerIds, dueCustomerIds]);

  const sendQuickWhatsAppToCustomer = (cust: Customer) => {
    const phoneWithCountry = formatWhatsAppPhone(cust.phone);
    const isStockDue = stockDueCustomerIds.includes(cust.id);
    const message = isStockDue
      ? `Hello ${cust.name},\n\nThis is a reminder from ${user.store_name || 'OPTILLIO'}.\nYour contact lens stock is due for refill. Please visit us to reorder.\n\nRegards,\nTeam OPTILLIO`
      : `Hello ${cust.name},\n\nGreetings from ${user.store_name || 'OPTILLIO'}.\nPlease visit us for your next eye care follow-up.\n\nRegards,\nTeam OPTILLIO`;
    const encoded = encodeURIComponent(message);
    if (!phoneWithCountry) {
      alert("Customer phone number is missing.");
      return;
    }
    const deepLink = `whatsapp://send?phone=${phoneWithCountry}&text=${encoded}`;
    const webLink = `https://wa.me/${phoneWithCountry}?text=${encoded}`;
    window.location.href = deepLink;
    setTimeout(() => window.open(webLink, '_blank', 'noopener,noreferrer'), 250);
  };

  const toggleCustomerSelection = (customerId: string) => {
    setSelectedCustomerIds(prev => (
      prev.includes(customerId) ? prev.filter(id => id !== customerId) : [...prev, customerId]
    ));
  };

  const handleAutoSelectDueCustomers = async () => {
    if (!isEyeCare || isSelectingDue) return;
    setIsSelectingDue(true);
    setSelectedCustomerIds(dueCustomerIds);
    setTimeout(() => setIsSelectingDue(false), 120);
  };

  const handleAutoSelectContactLensUsers = () => {
    if (!isEyeCare) return;
    setSelectedCustomerIds(contactLensCustomerIds);
  };

  const handleAutoSelectStockDueCustomers = () => {
    if (!isEyeCare) return;
    setSelectedCustomerIds(stockDueCustomerIds);
  };

  const startEditRx = (rx: Prescription) => {
    setEditingRxId(rx.id);
    setNewRx({
      pd: rx.pd || '',
      notes: rx.notes || '',
      type: rx.type === 'Contact Lens' ? 'Contact Lens' : 'Spectacle',
      rightEye: {
        sph: rx.rightEye?.sph || '',
        cyl: rx.rightEye?.cyl || '',
        axis: rx.rightEye?.axis || '',
        add: rx.rightEye?.add || '',
        prism: rx.rightEye?.prism || '',
        va: rx.rightEye?.va || ''
      },
      leftEye: {
        sph: rx.leftEye?.sph || '',
        cyl: rx.leftEye?.cyl || '',
        axis: rx.leftEye?.axis || '',
        add: rx.leftEye?.add || '',
        prism: rx.leftEye?.prism || '',
        va: rx.leftEye?.va || ''
      }
    });
    setShowRxForm(true);
  };

  const handleDeleteRx = async (rx: Prescription) => {
    if (!confirm('Delete this RX record? This action cannot be undone.')) return;
    const result = await (dataService as any).deletePrescription(rx.id);
    if (result?.success === false) {
      alert(result.message || 'Failed to delete RX record.');
      return;
    }
    setRxHistory(prev => prev.filter(item => item.id !== rx.id));
  };

  const handleSaveProfile = async () => {
    if (!selectedCustomer) return;
    const payload = {
      name: profileDraft.name.trim(),
      phone: profileDraft.phone.trim(),
      age: profileDraft.age.trim(),
      gender: profileDraft.gender
    };
    const result = await dataService.updateCustomer(selectedCustomer.id, payload as any);
    if (!result.success) {
      alert(result.message || 'Failed to update profile.');
      return;
    }
    const refreshed: Customer = {
      ...selectedCustomer,
      name: payload.name,
      phone: payload.phone,
      age: payload.age,
      gender: payload.gender,
      salutation: payload.gender
    };
    setSelectedCustomer(refreshed);
    setCustomers(prev => prev.map(c => c.id === refreshed.id ? refreshed : c));
    setEditingProfile(false);
  };

  const handleDeleteProfile = async () => {
    if (!selectedCustomer) return;
    if (!confirm('Delete this patient profile and related records? This cannot be undone.')) return;
    const result = await (dataService as any).deleteCustomer(selectedCustomer.id);
    if (result?.success === false) {
      alert(result.message || 'Failed to delete profile.');
      return;
    }
    setCustomers(prev => prev.filter(c => c.id !== selectedCustomer.id));
    setSelectedCustomer(null);
    setRxHistory([]);
    setOrderHistory([]);
  };

  const profileDetails = [
    { label: 'Phone', value: selectedCustomer?.phone || '--' },
    { label: 'Gender', value: selectedCustomer?.gender || selectedCustomer?.salutation || '--' },
    { label: 'Age', value: selectedCustomer?.age || '--' },
    { label: 'Entry Date', value: selectedCustomer?.dob || '--' }
  ];

  useEffect(() => {
    if (!selectedCustomer || !isEyeCare) return;
    if (profileTab === 'orders' && !contactLensCustomerIds.includes(selectedCustomer.id)) {
      setProfileTab('rx');
    }
  }, [selectedCustomer, isEyeCare, profileTab, contactLensCustomerIds]);

  if (selectedCustomer) {
    const latestRx = rxHistory[0];
    const latestOrder = orderHistory[0];
    const latestOrderDate = latestOrder ? new Date(latestOrder.createdAt).toLocaleDateString('en-IN') : '--';
    const lastRxDate = latestRx ? new Date(latestRx.date) : null;
    const nextCheckDate = lastRxDate ? new Date(lastRxDate) : null;
    if (nextCheckDate) nextCheckDate.setFullYear(nextCheckDate.getFullYear() + 1);
    const renderPrescriptionSheet = (rx: Prescription, compact = false) => {
      const rxDate = new Date(rx.date);

      return (
        <div className={`bg-white border border-slate-300 ${compact ? 'rounded-2xl p-3' : 'rounded-[28px] p-5'}`}>
          <div className="bg-[#2E4A8A] text-white rounded-t-xl px-4 py-3 text-center">
            <p className={`${compact ? 'text-[11px]' : 'text-sm'} font-black uppercase`}>OPTILLIO</p>
            <p className="text-[9px] font-bold uppercase tracking-wider">Vision Analyst & Contact Lens Clinic</p>
          </div>

          <div className="mt-2 border border-slate-300 grid grid-cols-4 text-[10px] font-black uppercase">
            <div className="border-r border-b border-slate-300 p-1.5 text-slate-500">Name</div>
            <div className="border-r border-b border-slate-300 p-1.5 col-span-2">{selectedCustomer.name}</div>
            <div className="border-b border-slate-300 p-1.5">Age: {selectedCustomer.age || '--'}</div>
            <div className="border-r border-slate-300 p-1.5 text-slate-500">Gender</div>
            <div className="border-r border-slate-300 p-1.5 col-span-2">{selectedCustomer.gender || selectedCustomer.salutation || '--'}</div>
            <div className="p-1.5">Date: {rxDate.toLocaleDateString('en-IN')}</div>
          </div>
          <div className="mt-2 border border-slate-300 grid grid-cols-4 text-[10px] font-black uppercase">
            <div className="border-r border-slate-300 p-1.5 text-slate-500">Number</div>
            <div className="col-span-3 p-1.5">{formatPhoneDisplay(selectedCustomer.phone) || selectedCustomer.phone || '--'}</div>
          </div>

          <table className="mt-2 w-full border-collapse text-[10px] font-black uppercase">
            <thead>
              <tr className="bg-[#2E4A8A] text-white">
                <th className="border border-slate-300 p-1">Eye</th>
                <th className="border border-slate-300 p-1">SPH</th>
                <th className="border border-slate-300 p-1">CYL</th>
                <th className="border border-slate-300 p-1">Axis</th>
                <th className="border border-slate-300 p-1">VA</th>
                <th className="border border-slate-300 p-1">ADD</th>
              </tr>
            </thead>
            <tbody className="text-center">
              <tr>
                <td className="border border-slate-300 p-1.5">Right</td>
                <td className="border border-slate-300 p-1.5">{rx.rightEye.sph || ''}</td>
                <td className="border border-slate-300 p-1.5">{rx.rightEye.cyl || ''}</td>
                <td className="border border-slate-300 p-1.5">{rx.rightEye.axis || ''}</td>
                <td className="border border-slate-300 p-1.5">{rx.rightEye.va || ''}</td>
                <td className="border border-slate-300 p-1.5">{rx.rightEye.add || ''}</td>
              </tr>
              <tr>
                <td className="border border-slate-300 p-1.5">Left</td>
                <td className="border border-slate-300 p-1.5">{rx.leftEye.sph || ''}</td>
                <td className="border border-slate-300 p-1.5">{rx.leftEye.cyl || ''}</td>
                <td className="border border-slate-300 p-1.5">{rx.leftEye.axis || ''}</td>
                <td className="border border-slate-300 p-1.5">{rx.leftEye.va || ''}</td>
                <td className="border border-slate-300 p-1.5">{rx.leftEye.add || ''}</td>
              </tr>
            </tbody>
          </table>
          <div className="mt-2 border border-slate-300 text-[10px] font-black uppercase">
            <div className="grid grid-cols-4">
              <div className="border-r border-slate-300 p-1.5 text-slate-500">IPD</div>
              <div className="border-r border-slate-300 p-1.5">{rx.pd || '--'}</div>
              <div className="border-r border-slate-300 p-1.5 text-slate-500">Power Type</div>
              <div className="p-1.5">{rx.type === 'Contact Lens' ? 'Contact Lens' : 'Spectacle'}</div>
            </div>
          </div>

          <div className="mt-4 flex justify-between text-[10px] font-black uppercase">
            <span>Optometrist Signature:</span>
            <span className="inline-block min-w-[140px] border-b border-slate-400" />
          </div>
        </div>
      );
    };
    return (
      <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-300 pb-20 md:pb-0">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-1 space-y-4">
            <div className="bg-white p-8 rounded-[40px] border border-slate-200 shadow-sm flex flex-col items-center text-center">
              <div className="w-20 h-20 bg-indigo-50 text-indigo-600 rounded-3xl border border-indigo-100 flex items-center justify-center mb-6 text-2xl font-black italic">
                {selectedCustomer.name.charAt(0)}
              </div>
              <h3 className="text-2xl font-black text-slate-900 tracking-tight leading-tight uppercase italic">{selectedCustomer.name}</h3>
              <p className="text-indigo-500 font-black uppercase tracking-[0.2em] text-[10px] mt-1 italic">{formatPhoneDisplay(selectedCustomer.phone) || selectedCustomer.phone}</p>
              <div className="w-full mt-8 pt-8 border-t border-slate-50 space-y-3">
                <div className="flex justify-between items-center text-[10px] font-black uppercase tracking-widest italic">
                  <span className="text-slate-400">Profile ID</span>
                  <span className="text-slate-700">{selectedCustomer.id}</span>
                </div>
                {profileDetails.map(detail => (
                  <div key={detail.label} className="flex justify-between items-center text-[10px] font-black uppercase tracking-widest italic">
                    <span className="text-slate-400">{detail.label}</span>
                    <span className="text-slate-700 text-right max-w-[140px] truncate">{detail.value || '--'}</span>
                  </div>
                ))}
              </div>
            </div>
            {editingProfile ? (
              <div className="bg-white p-6 rounded-[32px] border border-slate-200 shadow-sm space-y-3">
                <input className="w-full p-3 bg-slate-50 border rounded-xl font-black italic text-xs" placeholder="Name" value={profileDraft.name} onChange={e => setProfileDraft(prev => ({ ...prev, name: e.target.value }))} />
                <input className="w-full p-3 bg-slate-50 border rounded-xl font-black italic text-xs" placeholder="Phone" inputMode="tel" autoComplete="tel" value={profileDraft.phone} onChange={e => setProfileDraft(prev => ({ ...prev, phone: e.target.value }))} />
                <input className="w-full p-3 bg-slate-50 border rounded-xl font-black italic text-xs" placeholder="Age" value={profileDraft.age} onChange={e => setProfileDraft(prev => ({ ...prev, age: e.target.value }))} />
                <select className="w-full p-3 bg-slate-50 border rounded-xl font-black italic text-xs" value={profileDraft.gender} onChange={e => setProfileDraft(prev => ({ ...prev, gender: e.target.value }))}>
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                  <option value="Other">Other</option>
                </select>
                <div className="flex gap-2">
                  <button onClick={handleSaveProfile} className="flex-1 py-3 bg-indigo-600 text-white rounded-xl font-black uppercase tracking-widest text-[10px] italic">Save</button>
                  <button onClick={() => setEditingProfile(false)} className="px-5 py-3 bg-slate-100 text-slate-600 rounded-xl font-black uppercase tracking-widest text-[10px] italic">Cancel</button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => setEditingProfile(true)} className="w-full py-4 bg-white border-2 border-slate-100 text-slate-900 rounded-2xl font-black text-[10px] uppercase tracking-[0.18em] shadow-sm hover:border-indigo-500 hover:text-indigo-600 transition-all italic">Edit Profile</button>
                <button onClick={handleDeleteProfile} className="w-full py-4 bg-white border-2 border-rose-100 text-rose-600 rounded-2xl font-black text-[10px] uppercase tracking-[0.18em] shadow-sm hover:bg-rose-50 transition-all italic">Delete Profile</button>
              </div>
            )}
            <div className="bg-white p-6 rounded-[32px] border border-slate-200 shadow-sm space-y-3 italic">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Latest Eye Checkup</p>
              {latestRx ? (
                renderPrescriptionSheet(latestRx, true)
              ) : (
                <p className="text-[10px] font-black uppercase text-slate-400">No RX record yet.</p>
              )}
            </div>
            <button onClick={() => setShowOutreachHub(true)} className="w-full py-5 bg-white border-2 border-slate-100 text-slate-900 rounded-3xl font-black text-[10px] uppercase tracking-[0.2em] shadow-sm hover:border-green-500 hover:text-green-600 transition-all flex items-center justify-center gap-2 italic">Share to WhatsApp</button>
          </div>
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white rounded-[40px] border border-slate-200 shadow-sm overflow-hidden">
              <div className="flex border-b border-slate-100 bg-slate-50/50">
                <button onClick={() => setProfileTab('rx')} className={`flex-1 px-8 py-5 text-[10px] font-black uppercase tracking-widest italic transition-all ${profileTab === 'rx' ? 'bg-white text-indigo-600 border-b-2 border-indigo-600' : 'text-slate-400'}`}>RX Catalog</button>
                {(!isEyeCare || contactLensCustomerIds.includes(selectedCustomer.id)) && (
                  <button onClick={() => setProfileTab('orders')} className={`flex-1 px-8 py-5 text-[10px] font-black uppercase tracking-widest italic transition-all ${profileTab === 'orders' ? 'bg-white text-indigo-600 border-b-2 border-indigo-600' : 'text-slate-400'}`}>{isEyeCare ? 'Contact Lens History' : 'Purchase History'}</button>
                )}
              </div>
              <div className="p-6 md:p-8">
                {profileTab === 'rx' ? (
                  <div className="space-y-6">
                    {!showRxForm && <button onClick={() => { resetRxForm(); setShowRxForm(true); }} className="w-full py-4 bg-slate-50 border-2 border-dashed border-slate-200 rounded-3xl text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-indigo-600 italic">+ Log New Vision Test</button>}
                    {showRxForm && (
                      <form onSubmit={handleSaveRx} className="bg-slate-50 p-8 rounded-[40px] border-2 border-indigo-100 space-y-8 animate-in zoom-in duration-300 italic mb-8">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                          <div className="space-y-4">
                            <p className="text-[10px] font-black text-indigo-600 uppercase tracking-[0.3em] border-b border-indigo-50 pb-2 italic">Right (OD)</p>
                            <div className="grid grid-cols-5 gap-3">
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">SPH</p>
                                <input aria-label="Right SPH" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.rightEye.sph} onChange={e => setNewRx({...newRx, rightEye: {...newRx.rightEye, sph: e.target.value}})} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">CYL</p>
                                <input aria-label="Right CYL" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.rightEye.cyl} onChange={e => setNewRx({...newRx, rightEye: {...newRx.rightEye, cyl: e.target.value}})} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">AXIS</p>
                                <input aria-label="Right AXIS" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.rightEye.axis} onChange={e => setNewRx({...newRx, rightEye: {...newRx.rightEye, axis: e.target.value}})} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">VA</p>
                                <input aria-label="Right VA" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.rightEye.va || ''} onChange={e => setNewRx({...newRx, rightEye: {...newRx.rightEye, va: e.target.value}})} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">ADD</p>
                                <input aria-label="Right ADD" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.rightEye.add || ''} onChange={e => setNewRx({...newRx, rightEye: {...newRx.rightEye, add: e.target.value}})} />
                              </div>
                            </div>
                          </div>
                          <div className="space-y-4">
                            <p className="text-[10px] font-black text-indigo-600 uppercase tracking-[0.3em] border-b border-indigo-50 pb-2 italic">Left (OS)</p>
                            <div className="grid grid-cols-5 gap-3">
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">SPH</p>
                                <input aria-label="Left SPH" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.leftEye.sph} onChange={e => setNewRx({...newRx, leftEye: {...newRx.leftEye, sph: e.target.value}})} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">CYL</p>
                                <input aria-label="Left CYL" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.leftEye.cyl} onChange={e => setNewRx({...newRx, leftEye: {...newRx.leftEye, cyl: e.target.value}})} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">AXIS</p>
                                <input aria-label="Left AXIS" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.leftEye.axis} onChange={e => setNewRx({...newRx, leftEye: {...newRx.leftEye, axis: e.target.value}})} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">VA</p>
                                <input aria-label="Left VA" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.leftEye.va || ''} onChange={e => setNewRx({...newRx, leftEye: {...newRx.leftEye, va: e.target.value}})} />
                              </div>
                              <div className="space-y-1">
                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">ADD</p>
                                <input aria-label="Left ADD" className="w-full p-3 bg-white border rounded-xl font-black italic text-sm" value={newRx.leftEye.add || ''} onChange={e => setNewRx({...newRx, leftEye: {...newRx.leftEye, add: e.target.value}})} />
                              </div>
                            </div>
                          </div>
                        </div>
                        <label className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-slate-700">
                          <input
                            type="checkbox"
                            checked={newRx.type === 'Contact Lens'}
                            onChange={e => setNewRx({ ...newRx, type: e.target.checked ? 'Contact Lens' : 'Spectacle' })}
                          />
                          Contact Lens Power
                        </label>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <input placeholder="IPD / PD" className="w-full p-3 bg-white border rounded-xl font-black italic" value={newRx.pd} onChange={e => setNewRx({ ...newRx, pd: e.target.value })} />
                          <input placeholder="Remarks / Advice" className="w-full p-3 bg-white border rounded-xl font-black italic" value={newRx.notes} onChange={e => setNewRx({ ...newRx, notes: e.target.value })} />
                        </div>
                        <div className="flex gap-4">
                          <button type="submit" className="flex-1 py-4 bg-indigo-600 text-white rounded-2xl font-black italic uppercase tracking-widest">{editingRxId ? 'Update RX Data' : 'Commit RX Data'}</button>
                          <button type="button" onClick={() => { setShowRxForm(false); resetRxForm(); }} className="px-8 py-4 bg-white text-slate-500 rounded-2xl font-black italic uppercase">Discard</button>
                        </div>
                      </form>
                    )}
                    <div className="space-y-6">
                      {rxHistory.length === 0 ? <p className="text-center py-20 text-slate-400 font-black uppercase text-[10px]">No historical records.</p> : rxHistory.map(rx => (
                        <div key={rx.id} className="bg-slate-50 p-4 md:p-5 rounded-[28px] border border-slate-200 italic">
                          {renderPrescriptionSheet(rx)}
                          <div className="mt-3 flex justify-end gap-2">
                            <button onClick={() => startEditRx(rx)} className="px-4 py-2 bg-white border border-slate-300 rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-700">Edit</button>
                            <button onClick={() => handleDeleteRx(rx)} className="px-4 py-2 bg-white border border-rose-200 rounded-xl text-[10px] font-black uppercase tracking-widest text-rose-600">Delete</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {orderHistory.length === 0 ? <p className="text-center py-20 text-slate-400 font-black uppercase text-[10px]">No purchase history.</p> : orderHistory.map(order => (
                      <div key={order.id} className="p-6 bg-slate-50 border rounded-[32px] italic space-y-4">
                        <div className="flex items-start justify-between gap-4">
                          <div className="space-y-1">
                            <p className="text-sm font-black text-slate-900 uppercase">{getOrderNumberDisplay(order)}</p>
                            <p className="text-[9px] text-slate-400 uppercase tracking-widest">{new Date(order.createdAt).toLocaleDateString()} • {order.items.length} Item{order.items.length === 1 ? '' : 's'}</p>
                            <p className="text-[10px] font-black text-slate-500 uppercase">Total: ₹{(order.billing?.total ?? 0).toLocaleString()}</p>
                          </div>
                          <span className="px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-[8px] font-black uppercase italic">{order.status}</span>
                        </div>
                        <div className="bg-white border rounded-2xl p-3">
                          <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-2">Items</p>
                          <p className="text-[11px] text-slate-700 font-black uppercase leading-relaxed">
                            {order.items.length === 0 ? 'No items recorded.' : order.items.map(i => `${i.productName} x${i.quantity}`).join(', ')}
                          </p>
                        </div>
                        <div className="flex justify-end">
                          <button onClick={() => setPreviewOrder(order)} className="px-5 py-2.5 bg-[#1e3a8a] text-white rounded-2xl text-[10px] font-black uppercase tracking-widest">Preview</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        {showOutreachHub && (
           <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[100] flex items-center justify-center p-4">
              <div className="bg-white rounded-[40px] w-full max-w-lg shadow-2xl animate-in zoom-in duration-300 overflow-hidden">
                 <div className="p-10 bg-[#1e3a8a] text-white flex justify-between items-center">
                    <div><p className="text-[10px] font-black uppercase tracking-[0.4em] text-blue-200 italic mb-1">Outreach</p><h2 className="text-3xl font-black italic uppercase leading-none">WhatsApp</h2></div>
                    <button onClick={() => setShowOutreachHub(false)} className="p-2"><svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12" /></svg></button>
                 </div>
                 <div className="p-10 space-y-4">
                    {['WELCOME', 'RX', 'REMINDER'].map(t => (
                      <button key={t} disabled={sharingTemplate !== null} onClick={() => sendWhatsApp(t as any)} className="w-full p-6 bg-slate-50 border rounded-3xl text-left hover:border-indigo-600 transition-all font-black text-sm italic uppercase tracking-widest disabled:opacity-60">
                        {sharingTemplate === t ? 'Generating PDF...' : `${t} Template`}
                      </button>
                    ))}
                 </div>
              </div>
           </div>
        )}
        <div className="fixed -left-[9999px] top-0 bg-white">
          <div id="optillio-wa-template-welcome" className={`${isEyeCare ? 'w-[105mm] h-[148mm] p-4' : 'w-[210mm] h-[297mm] p-10'} bg-white text-slate-900`}>
            <div className={`h-full border-2 border-[#1e3a8a] rounded-2xl ${isEyeCare ? 'p-4' : 'p-8'} flex flex-col`}>
              <p className="text-[12px] font-black uppercase tracking-[0.3em] text-indigo-500 italic">OPTILLIO Outreach</p>
              <h2 className="text-xl font-black uppercase italic text-[#1e3a8a] mt-1">Welcome</h2>
              <div className="mt-4 space-y-2 text-[11px] font-bold italic">
                <p>Dear {selectedCustomer.name},</p>
                <p>Welcome to {user.store_name || 'OPTILLIO'}.</p>
                <p>Your customer profile is now active in our system.</p>
              </div>
              <div className="mt-4 p-3 rounded-xl bg-slate-50 border border-slate-200 text-[10px] font-black uppercase">
                <p>Profile ID: {selectedCustomer.id}</p>
                <p className="mt-2">Phone: {formatPhoneDisplay(selectedCustomer.phone) || selectedCustomer.phone}</p>
                <p className="mt-2">Latest Purchase: {latestOrder ? getOrderNumberDisplay(latestOrder) : 'No Order Yet'}</p>
                <p className="mt-2">Date: {latestOrderDate}</p>
              </div>
              <div className="mt-auto text-[9px] font-bold text-slate-500 uppercase">Generated on {new Date().toLocaleDateString('en-IN')}</div>
            </div>
          </div>

          <div id="optillio-wa-template-rx" className={`${isEyeCare ? 'w-[148mm] min-h-[210mm] p-4' : 'w-[210mm] h-[297mm] p-10'} bg-white text-slate-900`}>
            <div className="border border-slate-300 rounded-2xl overflow-hidden">
              <div className="bg-[#2E4A8A] text-white text-center px-4 py-4">
                <p className="text-lg font-black uppercase">OPTILLIO</p>
                <p className="text-xs font-bold uppercase tracking-widest">Vision Analyst & Contact Lens Clinic</p>
              </div>
              <div className="p-4 space-y-2 text-[11px] font-black uppercase">
                <div className="grid grid-cols-4 border border-slate-300">
                  <div className="border-r border-b border-slate-300 p-2 text-slate-500">Name</div>
                  <div className="border-r border-b border-slate-300 p-2 col-span-2">{selectedCustomer.name}</div>
                  <div className="border-b border-slate-300 p-2">Age: {selectedCustomer.age || '--'}</div>
                  <div className="border-r border-slate-300 p-2 text-slate-500">Gender</div>
                  <div className="border-r border-slate-300 p-2 col-span-2">{selectedCustomer.gender || selectedCustomer.salutation || '--'}</div>
                  <div className="p-2">Date: {latestRx ? new Date(latestRx.date).toLocaleDateString('en-IN') : '--'}</div>
                </div>
                <div className="grid grid-cols-4 border border-slate-300">
                  <div className="border-r border-slate-300 p-2 text-slate-500">Number</div>
                  <div className="col-span-3 p-2">{formatPhoneDisplay(selectedCustomer.phone) || selectedCustomer.phone || '--'}</div>
                </div>
                <table className="w-full border-collapse text-[11px]">
                  <thead>
                    <tr className="bg-[#2E4A8A] text-white">
                      <th className="border border-slate-300 p-2">Eye</th>
                      <th className="border border-slate-300 p-2">SPH</th>
                      <th className="border border-slate-300 p-2">CYL</th>
                      <th className="border border-slate-300 p-2">Axis</th>
                      <th className="border border-slate-300 p-2">VA</th>
                      <th className="border border-slate-300 p-2">ADD</th>
                    </tr>
                  </thead>
                  <tbody className="text-center">
                    <tr>
                      <td className="border border-slate-300 p-2">Right</td>
                      <td className="border border-slate-300 p-2">{latestRx?.rightEye.sph || ''}</td>
                      <td className="border border-slate-300 p-2">{latestRx?.rightEye.cyl || ''}</td>
                      <td className="border border-slate-300 p-2">{latestRx?.rightEye.axis || ''}</td>
                      <td className="border border-slate-300 p-2">{latestRx?.rightEye.va || ''}</td>
                      <td className="border border-slate-300 p-2">{latestRx?.rightEye.add || ''}</td>
                    </tr>
                    <tr>
                      <td className="border border-slate-300 p-2">Left</td>
                      <td className="border border-slate-300 p-2">{latestRx?.leftEye.sph || ''}</td>
                      <td className="border border-slate-300 p-2">{latestRx?.leftEye.cyl || ''}</td>
                      <td className="border border-slate-300 p-2">{latestRx?.leftEye.axis || ''}</td>
                      <td className="border border-slate-300 p-2">{latestRx?.leftEye.va || ''}</td>
                      <td className="border border-slate-300 p-2">{latestRx?.leftEye.add || ''}</td>
                    </tr>
                  </tbody>
                </table>
                <div className="border border-slate-300">
                  <div className="grid grid-cols-4">
                    <div className="border-r border-slate-300 p-2 text-slate-500">IPD</div>
                    <div className="border-r border-slate-300 p-2">{latestRx?.pd || '--'}</div>
                    <div className="border-r border-slate-300 p-2 text-slate-500">Power Type</div>
                    <div className="p-2">{latestRx?.type === 'Contact Lens' ? 'Contact Lens' : 'Spectacle'}</div>
                  </div>
                </div>
                <div className="pt-6 flex justify-between">
                  <span>Optometrist Signature:</span>
                  <span className="inline-block min-w-[220px] border-b border-slate-400" />
                </div>
              </div>
            </div>
          </div>

          <div id="optillio-wa-template-reminder" className={`${isEyeCare ? 'w-[105mm] h-[148mm] p-4' : 'w-[210mm] h-[297mm] p-10'} bg-white text-slate-900`}>
            <div className={`h-full border-2 border-[#1e3a8a] rounded-2xl ${isEyeCare ? 'p-4' : 'p-8'} flex flex-col`}>
              <p className="text-[12px] font-black uppercase tracking-[0.3em] text-indigo-500 italic">OPTILLIO Outreach</p>
              <h2 className="text-xl font-black uppercase italic text-[#1e3a8a] mt-1">Eye Check Reminder</h2>
              <div className="mt-4 space-y-2 text-[11px] font-bold italic">
                <p>Dear {selectedCustomer.name},</p>
                <p>It is time to plan your annual eye checkup.</p>
                <p>Regular follow-up helps maintain clear and comfortable vision.</p>
              </div>
              <div className="mt-4 p-3 rounded-xl bg-slate-50 border border-slate-200 text-[10px] font-black uppercase">
                <p>Last RX Date: {latestRx ? new Date(latestRx.date).toLocaleDateString('en-IN') : '--'}</p>
                <p className="mt-2">Recommended Next Check: {nextCheckDate ? nextCheckDate.toLocaleDateString('en-IN') : '--'}</p>
                <p className="mt-2">Store: {user.store_name || 'OPTILLIO'}</p>
              </div>
              <div className="mt-auto text-[9px] font-bold text-slate-500 uppercase">Generated on {new Date().toLocaleDateString('en-IN')}</div>
            </div>
          </div>
        </div>
        {previewOrder && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[100] flex items-center justify-center p-4">
            <div className="bg-white rounded-[40px] w-full max-w-2xl shadow-2xl animate-in zoom-in duration-300 overflow-hidden">
              <div className="p-8 border-b border-slate-100 flex justify-between items-start gap-4">
                <div>
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic">Purchase Preview</p>
                  <h3 className="text-xl font-black text-slate-900 uppercase italic mt-1">{getOrderNumberDisplay(previewOrder)}</h3>
                  <p className="text-[10px] text-slate-500 uppercase tracking-widest mt-1">{new Date(previewOrder.createdAt).toLocaleDateString()} • {previewOrder.status}</p>
                </div>
                <button onClick={() => setPreviewOrder(null)} className="p-2 text-slate-500"><svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12" /></svg></button>
              </div>
              <div className="p-8 space-y-6 max-h-[70vh] overflow-y-auto">
                <div className="space-y-3">
                  {previewOrder.items.map((item, idx) => (
                    <div key={`${item.productId}-${idx}`} className="p-4 bg-slate-50 rounded-2xl border border-slate-100 flex items-start justify-between gap-4">
                      <div>
                        <p className="text-sm font-black text-slate-900 uppercase">{item.productName}</p>
                        <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mt-1">{item.type} • Qty {item.quantity}</p>
                      </div>
                      <p className="text-sm font-black text-indigo-600 whitespace-nowrap">₹{((item.price ?? 0) * (item.quantity ?? 1)).toLocaleString()}</p>
                    </div>
                  ))}
                </div>
                <div className="bg-slate-900 text-white rounded-2xl p-5 space-y-2 text-[11px] font-black uppercase italic">
                  <div className="flex justify-between"><span className="opacity-70">Subtotal</span><span>Rs. {(previewOrder.billing?.subtotal ?? 0).toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="opacity-70">Discount</span><span>- Rs. {(previewOrder.billing?.discount ?? 0).toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="opacity-70">GST</span><span>Rs. {calculateInclusiveTaxForItems(previewOrder.items || [], previewOrder.billing?.discount ?? 0).toLocaleString()}</span></div>
                  {getGstBreakdownForItems(previewOrder.items || [], previewOrder.billing?.discount ?? 0).map((entry) => (
                    <React.Fragment key={`customer-gst-${entry.gstRate}`}>
                      <div className="flex justify-between"><span className="opacity-70">CGST ({entry.cgstRate}%)</span><span>Rs. {entry.cgstAmount.toLocaleString()}</span></div>
                      <div className="flex justify-between"><span className="opacity-70">SGST ({entry.sgstRate}%)</span><span>Rs. {entry.sgstAmount.toLocaleString()}</span></div>
                    </React.Fragment>
                  ))}
                  <div className="flex justify-between pt-2 border-t border-white/10 text-base"><span>Total</span><span>Rs. {(previewOrder.billing?.total ?? 0).toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="opacity-70">Advance</span><span>Rs. {(previewOrder.billing?.advance ?? 0).toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="opacity-70">Balance</span><span>Rs. {(previewOrder.billing?.balance ?? 0).toLocaleString()}</span></div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-[9px] font-black text-slate-400 uppercase tracking-[0.3em] italic">{isEyeCare ? 'Refraction & Power Records' : 'Patient Profiles'}</p>
          <h2 className="text-2xl font-black text-slate-900 uppercase italic tracking-tight">{isEyeCare ? 'Eye Care' : 'Customers'}</h2>
        </div>
      </div>
      <div className="flex flex-col sm:flex-row justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
        <input type="text" placeholder={isEyeCare ? "Search Patients or Phone..." : "Search Customers or Phone..."} className="w-full sm:w-96 p-3 bg-slate-50 border rounded-2xl font-bold text-sm italic outline-none" value={search} onChange={e => setSearch(e.target.value)} />
        <div className="flex flex-wrap gap-2 justify-end">
          {isEyeCare && (
            <>
              <button onClick={handleAutoSelectDueCustomers} disabled={isSelectingDue} className="bg-amber-50 text-amber-700 border border-amber-200 px-4 py-3 rounded-2xl font-black text-xs uppercase italic disabled:opacity-60">
                {isSelectingDue ? 'Scanning...' : 'Auto Select Due (1Y+)'}
              </button>
              <button onClick={handleAutoSelectContactLensUsers} className="bg-cyan-50 text-cyan-700 border border-cyan-200 px-4 py-3 rounded-2xl font-black text-xs uppercase italic">
                Select Contact Lens
              </button>
              <button onClick={handleAutoSelectStockDueCustomers} className="bg-rose-50 text-rose-700 border border-rose-200 px-4 py-3 rounded-2xl font-black text-xs uppercase italic">
                Select Stock Due
              </button>
              <button onClick={() => setSelectedCustomerIds([])} className="bg-slate-100 text-slate-600 px-4 py-3 rounded-2xl font-black text-xs uppercase italic">
                Clear Selection
              </button>
            </>
          )}
          <button onClick={() => setIsAddingCustomer(true)} className="bg-[#1e3a8a] text-white px-8 py-3 rounded-2xl font-black text-xs uppercase italic shadow-lg">+ Add Patient</button>
        </div>
      </div>
      {isEyeCare && (
        <div className="space-y-3 px-2">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest italic">RX Date From</label>
              <input type="date" className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-[11px] font-black italic text-slate-700" value={eyeCareDateFrom} onChange={e => setEyeCareDateFrom(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest italic">RX Date To</label>
              <input type="date" className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-[11px] font-black italic text-slate-700" value={eyeCareDateTo} onChange={e => setEyeCareDateTo(e.target.value)} />
            </div>
            <button onClick={() => { setEyeCareDateFrom(''); setEyeCareDateTo(''); }} className="h-[38px] px-4 bg-slate-100 text-slate-600 rounded-xl font-black text-[10px] uppercase italic">
              Clear Dates
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['ALL', 'CONTACT_LENS', 'STOCK_DUE', 'CHECKUP_DUE'] as const).map(filterKey => (
              <button
                key={filterKey}
                onClick={() => setEyeCareFilter(filterKey)}
                className={`px-3 py-1.5 rounded-full text-[9px] font-black uppercase tracking-widest italic border ${eyeCareFilter === filterKey ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-500 border-slate-200'}`}
              >
                {filterKey === 'ALL' ? 'All' : filterKey === 'CONTACT_LENS' ? 'Contact Lens' : filterKey === 'STOCK_DUE' ? 'Stock Due' : 'Checkup Due'}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1">
            <span className="text-[10px] font-black uppercase tracking-widest text-indigo-700 italic">Eye Care Patients: {eyeCareCustomerIds.length}</span>
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-500 italic">Selected: {selectedCustomerIds.length}</span>
            <span className="text-[10px] font-black uppercase tracking-widest text-amber-600 italic">Due (1Y+): {dueCustomerIds.length}</span>
            <span className="text-[10px] font-black uppercase tracking-widest text-cyan-700 italic">Contact Lens: {contactLensCustomerIds.length}</span>
            <span className="text-[10px] font-black uppercase tracking-widest text-rose-700 italic">Stock Due: {stockDueCustomerIds.length}</span>
            {isAnalyzingEyeCare && <span className="text-[10px] font-black uppercase tracking-widest text-indigo-500 italic">Updating Segments...</span>}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        {visibleCustomers.map(cust => (
          <div
            key={cust.id}
            onClick={() => handleSelectCustomer(cust)}
            className={`optillio-customer-card relative bg-white p-8 rounded-[40px] border shadow-sm hover:shadow-xl transition-all text-left flex flex-col items-center sm:items-start italic cursor-pointer ${selectedCustomerIds.includes(cust.id) ? 'border-indigo-500 ring-2 ring-indigo-100' : 'border-slate-200'}`}
          >
             {isEyeCare && (
               <button
                 type="button"
                 onClick={(e) => { e.stopPropagation(); sendQuickWhatsAppToCustomer(cust); }}
                 className="absolute top-4 left-4 px-2.5 py-1 bg-green-50 border border-green-200 rounded-full text-[8px] font-black uppercase text-green-700"
               >
                 WhatsApp
               </button>
             )}
             {isEyeCare && (
               <button
                 type="button"
                 onClick={(e) => { e.stopPropagation(); toggleCustomerSelection(cust.id); }}
                 className={`absolute top-4 right-4 w-7 h-7 rounded-lg border-2 flex items-center justify-center ${selectedCustomerIds.includes(cust.id) ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-300 text-transparent'}`}
               >
                 <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>
               </button>
             )}
             <div className="w-16 h-16 bg-slate-50 text-slate-400 rounded-3xl flex items-center justify-center font-black text-2xl mb-6">{cust.name.charAt(0)}</div>
             <h3 className="font-black text-slate-900 text-lg uppercase truncate w-full">{cust.name}</h3>
             <p className="text-[10px] font-black text-indigo-500 uppercase tracking-widest mt-1">{formatPhoneDisplay(cust.phone) || cust.phone}</p>
             {isEyeCare && (
               <div className="mt-3 flex flex-wrap gap-1">
                 {dueCustomerIds.includes(cust.id) && <span className="px-2 py-1 bg-amber-100 text-amber-700 rounded-full text-[8px] font-black uppercase italic">Due Checkup</span>}
                 {contactLensCustomerIds.includes(cust.id) && <span className="px-2 py-1 bg-cyan-100 text-cyan-700 rounded-full text-[8px] font-black uppercase italic">Contact Lens</span>}
                 {stockDueCustomerIds.includes(cust.id) && <span className="px-2 py-1 bg-rose-100 text-rose-700 rounded-full text-[8px] font-black uppercase italic">Stock Due</span>}
               </div>
             )}
          </div>
        ))}
      </div>

      {isAddingCustomer && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-md z-[100] flex items-center justify-center p-4">
          <div className="bg-white rounded-[40px] w-full max-w-lg shadow-2xl animate-in zoom-in duration-300 overflow-hidden">
            <div className="p-8 border-b flex justify-between items-center">
              <h2 className="text-2xl font-black text-slate-900 uppercase italic">Patient Entry</h2>
              <button onClick={() => setIsAddingCustomer(false)}><svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6" /></svg></button>
            </div>
            <form onSubmit={handleCreateCustomer} className="p-8 space-y-6 italic">
              <input required placeholder="Name" className="w-full p-4 bg-slate-50 border rounded-2xl font-bold" value={newCust.name} onChange={e => setNewCust({...newCust, name: e.target.value})} />
              <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3">
                <select
                  className="w-full min-w-0 p-4 bg-slate-50 border rounded-2xl font-bold appearance-none"
                  value={newCust.countryCode}
                  onChange={e => setNewCust({ ...newCust, countryCode: e.target.value })}
                  aria-label="Country code"
                >
                  {PHONE_COUNTRY_CODES.map(({ code, label }) => (
                    <option key={`${code}-${label}`} value={code}>{label}</option>
                  ))}
                </select>
                <input required placeholder="Phone" inputMode="tel" autoComplete="tel-national" className="w-full min-w-0 p-4 bg-slate-50 border rounded-2xl font-bold tracking-wider" value={newCust.phone} onChange={e => setNewCust({...newCust, phone: e.target.value.replace(/\D/g, '').slice(0, getPhoneLocalLimit(newCust.countryCode))})} />
              </div>
              <input required placeholder="Age" className="w-full p-4 bg-slate-50 border rounded-2xl font-bold" value={newCust.age} onChange={e => setNewCust({...newCust, age: e.target.value})} />
              <select className="w-full p-4 bg-slate-50 border rounded-2xl font-bold" value={newCust.gender} onChange={e => setNewCust({ ...newCust, gender: e.target.value })}>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </select>
              <div className="space-y-2">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Entry Date</p>
                <input readOnly className="w-full p-4 bg-slate-100 border rounded-2xl font-bold text-slate-700" value={newCust.entryDate} />
              </div>
              <button type="submit" className="w-full py-5 bg-indigo-600 text-white rounded-[24px] font-black uppercase tracking-widest italic shadow-xl">Register Profile</button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

