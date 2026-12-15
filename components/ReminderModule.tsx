import React, { useEffect, useMemo, useState } from 'react';
import { Order, User } from '../types';
import { dataService } from '../services/dataService';
import { formatWhatsAppPhone } from '../utils/phone';
import {
  CustomerInformedByOrder,
  downloadDailyDeliveryTrackerPdf,
  printDailyDeliveryTrackerPdf,
} from '../utils/dailyDeliveryPdf';

type ReminderPriority = 'Low' | 'Normal' | 'High';

type ReminderItem = {
  id: string;
  title: string;
  notes: string;
  dueDate: string;
  priority: ReminderPriority;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
};

interface ReminderModuleProps {
  user: User;
  setBackAction?: (action: (() => void) | null) => void;
}

const getReminderKey = (storeId: string) => `optillio-reminders-v1-${storeId || 'global'}`;

const formatDate = (value: string) => {
  if (!value) return 'No due date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'No due date';
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const localDateKey = (value?: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const offsetDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return offsetDate.toISOString().slice(0, 10);
};

const trackerDateLabel = (value?: string) => {
  if (!value) return '--';
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-IN');
};

const orderProducts = (order: Order) => (order.items || [])
  .map((item) => `${item.type || 'Product'}: ${item.productName || '--'}${Number(item.quantity || 1) > 1 ? ` x${item.quantity}` : ''}`)
  .join(', ') || '--';

const getDaysDelayed = (order: Order) => {
  if (!order.deliveryDate || order.status === 'DELIVERED') return null;
  const due = new Date(`${order.deliveryDate}T00:00:00`);
  if (Number.isNaN(due.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.floor((today.getTime() - due.getTime()) / 86_400_000));
};

type EyeCheckupReminder = {
  order: Order;
  reminderMonth: 11 | 12;
  dueDate: Date;
};

const addCalendarMonths = (date: Date, months: number) => {
  const targetYear = date.getFullYear() + Math.floor((date.getMonth() + months) / 12);
  const targetMonth = (date.getMonth() + months) % 12;
  const lastDayOfTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  return new Date(targetYear, targetMonth, Math.min(date.getDate(), lastDayOfTargetMonth));
};

const getEyeCheckupReminder = (order: Order, today: Date): EyeCheckupReminder | null => {
  const orderedAt = new Date(order.createdAt);
  if (Number.isNaN(orderedAt.getTime())) return null;
  const orderedOn = new Date(orderedAt.getFullYear(), orderedAt.getMonth(), orderedAt.getDate());

  const elevenMonthDue = addCalendarMonths(orderedOn, 11);
  const twelveMonthDue = addCalendarMonths(orderedOn, 12);
  const thirteenMonthDue = addCalendarMonths(orderedOn, 13);

  if (today >= elevenMonthDue && today < twelveMonthDue) {
    return { order, reminderMonth: 11, dueDate: elevenMonthDue };
  }
  if (today >= twelveMonthDue && today < thirteenMonthDue) {
    return { order, reminderMonth: 12, dueDate: twelveMonthDue };
  }
  return null;
};

const eyeCheckupCustomerKey = (order: Order) => {
  const phone = String(order.customerPhone || '').replace(/\D/g, '');
  return order.customerId || phone || `${order.customerName || 'customer'}-${order.id}`;
};

export const ReminderModule: React.FC<ReminderModuleProps> = ({ user, setBackAction }) => {
  const storageKey = useMemo(() => getReminderKey(user.store_id), [user.store_id]);
  const [items, setItems] = useState<ReminderItem[]>([]);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState<ReminderPriority>('Normal');
  const [trackerStartDate, setTrackerStartDate] = useState(() => localDateKey(new Date().toISOString()));
  const [trackerEndDate, setTrackerEndDate] = useState(() => localDateKey(new Date().toISOString()));
  const [isGeneratingTracker, setIsGeneratingTracker] = useState(false);
  const [trackerOrders, setTrackerOrders] = useState<Order[]>(() => (dataService as any).peekCachedOrders?.(user.store_id) || []);
  const [isTrackerLoading, setIsTrackerLoading] = useState(true);
  const [customerInformed, setCustomerInformed] = useState<CustomerInformedByOrder>({});
  const [updatingInformedOrderIds, setUpdatingInformedOrderIds] = useState<string[]>([]);

  useEffect(() => {
    if (setBackAction) setBackAction(null);
  }, [setBackAction]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) setItems(JSON.parse(raw));
    } catch (err) {
      console.error('[REMINDERS] Load failed:', err);
    }
  }, [storageKey]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(items));
    } catch (err) {
      console.error('[REMINDERS] Save failed:', err);
    }
  }, [items, storageKey]);

  useEffect(() => {
    let mounted = true;
    setIsTrackerLoading(true);
    dataService.getOrders(user.store_id)
      .then((orders) => {
        if (!mounted) return;
        const nextOrders = orders || [];
        setTrackerOrders(nextOrders);
        setCustomerInformed(nextOrders.reduce<CustomerInformedByOrder>((result, order) => {
          if (order.billing?.customerInformedAt) result[order.id] = true;
          return result;
        }, {}));
      })
      .catch((err) => {
        console.error('[DELIVERY-TRACKER] Orders load failed:', err);
        if (mounted) setTrackerOrders([]);
      })
      .finally(() => { if (mounted) setIsTrackerLoading(false); });
    return () => { mounted = false; };
  }, [user.store_id]);

  const addReminder = () => {
    const nextTitle = title.trim();
    if (!nextTitle) return;

    const now = new Date().toISOString();
    const next: ReminderItem = {
      id: `REM-${Date.now()}`,
      title: nextTitle,
      notes: notes.trim(),
      dueDate,
      priority,
      completed: false,
      createdAt: now,
      updatedAt: now,
    };

    setItems((prev) => [next, ...prev]);
    setTitle('');
    setNotes('');
    setDueDate('');
    setPriority('Normal');
  };

  const toggleReminder = (id: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, completed: !item.completed, updatedAt: new Date().toISOString() }
          : item
      )
    );
  };

  const deleteReminder = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  };

  const clearCompleted = () => {
    setItems((prev) => prev.filter((item) => !item.completed));
  };

  const dailyWalkIns = useMemo(
    () => trackerOrders.filter((order) => {
      const date = localDateKey(order.createdAt);
      return date >= trackerStartDate && date <= trackerEndDate;
    }),
    [trackerOrders, trackerStartDate, trackerEndDate]
  );

  const eyeCheckupReminders = useMemo(() => {
    const latestOrderByCustomer = new Map<string, Order>();
    trackerOrders.forEach((order) => {
      const key = eyeCheckupCustomerKey(order);
      const current = latestOrderByCustomer.get(key);
      if (!current || new Date(order.createdAt).getTime() > new Date(current.createdAt).getTime()) {
        latestOrderByCustomer.set(key, order);
      }
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return [...latestOrderByCustomer.values()]
      .map((order) => getEyeCheckupReminder(order, today))
      .filter((reminder): reminder is EyeCheckupReminder => reminder !== null)
      .sort((a, b) => b.reminderMonth - a.reminderMonth || a.dueDate.getTime() - b.dueDate.getTime());
  }, [trackerOrders]);

  const sendEyeCheckupWhatsApp = (reminder: EyeCheckupReminder) => {
    const phone = formatWhatsAppPhone(reminder.order.customerPhone);
    if (!phone) {
      alert('This customer does not have a valid phone number for WhatsApp.');
      return;
    }

    const customerName = reminder.order.customerName || 'Customer';
    const storeName = user.store_name || 'OPTILLIO';
    const timing = reminder.reminderMonth === 11
      ? 'It has been 11 months since your last order, so this is a friendly reminder to plan your routine eye check-up.'
      : 'It has been 12 months since your last order, and your annual routine eye check-up is now due.';
    const message = `Hello ${customerName},\n\n${timing}\n\nPlease visit ${storeName} at your convenience so we can help keep your vision clear and comfortable.\n\nThank you,\n${storeName}`;
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
  };

  const generateDailyTracker = (action: 'download' | 'print') => {
    if (!trackerStartDate || !trackerEndDate || trackerStartDate > trackerEndDate || isGeneratingTracker || isTrackerLoading) return;
    setIsGeneratingTracker(true);
    try {
      const reportRange = trackerStartDate === trackerEndDate
        ? trackerDateLabel(trackerStartDate)
        : `${trackerDateLabel(trackerStartDate)} - ${trackerDateLabel(trackerEndDate)}`;
      const reportArgs = [dailyWalkIns, reportRange, user.store_name || 'OPTILLIO', customerInformed] as const;
      if (action === 'print') printDailyDeliveryTrackerPdf(...reportArgs);
      else downloadDailyDeliveryTrackerPdf(...reportArgs);
    } catch (error) {
      console.error('[REMINDERS] Daily delivery tracker PDF failed:', error);
      alert(action === 'print'
        ? 'Could not open the print window. Please allow popups and try again.'
        : 'Could not generate the delivery tracker PDF. Please try again.');
    } finally {
      setIsGeneratingTracker(false);
    }
  };

  const toggleCustomerInformed = async (order: Order) => {
    if (updatingInformedOrderIds.includes(order.id)) return;
    const nextValue = !customerInformed[order.id];
    setCustomerInformed((previous) => ({ ...previous, [order.id]: nextValue }));
    setUpdatingInformedOrderIds((previous) => [...previous, order.id]);
    try {
      const updated = await dataService.updateOrder(order.id, {
        billing: {
          ...order.billing,
          customerInformedAt: nextValue ? new Date().toISOString() : '',
        },
      });
      if (!updated) throw new Error('Order update returned no record.');
      setTrackerOrders((previous) => previous.map((entry) => entry.id === updated.id ? updated : entry));
    } catch (error) {
      console.error('[DELIVERY-TRACKER] Contact status update failed:', error);
      setCustomerInformed((previous) => ({ ...previous, [order.id]: !nextValue }));
      alert('Could not save the customer contact status. Please try again.');
    } finally {
      setUpdatingInformedOrderIds((previous) => previous.filter((id) => id !== order.id));
    }
  };

  const orderedItems = useMemo(
    () =>
      [...items].sort((a, b) => Number(a.completed) - Number(b.completed) || new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    [items]
  );

  const summary = useMemo(() => {
    const total = items.length;
    const completed = items.filter((item) => item.completed).length;
    const pending = total - completed;
    const dueSoon = items.filter((item) => {
      if (!item.dueDate || item.completed) return false;
      const due = new Date(item.dueDate);
      if (Number.isNaN(due.getTime())) return false;
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const twoDays = new Date(today);
      twoDays.setDate(twoDays.getDate() + 2);
      due.setHours(0, 0, 0, 0);
      return due.getTime() <= twoDays.getTime();
    }).length;

    return { total, completed, pending, dueSoon };
  }, [items]);

  return (
    <div className="space-y-10 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-10">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-3xl font-black text-slate-900 tracking-tight italic uppercase leading-none">Reminders & To-Dos</h1>
          <p className="text-slate-500 font-bold uppercase tracking-widest text-[10px] mt-2">
            Keep track of what the team should complete today
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="date"
            value={trackerStartDate}
            onChange={(e) => setTrackerStartDate(e.target.value)}
            aria-label="Walk-ins report start date"
            className="px-3 py-2.5 bg-white border border-slate-200 text-slate-700 rounded-xl font-black text-[10px] uppercase tracking-widest italic outline-none"
          />
          <input
            type="date"
            value={trackerEndDate}
            min={trackerStartDate}
            onChange={(e) => setTrackerEndDate(e.target.value)}
            aria-label="Walk-ins report end date"
            className="px-3 py-2.5 bg-white border border-slate-200 text-slate-700 rounded-xl font-black text-[10px] uppercase tracking-widest italic outline-none"
          />
          <button
            onClick={() => generateDailyTracker('download')}
            disabled={!trackerStartDate || !trackerEndDate || trackerStartDate > trackerEndDate || isGeneratingTracker || isTrackerLoading}
            className="px-4 py-2.5 bg-[#1e3a8a] text-white rounded-xl font-black text-[10px] uppercase tracking-widest italic hover:bg-blue-800 transition-all disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isGeneratingTracker ? 'Creating PDF...' : 'Download PDF'}
          </button>
          <button
            onClick={() => generateDailyTracker('print')}
            disabled={!trackerStartDate || !trackerEndDate || trackerStartDate > trackerEndDate || isGeneratingTracker || isTrackerLoading}
            className="px-4 py-2.5 bg-emerald-600 text-white rounded-xl font-black text-[10px] uppercase tracking-widest italic hover:bg-emerald-500 transition-all disabled:cursor-not-allowed disabled:opacity-60"
          >
            Print PDF
          </button>
          <button
            onClick={clearCompleted}
            className="px-4 py-2.5 bg-white border border-slate-200 text-slate-700 rounded-xl font-black text-[10px] uppercase tracking-widest italic hover:border-slate-300 transition-all"
          >
            Clear Done
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white p-6 rounded-[28px] border border-slate-100 shadow-sm">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Total</p>
          <p className="mt-2 text-3xl font-black italic text-slate-900">{summary.total}</p>
        </div>
        <div className="bg-white p-6 rounded-[28px] border border-slate-100 shadow-sm">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Pending</p>
          <p className="mt-2 text-3xl font-black italic text-amber-600">{summary.pending}</p>
        </div>
        <div className="bg-white p-6 rounded-[28px] border border-slate-100 shadow-sm">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Completed</p>
          <p className="mt-2 text-3xl font-black italic text-emerald-600">{summary.completed}</p>
        </div>
        <div className="bg-white p-6 rounded-[28px] border border-slate-100 shadow-sm">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Due Soon</p>
          <p className="mt-2 text-3xl font-black italic text-rose-600">{summary.dueSoon}</p>
        </div>
      </div>

      <section className="overflow-hidden rounded-[40px] border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-2 border-b border-slate-100 bg-slate-50/60 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-black uppercase tracking-widest italic text-slate-900">Walk-ins & Delivery Tracker</h2>
            <p className="mt-1 text-[10px] font-bold uppercase tracking-widest text-slate-400">
              Orders attended from {trackerDateLabel(trackerStartDate)} to {trackerDateLabel(trackerEndDate)} · tick the box once the customer has been informed.
            </p>
          </div>
          <span className="rounded-full bg-blue-50 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-blue-700">
            {isTrackerLoading ? 'Loading...' : `${dailyWalkIns.length} Walk-ins`}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1080px] text-left">
            <thead className="border-b border-slate-100 bg-white">
              <tr className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                <th className="px-5 py-4">Date</th>
                <th className="px-5 py-4">Order No.</th>
                <th className="px-5 py-4">Customer</th>
                <th className="px-5 py-4">Phone</th>
                <th className="px-5 py-4">Product</th>
                <th className="px-5 py-4">Promised Date</th>
                <th className="px-5 py-4 text-center">Days Delayed</th>
                <th className="px-5 py-4 text-center">Customer Informed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isTrackerLoading ? (
                <tr><td colSpan={8} className="px-5 py-12 text-center text-[11px] font-black uppercase tracking-widest text-slate-400">Loading walk-ins...</td></tr>
              ) : dailyWalkIns.length === 0 ? (
                <tr><td colSpan={8} className="px-5 py-12 text-center text-[11px] font-black uppercase tracking-widest text-slate-400">No walk-in orders for this date range.</td></tr>
              ) : dailyWalkIns.map((order) => {
                const daysDelayed = getDaysDelayed(order);
                return (
                  <tr key={order.id} className="text-sm text-slate-700 hover:bg-slate-50/70">
                    <td className="px-5 py-4 font-bold text-slate-700">{trackerDateLabel(localDateKey(order.createdAt))}</td>
                    <td className="px-5 py-4 font-black italic text-blue-700">{order.orderNumber || '--'}</td>
                    <td className="px-5 py-4 font-bold uppercase text-slate-900">{order.customerName || '--'}</td>
                    <td className="px-5 py-4 font-bold text-slate-600">{String(order.customerPhone || '').replace(/\D/g, '').slice(-10) || '--'}</td>
                    <td className="max-w-[300px] px-5 py-4 text-xs font-bold leading-relaxed text-slate-600">{orderProducts(order)}</td>
                    <td className="px-5 py-4 font-bold text-slate-700">{trackerDateLabel(order.deliveryDate)}</td>
                    <td className={`px-5 py-4 text-center font-black ${daysDelayed && daysDelayed > 0 ? 'text-rose-600' : 'text-slate-400'}`}>
                      {daysDelayed == null ? '--' : daysDelayed}
                    </td>
                    <td className="px-5 py-4 text-center">
                      <input
                        type="checkbox"
                        checked={Boolean(customerInformed[order.id])}
                        onChange={() => { void toggleCustomerInformed(order); }}
                        aria-label={`Customer informed for order ${order.orderNumber}`}
                        disabled={updatingInformedOrderIds.includes(order.id)}
                        className="h-5 w-5 cursor-pointer rounded accent-emerald-600 disabled:cursor-wait"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="overflow-hidden rounded-[40px] border border-emerald-100 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-emerald-50 bg-emerald-50/50 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-black uppercase tracking-widest italic text-slate-900">Eye Check-up Due</h2>
            <p className="mt-1 text-[10px] font-bold uppercase tracking-widest text-slate-500">
              Customers in their 11th or 12th month after their latest order. WhatsApp opens with a ready-to-send reminder.
            </p>
          </div>
          <span className="rounded-full bg-emerald-100 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-emerald-700">
            {isTrackerLoading ? 'Loading...' : `${eyeCheckupReminders.length} Due`}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left">
            <thead className="border-b border-slate-100 bg-white">
              <tr className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                <th className="px-5 py-4">Customer</th>
                <th className="px-5 py-4">Phone</th>
                <th className="px-5 py-4">Latest Order</th>
                <th className="px-5 py-4">Check-up Reminder</th>
                <th className="px-5 py-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isTrackerLoading ? (
                <tr><td colSpan={5} className="px-5 py-12 text-center text-[11px] font-black uppercase tracking-widest text-slate-400">Loading eye check-up reminders...</td></tr>
              ) : eyeCheckupReminders.length === 0 ? (
                <tr><td colSpan={5} className="px-5 py-12 text-center text-[11px] font-black uppercase tracking-widest text-slate-400">No eye check-up reminders are due this month.</td></tr>
              ) : eyeCheckupReminders.map((reminder) => {
                const { order, reminderMonth, dueDate } = reminder;
                const hasPhone = Boolean(formatWhatsAppPhone(order.customerPhone));
                return (
                  <tr key={`${order.id}-${reminderMonth}`} className="text-sm text-slate-700 hover:bg-emerald-50/30">
                    <td className="px-5 py-4 font-bold uppercase text-slate-900">{order.customerName || '--'}</td>
                    <td className="px-5 py-4 font-bold text-slate-600">{String(order.customerPhone || '').replace(/\D/g, '').slice(-10) || '--'}</td>
                    <td className="px-5 py-4">
                      <p className="font-black italic text-blue-700">{order.orderNumber || '--'}</p>
                      <p className="mt-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">{trackerDateLabel(localDateKey(order.createdAt))}</p>
                    </td>
                    <td className="px-5 py-4">
                      <span className={`rounded-full px-2.5 py-1 text-[9px] font-black uppercase tracking-widest ${
                        reminderMonth === 12 ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'
                      }`}>
                        {reminderMonth} Month Reminder
                      </span>
                      <p className="mt-2 text-[10px] font-bold text-slate-500">Due {dueDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
                    </td>
                    <td className="px-5 py-4 text-right">
                      <button
                        onClick={() => sendEyeCheckupWhatsApp(reminder)}
                        disabled={!hasPhone}
                        className="rounded-xl bg-emerald-600 px-4 py-2.5 text-[10px] font-black uppercase tracking-widest italic text-white shadow-sm transition-all hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-200"
                      >
                        WhatsApp Reminder
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        <div className="xl:col-span-2 bg-slate-900 text-white rounded-[40px] p-8 shadow-2xl">
          <p className="text-[10px] font-black uppercase tracking-[0.18em] text-blue-200">New Reminder</p>
          <h2 className="mt-3 text-2xl font-black uppercase italic">Set what needs to get done</h2>
          <div className="mt-6 space-y-4">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Reminder title"
              className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-black italic outline-none placeholder:text-slate-400"
            />
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Notes"
              className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-bold italic outline-none h-28 placeholder:text-slate-400"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-black italic outline-none"
              />
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as ReminderPriority)}
                className="w-full p-4 bg-white/5 border border-white/10 rounded-2xl font-black italic outline-none"
              >
                <option value="Low" className="text-slate-900">Low</option>
                <option value="Normal" className="text-slate-900">Normal</option>
                <option value="High" className="text-slate-900">High</option>
              </select>
            </div>
            <button
              onClick={addReminder}
              className="w-full py-4 bg-emerald-600 text-white rounded-2xl font-black uppercase tracking-widest italic shadow-xl hover:bg-emerald-500 transition-all"
            >
              Add Reminder
            </button>
          </div>
        </div>

        <div className="xl:col-span-3 bg-white rounded-[40px] border border-slate-100 shadow-sm overflow-hidden">
          <div className="p-8 border-b border-slate-50 bg-slate-50/30">
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-widest italic">Todo List</h3>
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Mark tasks done as you go</p>
          </div>
          <div className="divide-y divide-slate-50">
            {orderedItems.length > 0 ? (
              orderedItems.map((item) => (
                <div key={item.id} className={`p-6 flex gap-4 ${item.completed ? 'opacity-60' : ''}`}>
                  <button
                    onClick={() => toggleReminder(item.id)}
                    className={`mt-1 w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 transition-all ${
                      item.completed ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-slate-300 bg-white'
                    }`}
                    aria-label={item.completed ? 'Mark reminder as incomplete' : 'Mark reminder as complete'}
                  >
                    {item.completed && (
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className={`text-sm font-black uppercase italic ${item.completed ? 'line-through text-slate-400' : 'text-slate-900'}`}>{item.title}</p>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${
                          item.priority === 'High'
                            ? 'bg-rose-50 text-rose-700'
                            : item.priority === 'Low'
                              ? 'bg-slate-100 text-slate-600'
                              : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {item.priority}
                      </span>
                    </div>
                    {item.notes ? <p className="mt-2 text-sm font-bold text-slate-500">{item.notes}</p> : null}
                    <p className="mt-2 text-[9px] font-bold uppercase tracking-widest text-slate-400">
                      Due: {formatDate(item.dueDate)} | Added: {new Date(item.createdAt).toLocaleDateString('en-IN')}
                    </p>
                  </div>
                  <button
                    onClick={() => deleteReminder(item.id)}
                    className="text-slate-300 hover:text-rose-500 transition-colors self-start"
                    aria-label="Delete reminder"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3m-8 0h10" />
                    </svg>
                  </button>
                </div>
              ))
            ) : (
              <p className="p-12 text-center text-slate-300 font-black uppercase text-[10px] italic">
                No reminders yet. Add one to keep the team aligned.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ReminderModule;
