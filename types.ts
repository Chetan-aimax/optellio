
export enum UserRole {
  SUPER_ADMIN = 'SUPER_ADMIN',
  ADMIN = 'ADMIN',
  STAFF = 'STAFF'
}

export type InventoryStatus = 'AVAILABLE' | 'SOLD' | 'DELETED';

export type AuthStatus = 'IDLE' | 'LOADING' | 'SUCCESS' | 'ERROR';

export interface AuthResponse {
  success: boolean;
  user?: User;
  order?: Order;
  token?: string;
  message?: string;
  // Used for data service dispatcher fallback logic
  isSchemaError?: boolean;
}

export interface Store {
  store_id: string;
  store_name: string;
  address: string;
  created_at: string;
  active: boolean;
}

export interface User {
  user_id: string;
  store_id: string;
  store_name?: string;
  name: string;
  phone: string;
  role: UserRole;
  active: boolean;
  created_at: string;
}

export type InventoryCategory = 'Frame' | 'Lens' | 'Sunglass Lens' | 'Sunglasses' | 'Contact Lens' | 'Accessory' | 'Solution';

export interface InventoryItem {
  id: string;
  skuCode: string;
  productName: string;
  brand: string;
  modelNo?: string;
  colourCode?: string;
  category: InventoryCategory;
  barcodeValue: string;
  costPrice: number;
  sellingPrice: number;
  /** Extra supplier/barcode report columns retained verbatim for item detail. */
  reportDetails?: Record<string, string | number | boolean | null>;
  storeId: string;
  status: InventoryStatus;
  createdAt: string;
  updatedAt?: string;
  /** Set after this inventory label has been sent to the printer. */
  barcodePrintedAt?: string;
  soldAt?: string;
  createdBy?: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  salutation?: string;
  gender?: string;
  dob?: string;
  age?: string;
  address?: string;
  gstin?: string;
  gstName?: string;
  gstRequired?: boolean;
  createdAt: string;
}

export interface Prescription {
  id: string;
  customerId: string;
  date: string;
  recordedBy: string;
  pd: string;
  type?: string;
  notes?: string;
  rightEye: { sph: string; cyl: string; axis: string; add: string; prism: string; va?: string };
  leftEye: { sph: string; cyl: string; axis: string; add: string; prism: string; va?: string };
}

export type OrderStatus = 'CREATED' | 'IN_PROGRESS' | 'AT_FACTORY' | 'READY' | 'DELIVERED';

/**
 * A production job is a separately traceable lens pair within one customer
 * order.  It deliberately lives alongside the single customer invoice: job
 * codes such as 280A and 280B never allocate their own invoice numbers.
 */
export interface OrderJob {
  id: string;
  code: string;
  itemIndex: number;
  unitNumber: number;
  /** Lens/frame source units are paired into one workshop cover when present. */
  lensItemIndex?: number;
  lensUnitNumber?: number;
  frameItemIndex?: number;
  frameUnitNumber?: number;
  status: OrderStatus;
  deliveredAt?: string;
}

export type PaymentMode = 'Cash' | 'UPI' | 'Card' | 'Bank Transfer';

export interface Payment {
  id: string;
  amount: number;
  mode: PaymentMode;
  type: 'ADVANCE' | 'BALANCE';
  timestamp: string;
}

export type PaymentRequestStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'EXPIRED' | 'CANCELLED';

export interface PaymentRequest {
  provider: 'YOUPI';
  gatewayOrderId: string;
  paymentId: string;
  checkoutUrl: string;
  amount: number;
  paymentType: Payment['type'];
  status: PaymentRequestStatus;
  createdAt: string;
  createdBy?: string;
  completedAt?: string;
  utr?: string;
}

export interface Billing {
  subtotal: number; // Inclusive of GST
  discount: number;
  gstPercent: number; // Avg or legacy
  taxAmount: number; // Total GST
  cgstAmount: number; // 50% of total GST
  sgstAmount: number; // 50% of total GST
  total: number; // Final Payable (Inclusive)
  advance: number; 
  balance: number; 
  paymentMode: string; 
  payments: Payment[];
  paymentRequest?: PaymentRequest;
  customerGstin?: string;
  customerGstName?: string;
  customerGstRequired?: boolean;
  /** Use IGST (rather than CGST + SGST) for an interstate GST invoice. */
  isInterstate?: boolean;
  billGenerated?: boolean;
  billNumber?: string;
  billDate?: string;
  deliveredAt?: string;
  deliveredDate?: string;
  deliveredTime?: string;
  followUpSilencedUntil?: string;
  customerInformedAt?: string;
}

export type CommunicationType = 'CALL' | 'SMS' | 'WHATSAPP';

export interface OrderCommunication {
  comm_id: string;
  order_id: string;
  type: CommunicationType;
  status: 'SENT' | 'ATTEMPTED';
  marked_by: string;
  marked_by_name: string;
  marked_at: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerAge?: string;
  storeId: string;
  items: {
    productId: string;
    sku: string;
    productName: string;
    quantity: number;
    price: number; // Inclusive
    type: InventoryCategory;
    hsn?: string;
    lensCycleLabel?: string;
    lensCycleMonths?: number;
    lensFinish?: string;
    lensColor?: string;
  }[];
  prescription: Prescription;
  billing: Billing;
  status: OrderStatus;
  createdAt: string;
  createdBy: string;
  createdByUserId: string;
  trackingToken: string;
  deliveryDate?: string;
  deliveryTime?: string;
  deliveredAt?: string;
  deliveredDate?: string;
  deliveredTime?: string;
  /** Present only on orders created after individual job tracking launched. */
  jobs?: OrderJob[];
  communications?: OrderCommunication[];
}

export interface DashboardSummary {
  totalStaff: number;
  inventoryItems: number;
  totalInventoryInCatalog: number;
  ordersToday: number;
  pendingOrders: number;
  recentOrders: Order[];
  lowStockItems: InventoryItem[];
}

export interface StaffDashboardSummary {
  customersServed: number;
  totalBusiness: number;
  monthlyBusiness: number;
  itemsSoldLast10Days: { productName: string; quantity: number }[];
  recentOrders: Order[];
}

export interface StaffSummary {
  activeStaff: number;
  inactiveStaff: number;
  totalStaff: number;
}
