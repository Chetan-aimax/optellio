
import React, { useState } from 'react';
import { dataService } from '../services/dataService';
import { normalizePhoneDigits } from '../utils/phone';

interface SetupScreenProps {
  onSetupComplete: () => void;
  onBack: () => void;
}

const SetupScreen: React.FC<SetupScreenProps> = ({ onSetupComplete, onBack }) => {
  const [formData, setFormData] = useState({
    storeName: '',
    address: '',
    adminName: '',
    adminPhone: '',
    countryCode: '91'
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showSqlGuide, setShowSqlGuide] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    setIsSubmitting(true);
    
    try {
      await dataService.performInitialSetup(formData);
      onSetupComplete();
    } catch (error: any) {
      console.error("Setup failed", error);
      
      // Explicitly check for "Table not found" Postgres error
      if (error.message?.includes("42P01") || error.message?.includes("TABLE_NOT_FOUND") || error.hint?.includes("Double check")) {
        setShowSqlGuide(true);
      } else {
        alert(`Error: ${error.message || "Connection failed"}`);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const inputLabelClass = "block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2 ml-1 italic";
  const inputFieldClass = "w-full min-w-0 px-4 py-4 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-[#1e3a8a] outline-none transition-all text-slate-900 text-sm font-bold placeholder:text-slate-300 italic";

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-[480px] bg-white rounded-[40px] shadow-2xl shadow-slate-200 border border-slate-100 p-8 md:p-10 animate-in fade-in zoom-in duration-500 relative">
        
        <button 
          onClick={onBack}
          className="absolute top-8 left-8 p-2 rounded-xl bg-slate-50 border border-slate-100 text-slate-400 hover:text-[#1e3a8a] hover:bg-blue-50 transition-all"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15 19l-7-7 7-7" />
          </svg>
        </button>

        <div className="flex flex-col items-center mb-8">
          <div className="w-20 h-20 mb-6 drop-shadow-lg transform -rotate-3">
            <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full">
              <circle cx="50" cy="50" r="50" fill="#1e3a8a"/>
              <circle cx="34" cy="40" r="11" stroke="white" strokeWidth="5"/>
              <circle cx="66" cy="40" r="11" stroke="white" strokeWidth="5"/>
              <path d="M45 40C48 38 52 38 55 40" stroke="white" strokeWidth="5" strokeLinecap="round"/>
              <text x="50" y="78" textAnchor="middle" fill="white" fontFamily="Inter, sans-serif" fontWeight="900" fontSize="15" fontStyle="italic">OPTILLIO</text>
            </svg>
          </div>
          <h1 className="text-2xl font-black text-slate-900 italic uppercase tracking-tighter">Initialize OPTILLIO</h1>
          <p className="text-slate-400 text-xs font-bold uppercase tracking-widest mt-1 italic">Enterprise Cloud Setup</p>
        </div>

        {showSqlGuide ? (
          <div className="space-y-6 animate-in slide-in-from-bottom-4">
            <div className="bg-amber-50 border-2 border-amber-200 p-6 rounded-[24px]">
               <h3 className="text-sm font-black text-amber-800 uppercase italic mb-2">CRITICAL: Schema Required</h3>
               <p className="text-xs text-amber-700 italic leading-relaxed">
                 The application connected to Supabase successfully, but <strong>no tables were found</strong>. 
                 You must run the provided SQL script in your dashboard to continue.
               </p>
               <div className="mt-6 space-y-3">
                 <button 
                   onClick={() => window.open('https://supabase.com/dashboard/projects', '_blank')}
                   className="w-full py-4 bg-amber-600 text-white text-[10px] font-black uppercase italic rounded-xl shadow-lg flex items-center justify-center gap-2"
                 >
                   Open Supabase SQL Editor
                 </button>
                 <button 
                   onClick={() => setShowSqlGuide(false)}
                   className="w-full py-4 bg-white border border-amber-300 text-amber-700 text-[10px] font-black uppercase italic rounded-xl"
                 >
                   Try Reconnecting
                 </button>
               </div>
            </div>
            <p className="text-center text-[9px] text-slate-400 font-bold uppercase italic px-4">
              Run <code>supabase/SQL_SETUP_GUIDE.md</code>'s complete ordered SQL setup, then try again.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label className={inputLabelClass}>Store Name</label>
              <input
                required
                type="text"
                placeholder="e.g. OPTILLIO HQ"
                className={inputFieldClass}
                value={formData.storeName}
                onChange={(e) => setFormData({ ...formData, storeName: e.target.value })}
              />
            </div>

            <div className="pt-2 border-t border-slate-50">
              <label className={inputLabelClass}>Admin Name</label>
              <input
                required
                type="text"
                placeholder="Full Name"
                className={inputFieldClass}
                value={formData.adminName}
                onChange={(e) => setFormData({ ...formData, adminName: e.target.value })}
              />
            </div>

            <div>
              <label className={inputLabelClass}>Admin Phone (Login ID)</label>
              <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3">
                <select
                  className={`${inputFieldClass} appearance-none px-3`}
                  value={formData.countryCode}
                  onChange={(e) => setFormData({ ...formData, countryCode: e.target.value })}
                  aria-label="Country code"
                >
                  <option value="91">+91 India</option>
                  <option value="1">+1 USA/Canada</option>
                  <option value="44">+44 UK</option>
                  <option value="971">+971 UAE</option>
                  <option value="61">+61 Australia</option>
                </select>
                <input
                  required
                  type="tel"
                  placeholder="9999999999"
                  maxLength={10}
                  className={`${inputFieldClass} text-base sm:text-lg tracking-wider`}
                  value={formData.adminPhone}
                  onChange={(e) => setFormData({ ...formData, adminPhone: normalizePhoneDigits(e.target.value).slice(0, 10) })}
                  inputMode="numeric"
                  autoComplete="tel-national"
                />
              </div>
              <p className="text-[8px] text-slate-400 font-bold ml-1 mt-2 italic">The login ID stays clean and readable while the selected code is used for WhatsApp formatting.</p>
            </div>

            <div className="pt-4">
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-5 bg-[#1e3a8a] text-white rounded-2xl font-black text-xs uppercase tracking-[0.3em] hover:bg-slate-900 transition-all active:scale-[0.98] shadow-xl shadow-blue-900/10 flex items-center justify-center italic"
              >
                {isSubmitting ? (
                  <div className="flex items-center gap-3">
                    <svg className="animate-spin h-5 w-5 text-white" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    <span>Verifying Cloud...</span>
                  </div>
                ) : 'Launch Enterprise'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default SetupScreen;
