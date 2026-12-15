
import React, { useState, useEffect } from 'react';
import { dataService } from '../services/dataService';
import { User, StaffSummary, UserRole } from '../types';
import { USER_ROLES } from '../constants';

interface StaffModuleProps {
  user: User;
  setBackAction?: (action: (() => void) | null) => void;
}

export const StaffModule: React.FC<StaffModuleProps> = ({ user, setBackAction }) => {
  const [staff, setStaff] = useState<User[]>([]);
  const [summary, setSummary] = useState<StaffSummary | null>(null);
  const [monthlySalesByStaff, setMonthlySalesByStaff] = useState<Record<string, number>>({});
  const [isAdding, setIsAdding] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [search, setSearch] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [syncInfo, setSyncInfo] = useState(dataService.getSyncStatus());

  useEffect(() => {
    loadData();
    const interval = setInterval(() => setSyncInfo(dataService.getSyncStatus()), 3000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (setBackAction) {
      if (isAdding || editingUser) {
        setBackAction(() => () => {
          setIsAdding(false);
          setEditingUser(null);
        });
      } else {
        setBackAction(null);
      }
    }
  }, [isAdding, editingUser, setBackAction]);

  const loadData = async () => {
    try {
      const [list, summ] = await Promise.all([
        dataService.getStaff(user.store_id),
        dataService.getStaffSummary(user.store_id)
      ]);
      setStaff(list);
      setSummary(summ);
      const orders = await dataService.getOrders(user.store_id);
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
      const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
      const nextMonthly: Record<string, number> = {};
      for (const order of orders || []) {
        const ownerId = String(order.createdByUserId || "");
        if (!ownerId) continue;
        const t = new Date(order.createdAt).getTime();
        if (!Number.isFinite(t) || t < monthStart || t >= monthEnd) continue;
        nextMonthly[ownerId] = (nextMonthly[ownerId] || 0) + Number(order.billing?.total || 0);
      }
      setMonthlySalesByStaff(nextMonthly);
    } catch (err) {
      console.error("[STAFF-LOAD] Error:", err);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    
    setIsSubmitting(true);
    try {
      let res;
      if (editingUser) {
        res = await dataService.updateStaff(editingUser.user_id, formData.name, formData.phone, formData.role);
      } else {
        res = await dataService.addStaff(user.store_id, formData.name, formData.phone, formData.role);
      }

      if (res && res.success) {
        setIsAdding(false);
        setEditingUser(null);
        setFormData({ name: '', phone: '', role: UserRole.STAFF });
        await loadData();
      } else {
        alert(res?.message || "Action failed.");
        await loadData();
      }
    } catch (err: any) {
      console.error("[STAFF-COMMIT] Error:", err);
      await loadData();
      setIsAdding(false);
      setEditingUser(null);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleStatus = async (staffId: string, currentStatus: boolean) => {
    const res = await dataService.toggleStaffStatus(staffId, !currentStatus);
    if (res.success) {
      await loadData();
    } else {
      alert(res.message);
    }
  };

  const openEdit = (staffUser: User) => {
    setEditingUser(staffUser);
    setFormData({ name: staffUser.name, phone: staffUser.phone, role: staffUser.role });
  };

  const handleExportCSV = () => {
    if (staff.length === 0) return;
    const headers = ["User ID", "Name", "Phone", "Role", "Active", "Joined Date"];
    const csvData = staff.map(s => [s.user_id, s.name, s.phone, s.role, s.active, s.created_at]);
    const csvContent = [headers, ...csvData].map(e => e.join(",")).join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `OPTILLIO_Staff_${new Date().toISOString().split('T')[0]}.csv`);
    link.click();
  };

  const [formData, setFormData] = useState({ name: '', phone: '', role: UserRole.STAFF });

  const filteredStaff = staff.filter(s => 
    s.name.toLowerCase().includes(search.toLowerCase()) || 
    s.phone.includes(search)
  );

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex justify-between items-start">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="inline-block px-2 py-0.5 bg-[#1e3a8a] text-white text-[10px] font-bold rounded uppercase tracking-wider italic">
              {user.role}
            </span>
            {syncInfo.isRemote ? (
              <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 text-[9px] font-black rounded uppercase tracking-widest italic">Cloud Sync</span>
            ) : (
              <span className="px-2 py-0.5 bg-amber-100 text-amber-700 text-[9px] font-black rounded uppercase tracking-widest italic">Local Mode</span>
            )}
          </div>
          <h1 className="text-2xl font-bold text-slate-800 italic uppercase tracking-tighter">{user.name}</h1>
          <div className="mt-4">
            <h2 className="text-3xl font-black text-slate-900 tracking-tight italic uppercase">Team Registry</h2>
            <p className="text-slate-500 font-bold uppercase tracking-widest text-[10px]">Access Control & Identity Management</p>
          </div>
        </div>
        <div className="flex gap-3">
          <button 
            onClick={handleExportCSV}
            className="hidden sm:flex items-center gap-2 px-6 py-2.5 bg-white border border-slate-200 text-slate-900 rounded-xl font-black text-[10px] uppercase shadow-sm hover:bg-slate-50 transition-all active:scale-95 italic"
          >
            Export Staff
          </button>
          <button 
            onClick={() => { setIsAdding(true); setFormData({ name: '', phone: '', role: UserRole.STAFF }); }}
            className="flex items-center gap-2 px-6 py-2.5 bg-[#1e3a8a] text-white rounded-xl font-black text-[10px] uppercase shadow-lg shadow-blue-900/10 hover:bg-blue-900 transition-all active:scale-95 italic"
          >
            Enroll Personnel
          </button>
        </div>
      </div>

      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
          {[
            { label: 'Active Personnel', val: summary.activeStaff, color: 'bg-green-500' },
            { label: 'Inactive Personnel', val: summary.inactiveStaff, color: 'bg-slate-400' },
            { label: 'Total Registry', val: summary.totalStaff, color: 'bg-[#1e3a8a]' }
          ].map((s, i) => (
            <div key={i} className="bg-white p-8 rounded-[32px] border border-slate-100 shadow-sm">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 italic">{s.label}</p>
              <div className="flex items-center gap-4">
                <div className={`w-3 h-3 rounded-full ${s.color}`}></div>
                <p className="text-4xl font-black text-slate-900 italic">{s.val}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="bg-white rounded-[40px] border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-8 border-b border-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h4 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Authorization List</h4>
          <input 
            type="text" 
            placeholder="Search by Name/Phone..." 
            className="px-4 py-2 bg-slate-50 border border-slate-100 rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-indigo-500 italic"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="text-[10px] font-black text-slate-400 uppercase tracking-widest border-b border-slate-50">
                <th className="px-8 py-5">Full Name</th>
                <th className="px-8 py-5">Contact</th>
                <th className="px-8 py-5">System Role</th>
                <th className="px-8 py-5">Monthly Sales</th>
                <th className="px-8 py-5">Status</th>
                <th className="px-8 py-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {filteredStaff.map(s => (
                <tr key={s.user_id} className={`text-sm hover:bg-slate-50/50 transition-colors italic ${s.user_id === user.user_id ? 'bg-[#1e3a8a]/5' : ''}`}>
                  <td className="px-8 py-5 font-black text-slate-900 italic uppercase">
                    <div className="flex items-center gap-2">
                      {s.name}
                      {s.user_id === user.user_id && (
                        <span className="px-2 py-0.5 bg-[#1e3a8a] text-white text-[8px] rounded-full uppercase tracking-tighter">You</span>
                      )}
                    </div>
                  </td>
                  <td className="px-8 py-5 font-bold text-slate-500 italic">{s.phone}</td>
                  <td className="px-8 py-5">
                    <span className="px-2 py-0.5 bg-slate-50 border border-slate-100 rounded text-[9px] font-black text-slate-600 uppercase tracking-widest italic">
                      {s.role}
                    </span>
                  </td>
                  <td className="px-8 py-5 font-black text-slate-900">
                    ₹{(monthlySalesByStaff[s.user_id] || 0).toLocaleString()}
                  </td>
                  <td className="px-8 py-5">
                    {s.active ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-green-50 text-green-700 text-[9px] font-black uppercase tracking-widest border border-green-100 italic">Active</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-50 text-slate-500 text-[9px] font-black uppercase tracking-widest border border-slate-100 italic">Inactive</span>
                    )}
                  </td>
                  <td className="px-8 py-5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button onClick={() => openEdit(s)} className="p-2 bg-white border border-slate-200 rounded-xl text-slate-400 hover:text-indigo-600 transition-all shadow-sm"><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2.25 2.25 0 113.182 3.182L12.75 20.5l-4.5 1.25 1.25-4.5 11.071-11.071z" /></svg></button>
                      {s.user_id !== user.user_id && (
                        <button 
                          onClick={() => handleToggleStatus(s.user_id, s.active)}
                          className={`px-4 py-2 rounded-xl text-white font-black text-[9px] uppercase tracking-widest transition-all shadow-sm italic ${s.active ? 'bg-rose-500 hover:bg-rose-600' : 'bg-[#1e3a8a] hover:bg-blue-900'}`}
                        >
                          {s.active ? 'Disable' : 'Enable'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filteredStaff.length === 0 && (
            <div className="py-20 text-center text-slate-300 font-black uppercase text-[10px] tracking-[0.3em] italic">No personnel found in database</div>
          )}
        </div>
      </div>

      {(isAdding || editingUser) && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-md z-[100] flex items-center justify-center p-4">
          <div className="bg-white rounded-[40px] w-full max-w-lg shadow-2xl overflow-hidden animate-in zoom-in duration-300">
            <div className="p-8 border-b border-slate-50 flex justify-between items-center bg-slate-50/50">
              <h2 className="text-2xl font-black text-slate-900 uppercase tracking-tight leading-none italic">
                {editingUser ? 'Sync Identity' : 'Secure Enrollment'}
              </h2>
              <button onClick={() => { setIsAdding(false); setEditingUser(null); }} className="p-2 hover:bg-red-50 hover:text-red-500 rounded-full text-slate-400 transition-colors">
                <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-8 space-y-6">
              <div className="space-y-1">
                <label className="text-[10px] font-black text-slate-500 uppercase ml-1 tracking-widest italic">Full Identity Name</label>
                <input required placeholder="Legal Name" className="w-full p-4 bg-slate-50 border border-slate-200 rounded-2xl outline-none focus:ring-4 focus:ring-indigo-500/10 font-bold text-sm italic" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-black text-slate-500 uppercase ml-1 tracking-widest italic">Login Phone (Primary Key)</label>
                <input required placeholder="10 Digit Number" maxLength={10} className="w-full p-4 bg-slate-50 border border-slate-200 rounded-2xl outline-none focus:ring-4 focus:ring-indigo-500/10 font-bold text-sm italic" value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value.replace(/\D/g, '')})} />
              </div>
              
              <div className="space-y-1">
                <label className="text-[10px] font-black text-slate-500 uppercase ml-1 tracking-widest italic">Access Permissions</label>
                <div className="relative">
                  <select required className="w-full p-4 bg-slate-50 border border-slate-200 rounded-2xl outline-none focus:ring-4 focus:ring-indigo-500/10 font-black text-sm italic appearance-none" value={formData.role} onChange={e => setFormData({...formData, role: e.target.value as UserRole})}>
                    {USER_ROLES.map(role => <option key={role} value={role}>{role}</option>)}
                  </select>
                  <div className="absolute inset-y-0 right-4 flex items-center pointer-events-none text-slate-400">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 9l-7 7-7-7" /></svg>
                  </div>
                </div>
                <p className="text-[8px] text-slate-400 font-bold mt-2 px-1 italic">Note: SUPER_ADMIN grants full dashboard control. Use for partners.</p>
              </div>

              <button type="submit" disabled={isSubmitting} className="w-full py-5 bg-[#1e3a8a] text-white rounded-[24px] font-black text-[10px] uppercase tracking-[0.3em] shadow-2xl shadow-blue-100 hover:bg-indigo-700 transition-all italic disabled:opacity-50">
                {isSubmitting ? 'Processing...' : (editingUser ? 'Synchronize Data' : 'Commit Enrollment')}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
