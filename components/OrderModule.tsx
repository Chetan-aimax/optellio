
import React, { useCallback, useState, useDeferredValue, useEffect, useMemo, useRef } from 'react';
import { dataService } from '../services/dataService';
import { Order, OrderJob, Customer, InventoryItem, User, OrderStatus, UserRole, CommunicationType, OrderCommunication, InventoryCategory, PaymentMode, Payment, Billing } from '../types';
import { LENS_CLASSES, PAYMENT_MODES, ORDER_STATUSES, USER_ROLES } from '../constants';
import { ReceiptTemplate } from './ReceiptTemplate';
import { getGstBreakdownForItems } from '../utils/tax';
import { ScannerOverlay } from './ScannerOverlay';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { subscribeToCustomers, subscribeToOrders } from '../services/realtimeService';
import { generateInvoicePDF } from '../utils/pdfGenerator';
import { sanitizeStoreName } from '../utils/storeName';
import { getOrderNumberDisplay, getOrderNumberLabel } from '../utils/orderLabel';
import { calculateInclusiveTaxForItems, getTaxRateForCategory } from '../utils/tax';
import { PHONE_COUNTRY_CODES, formatPhoneDisplay, formatWhatsAppPhone, getPhoneLocalLimit, normalizePhoneDigits } from '../utils/phone';
import { createPaymentLink } from '../services/paymentLinkService';
import { UPI_ID, UPI_QR_URL } from '../utils/upi';

interface OrderModuleProps { 
  user: User; 
  setBackAction?: (action: (() => void) | null) => void;
  preselectedCustomer?: Customer | null;
  onOrderFinished?: () => void;
}

const LENS_BRANDS = ['Essilor', 'Zeiss', 'Nikon', 'VRX', 'Hoya', 'Prime', 'Transee', 'Toko', 'Generic', 'Rayban', 'Oakley'];
const CONTACT_LENS_BRANDS = ['B&L', 'J&J', 'Cooper Vision', 'Alcon', 'Menicon', 'Others'];
const SOLUTION_BRANDS = ['Biotrue', 'Renu', 'Aquasoft', 'Alcon', 'Lubricating Drops', 'Others'];
const CONTACT_LENS_CLASSES = ['Contact Lens', ...LENS_CLASSES] as const;
const CONTACT_LENS_CYCLES = [
  { label: 'Daily', months: 1 / 30 },
  { label: 'Monthly', months: 1 },
  { label: '3 Months Disposable', months: 3 },
  { label: '6 Months Disposable', months: 6 },
  { label: '1 Year Disposable', months: 12 }
] as const;
const LENS_FINISH_OPTIONS = ['Transition', 'Clear'] as const;
const LENS_COLOR_OPTIONS = ['Gray', 'Blue', 'Amber', 'Brown', 'Green', 'Purple', 'Other'] as const;
const SALUTATIONS = ['Mr', 'Mrs', 'Miss', 'Ms', 'Dr', 'Shri', 'Smt'];
type OrderFilter = 'ALL' | 'PENDING' | 'DELIVERED' | 'DELIVERED_PAYMENT_PENDING' | 'DELIVER_TODAY' | 'CONTACT_LENS';
type CustomerLookup = {
  customer: Customer;
  historyOrders: Order[];
  isOrderOnly: boolean;
};
const normalizeLookupName = (value: string) => {
  const words = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  // Sales were historically saved both with and without salutations. Treat
  // those versions as the same customer while building the lookup index.
  if (words.length > 1 && SALUTATIONS.some(salutation => salutation.toLowerCase() === words[0])) words.shift();
  return words.join(' ');
};
const customerLookupKey = (name: string, phone: string) => `${normalizeLookupName(name)}|${normalizePhoneDigits(phone)}`;
const compactReferenceNumber = (value: string) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.replace(/^0+(?=\d)/, '');
};
const mergeOrderHistory = (...groups: Array<Order[] | undefined>) => {
  const unique = new Map<string, Order>();
  groups.flat().filter((order): order is Order => Boolean(order)).forEach(order => unique.set(order.id, order));
  return [...unique.values()].sort((a, b) => rxTime(b.createdAt) - rxTime(a.createdAt));
};
const detectPhoneCountryCode = (value: string) => {
  const digits = normalizePhoneDigits(value);
  return [...PHONE_COUNTRY_CODES]
    .sort((a, b) => b.code.length - a.code.length)
    .find(({ code }) => digits.startsWith(code) && digits.length > 10)?.code || '91';
};

const getLocalPhoneNumber = (value: string, countryCode: string = detectPhoneCountryCode(value)) => {
  const digits = normalizePhoneDigits(value);
  const code = normalizePhoneDigits(countryCode);
  const localLimit = getPhoneLocalLimit(code);
  if (code && digits.startsWith(code) && digits.length > code.length) return digits.slice(code.length).slice(0, localLimit);
  return digits.slice(-localLimit);
};

const buildPhoneWithCountryCode = (value: string, countryCode: string) => {
  const code = normalizePhoneDigits(countryCode) || '91';
  const localNumber = getLocalPhoneNumber(value, code);
  return localNumber ? `${code}${localNumber}` : '';
};

const emptyOrderPrescription = () => ({
  pd: '',
  type: 'Single Vision',
  notes: '',
  rightEye: { sph: '', cyl: '', axis: '', add: '', prism: '' },
  leftEye: { sph: '', cyl: '', axis: '', add: '', prism: '' }
});

const rxTime = (value?: string) => {
  const time = value ? new Date(value).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
};

const hasPrescriptionPower = (prescription: any) => {
  const right = prescription?.rightEye || {};
  const left = prescription?.leftEye || {};
  return [prescription?.pd, right.sph, right.cyl, right.axis, right.add, right.prism, left.sph, left.cyl, left.axis, left.add, left.prism]
    .some(value => String(value ?? '').trim());
};

const normalizeOrderPrescription = (prescription: any) => {
  const fallback = emptyOrderPrescription();
  if (!prescription) return fallback;
  return {
    ...fallback,
    ...prescription,
    type: prescription.type || fallback.type,
    rightEye: { ...fallback.rightEye, ...(prescription.rightEye || {}) },
    leftEye: { ...fallback.leftEye, ...(prescription.leftEye || {}) }
  };
};

const pickLatestPrescription = (prescriptions: any[] = [], orders: Order[] = []) => {
  const rxCandidates = prescriptions
    .filter(hasPrescriptionPower)
    .map(rx => ({ source: normalizeOrderPrescription(rx), time: rxTime(rx.date) }));
  const orderCandidates = orders
    .filter(order => hasPrescriptionPower(order.prescription))
    .map(order => ({ source: normalizeOrderPrescription(order.prescription), time: rxTime(order.createdAt) }));
  const latest = [...rxCandidates, ...orderCandidates].sort((a, b) => b.time - a.time)[0];
  return latest?.source || emptyOrderPrescription();
};

const hasOrderDraftContent = (order: any) => {
  if (!order) return false;
  return Boolean(
    String(order.customerName || '').trim() ||
    String(order.customerPhone || '').trim() ||
    String(order.customerAge || '').trim() ||
    (order.items || []).length ||
    hasPrescriptionPower(order.prescription) ||
    Number(order.billing?.advance || 0) > 0 ||
    Number(order.billing?.discount || 0) > 0 ||
    String(order.deliveryDate || '').trim()
  );
};

const createEmptyOrder = () => ({
  customerId: '', customerName: '', customerSalutation: '', customerPhone: '', customerAge: '', items: [],
  prescription: {
    pd: '', type: 'Single Vision' as string, notes: '',
    rightEye: { sph: '', cyl: '', axis: '', add: '', prism: '' },
    leftEye: { sph: '', cyl: '', axis: '', add: '', prism: '' }
  },
  billing: {
    subtotal: 0, discount: 0, discount5: '', discount18: '', total: 0, advance: 0, balance: 0,
    taxAmount: 0, cgstAmount: 0, sgstAmount: 0, paymentMode: 'Cash', payments: [],
    customerGstin: '', customerGstName: '', customerGstRequired: false, isInterstate: false
  },
  deliveryDate: '', deliveryTime: 'Evening'
});

const preserveLongerPaymentLedger = (incoming?: Payment[], existing?: Payment[]) => {
  const incomingPayments = Array.isArray(incoming) ? incoming : [];
  const existingPayments = Array.isArray(existing) ? existing : [];
  return incomingPayments.length >= existingPayments.length ? incomingPayments : existingPayments;
};

