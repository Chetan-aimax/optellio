
import { remoteDataService as remote } from './dataService.remote';

/**
 * OPTILLIO CLOUD DATA ENGINE
 * Pure cloud-based implementation.
 */

export const dataService = {
  initialize: async () => {
    console.info("[OPTILLIO] Cloud Data Engine Initialized.");
  },

  // Remote methods exported directly for performance
  peekCachedInventory: remote.peekCachedInventory,
  peekCachedTransactionLogs: remote.peekCachedTransactionLogs,
  peekCachedOrders: remote.peekCachedOrders,
  peekCheckpointOrders: (remote as any).peekCheckpointOrders,
  peekCachedCustomers: remote.peekCachedCustomers,
  peekCachedStaff: remote.peekCachedStaff,
  performInitialSetup: remote.performInitialSetup,
  login: remote.login,
  getInventory: remote.getInventory,
  getTransactionLogs: remote.getTransactionLogs,
  getTransactionLogsLive: remote.getTransactionLogsLive,
  backfillTransactionLogsFromOrders: remote.backfillTransactionLogsFromOrders,
  backfillDeliveredInvoiceNumbers: (remote as any).backfillDeliveredInvoiceNumbers,
  addInventoryItem: remote.addInventoryItem,
  addInventoryItems: remote.addInventoryItems,
  updateInventoryItem: remote.updateInventoryItem,
  deleteInventoryItem: remote.deleteInventoryItem,
  markBarcodeLabelsPrinted: remote.markBarcodeLabelsPrinted,
  getOrders: remote.getOrders,
  getOrdersLive: remote.getOrdersLive,
  getOrderByNumber: remote.getOrderByNumber,
  createOrder: remote.createOrder,
  updateOrder: remote.updateOrder,
  transferOrderOwnership: (remote as any).transferOrderOwnership,
  addPayment: remote.addPayment,
  updatePayment: remote.updatePayment,
  updatePaymentByMatch: remote.updatePaymentByMatch,
  removePayment: remote.removePayment,
  removePaymentByMatch: remote.removePaymentByMatch,
  updateOrderStatus: remote.updateOrderStatus,
  updateOrderJobStatus: remote.updateOrderJobStatus,
  deleteOrder: remote.deleteOrder,
  getCustomers: remote.getCustomers,
  createCustomer: remote.createCustomer,
  updateCustomer: remote.updateCustomer,
  deleteCustomer: remote.deleteCustomer,
  getCustomerFullHistory: remote.getCustomerFullHistory,
  getCustomerFullHistoryByPhone: remote.getCustomerFullHistoryByPhone,
  getPrescriptionsByCustomer: remote.getPrescriptionsByCustomer,
  getAllPrescriptions: remote.getAllPrescriptions,
  savePrescription: remote.savePrescription,
  updatePrescription: remote.updatePrescription,
  deletePrescription: remote.deletePrescription,
  getStaff: remote.getStaff,
  addStaff: remote.addStaff,
  updateStaff: remote.updateStaff,
  toggleStaffStatus: remote.toggleStaffStatus,
  getStaffSummary: remote.getStaffSummary,
  getDashboardSummary: remote.getDashboardSummary,
  getStaffDashboardSummary: remote.getStaffDashboardSummary,
  logCommunication: remote.logCommunication,
  
  getSyncStatus: () => ({
    isRemote: true
  }),
  
  uploadPDF: async (blob: Blob, name: string) => {
    return "";
  }
};
