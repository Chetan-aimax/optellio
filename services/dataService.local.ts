
import { 
  User, Store, UserRole, InventoryItem, Customer, Prescription, Order, OrderStatus, DashboardSummary, StaffDashboardSummary, OrderCommunication, CommunicationType, StaffSummary, Payment, Billing, AuthResponse
} from '../types';
import { buildBillingWithInvoice, getNextInvoiceNumber } from '../utils/invoiceSeries';

const DB_PREFIX = 'optillio_v1';

const getTable = <T>(key: string): T[] => {
  const data = localStorage.getItem(`${DB_PREFIX}_${key}`);
  return data ? JSON.parse(data) : [];
};

const saveTable = <T>(key: string, data: T[]) => {
  localStorage.setItem(`${DB_PREFIX}_${key}`, JSON.stringify(data));
};

const getPaidFromBilling = (billing: any) => {
  const payments: Payment[] = billing?.payments || [];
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

export function initialize() {
  ['stores', 'users', 'customers', 'inventory', 'orders', 'prescriptions', 'communications'].forEach(key => {
    if (!localStorage.getItem(`${DB_PREFIX}_${key}`)) saveTable(key, []);
  });

  const stores = getTable<Store>('stores');
  const now = new Date().toISOString();
  const storeId = stores.length > 0 ? stores[0].store_id : 'ST-PRIMARY';

  if (stores.length === 0) {
    saveTable('stores', [{ 
      store_id: storeId, 
      store_name: 'OPTILLIO', 
      address: 'Jayanagar, Bangalore', 
      created_at: now, 
      active: true 
    }]);
  }

  const users = getTable<User>('users');
  const adminPhone = '9886133396';
  if (!users.some(u => u.phone === adminPhone)) {
    users.push({ 
      user_id: 'U-ROOT-ADMIN', 
      store_id: storeId, 
      name: 'OPTILLIO Admin', 
      phone: adminPhone, 
      role: UserRole.SUPER_ADMIN, 
      active: true, 
      created_at: now 
    });
    saveTable('users', users);
  }
}

export async function login(phone: string): Promise<AuthResponse> {
  const users = getTable<User>('users');
  const normalizedPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  const user = users.find(u => String(u.phone || '').replace(/\D/g, '').slice(-10) === normalizedPhone && u.active);
  if (user) return { success: true, user };
  return { success: false, message: 'User not found in local cache.' };
}

export const localDataService = {
  initialize,
  login,

  getInventory: async (storeId: string) => getTable<InventoryItem>('inventory'),
  
  addInventoryItem: async (storeId: string, data: any, creatorId: string) => {
    const items = getTable<InventoryItem>('inventory');
    const newItem: InventoryItem = {
      id: `LI-${Date.now()}`,
      skuCode: `SKU-${Math.random().toString(36).substr(2, 5).toUpperCase()}`,
      productName: data.productName,
      brand: data.brand,
      modelNo: data.modelNo,
      colourCode: data.colourCode,
      category: data.category,
      barcodeValue: `L-${Math.random().toString(36).substr(2, 8).toUpperCase()}`,
      costPrice: data.costPrice,
      sellingPrice: data.sellingPrice,
      storeId,
      status: 'AVAILABLE',
      createdAt: new Date().toISOString(),
      createdBy: creatorId
    };
    items.push(newItem);
    saveTable('inventory', items);
    return newItem;
  },

  updateInventoryItem: async (itemId: string, data: any) => {
    const items = getTable<InventoryItem>('inventory');
    const idx = items.findIndex(i => i.id === itemId);
    if (idx > -1) {
      items[idx] = { ...items[idx], ...data, updatedAt: new Date().toISOString() };
      saveTable('inventory', items);
    }
    return { success: true };
  },

  getOrders: async (storeId: string) => getTable<Order>('orders'),

  backfillDeliveredInvoiceNumbers: async (storeId: string) => {
    const orders = getTable<Order>('orders');
    return { updated: 0, scanned: orders.length };
  },

  resequenceInvoicesAfterMutation: async () => {
    await localDataService.backfillDeliveredInvoiceNumbers('');
  },

  createOrder: async (storeId: string, user: User, data: any) => {
    const orders = getTable<Order>('orders');
    const orderId = `LORD-${Date.now()}`;
    const prefix = 'L-ORD-';
    const maxOrderNumber = orders.reduce((max, order) => {
      const raw = String(order.orderNumber || '');
      if (!raw.startsWith(prefix)) return max;
      const parsed = Number(raw.slice(prefix.length));
      if (!Number.isFinite(parsed)) return max;
      return Math.max(max, parsed);
    }, 0);
    const nextOrderNumber = maxOrderNumber + 1;
    const orderNumber = `${prefix}${nextOrderNumber.toString().padStart(5, '0')}`;
    
    const newOrder: Order = {
      ...data,
      id: orderId,
      orderNumber,
      storeId,
      status: 'CREATED',
      createdAt: new Date().toISOString(),
      createdBy: user.name,
      createdByUserId: user.user_id,
      trackingToken: orderNumber,
      billing: {
        ...data.billing,
        payments: data.billing.advance > 0 ? [{
          id: `LPAY-${Date.now()}`,
          amount: data.billing.advance,
          mode: data.billing.paymentMode,
          type: 'ADVANCE',
          timestamp: new Date().toISOString()
        }] : []
      }
    };
    
    orders.push(newOrder);
    saveTable('orders', orders);

    // Update local inventory
    const items = getTable<InventoryItem>('inventory');
    data.items.forEach((oi: any) => {
      const idx = items.findIndex(i => i.id === oi.productId);
      if (idx > -1) items[idx].status = 'SOLD';
    });
    saveTable('inventory', items);

    return newOrder;
  },

  updateOrder: async (orderId: string, data: Partial<Order>) => {
    const orders = getTable<Order>('orders');
    const idx = orders.findIndex(o => o.id === orderId);
    if (idx > -1) {
      const currentBilling = (orders[idx].billing || {}) as Billing;
      const incomingBilling = data.billing;
      const currentPayments = Array.isArray(currentBilling.payments) ? currentBilling.payments : [];
      const incomingPayments = Array.isArray(incomingBilling?.payments) ? incomingBilling.payments : [];
      const mergedBilling = (incomingBilling
        ? {
            ...currentBilling,
            ...incomingBilling,
            payments: incomingPayments.length >= currentPayments.length ? incomingPayments : currentPayments
          }
        : currentBilling) as Billing;
      if (incomingBilling) {
        const paid = getPaidFromBilling(mergedBilling);
        mergedBilling.balance = Math.max(0, Number(mergedBilling.total || 0) - paid);
      }
      // Local fallback follows the same immutability rule as cloud storage.
      orders[idx] = { ...orders[idx], ...data, orderNumber: orders[idx].orderNumber, billing: mergedBilling };
      saveTable('orders', orders);
      return getTable<Order>('orders').find(o => o.id === orderId) || orders[idx];
    }
  },

  addPayment: async (orderId: string, payment: any) => {
    const orders = getTable<Order>('orders');
    const idx = orders.findIndex(o => o.id === orderId);
    if (idx > -1) {
      const p: Payment = { ...payment, id: `LPAY-${Date.now()}`, timestamp: new Date().toISOString() };
      const billing = orders[idx].billing;
      const existing = billing.payments || [];
      billing.payments = [...existing, p];
      const paid = getPaidFromBilling(billing);
      billing.balance = Math.max(0, billing.total - paid);
      orders[idx].billing = billing;
      saveTable('orders', orders);
      return orders[idx];
    }
  },

  updateOrderStatus: async (orderId: string, status: OrderStatus) => {
    const orders = getTable<Order>('orders');
    const idx = orders.findIndex(o => o.id === orderId);
    if (idx > -1) {
      orders[idx].status = status;
      if (status === 'DELIVERED' && !orders[idx].billing?.billNumber) {
        orders[idx].billing = buildBillingWithInvoice(orders[idx].billing, getNextInvoiceNumber(orders), new Date().toISOString());
      }
      saveTable('orders', orders);
      return getTable<Order>('orders').find(o => o.id === orderId) || orders[idx];
    }
  },

  deleteOrder: async (orderId: string) => {
    const orders = getTable<Order>('orders');
    saveTable('orders', orders.filter(o => o.id !== orderId));
    return { success: true };
  },

  getOrderByNumber: async (num: string) => getTable<Order>('orders').find(o => o.orderNumber === num),

  getCustomers: async () => getTable<Customer>('customers'),

  createCustomer: async (data: any) => {
    const customers = getTable<Customer>('customers');
    const newCust: Customer = {
      id: `LC-${Date.now()}`,
      name: data.name,
      phone: data.phone,
      salutation: data.salutation,
      gender: data.gender || data.salutation,
      dob: data.dob,
      age: data.age,
      address: data.address,
      gstin: data.gstin,
      gstName: data.gstName,
      gstRequired: data.gstRequired,
      createdAt: new Date().toISOString()
    };
    customers.push(newCust);
    saveTable('customers', customers);
    return newCust;
  },

  getCustomerFullHistory: async (customerId: string) => {
    const orders = getTable<Order>('orders')
      .filter(o => o.customerId === customerId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const prescriptions = getTable<Prescription>('prescriptions')
      .filter(p => p.customerId === customerId)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    return { orders, prescriptions };
  },

  getCustomerFullHistoryByPhone: async (phone: string) => {
    const normalizeDigits = (value: string) => String(value || '').replace(/\D/g, '');
    const normalizedPhone = normalizeDigits(phone).slice(-10);
    const orders = getTable<Order>('orders')
      .filter(o => normalizeDigits(o.customerPhone).slice(-10) === normalizedPhone)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const customerIds = Array.from(new Set(orders.map(o => o.customerId).filter(Boolean)));
    const prescriptions = getTable<Prescription>('prescriptions')
      .filter(p => customerIds.includes(p.customerId))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    return { orders, prescriptions };
  },

  getPrescriptionsByCustomer: async (customerId: string) => getTable<Prescription>('prescriptions')
    .filter(p => p.customerId === customerId)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),

  savePrescription: async (data: any) => {
    const rxs = getTable<Prescription>('prescriptions');
    const newRx: Prescription = { ...data, id: `LRX-${Date.now()}`, date: new Date().toISOString() };
    rxs.push(newRx);
    saveTable('prescriptions', rxs);
    return newRx;
  },

  updatePrescription: async (id: string, data: Partial<Prescription>) => {
    const rxs = getTable<Prescription>('prescriptions');
    const idx = rxs.findIndex(rx => rx.id === id);
    if (idx === -1) throw new Error('Prescription not found.');
    rxs[idx] = {
      ...rxs[idx],
      ...data,
      rightEye: { ...(rxs[idx].rightEye || {}), ...(data.rightEye || {}) },
      leftEye: { ...(rxs[idx].leftEye || {}), ...(data.leftEye || {}) }
    } as Prescription;
    saveTable('prescriptions', rxs);
    return rxs[idx];
  },

  deletePrescription: async (id: string) => {
    const rxs = getTable<Prescription>('prescriptions');
    saveTable('prescriptions', rxs.filter(rx => rx.id !== id));
    return { success: true };
  },

  deleteCustomer: async (id: string) => {
    const customers = getTable<Customer>('customers');
    const orders = getTable<Order>('orders');
    const prescriptions = getTable<Prescription>('prescriptions');
    saveTable('customers', customers.filter(c => c.id !== id));
    saveTable('orders', orders.filter(o => o.customerId !== id));
    saveTable('prescriptions', prescriptions.filter(rx => rx.customerId !== id));
    return { success: true };
  },

  getStaff: async (storeId: string) => getTable<User>('users'),
  addStaff: async (storeId: string, name: string, phone: string, role: UserRole) => {
    const users = getTable<User>('users');
    const newUser: User = { user_id: `LU-${Date.now()}`, store_id: storeId, name, phone, role, active: true, created_at: new Date().toISOString() };
    users.push(newUser);
    saveTable('users', users);
    return { success: true, user: newUser };
  },
  updateStaff: async (uid: string, name: string, phone: string, role: UserRole) => {
    const users = getTable<User>('users');
    const idx = users.findIndex(u => u.user_id === uid);
    if (idx > -1) { users[idx] = { ...users[idx], name, phone, role }; saveTable('users', users); }
    return { success: true };
  },
  toggleStaffStatus: async (uid: string, active: boolean) => {
    const users = getTable<User>('users');
    const idx = users.findIndex(u => u.user_id === uid);
    if (idx > -1) { users[idx].active = active; saveTable('users', users); }
    return { success: true };
  },
  getStaffSummary: async (storeId: string) => {
    const users = getTable<User>('users');
    return { activeStaff: users.filter(u => u.active).length, inactiveStaff: users.filter(u => !u.active).length, totalStaff: users.length };
  },
  getDashboardSummary: async (storeId: string) => {
    const inv = getTable<InventoryItem>('inventory');
    const ord = getTable<Order>('orders');
    return {
      totalStaff: getTable<User>('users').length,
      inventoryItems: inv.filter(i => i.status === 'AVAILABLE').length,
      totalInventoryInCatalog: inv.length,
      ordersToday: ord.filter(o => o.createdAt.split('T')[0] === new Date().toISOString().split('T')[0]).length,
      pendingOrders: ord.filter(o => o.status !== 'DELIVERED').length,
      recentOrders: ord.slice(-5).reverse(),
      lowStockItems: inv.filter(i => i.status === 'AVAILABLE').slice(0, 3)
    };
  },
  getStaffDashboardSummary: async (uid: string, sid: string) => {
    const deliveredDateFor = (order: Order) => {
      const stamp = order.deliveredAt || order.deliveredDate || order.billing?.deliveredAt || order.billing?.deliveredDate;
      const parsed = stamp ? new Date(stamp) : null;
      return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
    };
    const ord = getTable<Order>('orders').filter((o) => o.createdByUserId === uid && o.status === 'DELIVERED' && !!deliveredDateFor(o));
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
    return {
      customersServed: new Set(ord.map(o => o.customerId)).size,
      totalBusiness: ord.reduce((s, o) => s + o.billing.total, 0),
      monthlyBusiness: ord
        .filter((o) => {
          const t = deliveredDateFor(o)?.getTime() || 0;
          return t >= monthStart && t < monthEnd;
        })
        .reduce((s, o) => s + o.billing.total, 0),
      itemsSoldLast10Days: [],
      recentOrders: ord
        .slice()
        .sort((a, b) => (deliveredDateFor(b)?.getTime() || 0) - (deliveredDateFor(a)?.getTime() || 0))
        .slice(0, 5)
    };
  },
  logCommunication: async () => ({ success: true }),
  performInitialSetup: async () => ({ success: true }),
  uploadPDF: async (blob: Blob, name: string) => ""
};