export const OrderModule: React.FC<OrderModuleProps> = ({ user, setBackAction, preselectedCustomer, onOrderFinished }) => {
  const isAdminUser = user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN || String(user.role).includes('ADMIN');
  const ordersScopeStoreId = isAdminUser ? '' : user.store_id;
  const [orders, setOrders] = useState<Order[]>(() => (dataService as any).peekCachedOrders?.(ordersScopeStoreId) || []);
  const [customers, setCustomers] = useState<Customer[]>(() => (dataService as any).peekCachedCustomers?.() || []);
  const [inventory, setInventory] = useState<InventoryItem[]>(() => (dataService as any).peekCachedInventory?.(user.store_id) || []);
  const [staff, setStaff] = useState<User[]>(() => (dataService as any).peekCachedStaff?.(user.store_id) || []);
  
  const [isCreating, setIsCreating] = useState(false);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [step, setStep] = useState(1);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [showReceipt, setShowReceipt] = useState<Order | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [staffFilter, setStaffFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<OrderFilter>('ALL');
  const [orderDateFrom, setOrderDateFrom] = useState('');
  const [orderDateTo, setOrderDateTo] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [isConfirmSaveOpen, setIsConfirmSaveOpen] = useState(false);
  const [selectedJobOrders, setSelectedJobOrders] = useState<string[]>([]);
  const [visibleOrderCount, setVisibleOrderCount] = useState(100);
  
  const [inventorySearch, setInventorySearch] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [hasRestoredDraft, setHasRestoredDraft] = useState(false);
  
  const [customLens, setCustomLens] = useState({ 
    brand: LENS_BRANDS[0] as string,
    subType: LENS_CLASSES[0] as string,
    cycleLabel: CONTACT_LENS_CYCLES[0].label as string,
    cycleMonths: CONTACT_LENS_CYCLES[0].months as number,
    finish: '',
    color: '',
    description: '', 
    price: '', 
    category: 'Lens' as InventoryCategory 
  });
  const [manualFrame, setManualFrame] = useState({
    name: '',
    frameId: '',
    price: '',
    type: 'Frame' as InventoryCategory
  });
  
  const [isAddingPayment, setIsAddingPayment] = useState(false);
  const [newPay, setNewPay] = useState({ amount: 0, mode: 'Cash' as PaymentMode, type: '' as Payment['type'] | '' });
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);
  const [isPaymentSubmitting, setIsPaymentSubmitting] = useState(false);
  const [isStatusSubmitting, setIsStatusSubmitting] = useState(false);
  const [isGeneratingPaymentLink, setIsGeneratingPaymentLink] = useState(false);
  const [paymentLinkAmount, setPaymentLinkAmount] = useState<number>(0);
  const [paymentLinkType, setPaymentLinkType] = useState<Payment['type']>('BALANCE');

  const [newOrder, setNewOrder] = useState<any>(createEmptyOrder);
  const [customerCountryCode, setCustomerCountryCode] = useState('91');
  const [previousPurchaseSuggestions, setPreviousPurchaseSuggestions] = useState<Order['items']>([]);
  // Keep keystrokes responsive while the large catalogue/customer/order lists
  // are being filtered and reconciled in the background.
  const deferredInventorySearch = useDeferredValue(inventorySearch);
  const deferredOrderSearch = useDeferredValue(orderSearch);

  const isAdmin = isAdminUser;
  const storeDisplayName = sanitizeStoreName(user.store_name || 'OPTILLIO');
  const draftKey = `optillio-order-draft-${user.user_id}`;
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftRef = useRef<{ key: string; payload: any } | null>(null);
  // Every editor transition invalidates any slower customer-history request
  // started by the previous form. This prevents an old lookup from replacing
  // the customer/order the user has just selected.
  const editorSessionRef = useRef(0);
  const customerLookupRequestRef = useRef(0);
  const onOrderFinishedRef = useRef(onOrderFinished);
  // A slow full-history request must never overwrite a newer local/realtime
  // change that arrived while it was in flight.
  const ordersVersionRef = useRef(0);
  const refreshOrdersRef = useRef<() => void>(() => {});
  const orderPhoneWithCountryCode = () => buildPhoneWithCountryCode(newOrder.customerPhone, customerCountryCode);
  const clearOrderDraft = () => {
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
    draftSaveTimerRef.current = null;
    pendingDraftRef.current = null;
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // Ignore storage errors
    }
  };
  const restoreOrderDraft = () => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed?.newOrder || !hasOrderDraftContent(parsed.newOrder)) return false;

      editorSessionRef.current += 1;
      customerLookupRequestRef.current += 1;
      setIsCreating(true);
      setEditingOrder(parsed.editingOrder || null);
      setStep(Math.min(3, Math.max(1, Number(parsed.step) || 1)));
      setCustomerCountryCode(normalizePhoneDigits(parsed.customerCountryCode || '') || '91');
      setNewOrder(parsed.newOrder);
      return true;
    } catch {
      clearOrderDraft();
      return false;
    }
  };
  const startBlankOrder = () => {
    editorSessionRef.current += 1;
    customerLookupRequestRef.current += 1;
    clearOrderDraft();
    setIsCreating(true);
    setEditingOrder(null);
    setStep(1);
    setCustomerCountryCode('91');
    setNewOrder(createEmptyOrder());
  };
  const startOrResumeOrder = () => {
    // A lookup is most useful when it is current. Refresh quietly when the
    // sale dialog opens in case this device missed a realtime event while idle.
    void dataService.getCustomers().then(data => setCustomers(data)).catch(() => {});
    refreshOrdersRef.current();
    if (!restoreOrderDraft()) startBlankOrder();
  };

  useEffect(() => {
    onOrderFinishedRef.current = onOrderFinished;
  }, [onOrderFinished]);

  const closeOrderEditor = useCallback(() => {
    editorSessionRef.current += 1;
    customerLookupRequestRef.current += 1;
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
    draftSaveTimerRef.current = null;
    pendingDraftRef.current = null;
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // Ignore storage errors.
    }
    setIsConfirmSaveOpen(false);
    setIsCreating(false);
    setEditingOrder(null);
    setStep(1);
    setCustomerSearch('');
    setInventorySearch('');
    setPreviousPurchaseSuggestions([]);
    setNewOrder(createEmptyOrder());
    onOrderFinishedRef.current?.();
  }, [draftKey]);

  useEffect(() => {
    if (hasRestoredDraft) return;
    try {
      if (!isCreating && !editingOrder && !preselectedCustomer) restoreOrderDraft();
    } catch {
      // Ignore corrupted draft data
    } finally {
      setHasRestoredDraft(true);
    }
  }, [draftKey, hasRestoredDraft, isCreating, editingOrder, preselectedCustomer]);

  useEffect(() => {
    if (!isCreating) return;
    try {
      if (!hasOrderDraftContent(newOrder)) return;
      const payload = {
        version: 2,
        mode: editingOrder ? 'edit' : 'create',
        newOrder,
        step,
        customerCountryCode,
        editingOrder,
        savedAt: new Date().toISOString()
      };
      // Persist after the user pauses. Serializing a complete order draft on
      // every keystroke was blocking the main thread on larger orders.
      pendingDraftRef.current = { key: draftKey, payload };
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = setTimeout(() => {
        const pending = pendingDraftRef.current;
        pendingDraftRef.current = null;
        draftSaveTimerRef.current = null;
        if (!pending) return;
        try {
          localStorage.setItem(pending.key, JSON.stringify(pending.payload));
        } catch {
          // Ignore storage errors.
        }
      }, 450);
    } catch {
      // Ignore storage errors
    }
    return () => {
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    };
  }, [draftKey, isCreating, editingOrder, newOrder, step, customerCountryCode]);

  useEffect(() => () => {
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
    const pending = pendingDraftRef.current;
    pendingDraftRef.current = null;
    if (!pending) return;
    try {
      localStorage.setItem(pending.key, JSON.stringify(pending.payload));
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const applyCustomerToOrder = async (lookup: CustomerLookup) => {
    const { customer: cust, isOrderOnly } = lookup;
    const editorSession = editorSessionRef.current;
    const requestId = ++customerLookupRequestRef.current;
    let history: { orders: Order[]; prescriptions: any[] } = { orders: lookup.historyOrders, prescriptions: [] };
    if (!isOrderOnly) {
      try {
        const remoteHistory = await dataService.getCustomerFullHistory(cust.id);
        history = {
          orders: mergeOrderHistory(lookup.historyOrders, remoteHistory.orders),
          prescriptions: remoteHistory.prescriptions || []
        };
      } catch {
        try {
          const prescriptions = await dataService.getPrescriptionsByCustomer(cust.id);
          history = { orders: lookup.historyOrders, prescriptions };
        } catch {
          // Local order history still supplies the previously recorded power and purchases.
        }
      }
    }

    // The user may have chosen another customer, switched to another order,
    // or closed the editor while this request was in flight.
    if (editorSession !== editorSessionRef.current || requestId !== customerLookupRequestRef.current) return;

    const latestOrder = [...history.orders].sort((a, b) => rxTime(b.createdAt) - rxTime(a.createdAt))[0];
    const savedPhone = cust.phone || latestOrder?.customerPhone || '';
    setPreviousPurchaseSuggestions(latestOrder?.items || []);

    setCustomerCountryCode(detectPhoneCountryCode(savedPhone));
    setNewOrder((prev: any) => {
      const nextPrescription = pickLatestPrescription(history.prescriptions, history.orders);

      return {
        ...prev,
        customerId: isOrderOnly ? '' : cust.id,
        customerName: cust.name,
        customerSalutation: cust.salutation || '',
        customerPhone: getLocalPhoneNumber(savedPhone, detectPhoneCountryCode(savedPhone)),
        customerAge: cust.age || '',
        prescription: nextPrescription,
        billing: {
          ...prev.billing,
          customerGstin: cust.gstin || latestOrder?.billing?.customerGstin || '',
          customerGstName: cust.gstName || latestOrder?.billing?.customerGstName || '',
          customerGstRequired: !!(cust.gstRequired || latestOrder?.billing?.customerGstRequired)
        }
      };
    });

    setStep(2);
  };

  useEffect(() => {
    let mounted = true;
    const refreshOrders = async () => {
      const requestVersion = ordersVersionRef.current;
      try {
        let data: Order[] = [];
        try {
          data = await ((dataService as any).getOrdersLive?.(ordersScopeStoreId) || dataService.getOrders(ordersScopeStoreId));
        } catch {
          data = await dataService.getOrders(ordersScopeStoreId);
        }
        if (mounted && requestVersion === ordersVersionRef.current) setOrders(data);
      } catch (e) {
        console.error("Orders refresh failed", e);
      }
    };
    refreshOrdersRef.current = () => { void refreshOrders(); };
    dataService.getCustomers().then(data => { if (mounted) setCustomers(data); });
    dataService.getInventory(user.store_id).then(data => { if (mounted) setInventory(data); });
    dataService.getStaff(user.store_id).then(data => { if (mounted) setStaff(data); });
    void refreshOrders();
    const unsubscribeCustomers = subscribeToCustomers((data) => {
      if (mounted) setCustomers((data || []) as Customer[]);
    });
    const unsubscribe = subscribeToOrders(ordersScopeStoreId, (data) => {
      if (!mounted) return;
      const nextOrders = (data || []) as Order[];
      ordersVersionRef.current += 1;
      setOrders(nextOrders);
      setSelectedOrder((prev) => {
        if (!prev) return prev;
        return nextOrders.find((order) => order.id === prev.id) || prev;
      });
      setShowReceipt((prev) => {
        if (!prev) return prev;
        return nextOrders.find((order) => order.id === prev.id) || prev;
      });
    });
    const refreshTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void refreshOrders();
    // Realtime handles normal updates immediately. Retain a less frequent
    // fallback refresh for a missed event without repeatedly parsing the
    // complete order history during mobile/tablet use.
    }, 90000);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void refreshOrders();
      }
    };
    const onNetworkReconnect = () => void refreshOrders();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onNetworkReconnect);
      window.addEventListener('online', onNetworkReconnect);
      window.addEventListener('pageshow', onNetworkReconnect);
    }
    return () => { 
      mounted = false; 
      clearInterval(refreshTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onNetworkReconnect);
        window.removeEventListener('online', onNetworkReconnect);
        window.removeEventListener('pageshow', onNetworkReconnect);
      }
      if (unsubscribeCustomers) unsubscribeCustomers();
      if (unsubscribe) unsubscribe();
      refreshOrdersRef.current = () => {};
    };
  }, [ordersScopeStoreId, user.store_id]);

  useEffect(() => {
    if (preselectedCustomer) {
      editorSessionRef.current += 1;
      customerLookupRequestRef.current += 1;
      setIsCreating(true);
      setEditingOrder(null);
      setIsConfirmSaveOpen(false);
      setStep(1);
      applyCustomerToOrder({ customer: preselectedCustomer, historyOrders: [], isOrderOnly: false });
    }
  }, [preselectedCustomer]);

  useEffect(() => {
    if (!setBackAction) return;

    const mode = showReceipt ? 'receipt' : (isCreating || editingOrder ? 'create' : (selectedOrder ? 'details' : (isScanning ? 'scan' : 'list')));

    if (mode === 'receipt') {
      setBackAction(() => () => setShowReceipt(null));
    } else if (mode === 'create') {
      setBackAction(() => closeOrderEditor);
    } else if (mode === 'details') {
      setBackAction(() => () => setSelectedOrder(null));
    } else if (mode === 'scan') {
      setBackAction(() => () => setIsScanning(false));
    } else {
      setBackAction(null);
    }
  }, [showReceipt, isCreating, editingOrder, selectedOrder, isScanning, setBackAction, closeOrderEditor]);

  const getPaidFromBilling = (billing?: Partial<Billing> | null) => {
    const payments = (billing?.payments || []) as Payment[];
    const advancePaymentsTotal = payments
      .filter(p => p.type === 'ADVANCE')
      .reduce((sum, p) => sum + (p.amount ?? 0), 0);
    const nonAdvancePaymentsTotal = payments
      .filter(p => p.type !== 'ADVANCE')
      .reduce((sum, p) => sum + (p.amount ?? 0), 0);
    const advanceField = Number(billing?.advance ?? 0) || 0;
    const effectiveAdvance = advancePaymentsTotal > 0 ? advancePaymentsTotal : advanceField;
    return nonAdvancePaymentsTotal + effectiveAdvance;
  };

  const syncAdvancePayment = (billing: Billing, fallbackTimestamp?: string): Billing => {
    const existingPayments = [...((billing.payments || []) as Payment[])];
    const nonAdvancePayments = existingPayments.filter(p => p.type !== 'ADVANCE');
    const existingAdvance = existingPayments.find(p => p.type === 'ADVANCE');
    const advanceAmount = Math.max(0, Number(billing.advance ?? 0) || 0);
    const paymentMode = (billing.paymentMode as PaymentMode) || existingAdvance?.mode || 'Cash';

    const payments = advanceAmount > 0
      ? [
          ...nonAdvancePayments,
          {
            id: existingAdvance?.id || `PAY-ADV-${Date.now()}`,
            amount: advanceAmount,
            mode: paymentMode,
            type: 'ADVANCE' as const,
            timestamp: existingAdvance?.timestamp || fallbackTimestamp || new Date().toISOString()
          }
        ]
      : nonAdvancePayments;

    const paid = getPaidFromBilling({ ...billing, payments });
    return {
      ...billing,
      payments,
      balance: Math.max(0, (billing.total ?? 0) - paid)
    };
  };

  const calculateBilling = (currentOrder: any) => {
    const items = currentOrder.items || [];
    const subtotal = items.reduce((sum: number, i: any) => sum + ((parseFloat(i.price) || 0) * (i.quantity || 1)), 0);
    const slabTotals = items.reduce((acc: Record<number, number>, item: any) => {
      const rate = getTaxRateForCategory(item.type);
      const lineTotal = (parseFloat(item.price) || 0) * (item.quantity || 1);
      acc[rate] = (acc[rate] || 0) + lineTotal;
      return acc;
    }, {});
    const uniqueRates = Object.keys(slabTotals).map(Number).filter(n => Number.isFinite(n));
    const hasMixedSlabs = uniqueRates.length > 1;

    const rawDiscount = parseFloat(currentOrder.billing?.discount) || 0;
    const rawDiscount5 = parseFloat(currentOrder.billing?.discount5) || 0;
    const rawDiscount18 = parseFloat(currentOrder.billing?.discount18) || 0;

    const slabDiscount5 = Math.min(Math.max(0, rawDiscount5), slabTotals[5] || 0);
    const slabDiscount18 = Math.min(Math.max(0, rawDiscount18), slabTotals[18] || 0);
    const discount = hasMixedSlabs
      ? Number((slabDiscount5 + slabDiscount18).toFixed(2))
      : Math.min(Math.max(0, rawDiscount), subtotal);

    const total = Math.max(0, subtotal - discount);

    const taxAmount = hasMixedSlabs
      ? Number(items.reduce((sum: number, item: any) => {
          const rate = getTaxRateForCategory(item.type);
          const lineTotal = (parseFloat(item.price) || 0) * (item.quantity || 1);
          const slabTotal = slabTotals[rate] || 0;
          const slabDiscount = rate === 18 ? slabDiscount18 : slabDiscount5;
          const slabShare = slabTotal > 0 ? lineTotal / slabTotal : 0;
          const netInclusive = Math.max(0, lineTotal - (slabDiscount * slabShare));
          const base = netInclusive / (1 + (rate / 100));
          return sum + (netInclusive - base);
        }, 0).toFixed(2))
      : calculateInclusiveTaxForItems(items, discount);
    const paid = getPaidFromBilling(currentOrder.billing);
    const balance = Math.max(0, total - paid);
    
    return { 
      ...currentOrder.billing, 
      subtotal, 
      discount,
      discount5: hasMixedSlabs ? slabDiscount5 : '',
      discount18: hasMixedSlabs ? slabDiscount18 : '',
      taxAmount, 
      cgstAmount: Number((taxAmount / 2).toFixed(2)), 
      sgstAmount: Number((taxAmount / 2).toFixed(2)), 
      total, 
      balance 
    };
  };

  const buildDisplayName = (salutation: string, name: string) => {
    const s = (salutation || '').trim();
    const n = (name || '').trim();
    if (!s) return n;
    return `${s} ${n}`.trim();
  };

  const splitSalutation = (fullName: string) => {
    const raw = (fullName || '').trim();
    if (!raw) return { salutation: '', name: '' };
    const parts = raw.split(/\s+/);
    const first = parts[0]?.replace(/\./g, '');
    const match = SALUTATIONS.find(s => s.toLowerCase() === (first || '').toLowerCase());
    if (match) {
      return { salutation: match, name: parts.slice(1).join(' ') };
    }
    return { salutation: '', name: raw };
  };

  const formatOrderDate = (dateValue?: string) => {
    if (!dateValue) return 'N/A';
    const date = new Date(dateValue);
    if (Number.isNaN(date.getTime())) return 'N/A';
    return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const getLocalDateKey = (dateValue?: string) => {
    if (!dateValue) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return dateValue;
    const date = new Date(dateValue);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-CA');
  };

  const upsertOrder = (updated: Order) => {
    ordersVersionRef.current += 1;
    setOrders(prev => {
      const idx = prev.findIndex(o => o.id === updated.id);
      if (idx === -1) return [updated, ...prev];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
    setSelectedOrder(prev => prev?.id === updated.id ? updated : prev);
    setShowReceipt(prev => prev?.id === updated.id ? updated : prev);
  };

  const addItemToOrder = (item: InventoryItem) => {
    const existing = newOrder.items.find((i: any) => i.productId === item.id);
    let updatedItems;
    if (existing) updatedItems = newOrder.items.map((i: any) => i.productId === item.id ? { ...i, quantity: i.quantity + 1 } : i);
    else updatedItems = [...newOrder.items, { productId: item.id, sku: item.skuCode, productName: [item.productName, item.brand].filter(Boolean).join(' | '), quantity: 1, price: item.sellingPrice, type: item.category, hsn: item.category === 'Sunglasses' ? '9004' : (item.category === 'Frame' ? '9003' : '9001') }];
    const updatedOrder = { ...newOrder, items: updatedItems };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
    setInventorySearch('');
  };

  const addPreviousPurchaseSuggestion = (previousItem: Order['items'][number]) => {
    const matchingStock = inventory.find(item => item.id === previousItem.productId || item.skuCode === previousItem.sku);
    if (matchingStock) {
      addItemToOrder(matchingStock);
      return;
    }
    const restoredItem = {
      ...previousItem,
      productId: `PREVIOUS-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      quantity: previousItem.quantity || 1
    };
    const updatedOrder = { ...newOrder, items: [...newOrder.items, restoredItem] };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
  };

  const addManualLens = () => {
    const needsLensFinish = customLens.category === 'Lens' || customLens.category === 'Sunglass Lens';
    const requiresLensColor = needsLensFinish && customLens.finish === 'Transition';
    if (!customLens.price) return;
    if (needsLensFinish && (!customLens.finish || (requiresLensColor && !customLens.color))) {
      alert('Please select Transition/Clear. Colour is required only for Transition lenses.');
      return;
    }
    const cycleSuffix = customLens.category === 'Contact Lens' ? ` - ${customLens.cycleLabel}` : '';
    const finishSuffix = needsLensFinish ? ` - ${customLens.finish}${customLens.color ? ` ${customLens.color}` : ''}` : '';
    const productName = `${customLens.brand} ${customLens.subType}${cycleSuffix}${finishSuffix}${customLens.description ? ': ' + customLens.description : ''}`;
    const manualItem = {
      productId: `ML-${Math.random().toString(36).substring(7).toUpperCase()}`,
      sku: 'MANUAL-LENS',
      productName,
      quantity: 1,
      price: parseFloat(customLens.price) || 0,
      type: customLens.category,
      hsn: '9001',
      lensFinish: needsLensFinish ? customLens.finish : undefined,
      lensColor: needsLensFinish ? customLens.color : undefined,
      lensCycleLabel: customLens.category === 'Contact Lens' ? customLens.cycleLabel : undefined,
      lensCycleMonths: customLens.category === 'Contact Lens' ? customLens.cycleMonths : undefined
    };
    const updatedOrder = { ...newOrder, items: [...newOrder.items, manualItem] };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
    const resetBrand = customLens.category === 'Contact Lens'
      ? CONTACT_LENS_BRANDS[0]
      : customLens.category === 'Solution'
      ? SOLUTION_BRANDS[0]
      : LENS_BRANDS[0];
    const resetSubType = customLens.category === 'Contact Lens'
      ? CONTACT_LENS_CLASSES[0]
      : customLens.category === 'Solution'
      ? 'Solution'
      : LENS_CLASSES[0];
    setCustomLens({
      brand: resetBrand as string,
      subType: resetSubType as string,
      cycleLabel: CONTACT_LENS_CYCLES[0].label as string,
      cycleMonths: CONTACT_LENS_CYCLES[0].months as number,
      finish: '',
      color: '',
      description: '',
      price: '',
      category: customLens.category
    });
  };

  const cartTaxRates = useMemo(() => {
    const rates = Array.from(
      new Set((newOrder.items || []).map((item: any) => Number(getTaxRateForCategory(item.type)) || 5))
    ) as number[];
    return rates.sort((a, b) => a - b);
  }, [newOrder.items]);

  const hasMixedGstSlabs = cartTaxRates.length > 1;
  const slabSubtotal5 = useMemo(() => {
    return (newOrder.items || []).reduce((sum: number, item: any) => {
      const lineTotal = (parseFloat(item.price) || 0) * (item.quantity || 1);
      return getTaxRateForCategory(item.type) === 5 ? sum + lineTotal : sum;
    }, 0);
  }, [newOrder.items]);
  const slabSubtotal18 = useMemo(() => {
    return (newOrder.items || []).reduce((sum: number, item: any) => {
      const lineTotal = (parseFloat(item.price) || 0) * (item.quantity || 1);
      return getTaxRateForCategory(item.type) === 18 ? sum + lineTotal : sum;
    }, 0);
  }, [newOrder.items]);
  const gstBreakdown = useMemo(
    () => getGstBreakdownForItems(newOrder.items || [], newOrder.billing?.discount ?? 0),
    [newOrder.items, newOrder.billing?.discount]
  );

  const hasTextValue = (value: unknown) => {
    if (value === undefined || value === null) return false;
    return String(value).trim() !== '';
  };

  const isMixedDiscountIncomplete = hasMixedGstSlabs && (
    !hasTextValue(newOrder.billing?.discount5) || !hasTextValue(newOrder.billing?.discount18)
  );

  const addManualFrame = () => {
    const rawPrice = parseFloat(manualFrame.price);
    const price = Number.isNaN(rawPrice) ? 0 : rawPrice;
    const name = manualFrame.name.trim();
    const frameId = manualFrame.frameId.trim();
    if (!price || (!name && !frameId)) return;
    const productName = name ? (frameId ? `${name} (${frameId})` : name) : frameId;
    const frameType = manualFrame.type === 'Sunglasses' ? 'Sunglasses' : 'Frame';
    const hsn = frameType === 'Sunglasses' ? '9004' : '9003';
    const manualItem = { productId: `MF-${Math.random().toString(36).substring(7).toUpperCase()}`, sku: frameId || 'MANUAL-FRAME', productName, quantity: 1, price, type: frameType, hsn };
    const updatedOrder = { ...newOrder, items: [...newOrder.items, manualItem] };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
    setManualFrame({ name: '', frameId: '', price: '', type: 'Frame' as InventoryCategory });
  };

  const removeItem = (pid: string) => {
    const updatedItems = newOrder.items.filter((i: any) => i.productId !== pid);
    const updatedOrder = { ...newOrder, items: updatedItems };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
  };

  const itemNeedsLensFinish = (item: { type: InventoryCategory }) => item.type === 'Lens' || item.type === 'Sunglass Lens';
  const itemNeedsLensColor = (lensFinish?: string) => lensFinish === 'Transition';

  const formatLensChoice = (item: any) => {
    if (!itemNeedsLensFinish(item) || !item.lensFinish) return '';
    return item.lensColor ? `${item.lensFinish} ${item.lensColor}` : item.lensFinish;
  };

  const getItemDisplayName = (item: any) => {
    const lensChoice = formatLensChoice(item);
    if (!lensChoice) return item.productName;
    return item.productName.includes(lensChoice) ? item.productName : `${item.productName} - ${lensChoice}`;
  };

  const hasIndividualJobs = (order: Order) => Array.isArray(order.jobs) && order.jobs.length > 0;
  const getJobItemLabel = (order: Order, job: OrderJob) => {
    const item = order.items?.[job.itemIndex];
    if (!item) return 'Lens job';
    const unitSuffix = Number(item.quantity || 1) > 1 ? ` · Pair ${job.unitNumber}` : '';
    return `${getItemDisplayName(item)}${unitSuffix}`;
  };
  const getJobStatusSummary = (order: Order) => hasIndividualJobs(order)
    ? order.jobs!.map(job => `${job.code} · ${job.status.replace('_', ' ')}`).join('   |   ')
    : '';

  const updateItemLensMeta = (pid: string, lensFinish: string, lensColor: string) => {
    const updatedItems = newOrder.items.map((i: any) => {
      if (i.productId !== pid) return i;
      return { ...i, lensFinish, lensColor };
    });
    const updatedOrder = { ...newOrder, items: updatedItems };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
  };

  const updateItemPrice = (pid: string, priceValue: string) => {
    const price = parseFloat(priceValue);
    const updatedItems = newOrder.items.map((i: any) => {
      if (i.productId !== pid) return i;
      return { ...i, price: Number.isNaN(price) ? 0 : price };
    });
    const updatedOrder = { ...newOrder, items: updatedItems };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
  };

  const updateItemQuantity = (pid: string, quantityValue: string) => {
    const parsed = parseInt(quantityValue, 10);
    const quantity = Number.isNaN(parsed) ? 1 : Math.max(1, parsed);
    const updatedItems = newOrder.items.map((i: any) => {
      if (i.productId !== pid) return i;
      return { ...i, quantity };
    });
    const updatedOrder = { ...newOrder, items: updatedItems };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
  };

  const updateItemName = (pid: string, productName: string) => {
    const updatedItems = newOrder.items.map((i: any) => {
      if (i.productId !== pid) return i;
      return { ...i, productName };
    });
    const updatedOrder = { ...newOrder, items: updatedItems };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
  };

  const updateItemType = (pid: string, nextType: InventoryCategory) => {
    const hsn = nextType === 'Sunglasses' ? '9004' : (nextType === 'Frame' ? '9003' : '9001');
    const updatedItems = newOrder.items.map((i: any) => {
      if (i.productId !== pid) return i;
      return {
        ...i,
        type: nextType,
        hsn,
        lensFinish: nextType === 'Lens' || nextType === 'Sunglass Lens' ? i.lensFinish : undefined,
        lensColor: nextType === 'Lens' || nextType === 'Sunglass Lens' ? i.lensColor : undefined
      };
    });
    const updatedOrder = { ...newOrder, items: updatedItems };
    setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
  };

  const handleCreateOrder = async () => {
    if (isProcessing) return;
    const hasIncompleteLensSelections = (newOrder.items || []).some((item: any) => itemNeedsLensFinish(item) && (!item.lensFinish || (itemNeedsLensColor(item.lensFinish) && !item.lensColor)));
    if (hasIncompleteLensSelections) {
      alert('Please select Transition/Clear for all lens items. Colour is required only for Transition lenses.');
      return;
    }
    if (isMixedDiscountIncomplete) {
      alert('Please enter discount for both 5% and 18% GST slabs.');
      return;
    }
    setIsProcessing(true);
    try {
      const displayName = buildDisplayName(newOrder.customerSalutation, newOrder.customerName);
      const finalCustomerPhone = orderPhoneWithCountryCode();

      if (editingOrder) {
        let customerId = newOrder.customerId || editingOrder.customerId || '';
        if (customerId && !customers.some(customer => customer.id === customerId)) customerId = '';
        if (!customerId) {
          const originalPhone = normalizePhoneDigits(editingOrder.customerPhone || '').slice(-10);
          const matchingCustomers = customers.filter(customer =>
            originalPhone.length === 10 && normalizePhoneDigits(customer.phone || '').slice(-10) === originalPhone
          );
          const originalName = normalizeLookupName(editingOrder.customerName || '');
          const matchingCustomer = matchingCustomers.find(customer =>
            normalizeLookupName(customer.name || '') === originalName
          ) || (matchingCustomers.length === 1 ? matchingCustomers[0] : undefined);
          customerId = matchingCustomer?.id || '';
        }
        if (!customerId) {
          const createdCustomer = await dataService.createCustomer({
            name: newOrder.customerName,
            phone: finalCustomerPhone,
            age: newOrder.customerAge,
            salutation: newOrder.customerSalutation,
            gstin: newOrder.billing?.customerGstin?.trim(),
            gstName: newOrder.billing?.customerGstName?.trim(),
            gstRequired: !!newOrder.billing?.customerGstRequired
          });
          customerId = createdCustomer.id;
          setCustomers(previous => [...previous, createdCustomer]);
        }
        const billing = calculateBilling(newOrder);
        const basePayments = preserveLongerPaymentLedger(newOrder.billing?.payments, editingOrder.billing?.payments);
        const finalBilling = syncAdvancePayment(
          {
            ...billing,
            payments: basePayments,
            paymentMode: (newOrder.billing?.paymentMode as PaymentMode) || billing.paymentMode
          } as Billing,
          editingOrder.createdAt
        );
        const updated = await dataService.updateOrder(editingOrder.id, {
          customerId,
          customerName: displayName,
          customerPhone: finalCustomerPhone,
          customerAge: newOrder.customerAge,
          items: newOrder.items,
          prescription: newOrder.prescription,
          billing: finalBilling,
          deliveryDate: newOrder.deliveryDate,
          deliveryTime: newOrder.deliveryTime
        });

        if (!updated) {
          throw new Error('The order could not be updated. Please try again.');
        }

        // An order edit is also a customer edit. Keeping only the order row in
        // sync makes the next customer lookup restore the old phone/name.
        if (customerId) {
          const customerUpdate = await dataService.updateCustomer(customerId, {
            name: newOrder.customerName,
            phone: finalCustomerPhone,
            age: newOrder.customerAge,
            salutation: newOrder.customerSalutation,
            gstin: newOrder.billing?.customerGstin?.trim(),
            gstName: newOrder.billing?.customerGstName?.trim(),
            gstRequired: !!newOrder.billing?.customerGstRequired
          });
          if (!customerUpdate?.success) {
            console.warn('[ORDER-UPDATE] Customer update failed:', customerUpdate?.message);
            alert(`Order updated, but customer details could not be synced${customerUpdate?.message ? `: ${customerUpdate.message}` : '.'}`);
          } else {
            setCustomers(prev => prev.map(customer => customer.id === customerId
              ? { ...customer, name: newOrder.customerName, phone: finalCustomerPhone, age: newOrder.customerAge, salutation: newOrder.customerSalutation, gstin: newOrder.billing?.customerGstin?.trim(), gstName: newOrder.billing?.customerGstName?.trim(), gstRequired: !!newOrder.billing?.customerGstRequired }
              : customer));
          }
        }

        upsertOrder(updated);
        closeOrderEditor();
        return;
      }

      let finalCustomerId = newOrder.customerId;
      if (!finalCustomerId) {
        const createdCust = await dataService.createCustomer({
          name: newOrder.customerName,
          phone: finalCustomerPhone,
          age: newOrder.customerAge,
          salutation: newOrder.customerSalutation,
          gstin: newOrder.billing?.customerGstin?.trim(),
          gstName: newOrder.billing?.customerGstName?.trim(),
          gstRequired: !!newOrder.billing?.customerGstRequired
        });
        finalCustomerId = createdCust.id;
      } else {
        const gstPayload = {
          salutation: newOrder.customerSalutation,
          phone: finalCustomerPhone,
          gstin: newOrder.billing?.customerGstin?.trim(),
          gstName: newOrder.billing?.customerGstName?.trim(),
          gstRequired: !!newOrder.billing?.customerGstRequired
        };
        if (gstPayload.salutation || gstPayload.phone || gstPayload.gstRequired || gstPayload.gstin || gstPayload.gstName) {
          await dataService.updateCustomer(finalCustomerId, gstPayload);
        }
      }

      const billing = calculateBilling(newOrder);
      const advanceAmt = billing.advance || 0;
      const initialPayments: Payment[] = [];
      
      if (advanceAmt > 0) {
        initialPayments.push({
          id: `PAY-${Date.now()}`,
          amount: advanceAmt,
          mode: newOrder.billing.paymentMode as PaymentMode,
          type: 'ADVANCE',
          timestamp: new Date().toISOString()
        });
      }
      
      const finalBilling = { ...billing, payments: initialPayments };
      const res = await dataService.createOrder(user.store_id, user, { ...newOrder, customerId: finalCustomerId, customerName: displayName, customerPhone: finalCustomerPhone, billing: finalBilling });

      if (res) {
        upsertOrder(res);
        closeOrderEditor();
      }
    } catch (err: any) { 
      console.error("Order Creation Error:", err);
      alert(`System Error: ${err.message || "Failed to create order."}`); 
    } finally { 
      setIsProcessing(false); 
    }
  };

  const confirmSaveChanges = () => {
    setIsConfirmSaveOpen(false);
    handleCreateOrder();
  };

  const updateStatus = async (oid: string, status: OrderStatus) => {
    if (isStatusSubmitting || isPaymentSubmitting || isProcessing) return;
    const existingOrder = selectedOrder?.id === oid ? selectedOrder : orders.find(o => o.id === oid);
    if (!existingOrder || existingOrder.status === status) return;
    if (status === 'DELIVERED' && existingOrder && getOrderBalance(existingOrder) > 0) {
      const proceed = confirm("This order has pending payment. Mark as delivered anyway?");
      if (!proceed) return;
    }

    setIsStatusSubmitting(true);
    try {
      const statusUpdated = await dataService.updateOrderStatus(oid, status);
      if (!statusUpdated) throw new Error('The server did not confirm this status change.');
      // `update_order_status_tx` commits the status, invoice and delivery
      // timestamp as one database transaction. Do not issue a second update:
      // it can race a payment update and overwrite the ledger with stale data.
      setSelectedOrder(current => current?.id === oid ? statusUpdated : current);
      upsertOrder(statusUpdated);

      // Re-read the committed row once so a delayed/reordered realtime event
      // cannot leave the Hub showing an older lifecycle or payment ledger.
      const confirmed = await dataService.getOrderByNumber(statusUpdated.orderNumber);
      if (confirmed?.id === oid) {
        setSelectedOrder(current => current?.id === oid ? confirmed : current);
        upsertOrder(confirmed);
      }
    } catch (err) {
      console.error("Status update failed:", err);
      alert("Status update failed. Please try again.");
    } finally {
      setIsStatusSubmitting(false);
    }
  };

  const updateJobStatus = async (order: Order, job: OrderJob, status: OrderStatus) => {
    if (isStatusSubmitting || isPaymentSubmitting || isProcessing || job.status === status) return;
    const isFinalDelivery = status === 'DELIVERED' && (order.jobs || []).every(existing => existing.id === job.id || existing.status === 'DELIVERED');
    if (isFinalDelivery && getOrderBalance(order) > 0) {
      const proceed = confirm('This is the final job and the order has pending payment. Issue the invoice and mark it delivered anyway?');
      if (!proceed) return;
    }

    setIsStatusSubmitting(true);
    try {
      const statusUpdated = await dataService.updateOrderJobStatus(order.id, job.id, status);
      if (!statusUpdated) throw new Error('The server did not confirm this job status change.');
      setSelectedOrder(current => current?.id === order.id ? statusUpdated : current);
      upsertOrder(statusUpdated);

      const confirmed = await dataService.getOrderByNumber(statusUpdated.orderNumber);
      if (confirmed?.id === order.id) {
        setSelectedOrder(current => current?.id === order.id ? confirmed : current);
        upsertOrder(confirmed);
      }
    } catch (err) {
      console.error('Job status update failed:', err);
      alert('Job status update failed. Please try again.');
    } finally {
      setIsStatusSubmitting(false);
    }
  };

  const getDeliveredStamp = (order: Order | null) => {
    if (!order) return null;
    const date = order.deliveredDate || order.billing?.deliveredDate || (order.deliveredAt || order.billing?.deliveredAt || '').toString().split('T')[0];
    const time = order.deliveredTime || order.billing?.deliveredTime;
    if (!date && order.status !== 'DELIVERED') return null;
    if (!date && order.deliveryDate) return { date: order.deliveryDate, time: order.deliveryTime || '' };
    return { date, time: time || '' };
  };

  const handleAddPaymentEntry = async () => {
    if (!selectedOrder || newPay.amount <= 0 || !newPay.type || isPaymentSubmitting || isStatusSubmitting || isProcessing) return;
    const paymentToAdd: Omit<Payment, 'id' | 'timestamp'> = {
      amount: newPay.amount,
      mode: newPay.mode,
      type: newPay.type,
    };
    const existing = selectedOrder.billing?.payments || [];
    const now = Date.now();
    const hasDuplicate = existing.some(p => {
      if (editingPayment?.id && p.id === editingPayment.id) return false;
      if (p.amount !== paymentToAdd.amount || p.mode !== paymentToAdd.mode || p.type !== paymentToAdd.type) return false;
      const ts = p.timestamp ? new Date(p.timestamp).getTime() : 0;
      return ts && Math.abs(now - ts) < 120000; // 2 min window
    });
    if (hasDuplicate) {
      alert("A similar payment was just recorded. Please refresh and verify before adding again.");
      return;
    }
    setIsPaymentSubmitting(true);
    try {
      let updated;
      if (editingPayment) {
        updated = editingPayment.id
          ? await dataService.updatePayment(selectedOrder.id, editingPayment.id, paymentToAdd)
          : await dataService.updatePaymentByMatch(selectedOrder.id, {
              amount: editingPayment.amount,
              mode: editingPayment.mode,
              type: editingPayment.type,
              timestamp: editingPayment.timestamp,
            }, paymentToAdd);
        if (!updated && editingPayment.type === 'ADVANCE') {
          const existingPayments = [...(selectedOrder.billing?.payments || [])];
          const nextBilling: Billing = {
            ...(selectedOrder.billing as Billing),
            payments: existingPayments,
            paymentMode: paymentToAdd.mode,
          };

          if (paymentToAdd.type === 'ADVANCE') {
            nextBilling.advance = paymentToAdd.amount;
          } else {
            nextBilling.advance = 0;
            nextBilling.payments = [
              ...existingPayments,
              {
                id: `PAY-${Date.now()}`,
                amount: paymentToAdd.amount,
                mode: paymentToAdd.mode,
                type: 'BALANCE',
                timestamp: editingPayment.timestamp || new Date().toISOString(),
              },
            ];
          }

          nextBilling.balance = Math.max(0, (nextBilling.total ?? 0) - getPaidFromBilling(nextBilling));
          updated = await dataService.updateOrder(selectedOrder.id, { billing: nextBilling });
        }
      } else {
        updated = await dataService.addPayment(selectedOrder.id, paymentToAdd);
      }
      if (updated) { 
        setSelectedOrder(current => current?.id === updated.id ? updated : current);
        upsertOrder(updated);
        const confirmed = await dataService.getOrderByNumber(updated.orderNumber);
        if (confirmed?.id === updated.id) {
          setSelectedOrder(current => current?.id === confirmed.id ? confirmed : current);
          upsertOrder(confirmed);
        }
        setIsAddingPayment(false); 
        setEditingPayment(null);
        setNewPay({ amount: 0, mode: 'Cash', type: '' }); 
      } else {
        alert("Payment could not be saved for this order. Please refresh and try again.");
      }
    } catch (error) {
      console.error("Payment save failed:", error);
      alert("Payment save failed. Please try again.");
    } finally {
      setIsPaymentSubmitting(false);
    }
  };

  const handleStartEditPayment = (payment: Payment) => {
    if (isPaymentSubmitting || isStatusSubmitting || isProcessing) return;
    setEditingPayment(payment);
    setNewPay({
      amount: payment.amount ?? 0,
      mode: (payment.mode as PaymentMode) || 'Cash',
      type: payment.type || '',
    });
    setIsAddingPayment(true);
  };

  const handleRemovePayment = async (payment: Payment) => {
    if (!selectedOrder || isPaymentSubmitting || isStatusSubmitting || isProcessing) return;
    if (!confirm("Remove this payment entry? This cannot be undone.")) return;
    setIsProcessing(true);
    try {
      let updated;
      if (payment.id) {
        updated = await dataService.removePayment(selectedOrder.id, payment.id);
      }
      if (!updated) {
        updated = await dataService.removePaymentByMatch(selectedOrder.id, { amount: payment.amount, mode: payment.mode, type: payment.type, timestamp: payment.timestamp });
      }
      if (updated) {
        setSelectedOrder(current => current?.id === updated.id ? updated : current);
        upsertOrder(updated);
        const confirmed = await dataService.getOrderByNumber(updated.orderNumber);
        if (confirmed?.id === updated.id) {
          setSelectedOrder(current => current?.id === confirmed.id ? confirmed : current);
          upsertOrder(confirmed);
        }
      } else {
        alert("Payment could not be removed for this order. Please refresh and try again.");
      }
    } catch (error) {
      console.error("Payment remove failed:", error);
      alert("Payment remove failed. Please try again.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDeleteOrder = async (order: Order) => {
    if (!isAdmin) return;
    const confirmDelete = confirm(`Delete ${getOrderNumberLabel(order)} ${order.orderNumber}? This cannot be undone.`);
    if (!confirmDelete) return;

    setIsProcessing(true);
    try {
      const result = await dataService.deleteOrder(order.id);
      if (!result?.success) {
        alert(result?.message || 'Failed to delete order.');
        return;
      }

      ordersVersionRef.current += 1;
      setOrders(prev => prev.filter(o => o.id !== order.id));
      setSelectedJobOrders(prev => prev.filter(id => id !== order.id));
      setSelectedOrder(null);
      if (showReceipt?.id === order.id) setShowReceipt(null);
      alert('Order deleted successfully.');
    } catch (err) {
      console.error('Order delete failed:', err);
      alert('Failed to delete order. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  const getAdvancePaymentTimestamp = (order: Order | null) => {
    if (!order?.billing?.payments || order.billing.payments.length === 0) return null;
    const advance = order.billing.payments.find(p => p.type === 'ADVANCE');
    if (!advance?.timestamp) return null;
    return new Date(advance.timestamp);
  };

  const paymentTimestamp = (payment: Payment) => {
    const ts = payment.timestamp ? new Date(payment.timestamp).getTime() : 0;
    return Number.isNaN(ts) ? 0 : ts;
  };

  const getPaymentLedger = (order: Order | null) => {
    if (!order) return [];
    const payments = [...(order.billing?.payments || [])];
    const hasAdvance = payments.some(p => p.type === 'ADVANCE');
    if (!hasAdvance && (order.billing?.advance ?? 0) > 0) {
      payments.push({
        id: `PAY-ADV-${order.id}`,
        amount: order.billing.advance ?? 0,
        mode: (order.billing.paymentMode as PaymentMode) || 'Cash',
        type: 'ADVANCE',
        timestamp: order.createdAt
      });
    }
    return payments
      .filter(p => (p.amount ?? 0) > 0)
      .sort((a, b) => paymentTimestamp(b) - paymentTimestamp(a));
  };

  const getOrderPaid = (order: Order | null) => {
    if (!order) return 0;
    return getPaidFromBilling(order.billing);
  };

  const getOrderBalance = (order: Order | null) => {
    if (!order) return 0;
    const total = order.billing?.total ?? 0;
    return Math.max(0, total - getOrderPaid(order));
  };

  const handleExportSpreadsheet = async () => {
    if (sortedOrders.length === 0) return;
    setIsExporting(true);

    const escapeHtml = (value: unknown) => String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

    const paymentTimestampAsc = (payment: Payment) => {
      const ts = payment.timestamp ? new Date(payment.timestamp).getTime() : 0;
      return Number.isNaN(ts) ? 0 : ts;
    };

    const getPaymentsForExport = (order: Order) => {
      const payments = [...(order.billing?.payments || [])];
      const hasAdvance = payments.some(p => p.type === 'ADVANCE');
      if (!hasAdvance && (order.billing?.advance ?? 0) > 0) {
        payments.push({
          id: `PAY-ADV-${order.id}`,
          amount: order.billing.advance ?? 0,
          mode: (order.billing.paymentMode as PaymentMode) || 'Cash',
          type: 'ADVANCE',
          timestamp: order.createdAt
        });
      }
      return payments
        .filter(p => (p.amount ?? 0) > 0)
        .sort((a, b) => paymentTimestampAsc(a) - paymentTimestampAsc(b));
    };

    const rows = sortedOrders.map(order => {
      const total = order.billing?.total ?? 0;
      const totalPaid = getOrderPaid(order);
      const balance = getOrderBalance(order);
      const itemsSummary = order.items.map(i => `${i.productName} (x${i.quantity})`).join(", ");
      const payments = getPaymentsForExport(order);
      const advancePayment = payments.find(p => p.type === 'ADVANCE');
      const partPayments = payments.filter(p => p.type !== 'ADVANCE');
      const advancePaid = advancePayment?.amount ?? 0;
      const advanceMode = advancePayment?.mode || (order.billing?.paymentMode as PaymentMode) || '';
      const balanceAfterAdvance = Math.max(0, total - advancePaid);
      const deliveryDate = order.deliveryDate ? formatOrderDate(order.deliveryDate) : '';
      const modeOfPaymentBalance = partPayments.length > 0 ? (partPayments[partPayments.length - 1].mode || '') : '';

      let runningTotal = advancePaid;
      const dynamicPayments = partPayments.map(p => {
        runningTotal += (p.amount ?? 0);
        return {
          amount: p.amount ?? 0,
          mode: p.mode || '',
          runningTotal
        };
      });

      return {
        order,
        total,
        totalPaid,
        balance,
        itemsSummary,
        advancePaid,
        advanceMode,
        balanceAfterAdvance,
        dynamicPayments,
        modeOfPaymentBalance,
        deliveryDate
      };
    });

    const maxPartPayments = Math.max(2, rows.reduce((max, row) => Math.max(max, row.dynamicPayments.length), 0));
    const dynamicHeaders = Array.from({ length: maxPartPayments }, (_, idx) => {
      const n = idx + 1;
      return [
        `Payment ${n}`,
        n <= 2 ? 'Mode of payment' : `Mode of payment ${n}`,
        n === 1 ? 'Total' : (n === 2 ? 'total' : `total ${n}`)
      ];
    }).flat();

    const headers = [
      "Order Number",
      "Patient Name",
      "Phone",
      "Date",
      "Items Summary",
      "Advance paid",
      "Mode of payment (Advance)",
      "Balance",
      ...dynamicHeaders,
      "Mode of payment balance",
      "Total (₹)",
      "Paid (₹)",
      "Balance (₹)",
      "Status",
      "Delivery date",
      "Recorded By"
    ];

    let html = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="utf-8">
        <style>
          table { border-collapse: collapse; }
          th { background-color: #1e3a8a; color: white; font-weight: bold; border: 1px solid #cbd5e1; padding: 10px; text-align: left; text-transform: uppercase; font-size: 12px; }
          td { border: 1px solid #cbd5e1; padding: 10px; vertical-align: middle; font-size: 11px; }
          .money { text-align: right; font-family: monospace; }
        </style>
      </head>
      <body>
        <table>
          <thead>
            <tr>${headers.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr>
          </thead>
          <tbody>
    `;

    for (const row of rows) {
      const dynamicCells: string[] = [];
      for (let i = 0; i < maxPartPayments; i++) {
        const entry = row.dynamicPayments[i];
        dynamicCells.push(
          `<td class="money">${entry ? escapeHtml(entry.amount) : ''}</td>`,
          `<td>${entry ? escapeHtml(entry.mode) : ''}</td>`,
          `<td class="money">${entry ? escapeHtml(entry.runningTotal) : ''}</td>`
        );
      }

      html += `
        <tr>
          <td style="font-weight: bold;">${escapeHtml(row.order.orderNumber)}</td>
          <td>${escapeHtml(row.order.customerName)}</td>
          <td>${escapeHtml(row.order.customerPhone)}</td>
          <td>${escapeHtml(formatOrderDate(row.order.createdAt))}</td>
          <td style="max-width: 300px;">${escapeHtml(row.itemsSummary)}</td>
          <td class="money">${escapeHtml(row.advancePaid)}</td>
          <td>${escapeHtml(row.advanceMode)}</td>
          <td class="money">${escapeHtml(row.balanceAfterAdvance)}</td>
          ${dynamicCells.join('')}
          <td>${escapeHtml(row.modeOfPaymentBalance)}</td>
          <td class="money">${escapeHtml(row.total)}</td>
          <td class="money">${escapeHtml(row.totalPaid)}</td>
          <td class="money" style="color: ${row.balance > 0 ? 'red' : 'green'};">${escapeHtml(row.balance)}</td>
          <td>${escapeHtml(row.order.status)}</td>
          <td>${escapeHtml(row.deliveryDate)}</td>
          <td>${escapeHtml(row.order.createdBy)}</td>
        </tr>
      `;
    }

    html += `</tbody></table></body></html>`;

    const blob = new Blob([html], { type: 'application/vnd.ms-excel' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `OPTILLIO_Orders_Report_${new Date().toISOString().split('T')[0]}.xls`;
    link.click();

    setIsExporting(false);
  };

  const handleDirectBrowserPrint = (order: Order) => {
    setIsProcessing(true);
    const printWindow = window.open('', '_blank');
    if (!printWindow) { alert("Popup blocked."); setIsProcessing(false); return; }
    const totalPaid = getOrderPaid(order);
    const balance = getOrderBalance(order);
    const isInvoice = order.status === 'DELIVERED' && balance === 0;
    const titleText = isInvoice ? 'INVOICE' : 'ORDER FORM';

    printWindow.document.write(`
      <html>
        <head>
          <title>${titleText} ${order.orderNumber}</title>
          <script src="https://cdn.tailwindcss.com"></script>
          <style>
            @page { size: A4 portrait; margin: 0; }
            html, body { 
              margin: 0; padding: 0; width: 210mm; height: 297mm; 
              overflow: hidden; -webkit-print-color-adjust: exact; print-color-adjust: exact;
              background-color: white;
            }
            .optillio-invoice-print-wrapper { width: 210mm; height: 297mm; overflow: hidden; }
            * { box-sizing: border-box; }
          </style>
        </head>
        <body>
          <div id="print-root"></div>
        </body>
      </html>
    `);
    printWindow.document.close();

    setTimeout(() => {
      const rootElement = printWindow.document.getElementById('print-root');
      if (!rootElement) return;
      const root = createRoot(rootElement);
      root.render(
        <div className="optillio-invoice-print-wrapper">
          <ReceiptTemplate order={order} storeName={storeDisplayName} />
        </div>
      );

      setTimeout(() => {
        printWindow.focus();
        printWindow.print();
        setIsProcessing(false);
      }, 700);
    }, 500);
  };

  const handleNativeShare = async (order: Order) => {
    setIsProcessing(true);
    try {
      setShowReceipt(order);
      await new Promise(r => setTimeout(r, 800));
      
      // Always capture the full A4 template, not the scaled preview container.
      const pdf = await generateInvoicePDF("optillio-invoice-capture");
      const blob = pdf.output("blob");
      const file = new File([blob], `OPTILLIO_${order.orderNumber}.pdf`, { type: 'application/pdf' });

      const downloadFallback = () => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `OPTILLIO_${order.orderNumber}.pdf`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };

      const hasShare = typeof navigator.share === 'function';
      const canShareFiles = !!(hasShare && (navigator as any).canShare && (navigator as any).canShare({ files: [file] }));

      if (canShareFiles) {
        try {
          await navigator.share({
            files: [file],
            title: `OPTILLIO Record #${order.orderNumber}`,
            text: `Prescription for ${order.customerName}`
          });
        } catch {
          downloadFallback();
        }
      } else {
        downloadFallback();
      }
    } catch (err) {
      console.error("Native Share Failed:", err);
      alert("Could not generate document. Please try again.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleWhatsAppShare = async (order: Order) => {
    setIsProcessing(true);
    setShowReceipt(order);
    const orderRef = order.orderNumber.slice(-6);
    const phoneWithCountry = formatWhatsAppPhone(order.customerPhone);
    const directOrderUrl = `${window.location.origin}${window.location.pathname}#/order/${encodeURIComponent(order.orderNumber)}`;
    const customerLoginUrl = `${window.location.origin}${window.location.pathname}#/login/customer/${encodeURIComponent(phoneWithCountry)}/${encodeURIComponent(orderRef)}`;
    const message = `Hello ${order.customerName},\n\n${storeDisplayName}\nOrder: ${order.orderNumber}\nStatus: ${order.status}\n\nView Order (No Login Needed):\n${directOrderUrl}\n\nIf direct link does not open, use customer login:\n${customerLoginUrl}\nPhone: ${phoneWithCountry}\nOrder ID Reference: ${orderRef}\n\nRegards,\n${storeDisplayName}`;
    const encodedMessage = encodeURIComponent(message);
    if (!phoneWithCountry) {
      setIsProcessing(false);
      alert("Customer phone number is missing.");
      return;
    }
    try {
      const apiWebUrl = `https://api.whatsapp.com/send?phone=${phoneWithCountry}&text=${encodedMessage}`;
      // Keep OPTILLIO open in this tab; WhatsApp opens in a separate tab/app.
      const whatsappWindow = window.open(apiWebUrl, '_blank', 'noopener,noreferrer');
      if (!whatsappWindow) {
        alert('WhatsApp could not be opened. Please allow pop-ups for this site and try again.');
      }
    } catch {
      alert('WhatsApp could not be opened. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleGeneratePaymentLink = async () => {
    if (!selectedOrder || isGeneratingPaymentLink) return;
    const outstanding = getOrderBalance(selectedOrder);
    const amount = Number(paymentLinkAmount || outstanding);
    if (!Number.isFinite(amount) || amount <= 0 || amount > outstanding + 0.001) {
      alert(`Enter an amount between ₹1 and ₹${outstanding.toFixed(2)}.`);
      return;
    }
    setIsGeneratingPaymentLink(true);
    try {
      const result = await createPaymentLink(selectedOrder, user, amount, paymentLinkType);
      const updated = { ...selectedOrder, billing: { ...selectedOrder.billing, paymentRequest: result.paymentRequest } };
      setSelectedOrder(updated);
      setOrders(current => current.map(order => order.id === updated.id ? updated : order));
      setPaymentLinkAmount(amount);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not create payment link.');
    } finally {
      setIsGeneratingPaymentLink(false);
    }
  };

  const copyPaymentLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      alert('Payment link copied.');
    } catch {
      window.prompt('Copy this payment link:', url);
    }
  };

  const filteredStock = useMemo(() => (
    inventory.filter(i => i.status === 'AVAILABLE' && (i.productName.toLowerCase().includes(deferredInventorySearch.toLowerCase()) || i.brand.toLowerCase().includes(deferredInventorySearch.toLowerCase()) || i.barcodeValue.includes(deferredInventorySearch)))
  ), [inventory, deferredInventorySearch]);

  const customerSearchIndex = useMemo(() => {
    // This index joins every historic order to every customer. It is only
    // useful while the sale editor is open, so avoid that work on list load.
    if (!isCreating) return [];
    const lookupEntries: CustomerLookup[] = customers.map((customer) => ({
      customer,
      historyOrders: [],
      isOrderOnly: false
    }));
    const entryByCustomerId = new Map(lookupEntries.map(entry => [entry.customer.id, entry]));
    const entryByIdentity = new Map(lookupEntries.map(entry => [customerLookupKey(entry.customer.name, entry.customer.phone), entry]));

    // Older sales may predate a customer profile. Build the complete index in
    // one pass so a large sale history does not make typing feel sluggish.
    orders.forEach((order) => {
      const key = customerLookupKey(order.customerName, order.customerPhone);
      const existing = entryByCustomerId.get(order.customerId) || entryByIdentity.get(key);
      if (existing) {
        if (!existing.historyOrders.some(historyOrder => historyOrder.id === order.id)) existing.historyOrders.push(order);
        return;
      }
      if (!order.customerName) return;
      const customer: Customer = {
        id: `order-history-${order.id}`,
        name: order.customerName,
        phone: order.customerPhone || '',
        age: order.customerAge || '',
        createdAt: order.createdAt
      };
      const entry: CustomerLookup = {
        customer,
        historyOrders: [order],
        isOrderOnly: true
      };
      entryByCustomerId.set(customer.id, entry);
      entryByIdentity.set(key, entry);
      lookupEntries.push({
        ...entry
      });
    });

    return lookupEntries.map((entry) => ({
      ...entry,
      nameBlob: normalizeLookupName(entry.customer.name),
      nameTokens: normalizeLookupName(entry.customer.name).split(' ').filter(Boolean),
      phoneDigits: normalizePhoneDigits(entry.customer.phone || '')
    }));
  }, [customers, orders, isCreating]);

  const filteredCustomers = useMemo(() => {
    // This must use the live input value. A deferred value can leave the old
    // alphabetical list on screen while the user has already typed a name.
    const nameTerms = customerSearch
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(term => term && !/^\d+$/.test(term));
    const digits = normalizePhoneDigits(customerSearch);
    const hasSearch = Boolean(nameTerms.length || digits);

    return customerSearchIndex
      .map((entry) => {
        // Search every word independently: "mehta che" matches Chetan Mehta,
        // and a stored salutation never prevents finding the person.
        const nameMatches = nameTerms.length === 0 || nameTerms.every(term =>
          entry.nameBlob.includes(term) || entry.nameTokens.some(word => word.includes(term))
        );
        // An empty digit string must not match every phone number during a name search.
        const phoneMatches = Boolean(digits) && entry.phoneDigits.includes(digits);
        if (!nameMatches && !phoneMatches) return null;
        return entry;
      })
      .filter(Boolean)
      .sort((a: any, b: any) =>
        String(a.customer.name || '').localeCompare(String(b.customer.name || ''), undefined, { sensitivity: 'base', numeric: true }) ||
        String(a.customer.phone || '').localeCompare(String(b.customer.phone || ''), undefined, { numeric: true })
      )
      .slice(0, hasSearch ? 50 : 20)
  }, [customerSearchIndex, customerSearch]);
  
  const sortedOrders = useMemo(() => {
    const term = deferredOrderSearch.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const tokens = term.split(' ').filter(Boolean);
    const textTokens = tokens.filter(token => !/^\d+$/.test(token));
    const digits = deferredOrderSearch.replace(/\D/g, '');
    // OPT-ORD-000123 is deliberately searchable as simply "123". Keep the
    // original digits too, so a phone search never loses its leading zeroes.
    const compactDigits = compactReferenceNumber(deferredOrderSearch);
    const from = orderDateFrom || '';
    const to = orderDateTo || '';
    const todayDateKey = new Date().toLocaleDateString('en-CA');
    const customerNameById = new Map(customers.map((customer) => [customer.id, customer.name]));
    const normalizedName = (value: string) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const referenceScore = (order: Order) => {
      if (!digits) return 0;
      const orderDigits = String(order.orderNumber || '').replace(/\D/g, '');
      const invoiceDigits = String(order.billing?.billNumber || '').replace(/\D/g, '');
      const orderCompact = compactReferenceNumber(orderDigits);
      const invoiceCompact = compactReferenceNumber(invoiceDigits);
      const phoneDigits = String(order.customerPhone || '').replace(/\D/g, '');

      if (compactDigits && orderCompact === compactDigits) return 0;
      if (compactDigits && invoiceCompact === compactDigits) return 1;
      if (compactDigits && (orderCompact.endsWith(compactDigits) || invoiceCompact.endsWith(compactDigits))) return 2;
      if (phoneDigits === digits || phoneDigits.endsWith(digits)) return 3;
      if (orderDigits.includes(digits) || invoiceDigits.includes(digits)) return 4;
      if (phoneDigits.includes(digits)) return 5;
      return 6;
    };
    const relevanceScore = (order: Order) => {
      const linkedName = String(customerNameById.get(String(order.customerId || '')) || '');
      const names = [normalizedName(order.customerName), normalizedName(linkedName)].filter(Boolean);
      const exactName = term && names.some(name => name === term);
      const startsWithName = textTokens.length > 0 && names.some(name => textTokens.every(token => name.startsWith(token) || name.split(' ').some(word => word.startsWith(token))));
      const includesName = textTokens.length > 0 && names.some(name => textTokens.every(token => name.includes(token)));
      return referenceScore(order) * 10 + (exactName ? 0 : startsWithName ? 1 : includesName ? 2 : 3);
    };
    return [...orders]
      .filter(o => {
        const matchesStaff = staffFilter === 'ALL' 
          ? true
          : staffFilter === 'INVOICE'
          ? true
          : (staffFilter === 'MY' ? o.createdByUserId === user.user_id : o.createdByUserId === staffFilter);
        const matchesStatus = statusFilter === 'ALL'
          ? true
          : statusFilter === 'CONTACT_LENS'
          ? (o.items || []).some(item => item.type === 'Contact Lens')
          : statusFilter === 'DELIVER_TODAY'
          ? getLocalDateKey(o.deliveryDate) === todayDateKey
          : statusFilter === 'DELIVERED'
          ? o.status === 'DELIVERED'
          : statusFilter === 'DELIVERED_PAYMENT_PENDING'
          ? (o.status === 'DELIVERED' && getOrderBalance(o) > 0)
          : o.status !== 'DELIVERED';
        const orderDateKey = getLocalDateKey(o.createdAt);
        const matchesFrom = from ? orderDateKey >= from : true;
        const matchesTo = to ? orderDateKey <= to : true;
        const orderNumber = String(o.orderNumber || '').toLowerCase();
        const invoiceNumber = String(o.billing?.billNumber || '').toLowerCase();
        const customerName = String(o.customerName || '').toLowerCase();
        const linkedCustomerName = String(customerNameById.get(String(o.customerId || '')) || '').toLowerCase();
        const customerPhone = String(o.customerPhone || '').replace(/\D/g, '');
        const searchBlob = [orderNumber, invoiceNumber, customerName, linkedCustomerName, customerPhone].join(' ').replace(/[^a-z0-9]+/g, ' ').trim();
        const orderReferenceDigits = orderNumber.replace(/\D/g, '');
        const invoiceReferenceDigits = invoiceNumber.replace(/\D/g, '');
        const compactOrderReference = compactReferenceNumber(orderReferenceDigits);
        const compactInvoiceReference = compactReferenceNumber(invoiceReferenceDigits);
        const matchesReference = !digits || (
          orderReferenceDigits.includes(digits) ||
          invoiceReferenceDigits.includes(digits) ||
          customerPhone.includes(digits) ||
          Boolean(compactDigits) && (
            compactOrderReference === compactDigits ||
            compactInvoiceReference === compactDigits ||
            compactOrderReference.endsWith(compactDigits) ||
            compactInvoiceReference.endsWith(compactDigits)
          )
        );
        const matchesSearch = !term && !digits
          ? true
          : (
            matchesReference &&
            (textTokens.length ? textTokens.every(token => searchBlob.includes(token)) : true)
          );
        return matchesStaff && matchesStatus && matchesFrom && matchesTo && matchesSearch;
      })
      .sort((a, b) =>
        relevanceScore(a) - relevanceScore(b) ||
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  }, [orders, customers, deferredOrderSearch, staffFilter, statusFilter, orderDateFrom, orderDateTo, user.user_id]);

  useEffect(() => {
    setVisibleOrderCount(100);
  }, [deferredOrderSearch, staffFilter, statusFilter, orderDateFrom, orderDateTo, viewMode]);

  const displayedOrders = useMemo(
    () => sortedOrders.slice(0, visibleOrderCount),
    [sortedOrders, visibleOrderCount]
  );

  const customBrandOptions = customLens.category === 'Contact Lens' ? CONTACT_LENS_BRANDS : LENS_BRANDS;
  const customSubTypeOptions = customLens.category === 'Contact Lens'
    ? CONTACT_LENS_CLASSES
    : customLens.category === 'Solution'
    ? ['Solution']
    : LENS_CLASSES;
  const effectiveCustomBrandOptions = customLens.category === 'Solution' ? SOLUTION_BRANDS : customBrandOptions;
  const customLensNeedsFinish = customLens.category === 'Lens' || customLens.category === 'Sunglass Lens';

  // A job card is a production reference document, so it remains printable
  // after delivery without changing the delivered order or its GST invoice.
  const isJobCardEligible = (_order: Order) => true;

  type JobCoverUnit = { item: Order['items'][number]; itemIndex: number; unitNumber: number };
  type JobCoverEntry = {
    order: Order;
    job?: OrderJob;
    code: string;
    lensLabel: string;
    frameLabel: string;
    coverIndex: number;
    coverCount: number;
  };

  const isLensJobCoverItem = (item: Order['items'][number]) =>
    item.type === 'Lens' || item.type === 'Contact Lens' || item.type === 'Sunglass Lens';
  const isFrameJobCoverItem = (item: Order['items'][number]) =>
    item.type === 'Frame' || item.type === 'Sunglasses';

  const getJobCoverUnits = (order: Order, kind: 'lens' | 'frame'): JobCoverUnit[] =>
    (order.items || []).flatMap((item, itemIndex) => {
      const include = kind === 'lens' ? isLensJobCoverItem(item) : isFrameJobCoverItem(item);
      if (!include) return [];
      const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
      return Array.from({ length: quantity }, (_, unitIndex) => ({ item, itemIndex, unitNumber: unitIndex + 1 }));
    });

  const getJobCoverUnitLabel = (unit?: JobCoverUnit) => {
    if (!unit) return '';
    const quantity = Math.max(1, Number(unit.item.quantity) || 1);
    return `${getItemDisplayName(unit.item)}${quantity > 1 ? ` · Unit ${unit.unitNumber}` : ''}`;
  };

  const formatDeliveryInfo = (order: Order) => {
    const date = order.deliveryDate ? formatOrderDate(order.deliveryDate) : '';
    const time = order.deliveryTime ? `(${order.deliveryTime})` : '';
    return [date, time].filter(Boolean).join(' ').trim();
  };

  const getShortOrderNumber = (value: string) => {
    const match = String(value || '').match(/(\d+)(?!.*\d)/);
    if (!match) return value;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? String(parsed) : match[1];
  };

  const getJobCoverSuffix = (position: number) => {
    let remaining = position;
    let suffix = '';
    while (remaining > 0) {
      remaining -= 1;
      suffix = String.fromCharCode(65 + (remaining % 26)) + suffix;
      remaining = Math.floor(remaining / 26);
    }
    return suffix;
  };

  // A one-pair order needs no suffix; suffixes distinguish covers only when
  // there is more than one pair in the same order.
  const getJobCoverCode = (order: Order, position: number, coverCount: number) => {
    const baseNumber = getShortOrderNumber(order.orderNumber);
    return coverCount <= 1 ? baseNumber : `${baseNumber}${getJobCoverSuffix(position)}`;
  };

  // Pair the first lens with the first frame, the second with the second, and
  // so on. The number of covers is the larger of the lens/frame unit counts:
  // two lenses and three frames therefore produce covers A, B and C.
  const getJobCoverEntries = (order: Order): JobCoverEntry[] => {
    const lenses = getJobCoverUnits(order, 'lens');
    const frames = getJobCoverUnits(order, 'frame');
    const coverCount = Math.max(lenses.length, frames.length);
    if (coverCount === 0) {
      return [{ order, code: getShortOrderNumber(order.orderNumber), lensLabel: '', frameLabel: '', coverIndex: 1, coverCount: 1 }];
    }

    return Array.from({ length: coverCount }, (_, index) => {
      const lens = lenses[index];
      const frame = frames[index];
      const job = (order.jobs || []).find((candidate) => {
        const metadata = candidate as OrderJob & { lensItemIndex?: number; lensUnitNumber?: number; frameItemIndex?: number; frameUnitNumber?: number };
        const lensMatches = lens && (
          (metadata.lensItemIndex === lens.itemIndex && metadata.lensUnitNumber === lens.unitNumber) ||
          (metadata.itemIndex === lens.itemIndex && metadata.unitNumber === lens.unitNumber)
        );
        const frameMatches = frame && metadata.frameItemIndex === frame.itemIndex && metadata.frameUnitNumber === frame.unitNumber;
        return Boolean(lensMatches || frameMatches);
      }) || (order.jobs || [])[index];

      return {
        order,
        job,
        // Generate the print label from the covers themselves. This keeps
        // historical one-pair orders (which may have stored e.g. "20A")
        // consistent with the current plain-number convention.
        code: getJobCoverCode(order, index + 1, coverCount),
        lensLabel: getJobCoverUnitLabel(lens),
        frameLabel: getJobCoverUnitLabel(frame),
        coverIndex: index + 1,
        coverCount,
      };
    });
  };

  const toggleJobOrderSelection = (orderId: string) => {
    setSelectedJobOrders(prev => (
      prev.includes(orderId) ? prev.filter(id => id !== orderId) : [...prev, orderId]
    ));
  };

  const clearJobOrderSelection = () => setSelectedJobOrders([]);

  const selectAllJobCardOrders = (ordersToSelect: Order[]) => {
    const eligibleIds = ordersToSelect.filter(isJobCardEligible).map(o => o.id);
    setSelectedJobOrders(prev => Array.from(new Set([...prev, ...eligibleIds])));
  };

  const handlePrintJobCovers = (ordersToPrint: Order[]) => {
    if (ordersToPrint.length === 0) return;
    setIsProcessing(true);
    const printWindow = window.open('', '_blank');
    if (!printWindow) { alert("Popup blocked."); setIsProcessing(false); return; }

    printWindow.document.write(`
      <html>
        <head>
          <title>Job Covers</title>
          <style>
            @page { size: A4 portrait; margin: 0; }
            html, body { margin: 0; padding: 0; width: 210mm; height: 297mm; font-family: "Arial", sans-serif; color: #000; background: #fff; }
            @media print {
              * {
                color: #000 !important;
                background: #fff !important;
                -webkit-print-color-adjust: economy;
                print-color-adjust: economy;
              }
            }
            * { box-sizing: border-box; }
            .jobcover-wrapper { width: 145mm; margin: 0 0 0 20mm; }
            .jobcover-page { width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: 1mm; padding-top: 10mm; page-break-after: always; }
            .jobcover-page:last-child { page-break-after: auto; }
            .jobcard { width: 145mm; height: 93mm; border: 1pt solid #000; display: grid; grid-template-columns: 18% 18% 32% 16% 16%; }
            .jobcard-row { display: contents; }
            .jobcard-cell { border: 1pt solid #000; padding: 1mm 1.5mm; font-size: 10.5px; font-weight: 600; line-height: 1.15; word-break: break-word; overflow: hidden; }
            .jobcard-label { font-weight: 800; text-transform: uppercase; }
            .jobcard-title { font-weight: 900; text-align: center; text-transform: uppercase; font-size: 11px; }
            .jobcard-store { font-weight: 900; text-align: center; text-transform: uppercase; font-size: 13px; }
            .jobcard-value { font-weight: 700; }
            .span-5 { grid-column: span 5; }
            .span-4 { grid-column: span 4; }
            .span-2 { grid-column: span 2; }
            .span-3 { grid-column: span 3; }
            .align-center { text-align: center; }
            .amount { font-weight: 700; }
          </style>
        </head>
        <body>
          <div id="print-root"></div>
        </body>
      </html>
    `);
    printWindow.document.close();

    const JobCoverSheet: React.FC<{ orders: Order[] }> = ({ orders }) => {
      // Build from sale units rather than from the currently stored job array.
      // This also fixes covers for orders created while the older job generator
      // incorrectly stored only the first lens job.
      const entries = orders.flatMap<JobCoverEntry>(getJobCoverEntries);

      const pages: JobCoverEntry[][] = [];
      for (let i = 0; i < entries.length; i += 3) {
        pages.push(entries.slice(i, i + 3));
      }

      return (
        <div className="jobcover-wrapper">
          {pages.map((page, pageIndex) => (
            <div key={`page-${pageIndex}`} className="jobcover-page">
              {page.map(entry => (
                <div key={entry.job?.id || `${entry.order.id}-cover-${entry.coverIndex}`} className="jobcard">
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-store span-5">OPTILLIO</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-title span-5">Optical Job Card</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-label">Name:</div>
                    <div className="jobcard-cell jobcard-value">{entry.order.customerName || ''}</div>
                    <div className="jobcard-cell jobcard-label">Date:</div>
                    <div className="jobcard-cell jobcard-value span-2">{formatOrderDate(entry.order.createdAt)}</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-label">Order No:</div>
                    <div className="jobcard-cell jobcard-value">{entry.code}</div>
                    <div className="jobcard-cell jobcard-label">Delivery:</div>
                    <div className="jobcard-cell jobcard-value span-2">{formatDeliveryInfo(entry.order)}</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-label align-center">Eye</div>
                    <div className="jobcard-cell jobcard-label align-center">SPH</div>
                    <div className="jobcard-cell jobcard-label align-center">CYL</div>
                    <div className="jobcard-cell jobcard-label align-center">Axis</div>
                    <div className="jobcard-cell jobcard-label align-center">ADD:</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-label align-center">RE</div>
                    <div className="jobcard-cell align-center">{entry.order.prescription?.rightEye?.sph || ''}</div>
                    <div className="jobcard-cell align-center">{entry.order.prescription?.rightEye?.cyl || ''}</div>
                    <div className="jobcard-cell align-center">{entry.order.prescription?.rightEye?.axis || ''}</div>
                    <div className="jobcard-cell align-center">{entry.order.prescription?.rightEye?.add || ''}</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-label align-center">LE</div>
                    <div className="jobcard-cell align-center">{entry.order.prescription?.leftEye?.sph || ''}</div>
                    <div className="jobcard-cell align-center">{entry.order.prescription?.leftEye?.cyl || ''}</div>
                    <div className="jobcard-cell align-center">{entry.order.prescription?.leftEye?.axis || ''}</div>
                    <div className="jobcard-cell align-center">{entry.order.prescription?.leftEye?.add || ''}</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-label">FRAME:</div>
                    <div className="jobcard-cell span-4">{entry.frameLabel}</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell jobcard-label">LENS:</div>
                    <div className="jobcard-cell span-4">{entry.lensLabel}</div>
                  </div>
                  <div className="jobcard-row">
                    <div className="jobcard-cell span-4"><span className="jobcard-label">Balance Amount:</span></div>
                    <div className="jobcard-cell amount">₹{getOrderBalance(entry.order).toLocaleString('en-IN')}</div>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      );
    };

    setTimeout(() => {
      const rootElement = printWindow.document.getElementById('print-root');
      if (!rootElement) { setIsProcessing(false); return; }
      const root = createRoot(rootElement);
      root.render(<JobCoverSheet orders={ordersToPrint} />);
      setTimeout(() => {
        printWindow.focus();
        printWindow.print();
        setIsProcessing(false);
      }, 300);
    }, 200);
  };

  const handleStartEdit = (order: Order) => {
    // A direct edit always wins over a pending customer lookup or an older
    // restored draft. Its identity remains fixed for this editor session.
    editorSessionRef.current += 1;
    customerLookupRequestRef.current += 1;
    const split = splitSalutation(order.customerName || '');
    const normalizedBilling = syncAdvancePayment(
      order.billing || { subtotal: 0, discount: 0, gstPercent: 0, total: 0, advance: 0, balance: 0, taxAmount: 0, cgstAmount: 0, sgstAmount: 0, paymentMode: 'Cash', payments: [], customerGstin: '', customerGstName: '', customerGstRequired: false },
      order.createdAt
    );
    setEditingOrder(order);
    setIsCreating(true);
    setIsConfirmSaveOpen(false);
    setStep(1);
    setCustomerCountryCode(detectPhoneCountryCode(order.customerPhone || ''));
    setNewOrder({
      customerId: order.customerId,
      customerName: split.name,
      customerSalutation: split.salutation,
      customerPhone: getLocalPhoneNumber(order.customerPhone || '', detectPhoneCountryCode(order.customerPhone || '')),
      customerAge: order.customerAge || '',
      items: order.items || [],
      prescription: order.prescription || { pd: '', type: 'Single Vision', notes: '', rightEye: { sph: '', cyl: '', axis: '', add: '', prism: '' }, leftEye: { sph: '', cyl: '', axis: '', add: '', prism: '' } },
      billing: normalizedBilling,
      deliveryDate: order.deliveryDate || '',
      deliveryTime: order.deliveryTime || 'Evening'
    });
    setSelectedOrder(null);
  };

  const canEditPrices = () => {
    if (isAdmin) return true;
    if (!editingOrder?.createdAt) return false;
    const createdAt = new Date(editingOrder.createdAt).getTime();
    if (Number.isNaN(createdAt)) return false;
    const hoursSince = (Date.now() - createdAt) / (1000 * 60 * 60);
    return hoursSince <= 12;
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-24 md:pb-0">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white p-5 md:p-6 rounded-3xl border border-slate-200 shadow-sm">
        <div className="flex-1 shrink-0"><h2 className="text-xl md:text-2xl font-black text-slate-900 tracking-tight uppercase italic leading-none">Order Management</h2><p className="text-[10px] text-slate-500 font-bold tracking-widest uppercase mt-1 italic">Enterprise Registry & Comms</p></div>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full md:w-auto">
          {isAdmin ? (
            <select className="flex-1 md:flex-none px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[10px] font-black uppercase italic outline-none transition-all" value={staffFilter} onChange={e => setStaffFilter(e.target.value)}>
              <option value="ALL">Global View</option>
              <option value="INVOICE">Invoice Numbers</option>
              {staff.map(s => <option key={s.user_id} value={s.user_id}>{s.name}</option>)}
            </select>
          ) : (
            <select className="flex-1 md:flex-none px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[10px] font-black uppercase italic outline-none transition-all" value={staffFilter} onChange={e => setStaffFilter(e.target.value)}>
              <option value="MY">My Orders</option>
              <option value="ALL">Global View</option>
            </select>
          )}

          <select className="flex-1 md:flex-none px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[10px] font-black uppercase italic outline-none transition-all" value={statusFilter} onChange={e => setStatusFilter(e.target.value as OrderFilter)}>
            <option value="ALL">All Orders</option>
            <option value="DELIVER_TODAY">Deliver Today</option>
            <option value="PENDING">Pending Only</option>
            <option value="DELIVERED">Delivered Only</option>
            <option value="DELIVERED_PAYMENT_PENDING">Delivered Payment Pending</option>
            <option value="CONTACT_LENS">Contact Lens Orders</option>
          </select>

          <div className="col-span-2 flex-1 md:flex-none flex items-center gap-2">
            <input
              type="date"
              className="w-full md:w-36 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[10px] font-black uppercase italic outline-none focus:ring-2 focus:ring-[#1e3a8a] transition-all"
              value={orderDateFrom}
              onChange={e => setOrderDateFrom(e.target.value)}
            />
            <span className="text-[9px] font-black uppercase text-slate-400">to</span>
            <input
              type="date"
              className="w-full md:w-36 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[10px] font-black uppercase italic outline-none focus:ring-2 focus:ring-[#1e3a8a] transition-all"
              value={orderDateTo}
              onChange={e => setOrderDateTo(e.target.value)}
            />
            {(orderDateFrom || orderDateTo) && (
              <button onClick={() => { setOrderDateFrom(''); setOrderDateTo(''); }} className="px-2.5 py-2 bg-white border border-slate-200 rounded-xl text-[9px] font-black uppercase italic text-slate-400 hover:text-slate-600 transition-all">
                Clear
              </button>
            )}
          </div>
          
          <div className="col-span-2 w-full md:w-[420px] lg:w-[500px] relative">
             <input 
               type="text" 
               placeholder={staffFilter === 'INVOICE' ? "SEARCH INVOICE NUMBERS..." : "SEARCH ORDERS..."} 
               className="w-full h-11 px-4 pr-10 bg-slate-50 border border-slate-200 rounded-xl text-xs md:text-sm font-black italic text-slate-900 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-[#1e3a8a] transition-all"
               value={orderSearch}
               onChange={e => setOrderSearch(e.target.value)}
             />
             <svg className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
          </div>

          <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-xl p-1">
            <button onClick={() => setViewMode('list')} className={`px-2.5 py-1.5 rounded-lg text-[9px] font-black uppercase italic transition-all ${viewMode === 'list' ? 'bg-white text-[#1e3a8a] shadow-sm' : 'text-slate-400 hover:text-slate-600'}`}>List</button>
            <button onClick={() => setViewMode('grid')} className={`px-2.5 py-1.5 rounded-lg text-[9px] font-black uppercase italic transition-all ${viewMode === 'grid' ? 'bg-white text-[#1e3a8a] shadow-sm' : 'text-slate-400 hover:text-slate-600'}`}>Grid</button>
          </div>

          <div className="col-span-2 flex items-center gap-1 bg-white border border-slate-200 rounded-xl p-1">
            <button onClick={() => selectAllJobCardOrders(sortedOrders)} className="px-2.5 py-1.5 rounded-lg text-[9px] font-black uppercase italic text-slate-600 hover:text-[#1e3a8a] transition-all">Select Job Card</button>
            <button onClick={clearJobOrderSelection} className="px-2.5 py-1.5 rounded-lg text-[9px] font-black uppercase italic text-slate-400 hover:text-slate-600 transition-all">Clear</button>
          </div>

          <button
            onClick={() => handlePrintJobCovers(sortedOrders.filter(o => selectedJobOrders.includes(o.id)).filter(isJobCardEligible))}
            disabled={selectedJobOrders.filter(id => sortedOrders.some(o => o.id === id && isJobCardEligible(o))).length === 0 || isProcessing}
            className="flex-1 md:flex-none px-5 py-2.5 bg-slate-900 text-white rounded-xl font-black text-[10px] uppercase shadow-sm hover:bg-slate-800 transition-all flex items-center justify-center gap-2 italic disabled:opacity-40"
          >
            {selectedJobOrders.length > 0 ? `Print Job Covers (${selectedJobOrders.length})` : 'Print Job Covers'}
          </button>

          <button onClick={handleExportSpreadsheet} disabled={isExporting} className="flex-1 md:flex-none px-5 py-2.5 bg-white border border-slate-200 text-[#1e3a8a] rounded-xl font-black text-[10px] uppercase shadow-sm hover:bg-slate-50 transition-all flex items-center justify-center gap-2 italic disabled:opacity-50">
            {isExporting ? 'Preparing...' : 'Export XLS'}
          </button>

          <button onClick={startOrResumeOrder} className="flex-1 md:flex-none px-5 md:px-6 py-2.5 bg-[#1e3a8a] text-white rounded-xl font-black text-[10px] uppercase flex items-center justify-center gap-2 shadow-lg italic transition-all active:scale-95 shrink-0"><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 4v16m8-8H4" /></svg>Log Sale</button>
        </div>
      </div>

      {viewMode === 'list' ? (
        <div className="space-y-3">
          {displayedOrders.map(order => (
            <div key={order.id} className="optillio-order-row bg-white p-4 md:p-5 rounded-[28px] border border-slate-200 shadow-sm hover:shadow-lg transition-all flex flex-col md:flex-row md:items-center gap-4">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={!isJobCardEligible(order)}
                  checked={selectedJobOrders.includes(order.id)}
                  onChange={() => toggleJobOrderSelection(order.id)}
                  className="w-4 h-4 accent-[#1e3a8a]"
                />
                <span className={`text-[8px] font-black uppercase tracking-widest ${isJobCardEligible(order) ? 'text-slate-500' : 'text-slate-300'}`}>
                  {isJobCardEligible(order) ? 'Job Card' : 'Delivered'}
                </span>
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-[9px] font-black text-[#1e3a8a] uppercase tracking-widest italic">{getOrderNumberDisplay(order)}</span>
                  <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest italic">Date: {formatOrderDate(order.createdAt)}</span>
                  <span className={`px-2 py-0.5 rounded-full text-[8px] font-black uppercase border tracking-widest ${order.status === 'READY' ? 'bg-green-50 text-green-700' : 'bg-blue-50 text-blue-700'}`}>{order.status}</span>
                </div>
                 <h3 className="font-black text-slate-900 text-base md:text-lg uppercase italic tracking-tighter mt-2 whitespace-normal break-words">{order.customerName}</h3>
                 <p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest mt-1">{formatPhoneDisplay(order.customerPhone) || order.customerPhone}</p>
                 <p className="text-[9px] font-bold text-slate-500 uppercase tracking-widest mt-1">Attended by: {order.createdBy || 'Unassigned'}</p>
                 {hasIndividualJobs(order) && <p className="text-[8px] font-black text-violet-700 uppercase tracking-widest mt-2 leading-relaxed">Jobs: {getJobStatusSummary(order)}</p>}
              </div>
              <div className="flex items-center gap-6">
                <div>
                  <p className="text-[8px] text-slate-400 uppercase tracking-widest mb-1 italic">Total</p>
                  <p className="text-lg font-black italic text-slate-900">₹{(order.billing?.total ?? 0).toLocaleString()}</p>
                </div>
                <div>
                  <p className="text-[8px] text-slate-400 uppercase tracking-widest mb-1 italic">Balance</p>
                  <p className={`text-lg font-black italic ${getOrderBalance(order) > 0 ? 'text-red-500' : 'text-green-600'}`}>₹{getOrderBalance(order).toLocaleString()}</p>
                </div>
              </div>
              <div className="flex gap-2 flex-wrap justify-end">
                <button onClick={() => setSelectedOrder(order)} className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all">Actions</button>
                <button onClick={() => handleStartEdit(order)} className="px-4 py-2.5 bg-emerald-600 text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all">Edit</button>
                <button onClick={() => handleDirectBrowserPrint(order)} className="px-4 py-2.5 bg-[#1e3a8a] text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all">Print</button>
                <button onClick={() => setShowReceipt(order)} className="px-4 py-2.5 bg-indigo-600 text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all">Preview</button>
              </div>
            </div>
          ))}
          {sortedOrders.length === 0 && (
            <div className="bg-white p-8 rounded-[28px] border border-slate-200 shadow-sm text-center">
              <p className="text-sm font-black uppercase italic text-slate-700">No Orders Found</p>
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mt-2">
                Try clearing filters or switch staff scope.
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 md:gap-6">
          {displayedOrders.map(order => (
            <div key={order.id} className="optillio-order-row bg-white p-6 rounded-[32px] border border-slate-200 shadow-sm hover:shadow-xl transition-all flex flex-col justify-between h-full relative overflow-hidden group">
              <div className="absolute top-4 right-4 flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={!isJobCardEligible(order)}
                  checked={selectedJobOrders.includes(order.id)}
                  onChange={() => toggleJobOrderSelection(order.id)}
                  className="w-4 h-4 accent-[#1e3a8a]"
                />
              </div>
              <div>
                <div className="flex justify-between items-start mb-4 gap-2"><div className="flex-1 min-w-0"><span className="text-[9px] font-black text-[#1e3a8a] uppercase tracking-widest italic">{getOrderNumberDisplay(order)}</span><p className="text-[9px] font-black text-slate-400 uppercase tracking-widest italic mt-1">Date: {formatOrderDate(order.createdAt)}</p><h3 className="font-black text-slate-900 text-base md:text-lg uppercase italic tracking-tighter mt-2 whitespace-normal break-words">{order.customerName}</h3><p className="text-[9px] font-bold text-slate-500 uppercase tracking-widest mt-1">Attended by: {order.createdBy || 'Unassigned'}</p>{hasIndividualJobs(order) && <p className="text-[8px] font-black text-violet-700 uppercase tracking-widest mt-2 leading-relaxed">Jobs: {getJobStatusSummary(order)}</p>}</div><span className={`shrink-0 px-2 py-0.5 rounded-full text-[8px] font-black uppercase border tracking-widest ${order.status === 'READY' ? 'bg-green-50 text-green-700' : 'bg-blue-50 text-blue-700'}`}>{order.status}</span></div>
                <div className="flex justify-between items-center py-4 border-y border-slate-50 mb-6 font-black italic"><div><p className="text-[8px] text-slate-400 uppercase tracking-widest mb-1">Total</p><p className="text-xl text-slate-900 tracking-tighter">₹{(order.billing?.total ?? 0).toLocaleString()}</p></div><div className="text-right"><p className="text-[8px] text-slate-400 uppercase tracking-widest mb-1">Balance</p><p className={getOrderBalance(order) > 0 ? 'text-red-500' : 'text-green-600'}>₹{getOrderBalance(order).toLocaleString()}</p></div></div>
              </div>
              <div className={`grid gap-2 mt-auto ${isAdmin ? 'grid-cols-4' : 'grid-cols-3'}`}>
                <button onClick={() => setSelectedOrder(order)} className="py-2.5 bg-slate-900 text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all">Actions</button>
                <button onClick={() => handleStartEdit(order)} className="py-2.5 bg-emerald-600 text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all">Edit</button>
                <button onClick={() => handleDirectBrowserPrint(order)} className="py-2.5 bg-[#1e3a8a] text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all">Print</button>
                <button onClick={() => setShowReceipt(order)} className="py-2.5 bg-indigo-600 text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all">Preview</button>
              </div>
            </div>
          ))}
          {sortedOrders.length === 0 && (
            <div className="sm:col-span-2 xl:col-span-3 bg-white p-8 rounded-[28px] border border-slate-200 shadow-sm text-center">
              <p className="text-sm font-black uppercase italic text-slate-700">No Orders Found</p>
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mt-2">
                Try clearing filters or switch staff scope.
              </p>
            </div>
          )}
        </div>
      )}
      {sortedOrders.length > visibleOrderCount && (
        <div className="flex flex-col items-center gap-2 pt-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 italic">
            Showing {visibleOrderCount.toLocaleString()} of {sortedOrders.length.toLocaleString()} orders
          </p>
          <button
            onClick={() => setVisibleOrderCount(current => current + 100)}
            className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-[10px] font-black uppercase italic tracking-widest text-[#1e3a8a] shadow-sm transition-all hover:bg-slate-50"
          >
            Load 100 More
          </button>
        </div>
      )}
      {isCreating && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[100] flex items-center justify-center p-0 md:p-4">
          <div className="bg-white h-full w-full md:h-auto md:max-h-[90dvh] md:rounded-[40px] md:max-w-2xl shadow-2xl overflow-hidden flex flex-col">
            <div className="p-6 md:p-8 border-b border-slate-50 flex justify-between items-center bg-white shrink-0">
              <div>
                <h3 className="text-xl md:text-2xl font-black text-slate-900 tracking-tight uppercase italic leading-none">{editingOrder ? 'Edit Order' : 'Record New Transaction'}</h3>
                <p className="text-indigo-600 font-black uppercase tracking-widest text-[9px] mt-2 italic">Step {step} of 3</p>
              </div>
              <button onClick={closeOrderEditor} className="p-4 text-slate-400 hover:text-red-500 transition-colors bg-slate-50 rounded-full group active:scale-90"><svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M6 18L18 6" /></svg></button>
            </div>
            
            <div className="p-6 md:p-10 overflow-y-auto no-scrollbar flex-1">
              {step === 1 && (
                <div className="space-y-8 animate-in slide-in-from-right-4 duration-300">
                  <div className="space-y-4">
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic">Name Lookup</label>
                    <input type="text" placeholder="Search by name or phone..." className="w-full p-4 bg-slate-50 border rounded-2xl font-bold italic outline-none" value={customerSearch} onChange={e => setCustomerSearch(e.target.value)} />
                    <div className="grid grid-cols-1 gap-2 max-h-48 overflow-y-auto no-scrollbar">
                      {filteredCustomers.map((lookup: CustomerLookup) => {
                        const c = lookup.customer;
                        return (
                          <button key={c.id} onClick={() => applyCustomerToOrder(lookup)} className="p-4 bg-white border border-slate-100 rounded-2xl text-left grid grid-cols-[minmax(0,1fr)_auto] gap-3 items-center group hover:border-[#1e3a8a] transition-all">
                            <span className="min-w-0">
                              <span className="block font-black uppercase italic text-sm truncate">{c.name}</span>
                            </span>
                            <span className="text-[10px] font-bold text-slate-400">{formatPhoneDisplay(c.phone) || c.phone}</span>
                          </button>
                        );
                      })}
                      {customerSearch.trim() && filteredCustomers.length === 0 && (
                        <p className="p-4 text-center text-[10px] font-bold uppercase tracking-widest text-slate-400">
                          No saved customer found — enter a new name below.
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="pt-4 border-t border-slate-50 space-y-4 text-center">
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic">OR ENTER NEW NAME</p>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                       <select className="p-4 bg-slate-50 border rounded-2xl font-bold italic" value={newOrder.customerSalutation} onChange={e => setNewOrder({ ...newOrder, customerSalutation: e.target.value })}>
                         <option value="">Salutation</option>
                         {SALUTATIONS.map(s => <option key={s} value={s}>{s}</option>)}
                       </select>
                       <input placeholder="Name" className="md:col-span-2 p-4 bg-slate-50 border rounded-2xl font-bold italic" value={newOrder.customerName} onChange={e => setNewOrder({...newOrder, customerName: e.target.value})} />
                    </div>
                        <div className="grid grid-cols-1 md:grid-cols-[120px_minmax(0,1fr)] gap-4">
                       <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3 md:col-span-3">
                         <input
                           type="text"
                           inputMode="numeric"
                           maxLength={3}
                           placeholder="Code"
                           className="w-full min-w-0 p-4 bg-slate-50 border rounded-2xl font-bold italic"
                           value={customerCountryCode}
                           onChange={e => setCustomerCountryCode(normalizePhoneDigits(e.target.value).slice(0, 3))}
                           aria-label="Country code"
                         />
                         <input
                           placeholder="Phone"
                           inputMode="tel"
                           autoComplete="tel-national"
                           className="w-full min-w-0 p-4 bg-slate-50 border rounded-2xl font-bold italic outline-none tracking-wider"
                           value={newOrder.customerPhone}
                           onChange={e => setNewOrder({...newOrder, customerPhone: e.target.value.replace(/\D/g, '').slice(0, getPhoneLocalLimit(customerCountryCode))})}
                         />
                       </div>
                    </div>
                    <button
                      disabled={!newOrder.customerName || !newOrder.customerPhone}
                      onClick={() => setStep(2)}
                      className="w-full py-5 bg-[#1e3a8a] text-white rounded-3xl font-black uppercase tracking-widest italic disabled:opacity-50"
                    >
                      Continue
                    </button>
                  </div>
                </div>
              )}

              {step === 2 && (
                <div className="space-y-10 animate-in slide-in-from-right-4 duration-300">
                  <div className="space-y-6">
                    <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic border-l-4 border-[#1e3a8a] pl-3">Refraction Data</h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
                      <div className="space-y-3">
                         <p className="text-[9px] font-black text-indigo-600 uppercase italic">Right Eye (OD)</p>
                         <div className="grid grid-cols-4 gap-2">
                           <input placeholder="SPH" className="p-3 bg-slate-50 border rounded-xl font-bold italic text-sm" value={newOrder.prescription.rightEye.sph} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, rightEye: {...newOrder.prescription.rightEye, sph: e.target.value}}})} />
                           <input placeholder="CYL" className="p-3 bg-slate-50 border rounded-xl font-bold italic text-sm" value={newOrder.prescription.rightEye.cyl} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, rightEye: {...newOrder.prescription.rightEye, cyl: e.target.value}}})} />
                           <input placeholder="AXIS" className="p-3 bg-slate-50 border rounded-xl font-bold italic text-sm" value={newOrder.prescription.rightEye.axis} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, rightEye: {...newOrder.prescription.rightEye, axis: e.target.value}}})} />
                           <input placeholder="ADD" className="p-3 bg-slate-50 border rounded-xl font-bold italic text-sm" value={newOrder.prescription.rightEye.add} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, rightEye: {...newOrder.prescription.rightEye, add: e.target.value}}})} />
                         </div>
                      </div>
                      <div className="space-y-3">
                         <p className="text-[9px] font-black text-indigo-600 uppercase italic">Left Eye (OS)</p>
                         <div className="grid grid-cols-4 gap-2">
                           <input placeholder="SPH" className="p-3 bg-slate-50 border rounded-xl font-bold italic text-sm" value={newOrder.prescription.leftEye.sph} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, leftEye: {...newOrder.prescription.leftEye, sph: e.target.value}}})} />
                           <input placeholder="CYL" className="p-3 bg-slate-50 border rounded-xl font-bold italic text-sm" value={newOrder.prescription.leftEye.cyl} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, leftEye: {...newOrder.prescription.leftEye, cyl: e.target.value}}})} />
                           <input placeholder="AXIS" className="p-3 bg-slate-50 border rounded-xl font-bold italic text-sm" value={newOrder.prescription.leftEye.axis} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, leftEye: {...newOrder.prescription.leftEye, axis: e.target.value}}})} />
                           <input placeholder="ADD" className="p-3 bg-slate-50 border rounded-xl font-bold italic text-sm" value={newOrder.prescription.leftEye.add} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, leftEye: {...newOrder.prescription.leftEye, add: e.target.value}}})} />
                         </div>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic border-l-4 border-emerald-600 pl-3">GST Billing (Optional)</h4>
                    <div className="p-5 bg-slate-50 rounded-[28px] border border-slate-100 space-y-4">
                      <label className="flex items-center gap-3 text-[10px] font-black uppercase tracking-widest italic text-slate-500">
                        <input type="checkbox" className="w-4 h-4 rounded accent-emerald-600" checked={!!newOrder.billing.customerGstRequired} onChange={e => setNewOrder({ ...newOrder, billing: { ...newOrder.billing, customerGstRequired: e.target.checked, isInterstate: e.target.checked ? newOrder.billing.isInterstate : false } })} />
                        GST Bill Required
                      </label>
                      {newOrder.billing.customerGstRequired && (
                        <div className="space-y-4">
                          <label className="flex items-center gap-3 text-[10px] font-black uppercase tracking-widest italic text-slate-500">
                            <input type="checkbox" className="w-4 h-4 rounded accent-emerald-600" checked={!!newOrder.billing.isInterstate} onChange={e => setNewOrder({ ...newOrder, billing: { ...newOrder.billing, isInterstate: e.target.checked } })} />
                            Interstate Bill (IGST)
                          </label>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <input placeholder="GSTIN" className="p-4 bg-white border rounded-2xl font-bold italic" value={newOrder.billing.customerGstin || ''} onChange={e => setNewOrder({ ...newOrder, billing: { ...newOrder.billing, customerGstin: e.target.value } })} />
                            <input placeholder="Business Name" className="p-4 bg-white border rounded-2xl font-bold italic" value={newOrder.billing.customerGstName || ''} onChange={e => setNewOrder({ ...newOrder, billing: { ...newOrder.billing, customerGstName: e.target.value } })} />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-6">
                    <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic border-l-4 border-[#1e3a8a] pl-3">Product Selection</h4>
                    <div className="space-y-4">
                      {previousPurchaseSuggestions.length > 0 && (
                        <div className="p-5 bg-indigo-50 border border-indigo-100 rounded-[28px] space-y-3">
                          <p className="text-[9px] font-black text-indigo-600 uppercase tracking-widest italic">Previously purchased — tap to add</p>
                          <div className="flex flex-wrap gap-2">
                            {previousPurchaseSuggestions.map((item, index) => (
                              <button
                                key={`${item.productId}-${index}`}
                                onClick={() => addPreviousPurchaseSuggestion(item)}
                                className="max-w-full px-3 py-2 bg-white border border-indigo-100 rounded-xl text-[9px] font-black text-indigo-800 uppercase italic hover:border-indigo-600"
                              >
                                + {getItemDisplayName(item)}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="flex gap-2">
                        <input type="text" placeholder="Search inventory..." className="flex-1 p-4 bg-slate-50 border rounded-2xl font-bold italic outline-none" value={inventorySearch} onChange={e => setInventorySearch(e.target.value)} />
                        <button onClick={() => setIsScanning(true)} className="p-4 bg-indigo-50 text-indigo-600 rounded-2xl"><svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3" /></svg></button>
                      </div>
                      {inventorySearch && (
                        <div className="max-h-48 overflow-y-auto border border-slate-100 rounded-2xl p-2">
                           {filteredStock.map(i => (
                             <button key={i.id} onClick={() => addItemToOrder(i)} className="w-full p-4 bg-white border border-slate-50 rounded-xl text-left flex justify-between items-center hover:border-indigo-600 mb-2">
                               <div><p className="font-black uppercase italic text-sm">{[i.productName, i.brand].filter(Boolean).join(' | ')}</p><p className="text-[8px] text-slate-400 uppercase tracking-widest">{i.category}</p></div>
                               <span className="font-black italic text-indigo-600">₹{i.sellingPrice.toLocaleString()}</span>
                             </button>
                           ))}
                        </div>
                      )}
                      
                      <div className="p-6 bg-slate-50 rounded-[32px] border-2 border-slate-100 space-y-4">
                        <p className="text-[9px] font-black text-slate-400 uppercase italic">Custom Lens Specs</p>
                        <div className="grid grid-cols-2 gap-3">
                           <select className="p-3 bg-white border rounded-xl font-black italic text-xs outline-none" value={customLens.category} onChange={e => { const nextCategory = e.target.value as InventoryCategory; const nextBrand = nextCategory === 'Contact Lens' ? CONTACT_LENS_BRANDS[0] : nextCategory === 'Solution' ? SOLUTION_BRANDS[0] : LENS_BRANDS[0]; const nextSubType = nextCategory === 'Contact Lens' ? CONTACT_LENS_CLASSES[0] : nextCategory === 'Solution' ? 'Solution' : LENS_CLASSES[0]; setCustomLens({ ...customLens, category: nextCategory, brand: nextBrand, subType: nextSubType, cycleLabel: CONTACT_LENS_CYCLES[0].label as string, cycleMonths: CONTACT_LENS_CYCLES[0].months as number, finish: '', color: '' }); }}>
                             <option value="Lens">Lens</option>
                            <option value="Sunglass Lens">Sunglass Lens</option>
                             <option value="Contact Lens">Contact Lens</option>
                             <option value="Accessory">Accessory</option>
                             <option value="Solution">Solution</option>
                           </select>
                           <select className="p-3 bg-white border rounded-xl font-black italic text-xs outline-none" value={customLens.brand} onChange={e => setCustomLens({...customLens, brand: e.target.value})}>{effectiveCustomBrandOptions.map(b => <option key={b} value={b}>{b}</option>)}</select>
                           <select className="col-span-2 p-3 bg-white border rounded-xl font-black italic text-xs outline-none" value={customLens.subType} onChange={e => setCustomLens({...customLens, subType: e.target.value})}>{customSubTypeOptions.map(lc => <option key={lc} value={lc}>{lc}</option>)}</select>
                           {customLensNeedsFinish && (
                             <>
                               <select className="p-3 bg-white border rounded-xl font-black italic text-xs outline-none" value={customLens.finish} onChange={e => setCustomLens({...customLens, finish: e.target.value, color: e.target.value === 'Clear' ? '' : customLens.color})} required>
                                 <option value="">Transition / Clear *</option>
                                 {LENS_FINISH_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                               </select>
                               <select className="p-3 bg-white border rounded-xl font-black italic text-xs outline-none disabled:bg-slate-100 disabled:text-slate-400" value={customLens.color} onChange={e => setCustomLens({...customLens, color: e.target.value})} disabled={customLens.finish === 'Clear'} required={customLens.finish === 'Transition'}>
                                 <option value="">{customLens.finish === 'Transition' ? 'Lens Colour *' : 'Lens Colour (Optional for Clear)'}</option>
                                 {LENS_COLOR_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                               </select>
                             </>
                           )}
                           {customLens.category === 'Contact Lens' && (
                             <select className="col-span-2 p-3 bg-white border rounded-xl font-black italic text-xs outline-none" value={customLens.cycleLabel} onChange={e => { const selectedCycle = CONTACT_LENS_CYCLES.find(c => c.label === e.target.value) || CONTACT_LENS_CYCLES[0]; setCustomLens({ ...customLens, cycleLabel: selectedCycle.label as string, cycleMonths: selectedCycle.months as number }); }}>
                               {CONTACT_LENS_CYCLES.map(cycle => <option key={cycle.label} value={cycle.label}>{cycle.label}</option>)}
                             </select>
                           )}
                           <input placeholder="Add Specs (e.g. Anti-Glare)" className="col-span-2 p-3 bg-white border rounded-xl font-black italic text-xs outline-none" value={customLens.description} onChange={e => setCustomLens({...customLens, description: e.target.value})} />
                           <input type="number" placeholder="Price (₹)" className="col-span-2 p-3 bg-white border rounded-xl font-black italic text-xs outline-none" value={customLens.price} onChange={e => setCustomLens({...customLens, price: e.target.value})} />
                           <button onClick={addManualLens} className="col-span-2 p-3 bg-[#1e3a8a] text-white rounded-xl font-black uppercase text-[9px] italic">Add Custom</button>
                        </div>
                      </div>

                      <div className="p-6 bg-white rounded-[32px] border-2 border-slate-100 space-y-4">
                        <p className="text-[9px] font-black text-slate-400 uppercase italic">Manual Frame Entry</p>
                        <div className="grid grid-cols-2 gap-3">
                           <select className="col-span-2 p-3 bg-slate-50 border rounded-xl font-black italic text-xs outline-none" value={manualFrame.type} onChange={e => setManualFrame({ ...manualFrame, type: e.target.value as InventoryCategory })}>
                            <option value="Frame">Frame</option>
                            <option value="Sunglasses">Sunglasses</option>
                           </select>
                           <input placeholder="Frame Name" className="col-span-2 p-3 bg-slate-50 border rounded-xl font-black italic text-xs outline-none" value={manualFrame.name} onChange={e => setManualFrame({ ...manualFrame, name: e.target.value })} />
                           <input placeholder="Frame ID (Optional)" className="p-3 bg-slate-50 border rounded-xl font-black italic text-xs outline-none" value={manualFrame.frameId} onChange={e => setManualFrame({ ...manualFrame, frameId: e.target.value })} />
                           <input type="number" placeholder="Price (Rs.)" className="p-3 bg-slate-50 border rounded-xl font-black italic text-xs outline-none" value={manualFrame.price} onChange={e => setManualFrame({ ...manualFrame, price: e.target.value })} />
                           <button onClick={addManualFrame} className="col-span-2 p-3 bg-emerald-600 text-white rounded-xl font-black uppercase text-[9px] italic">Add Frame</button>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-4">
                    {newOrder.items.map((item: any, idx: number) => (
                      <div key={idx} className="p-4 bg-white border border-slate-100 rounded-2xl flex justify-between items-center italic">
                        <div className="flex-1 min-w-0">
                          {editingOrder ? (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                              <input
                                type="text"
                                disabled={!canEditPrices()}
                                className={`p-2 bg-slate-50 border rounded-xl font-black italic text-xs ${canEditPrices() ? 'text-slate-900' : 'text-slate-300'}`}
                                value={item.productName}
                                onChange={e => updateItemName(item.productId, e.target.value)}
                              />
                              <select
                                disabled={!canEditPrices()}
                                className={`p-2 bg-slate-50 border rounded-xl font-black italic text-xs ${canEditPrices() ? 'text-slate-900' : 'text-slate-300'}`}
                                value={item.type}
                                onChange={e => updateItemType(item.productId, e.target.value as InventoryCategory)}
                              >
                                <option value="Frame">Frame</option>
                                <option value="Lens">Lens</option>
                                <option value="Sunglass Lens">Sunglass Lens</option>
                                <option value="Sunglasses">Sunglasses</option>
                                <option value="Contact Lens">Contact Lens</option>
                                <option value="Accessory">Accessory</option>
                                <option value="Solution">Solution</option>
                              </select>
                            </div>
                          ) : (
                            <div>
                              <p className="font-black text-sm uppercase">{getItemDisplayName(item)}</p>
                              <p className="text-[9px] text-slate-400 uppercase tracking-widest">{item.type}</p>
                            </div>
                          )}
                          {itemNeedsLensFinish(item) && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2">
                              <select
                                className="p-2 bg-slate-50 border rounded-xl font-black italic text-xs text-slate-900"
                                value={item.lensFinish || ''}
                                onChange={e => updateItemLensMeta(item.productId, e.target.value, e.target.value === 'Clear' ? '' : (item.lensColor || ''))}
                              >
                                <option value="">Transition / Clear *</option>
                                {LENS_FINISH_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                              </select>
                              <select
                                className="p-2 bg-slate-50 border rounded-xl font-black italic text-xs text-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
                                value={item.lensColor || ''}
                                onChange={e => updateItemLensMeta(item.productId, item.lensFinish || '', e.target.value)}
                                disabled={item.lensFinish === 'Clear'}
                              >
                                <option value="">{item.lensFinish === 'Transition' ? 'Lens Colour *' : 'Lens Colour (Optional for Clear)'}</option>
                                {LENS_COLOR_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                              </select>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-4">
                           {editingOrder ? (
                             <div className="flex items-center gap-2">
                               <input
                                 type="number"
                                 min={1}
                                 disabled={!canEditPrices()}
                                 className={`w-16 p-2 bg-slate-50 border rounded-xl font-black italic text-xs ${canEditPrices() ? 'text-indigo-700' : 'text-slate-300'}`}
                                 value={item.quantity ?? 1}
                                 onChange={e => updateItemQuantity(item.productId, e.target.value)}
                               />
                               <input
                                 type="number"
                                 disabled={!canEditPrices()}
                                 className={`w-24 p-2 bg-slate-50 border rounded-xl font-black italic text-xs ${canEditPrices() ? 'text-indigo-700' : 'text-slate-300'}`}
                                 value={item.price}
                                 onChange={e => updateItemPrice(item.productId, e.target.value)}
                               />
                             </div>
                           ) : (
                             <span className="font-black text-indigo-600">₹{item.price.toLocaleString()}</span>
                           )}
                           <button onClick={() => removeItem(item.productId)} className="text-red-400 p-2"><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6" /></svg></button>
                        </div>
                      </div>
                    ))}
                  </div>
                  
                  <div className="flex gap-4">
                    <button onClick={() => setStep(1)} className="px-8 py-5 bg-slate-100 text-slate-500 rounded-3xl font-black uppercase tracking-widest italic">Back</button>
                    <button
                      disabled={newOrder.items.length === 0}
                      onClick={() => {
                        const hasIncompleteLensSelections = (newOrder.items || []).some((item: any) => itemNeedsLensFinish(item) && (!item.lensFinish || (itemNeedsLensColor(item.lensFinish) && !item.lensColor)));
                        if (hasIncompleteLensSelections) {
                          alert('Please select Transition/Clear for all lens items. Colour is required only for Transition lenses.');
                          return;
                        }
                        setStep(3);
                      }}
                      className="flex-1 py-5 bg-[#1e3a8a] text-white rounded-3xl font-black uppercase tracking-widest italic"
                    >
                      Review
                    </button>
                  </div>
                </div>
              )}

              {step === 3 && (
                <div className="space-y-10 animate-in slide-in-from-right-4 duration-300">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
                    <div className="space-y-6">
                       <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic border-l-4 border-slate-900 pl-3">Delivery Context</h4>
                       <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                         <div className="space-y-1">
                           <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest italic">Delivery Date</label>
                           <input type="date" className="w-full p-4 bg-slate-50 border rounded-2xl font-bold italic" value={newOrder.deliveryDate} onChange={e => setNewOrder({ ...newOrder, deliveryDate: e.target.value })} />
                         </div>
                         <div className="space-y-1">
                           <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest italic">Delivery Time</label>
                           <select className="w-full p-4 bg-slate-50 border rounded-2xl font-bold italic" value={newOrder.deliveryTime} onChange={e => setNewOrder({ ...newOrder, deliveryTime: e.target.value })}>
                             <option value="Morning">Morning</option>
                             <option value="Afternoon">Afternoon</option>
                             <option value="Evening">Evening</option>
                           </select>
                         </div>
                       </div>
                       <textarea className="w-full p-4 bg-slate-50 border rounded-2xl font-bold italic h-28" placeholder="Instructions..." value={newOrder.prescription.notes} onChange={e => setNewOrder({...newOrder, prescription: {...newOrder.prescription, notes: e.target.value}})} />
                    </div>
                    <div className="space-y-6">
                       <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic border-l-4 border-emerald-600 pl-3">Payment Summary</h4>
                       <div className="bg-slate-900 p-8 rounded-[40px] text-white space-y-6 shadow-2xl">
                         <div className="flex justify-between items-center opacity-60 text-xs font-black uppercase italic"><span>Gross</span><span>₹{newOrder.billing.subtotal.toLocaleString()}</span></div>
                         {hasMixedGstSlabs ? (
                           <div className="space-y-3">
                             <p className="text-[10px] font-black text-blue-300 uppercase tracking-widest italic">Discount Split (Required)</p>
                             <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                               <div className="space-y-1">
                                 <p className="text-[9px] font-black text-blue-200 uppercase tracking-widest italic">5% Slab Discount</p>
                               <input
                                   type="number"
                                   className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-black text-white"
                                   value={newOrder.billing.discount5 ?? ''}
                                   onChange={e => {
                                     const updatedOrder = { ...newOrder, billing: { ...newOrder.billing, discount5: e.target.value } };
                                     setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
                                   }}
                                 />
                                 <p className="text-[8px] font-black text-blue-100 uppercase tracking-widest italic">
                                   5% Slab Total: ₹{slabSubtotal5.toLocaleString()}
                                 </p>
                               </div>
                               <div className="space-y-1">
                                 <p className="text-[9px] font-black text-blue-200 uppercase tracking-widest italic">18% Slab Discount</p>
                                 <input
                                   type="number"
                                   className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-black text-white"
                                   value={newOrder.billing.discount18 ?? ''}
                                   onChange={e => {
                                     const updatedOrder = { ...newOrder, billing: { ...newOrder.billing, discount18: e.target.value } };
                                     setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
                                   }}
                                 />
                                 <p className="text-[8px] font-black text-blue-100 uppercase tracking-widest italic">
                                   18% Slab Total: ₹{slabSubtotal18.toLocaleString()}
                                 </p>
                               </div>
                             </div>
                             <p className="text-[9px] font-black text-blue-100 uppercase tracking-widest italic">Total Discount: ₹{(newOrder.billing.discount ?? 0).toLocaleString()}</p>
                           </div>
                         ) : (
                           <div className="space-y-2">
                             <p className="text-[10px] font-black text-blue-300 uppercase tracking-widest italic">Discount</p>
                             <input
                               type="number"
                               className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-black text-white"
                               value={newOrder.billing.discount || ''}
                               onChange={e => {
                                 const updatedOrder = { ...newOrder, billing: { ...newOrder.billing, discount: Number(e.target.value), discount5: '', discount18: '' } };
                                 setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) });
                               }}
                             />
                           </div>
                         )}
                         {gstBreakdown.map((entry) => (
                           <React.Fragment key={`order-gst-${entry.gstRate}`}>
                             {newOrder.billing.isInterstate ? (
                               <div className="flex justify-between items-center opacity-60 text-[10px] font-black text-blue-300 uppercase italic">
                                 <span>IGST ({entry.gstRate}%)</span>
                                 <span>Rs. {(entry.cgstAmount + entry.sgstAmount).toLocaleString()}</span>
                               </div>
                             ) : <>
                               <div className="flex justify-between items-center opacity-60 text-[10px] font-black text-blue-300 uppercase italic"><span>CGST ({entry.cgstRate}%)</span><span>Rs. {entry.cgstAmount.toLocaleString()}</span></div>
                               <div className="flex justify-between items-center opacity-60 text-[10px] font-black text-blue-300 uppercase italic"><span>SGST ({entry.sgstRate}%)</span><span>Rs. {entry.sgstAmount.toLocaleString()}</span></div>
                             </>}
                           </React.Fragment>
                         ))}
                         <div className="flex justify-between items-end pt-4 border-t border-white/10"><span className="text-sm font-black uppercase italic">Total</span><span className="text-3xl font-black italic tracking-tighter">₹{newOrder.billing.total.toLocaleString()}</span></div>
                         <div className="space-y-4 pt-6">
                           <p className="text-[10px] font-black text-blue-300 uppercase tracking-widest italic">Advance</p>
                           <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                             <input type="number" className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-black text-white" value={newOrder.billing.advance || ''} onChange={e => { const updatedOrder = { ...newOrder, billing: { ...newOrder.billing, advance: Number(e.target.value) } }; setNewOrder({ ...updatedOrder, billing: calculateBilling(updatedOrder) }); }} />
                             <select className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-black text-white uppercase text-[10px] italic" value={newOrder.billing.paymentMode} onChange={e => setNewOrder({ ...newOrder, billing: { ...newOrder.billing, paymentMode: e.target.value } })}>
                               {PAYMENT_MODES.filter(m => m !== 'Mixed').map(m => (
                                 <option key={m} value={m} className="text-slate-900 bg-white">
                                   {m}
                                 </option>
                               ))}
                             </select>
                           </div>
                         </div>
                       </div>
                    </div>
                  </div>
                  <div className="flex gap-4 pt-8">
                    <button onClick={() => setStep(2)} className="px-8 py-5 bg-slate-100 text-slate-500 rounded-3xl font-black uppercase tracking-widest italic">Back</button>
                     <button
                      disabled={isProcessing || isMixedDiscountIncomplete}
                      onClick={() => {
                        if (editingOrder) {
                          setIsConfirmSaveOpen(true);
                        } else {
                          handleCreateOrder();
                        }
                      }}
                      className="flex-1 py-5 bg-emerald-600 text-white rounded-3xl font-black uppercase tracking-widest italic shadow-xl"
                    >
                      {isMixedDiscountIncomplete ? 'Enter Slab Discounts' : (isProcessing ? 'Syncing...' : (editingOrder ? 'Update Order' : 'Commit Transaction'))}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {isConfirmSaveOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[220] flex items-center justify-center p-4">
          <div className="bg-white rounded-[32px] w-full max-w-md shadow-2xl overflow-hidden animate-in zoom-in duration-200">
            <div className="p-6 border-b border-slate-50">
              <h3 className="text-lg font-black uppercase italic text-slate-900">Confirm Save</h3>
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mt-2 italic">Update this order with your changes?</p>
            </div>
            <div className="p-6 flex gap-3">
              <button onClick={() => setIsConfirmSaveOpen(false)} className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-2xl font-black uppercase text-[10px] italic">Cancel</button>
              <button onClick={confirmSaveChanges} className="flex-1 py-3 bg-emerald-600 text-white rounded-2xl font-black uppercase text-[10px] italic">Save Changes</button>
            </div>
          </div>
        </div>
      )}

      {selectedOrder && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[100] flex items-center justify-center p-0 md:p-4">
          <div className="bg-white h-full w-full md:h-auto md:max-h-[90dvh] md:rounded-[40px] md:max-w-2xl shadow-2xl overflow-hidden flex flex-col">
            <div className="p-6 md:p-8 border-b border-slate-50 flex justify-between items-center bg-slate-50/50">
              <div>
                <h3 className="text-xl md:text-2xl font-black text-slate-900 tracking-tight uppercase italic leading-none">Order Hub</h3>
                 <p className="text-[#1e3a8a] font-black uppercase tracking-widest text-[9px] mt-2 italic">{getOrderNumberDisplay(selectedOrder)}</p>
                 <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest italic mt-1">Date: {formatOrderDate(selectedOrder.createdAt)}</p>
                 <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest italic mt-1">Attended by: {selectedOrder.createdBy || 'Unassigned'}</p>
                {getDeliveredStamp(selectedOrder) && (
                  <p className="text-[9px] font-black text-emerald-600 uppercase tracking-widest italic mt-1">
                    Delivered: {getDeliveredStamp(selectedOrder)?.date}{getDeliveredStamp(selectedOrder)?.time ? ` ${getDeliveredStamp(selectedOrder)?.time}` : ''}
                  </p>
                )}
              </div>
              <button onClick={() => setSelectedOrder(null)} className="p-4 text-slate-400 hover:text-red-500 transition-colors bg-white/80 rounded-full shadow-sm active:scale-90"><svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M6 18L18 6" /></svg></button>
            </div>
            <div className="p-8 overflow-y-auto space-y-10 flex-1">
              {hasIndividualJobs(selectedOrder) && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic border-l-4 border-violet-600 pl-3">Individual Job Tracking</h4>
                    <span className="text-[9px] font-black uppercase tracking-widest text-violet-700">{selectedOrder.jobs!.filter(job => job.status === 'DELIVERED').length}/{selectedOrder.jobs!.length} delivered</span>
                  </div>
                  <p className="rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3 text-[10px] font-bold uppercase tracking-widest text-violet-800">One invoice is issued automatically only when every job is delivered.</p>
                  <div className="space-y-3">
                    {selectedOrder.jobs!.map(job => (
                      <div key={job.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                        <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                          <div><p className="text-base font-black italic text-[#1e3a8a]">{job.code}</p><p className="text-[9px] font-bold uppercase tracking-widest text-slate-500">{getJobItemLabel(selectedOrder, job)}</p></div>
                          <span className={`w-fit rounded-full border px-2 py-1 text-[8px] font-black uppercase tracking-widest ${job.status === 'DELIVERED' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-blue-100 bg-blue-50 text-blue-700'}`}>{job.status.replace('_', ' ')}</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                          {ORDER_STATUSES.map(st => (
                            <button
                              key={st}
                              onClick={() => updateJobStatus(selectedOrder, job, st)}
                              disabled={isStatusSubmitting || isPaymentSubmitting || isProcessing || job.status === st || selectedOrder.status === 'DELIVERED'}
                              className={`py-2.5 rounded-xl font-black uppercase tracking-widest text-[7px] border transition-all ${job.status === st ? 'bg-[#1e3a8a] text-white shadow-md' : 'bg-white text-slate-400 hover:border-slate-300'} disabled:cursor-not-allowed disabled:opacity-60`}
                            >
                              {isStatusSubmitting ? 'Saving...' : st.replace('_', ' ')}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {!hasIndividualJobs(selectedOrder) && (
              <div className="space-y-4">
                <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic border-l-4 border-slate-900 pl-3">Lifecycle</h4>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {ORDER_STATUSES.map(st => {
                    return (
                      <button 
                        key={st} 
                        onClick={() => updateStatus(selectedOrder.id, st)} 
                        disabled={isStatusSubmitting || isPaymentSubmitting || isProcessing || selectedOrder.status === st}
                        className={`py-3 rounded-2xl font-black uppercase tracking-widest text-[8px] border-2 transition-all 
                          ${selectedOrder.status === st ? 'bg-[#1e3a8a] text-white shadow-md' : 'bg-white text-slate-400 hover:border-slate-300'} disabled:cursor-not-allowed disabled:opacity-60
                        `}
                      >
                        {isStatusSubmitting ? 'Saving…' : st.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
                {getDeliveredStamp(selectedOrder) && (
                  <div className="p-4 bg-emerald-50 border border-emerald-100 rounded-2xl text-[10px] font-black uppercase tracking-widest italic text-emerald-700">
                    Delivered On: {getDeliveredStamp(selectedOrder)?.date} {getDeliveredStamp(selectedOrder)?.time ? `(${getDeliveredStamp(selectedOrder)?.time})` : ''}
                  </div>
                )}
              </div>
              )}
              <div className="flex flex-col gap-6">
                <div className="order-last rounded-[28px] border border-blue-100 bg-blue-50/60 p-5 space-y-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h4 className="border-l-4 border-blue-600 pl-3 text-[10px] font-black uppercase italic tracking-widest text-blue-900">YOUPI payment link</h4>
                      <p className="mt-2 text-xs font-bold text-slate-600">Optional secure UPI checkout for this order's remaining balance. Manual payments can be recorded in the ledger above.</p>
                    </div>
                    <p className="text-lg font-black italic text-blue-900">Due ₹{getOrderBalance(selectedOrder).toLocaleString('en-IN')}</p>
                  </div>
                  {getOrderBalance(selectedOrder) > 0 ? (
                    <>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <input type="number" min="1" max={getOrderBalance(selectedOrder)} step="0.01" value={paymentLinkAmount || ''} placeholder={String(getOrderBalance(selectedOrder))} onChange={event => setPaymentLinkAmount(Number(event.target.value))} className="rounded-2xl border border-blue-100 bg-white p-3 text-sm font-black outline-none" />
                        <select value={paymentLinkType} onChange={event => setPaymentLinkType(event.target.value as Payment['type'])} className="rounded-2xl border border-blue-100 bg-white p-3 text-xs font-black uppercase">
                          <option value="BALANCE">Balance</option><option value="ADVANCE">Advance</option>
                        </select>
                        <button onClick={handleGeneratePaymentLink} disabled={isGeneratingPaymentLink} className="rounded-2xl bg-blue-700 px-4 py-3 text-[10px] font-black uppercase italic tracking-widest text-white disabled:opacity-60">{isGeneratingPaymentLink ? 'Creating…' : 'Generate link'}</button>
                      </div>
                      {selectedOrder.billing.paymentRequest?.checkoutUrl && (
                        <div className="flex flex-col gap-2 rounded-2xl border border-blue-100 bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-[10px] font-bold text-slate-500">Latest link: ₹{selectedOrder.billing.paymentRequest.amount.toLocaleString('en-IN')} · {selectedOrder.billing.paymentRequest.status}</p>
                          <div className="flex gap-2"><button onClick={() => copyPaymentLink(selectedOrder.billing.paymentRequest!.checkoutUrl)} className="rounded-xl border border-blue-200 px-3 py-2 text-[9px] font-black uppercase text-blue-700">Copy</button><button onClick={() => window.open(selectedOrder.billing.paymentRequest!.checkoutUrl, '_blank', 'noopener,noreferrer')} className="rounded-xl bg-slate-900 px-3 py-2 text-[9px] font-black uppercase text-white">Open</button></div>
                        </div>
                      )}
                    </>
                  ) : <p className="rounded-2xl bg-emerald-50 px-4 py-3 text-xs font-black text-emerald-700">This order is fully paid.</p>}
                  <div className="flex flex-col items-center gap-4 rounded-2xl border border-blue-100 bg-white p-4 text-center sm:flex-row sm:text-left">
                    <img src={UPI_QR_URL} alt={`UPI QR code for ${UPI_ID || 'OPTILLIO'}`} width="144" height="144" className="h-36 w-36 rounded-xl border border-slate-100 bg-white p-1" />
                    <div>
                      <p className="text-[10px] font-black uppercase italic tracking-widest text-blue-900">Manual UPI Scanner</p>
                      <p className="mt-1 text-sm font-black text-slate-900">{UPI_ID || 'Configure VITE_UPI_ID'}</p>
                      <p className="mt-2 text-[10px] font-bold leading-relaxed text-slate-500">Ask the customer to scan and pay the due amount, then use the Payment Ledger above to record the completed transaction.</p>
                    </div>
                  </div>
                </div>
                 <div className="flex justify-between items-center"><h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest border-l-4 border-emerald-600 pl-3 italic">Payment Ledger</h4>{getOrderBalance(selectedOrder) > 0 && <button onClick={() => { setEditingPayment(null); setNewPay({ amount: 0, mode: 'Cash', type: 'BALANCE' }); setIsAddingPayment(true); }} disabled={isStatusSubmitting || isPaymentSubmitting || isProcessing} className="px-4 py-2 bg-emerald-600 text-white rounded-xl text-[9px] font-black uppercase italic active:scale-95 transition-all disabled:opacity-50">Add Payment</button>}</div>
          {isAddingPayment && <div className="p-6 bg-emerald-50 rounded-[30px] border-2 border-emerald-100 space-y-4 animate-in slide-in-from-top-4"><div className="flex items-center justify-between gap-3"><p className="text-[10px] font-black uppercase tracking-widest text-emerald-700 italic">{editingPayment ? 'Edit Payment' : 'Add Payment'}</p>{editingPayment && <p className="text-[9px] font-bold uppercase tracking-widest text-slate-500">Logged {new Date(editingPayment.timestamp || selectedOrder.createdAt).toLocaleString('en-IN')}</p>}</div><div className="grid grid-cols-1 sm:grid-cols-2 gap-4"><input type="number" placeholder="Amount" disabled={isPaymentSubmitting || isStatusSubmitting} className="p-4 bg-white border border-emerald-100 rounded-2xl outline-none disabled:opacity-60" value={newPay.amount || ''} onChange={e => setNewPay({...newPay, amount: Number(e.target.value)})} /><select disabled={isPaymentSubmitting || isStatusSubmitting} className="p-4 bg-white border border-emerald-100 rounded-2xl outline-none disabled:opacity-60" value={newPay.mode} onChange={e => setNewPay({...newPay, mode: e.target.value as PaymentMode})}>{PAYMENT_MODES.filter(m => m !== 'Mixed').map(m => <option key={m} value={m}>{m}</option>)}</select></div><div className="grid grid-cols-2 gap-3"><button disabled={isPaymentSubmitting || isStatusSubmitting} onClick={() => setNewPay({ ...newPay, type: 'ADVANCE' })} className={`rounded-2xl border px-4 py-4 text-[10px] font-black uppercase italic transition-all disabled:opacity-60 ${newPay.type === 'ADVANCE' ? 'border-[#1e3a8a] bg-[#1e3a8a] text-white shadow-md' : 'border-emerald-100 bg-white text-slate-600'}`}>Advance</button><button disabled={isPaymentSubmitting || isStatusSubmitting} onClick={() => setNewPay({ ...newPay, type: 'BALANCE' })} className={`rounded-2xl border px-4 py-4 text-[10px] font-black uppercase italic transition-all disabled:opacity-60 ${newPay.type === 'BALANCE' ? 'border-emerald-600 bg-emerald-600 text-white shadow-md' : 'border-emerald-100 bg-white text-slate-600'}`}>Balance</button></div><div className="flex gap-2"><button onClick={handleAddPaymentEntry} disabled={isPaymentSubmitting || isStatusSubmitting || !newPay.type || newPay.amount <= 0} className={`flex-1 py-4 rounded-2xl font-black uppercase text-[10px] italic ${isPaymentSubmitting || isStatusSubmitting || !newPay.type || newPay.amount <= 0 ? 'bg-emerald-300 text-white' : 'bg-emerald-600 text-white'}`}>{isPaymentSubmitting ? 'Saving...' : (editingPayment ? 'Update Payment' : 'Confirm')}</button><button onClick={() => { setIsAddingPayment(false); setEditingPayment(null); setNewPay({ amount: 0, mode: 'Cash', type: '' }); }} disabled={isPaymentSubmitting} className="px-6 py-4 bg-white border border-emerald-100 rounded-2xl text-[10px] font-bold disabled:opacity-50">Cancel</button></div></div>}
              <div className="space-y-2">
                {getPaymentLedger(selectedOrder).length === 0 && (
                  <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl text-center">
                    <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest">No payments recorded</p>
                  </div>
                )}
                {getPaymentLedger(selectedOrder).map((p, idx) => (
                  <div key={p.id || `${p.type}-${p.mode}-${p.amount}-${p.timestamp || idx}`} className="flex justify-between items-center p-4 bg-white border border-slate-100 rounded-2xl italic">
                    <div>
                      <p className="text-xs font-black">Rs. {(p.amount ?? 0).toLocaleString()}</p>
                      <p className="text-[8px] text-slate-400 uppercase tracking-widest">
                        {p.type === 'ADVANCE' ? 'Advance' : 'Payment'} - {p.mode} - {new Date(p.timestamp || selectedOrder.createdAt).toLocaleString('en-IN')}
                      </p>
                    </div>
                    {isAdmin && (
                      <div className="flex items-center gap-2">
                        <button onClick={() => handleStartEditPayment(p)} disabled={isPaymentSubmitting || isStatusSubmitting || isProcessing} className="px-3 py-2 text-[8px] font-black uppercase tracking-widest text-[#1e3a8a] border border-blue-200 rounded-xl disabled:opacity-50">
                          Edit
                        </button>
                        <button onClick={() => handleRemovePayment(p)} disabled={isPaymentSubmitting || isStatusSubmitting || isProcessing || !(selectedOrder.billing?.payments || []).some(lp => lp.id === p.id || (!p.id && lp.amount === p.amount && lp.mode === p.mode && lp.type === p.type && lp.timestamp === p.timestamp))} className="px-3 py-2 text-[8px] font-black uppercase tracking-widest text-rose-600 border border-rose-200 rounded-xl disabled:opacity-50 disabled:cursor-not-allowed">
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              </div>
            </div>
            <div className="p-8 border-t border-slate-50 flex flex-col sm:flex-row gap-3 bg-slate-50/50 shrink-0">
               <button onClick={() => handleNativeShare(selectedOrder)} className="flex-1 py-5 bg-slate-900 text-white rounded-2xl font-black uppercase text-[10px] italic tracking-widest flex items-center justify-center gap-2 active:scale-95">Share Hub</button>
               <button onClick={() => setShowReceipt(selectedOrder)} className="px-10 py-5 bg-[#1e3a8a] text-white rounded-2xl font-black uppercase text-[10px] italic tracking-widest active:scale-95">Preview Form</button>
               <button onClick={() => handleStartEdit(selectedOrder)} className="px-10 py-5 bg-emerald-600 text-white rounded-2xl font-black uppercase text-[10px] italic tracking-widest active:scale-95">Edit Order</button>
               {isAdmin && <button onClick={() => handleDeleteOrder(selectedOrder)} disabled={isProcessing} className="px-10 py-5 bg-rose-600 text-white rounded-2xl font-black uppercase text-[10px] italic tracking-widest active:scale-95 disabled:opacity-60">Delete Order</button>}
            </div>
          </div>
        </div>
      )}

      {showReceipt && typeof document !== 'undefined' && createPortal((
        <div className="fixed inset-0 bg-slate-950/95 backdrop-blur-3xl z-[9999] overflow-y-auto isolate">
          <button onClick={() => setShowReceipt(null)} className="fixed top-4 right-4 md:top-10 md:right-10 p-5 bg-white text-slate-900 rounded-full transition-all z-[10010] shadow-2xl active:scale-75"><svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M6 18L18 6" /></svg></button>
          <div className="min-h-[100dvh] w-full px-2 sm:px-4 md:px-6 lg:pr-[230px] pt-16 md:pt-24 pb-6 flex justify-center overflow-x-hidden">
            <div className="w-full max-w-[calc(100vw-1rem)] sm:max-w-[min(210mm,calc(100vw-2rem))] bg-white shadow-2xl rounded-sm animate-in zoom-in duration-300 origin-top scale-[0.96] sm:scale-100">
              <ReceiptTemplate order={showReceipt} storeName={storeDisplayName} previewMode />
            </div>
          </div>
          <div className="fixed -left-[9999px] top-0 w-[210mm] h-[297mm] overflow-hidden bg-white">
            <ReceiptTemplate order={showReceipt} storeName={storeDisplayName} rootId="optillio-invoice-capture" />
          </div>
          <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 px-4 w-full max-w-xl mx-auto justify-center pb-6 z-[10010] lg:fixed lg:bottom-auto lg:left-auto lg:translate-x-0 lg:top-1/2 lg:-translate-y-1/2 lg:right-6 lg:w-auto lg:max-w-none lg:px-0 lg:pb-0 lg:flex-col">
             <button onClick={() => handleWhatsAppShare(showReceipt)} className="lg:min-w-[180px] px-4 sm:px-6 lg:px-8 py-3 sm:py-4 lg:py-5 bg-emerald-600 text-white rounded-2xl font-black text-[9px] sm:text-[10px] uppercase italic shadow-2xl active:scale-95 flex items-center justify-center gap-2">WhatsApp</button>
             <button onClick={() => handleDirectBrowserPrint(showReceipt)} className="lg:min-w-[180px] px-4 sm:px-6 lg:px-8 py-3 sm:py-4 lg:py-5 bg-[#1e3a8a] text-white rounded-2xl font-black text-[9px] sm:text-[10px] uppercase italic shadow-2xl active:scale-95 flex items-center justify-center gap-2">Browser Print</button>
             <button onClick={() => handleNativeShare(showReceipt)} className="lg:min-w-[180px] px-4 sm:px-6 lg:px-8 py-3 sm:py-4 lg:py-5 bg-slate-900 text-white rounded-2xl font-black text-[9px] sm:text-[10px] uppercase italic shadow-2xl active:scale-95 flex items-center justify-center gap-2">System Share</button>
          </div>
        </div>
      ), document.body)}

      {isScanning && <ScannerOverlay onScan={(barcode) => { const item = inventory.find(i => i.barcodeValue === barcode && i.status === 'AVAILABLE'); if (item) addItemToOrder(item); else alert(`Barcode ${barcode} not found.`); setIsScanning(false); }} onClose={() => setIsScanning(false)} />}
    </div>
  );
};


