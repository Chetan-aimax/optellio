
import React, { useState, useEffect } from 'react';
import { authenticateUser } from '../services/authService';
import { AuthStatus, User, UserRole, Order } from '../types';
import { normalizePhoneDigits } from '../utils/phone';

interface LoginScreenProps {
  onLoginSuccess: (user: User, order?: Order) => void;
  onBack: () => void;
  targetRole: UserRole | 'CUSTOMER';
  initialPhone?: string;
  initialOrderRef?: string;
}

const LoginScreen: React.FC<LoginScreenProps> = ({ onLoginSuccess, onBack, targetRole, initialPhone = '', initialOrderRef = '' }) => {
  const [phone, setPhone] = useState(normalizePhoneDigits(initialPhone).slice(-10));
  const [orderRef, setOrderRef] = useState(initialOrderRef);
  const [status, setStatus] = useState<AuthStatus>('IDLE');
  const [error, setError] = useState('');

  const isCustomer = targetRole === 'CUSTOMER';

  // Sync state if initialPhone changes (e.g. from a deep link update)
  useEffect(() => {
    if (initialPhone) {
      setPhone(normalizePhoneDigits(initialPhone).slice(-10));
    }
  }, [initialPhone]);

  useEffect(() => {
    setOrderRef((initialOrderRef || '').replace(/\D/g, '').slice(-6));
  }, [initialOrderRef]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (phone.length < 10) {
      setError('Enter a valid 10-digit number');
      return;
    }

    if (isCustomer && orderRef.length < 6) {
      setError('Enter the last 6 digits of your Order ID');
      return;
    }

    setStatus('LOADING');
    setError('');

    try {
      const response = await authenticateUser(phone, targetRole, isCustomer ? orderRef : undefined);
      if (response.success && response.user) {
        setStatus('SUCCESS');
        onLoginSuccess(response.user, response.order);
      } else {
        setStatus('ERROR');
        setError(response.message || 'Verification failed. Please check credentials.');
      }
    } catch (err: any) {
      setStatus('ERROR');
      setError('Cloud database is not responding. Check your internet connection and try again.');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-[440px] bg-white rounded-[32px] shadow-2xl shadow-slate-200 border border-slate-100 p-5 sm:p-8 animate-in fade-in zoom-in duration-500 relative">
        <button onClick={onBack} className="absolute top-6 left-6 p-2 rounded-xl bg-slate-50 text-slate-400 hover:text-[#1e3a8a] transition-all">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15 19l-7-7 7-7" /></svg>
        </button>

        <div className="flex flex-col items-center mb-8 text-center mt-4">
          <div className="w-16 h-16 mb-4 drop-shadow-lg">
            <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full">
              <circle cx="50" cy="50" r="50" fill="#1e3a8a"/><circle cx="34" cy="40" r="11" stroke="white" strokeWidth="5"/><circle cx="66" cy="40" r="11" stroke="white" strokeWidth="5"/><path d="M45 40C48 38 52 38 55 40" stroke="white" strokeWidth="5" strokeLinecap="round"/><text x="50" y="78" textAnchor="middle" fill="white" fontFamily="Inter" fontWeight="900" fontSize="15" fontStyle="italic">OPTILLIO</text>
            </svg>
          </div>
          <h1 className="text-xl font-black text-[#1e3a8a] uppercase italic tracking-tighter">
            {isCustomer ? 'TRACK YOUR ORDER' : 'OPTILLIO LOGIN'}
          </h1>
          {isCustomer && (
            <p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest mt-1 italic">Secure Verification Required</p>
          )}
        </div>

        <form onSubmit={handleLogin} className="space-y-6">
          <div className="space-y-1">
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 italic">Phone Number</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
              placeholder="9999999999"
              className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-[#1e3a8a] outline-none transition-all text-slate-900 text-lg font-black italic"
              required
            />
          </div>

          {isCustomer && (
            <div className="space-y-1 animate-in slide-in-from-top-2 duration-300">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1 italic">Order ID Reference (Last 6 Digits)</label>
              <input
                type="text"
                value={orderRef}
                onChange={(e) => setOrderRef(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="e.g. 000005"
                className="w-full px-5 py-4 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-[#1e3a8a] outline-none transition-all text-slate-900 text-lg font-black italic"
                required
              />
              <p className="text-[8px] text-slate-400 font-bold ml-1 italic">Found on your physical or digital receipt.</p>
            </div>
          )}

          {error && <div className="p-4 rounded-xl bg-red-50 text-red-600 text-xs font-bold border border-red-100 italic">{error}</div>}

          <button
            type="submit"
            disabled={status === 'LOADING' || phone.length < 10 || (isCustomer && orderRef.length < 6)}
            className={`w-full py-4 rounded-2xl text-white font-black text-xs uppercase tracking-[0.2em] italic transition-all shadow-lg ${status === 'LOADING' || phone.length < 10 ? 'bg-slate-300' : 'bg-[#1e3a8a] hover:bg-slate-900'}`}
          >
            {status === 'LOADING' ? 'Connecting...' : (isCustomer ? 'Access Records' : 'Sign In')}
          </button>
        </form>
      </div>
    </div>
  );
};

export default LoginScreen;
