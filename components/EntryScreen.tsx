
import React from 'react';

interface EntryScreenProps {
  onSelectAdmin: () => void;
  onSelectStaff: () => void;
  onSelectCustomer: () => void;
  onGoToLogin: () => void;
  onGoToSetup: () => void;
}

const EntryScreen: React.FC<EntryScreenProps> = ({ 
  onSelectAdmin, 
  onSelectStaff, 
  onSelectCustomer
}) => {
  const containerClass = "w-full max-w-[440px] bg-white rounded-[40px] shadow-2xl shadow-slate-200 border border-slate-100 p-10 animate-in fade-in zoom-in duration-500 relative";
  const cardClass = "w-full py-6 px-6 rounded-2xl bg-white border border-slate-100 hover:border-[#1e3a8a] hover:bg-slate-50 transition-all flex items-center justify-between group shadow-sm active:scale-[0.98]";
  const iconBox = "w-12 h-12 rounded-xl bg-slate-50 text-slate-300 group-hover:bg-[#1e3a8a] group-hover:text-white flex items-center justify-center transition-all";

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className={containerClass}>
        <div className="flex flex-col items-center mb-10 text-center">
          <div className="w-24 h-24 mb-6">
            <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full drop-shadow-xl">
              <circle cx="50" cy="50" r="50" fill="#1e3a8a"/><circle cx="34" cy="40" r="11" stroke="white" strokeWidth="5"/><circle cx="66" cy="40" r="11" stroke="white" strokeWidth="5"/><path d="M45 40C48 38 52 38 55 40" stroke="white" strokeWidth="5" strokeLinecap="round"/><text x="50" y="78" textAnchor="middle" fill="white" fontFamily="Inter" fontWeight="900" fontSize="15" fontStyle="italic">OPTILLIO</text>
            </svg>
          </div>
          <h1 className="text-2xl font-black text-slate-900 mb-1 tracking-tighter italic uppercase leading-none">OPTILLIO</h1>
          <p className="text-slate-400 font-bold uppercase tracking-[0.2em] text-[10px] italic">Store Management System</p>
        </div>

        <div className="space-y-4">
          <button onClick={onSelectAdmin} className={cardClass}>
            <div className="text-left"><p className="text-base font-black text-slate-900 uppercase italic leading-none">Admin</p><p className="text-[9px] text-slate-400 font-bold uppercase tracking-widest mt-1 italic">Control Panel</p></div>
            <div className={iconBox}><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg></div>
          </button>
          <button onClick={onSelectStaff} className={cardClass}>
            <div className="text-left"><p className="text-base font-black text-slate-900 uppercase italic leading-none">Staff</p><p className="text-[9px] text-slate-400 font-bold uppercase tracking-widest mt-1 italic">Daily Operations</p></div>
            <div className={iconBox}><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" /></svg></div>
          </button>
          <button onClick={onSelectCustomer} className={cardClass}>
            <div className="text-left"><p className="text-base font-black text-slate-900 uppercase italic leading-none">Customer Tracking</p><p className="text-[9px] text-slate-400 font-bold uppercase tracking-widest mt-1 italic">Order Portal</p></div>
            <div className={iconBox}><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" /></svg></div>
          </button>
        </div>
      </div>
    </div>
  );
};

export default EntryScreen;
