
import { AuthResponse, UserRole, User } from '../types';
import { dataService } from './dataService';
import { checkStaffAdminIpAllowlist } from '../utils/ipAllowlist';
import { normalizePhoneDigits } from '../utils/phone';

export const authenticateUser = async (phone: string, targetRole: UserRole | 'CUSTOMER', orderRef?: string): Promise<AuthResponse> => {
  try {
    if (targetRole !== 'CUSTOMER') {
      const ipGate = await checkStaffAdminIpAllowlist();
      if (!ipGate.allowed) {
        return {
          success: false,
          message: ipGate.reason || 'Access blocked: this network is not approved for staff/admin login.'
        };
      }
    }

    const response = await dataService.login(normalizePhoneDigits(phone), orderRef);

    if (response && response.success && response.user) {
      const user = response.user;
      
      // Role Enforcement
      if (targetRole !== 'CUSTOMER') {
        const isAdminType = user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN;
        if (targetRole === UserRole.ADMIN && !isAdminType) {
          return { success: false, message: 'Access Denied: Administrative rights required.' };
        }
        if (targetRole === UserRole.STAFF && user.role !== UserRole.STAFF && !isAdminType) {
          return { success: false, message: 'Access Denied: Staff account required.' };
        }
      }

      return {
        success: true,
        user: response.user,
        order: response.order,
        token: 'SESSION_' + btoa(phone + (orderRef || ''))
      };
    }

    return {
      success: false,
      message: response?.message || 'Identity not recognized in the cloud database.'
    };
  } catch (err) {
    console.error("[AUTH-FATAL]", err);
    return {
      success: false,
      message: 'Login service could not be reached. Please check the connection and try again.'
    };
  }
};
