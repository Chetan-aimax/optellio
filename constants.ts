
import { OrderStatus, InventoryCategory, UserRole } from './types';

export const LENS_CLASSES = [
  'Single Vision',
  'Bifocal',
  'Progressive',
  'Reading Only',
  'Computer Glasses',
  'Accessories',
  'Solution'
] as const;

export const PAYMENT_MODES = [
  'Cash',
  'UPI',
  'Card',
  'Bank Transfer',
  'Mixed'
] as const;

export const INVENTORY_CATEGORIES: InventoryCategory[] = [
  'Frame',
  'Lens',
  'Sunglass Lens',
  'Sunglasses',
  'Contact Lens',
  'Accessory',
  'Solution'
];

export const ORDER_STATUSES: OrderStatus[] = [
  'CREATED',
  'IN_PROGRESS',
  'AT_FACTORY',
  'READY',
  'DELIVERED'
];

export const USER_ROLES: UserRole[] = [
  UserRole.STAFF,
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN
];
