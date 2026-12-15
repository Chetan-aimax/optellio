import React, { useEffect, useMemo, useState } from 'react';
import { Order, Prescription } from '../types';
import { dataService } from '../services/dataService';
import { ReceiptTemplate } from './ReceiptTemplate';
import { generateInvoicePDF } from '../utils/pdfGenerator';
import { getOrderNumberDisplay } from '../utils/orderLabel';

interface CustomerPortalProps {
  initialOrder: Order;
  onExit: () => void;
}

type TabKey = 'tracking' | 'history' | 'health';

const formatDate = (value?: string) => {
  if (!value) return 'Updating';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return 'Updating';
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};

const formatWeekday = (value?: string) => {
  if (!value) return '';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('en-IN', { weekday: 'long' });
};

const stripSalutation = (name: string) => name.replace(/^(mr|mrs|miss|ms|dr|shri|smt)\.?\s+/i, '');

const getReadableStatus = (order: Order) => {
  const date = formatDate(order.deliveryDate);
  switch (order.status) {
    case 'AT_FACTORY':
      return `In production - Expected by ${date}`;
    case 'READY':
      return `Ready for pickup - ${date}`;
    case 'DELIVERED':
      return `Delivered on ${date}`;
    default:
      return order.deliveryDate ? `Scheduled by ${date}` : 'Delivery date updating';
  }
};

const getLensTypeLabel = (order: Order) => {
  const lensText = (order.items || [])
    .filter(i => i.type === 'Lens' || i.type === 'Contact Lens' || i.type === 'Sunglass Lens')
    .map(i => String(i.productName || '').toLowerCase())
    .join(' ');

  if (lensText.includes('progressive')) return 'Progressive';
  if (lensText.includes('bifocal')) return 'Bifocal';
  if (lensText.includes('single vision')) return 'Single Vision';
  return order.prescription?.type || 'Single Vision';
};

const getOutstandingBalance = (order: Order) => {
  const payments = Array.isArray(order.billing?.payments) ? order.billing.payments : [];
  const paymentTotal = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  const legacyAdvance = payments.some(payment => payment.type === 'ADVANCE') ? 0 : (Number(order.billing?.advance) || 0);
  return Math.max(0, (Number(order.billing?.total) || 0) - paymentTotal - legacyAdvance);
};

export const CustomerPortal: React.FC<CustomerPortalProps> = ({ initialOrder, onExit }) => {
  const [history, setHistory] = useState<{ orders: Order[]; prescriptions: Prescription[] }>({
    orders: [],
    prescriptions: []
  });
  const [focusedOrderNumber, setFocusedOrderNumber] = useState(initialOrder.orderNumber || '');
  const [activeTab, setActiveTab] = useState<TabKey>('tracking');
  const [selectedReceipt, setSelectedReceipt] = useState<Order | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  useEffect(() => {
    setFocusedOrderNumber(initialOrder.orderNumber || '');
  }, [initialOrder.orderNumber]);

  useEffect(() => {
    const loadHistory = async () => {
      const service = dataService as any;
      const data = service.getCustomerFullHistoryByPhone
        ? await service.getCustomerFullHistoryByPhone(initialOrder.customerPhone)
        : await dataService.getCustomerFullHistory(initialOrder.customerId);

      const sortedOrders = [...(data.orders || [])].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      const sortedRx = [...(data.prescriptions || [])].sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      );
      setHistory({ orders: sortedOrders, prescriptions: sortedRx });
    };

    void loadHistory();
  }, [initialOrder.customerId, initialOrder.customerPhone]);

  const latestOrder = useMemo(
    () =>
      history.orders.find((order) => order.orderNumber === focusedOrderNumber) ||
      history.orders.find((order) => order.id === initialOrder.id) ||
      initialOrder,
    [focusedOrderNumber, history.orders, initialOrder]
  );

  const timelineSteps = useMemo(() => {
    const createdLabel = formatDate(latestOrder.createdAt);
    const deliveryLabel = formatDate(latestOrder.deliveryDate);
    return [
      { label: 'Visited Store', desc: 'Consultation & Eye Refraction', date: createdLabel, done: true },
      { label: 'Order Placed', desc: 'Requirements locked & confirmed', date: createdLabel, done: true },
      { label: 'At Factory', desc: 'Precision fitting in production', date: '', done: ['AT_FACTORY', 'READY', 'DELIVERED'].includes(latestOrder.status) },
      { label: 'Ready for Pickup', desc: 'Passed final quality inspection', date: deliveryLabel, done: ['READY', 'DELIVERED'].includes(latestOrder.status) },
      { label: 'Delivered', desc: 'Eyewear handed over to patient', date: latestOrder.status === 'DELIVERED' ? deliveryLabel : '', done: latestOrder.status === 'DELIVERED' }
    ];
  }, [latestOrder]);

  const currentStep = useMemo(() => {
    const pending = timelineSteps.find(s => !s.done);
    return pending ? pending.label : 'Completed';
  }, [timelineSteps]);

  const productChips = useMemo(() => {
    const items = latestOrder.items || [];
    const firstFrame = items.find(i => i.type === 'Frame' || i.type === 'Sunglasses');
    const firstLens = items.find(i => i.type === 'Lens' || i.type === 'Contact Lens' || i.type === 'Sunglass Lens');
    return [
      { label: 'Frame', value: firstFrame?.productName || 'Not added' },
      { label: 'Lens', value: firstLens?.productName || 'Not added' },
      { label: 'Type', value: getLensTypeLabel(latestOrder) }
    ];
  }, [latestOrder]);

  const healthStats = useMemo(() => {
    const purchaseBase = history.orders[0] || initialOrder;
    if (!purchaseBase) return null;
    const lastDate = new Date(purchaseBase.createdAt);
    if (Number.isNaN(lastDate.getTime())) return null;
    const nextCheckup = new Date(lastDate);
    nextCheckup.setFullYear(nextCheckup.getFullYear() + 1);
    const diffDays = Math.ceil((nextCheckup.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
    return {
      lastPurchase: formatDate(purchaseBase.createdAt),
      nextCheckup: formatDate(nextCheckup.toISOString()),
      daysRemaining: Math.max(0, diffDays)
    };
  }, [history.orders, initialOrder]);

  const handleNativeShare = async (order: Order) => {
    if (!order) return;
    setIsProcessing(true);
    try {
      setSelectedReceipt(order);
      await new Promise(r => setTimeout(r, 600));

      const pdf = await generateInvoicePDF('optillio-invoice-capture');
      const blob = pdf.output('blob');
      const file = new File([blob], `OPTILLIO_${order.orderNumber}.pdf`, { type: 'application/pdf' });

      if (navigator.share) {
        await navigator.share({
          files: [file],
          title: `OPTILLIO Record #${order.orderNumber}`,
          text: `Digital Prescription for ${order.customerName}`
        });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `OPTILLIO_${order.orderNumber}.pdf`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (err) {
      console.error(err);
      alert('Sharing not supported or failed on this device.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownloadPDF = async (order: Order) => {
    if (!order) return;
    setIsProcessing(true);
    setSelectedReceipt(order);
    setTimeout(async () => {
      try {
        const pdf = await generateInvoicePDF('optillio-invoice-capture');
        pdf.save(`OPTILLIO_${order.orderNumber}_Record.pdf`);
      } catch (err) {
        console.error(err);
      } finally {
        setIsProcessing(false);
      }
    }, 500);
  };

  return (
    <div className="min-h-screen bg-[#f3f6fb] pb-16">
      <div className="bg-[#003366] text-white pt-10 md:pt-14 pb-20 px-4 md:px-6">
        <div className="max-w-6xl mx-auto flex items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl md:text-5xl font-black tracking-tight">
              Hello, {stripSalutation(initialOrder.customerName)}
            </h1>
            <p className="text-blue-100 mt-2 text-lg">Access your vision records 24/7.</p>
          </div>
          <button onClick={onExit} className="shrink-0 px-5 py-2.5 rounded-xl border border-white/30 bg-white/5 hover:bg-white/10 font-semibold text-sm">
            Exit Portal
          </button>
        </div>
      </div>

      <main className="max-w-6xl mx-auto px-4 md:px-6 -mt-12 space-y-6">
        <div className="bg-white rounded-2xl shadow-lg overflow-hidden border border-slate-100">
          <div className="grid grid-cols-3">
            {[
              { id: 'tracking' as TabKey, label: 'Live Track', icon: 'M13 10V3L4 14h7v7l9-11h-7z' },
              { id: 'history' as TabKey, label: 'My Records', icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z' },
              { id: 'health' as TabKey, label: 'Eye Care', icon: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z' }
            ].map(tab => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`py-4 md:py-5 px-2 md:px-4 border-b-4 transition-all flex items-center justify-center gap-2 ${
                  activeTab === tab.id ? 'border-[#1456d8] text-[#003366] bg-blue-50/40' : 'border-transparent text-slate-500 hover:bg-slate-50'
                }`}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d={tab.icon} /></svg>
                <span className="font-bold uppercase text-[10px] md:text-sm tracking-wide">{tab.label}</span>
              </button>
            ))}
          </div>
        </div>

        {activeTab === 'tracking' && (
          <div className="space-y-6 animate-in fade-in duration-300">
            <section className="bg-white rounded-2xl shadow-lg border border-slate-100 p-4 md:p-6">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-2xl font-black text-[#003366] uppercase">Your Order Form (Latest)</h2>
                  <p className="text-slate-500">Tap anywhere on the form to view full record</p>
                  <p className="text-sm font-bold text-[#003366] mt-1">Delivery Date: {formatDate(latestOrder.deliveryDate)}{latestOrder.deliveryTime ? ` (${latestOrder.deliveryTime})` : ''}</p>
                </div>
                <button onClick={() => setSelectedReceipt(latestOrder)} className="px-4 py-2 rounded-xl border border-[#003366]/20 text-[#003366] font-bold bg-white hover:bg-blue-50">
                  View Full Record
                </button>
              </div>
              <button onClick={() => setSelectedReceipt(latestOrder)} className="w-full text-left">
                <div className="w-full bg-white border border-slate-200 rounded-xl overflow-hidden p-2">
                  <div className="relative w-full aspect-[210/297] overflow-hidden">
                    <div className="absolute left-1/2 top-0 w-[210mm] -translate-x-1/2 origin-top scale-[0.32] sm:scale-[0.46] md:scale-[0.62] lg:scale-[0.78] pointer-events-none">
                      <ReceiptTemplate order={latestOrder} storeName="OPTILLIO" />
                    </div>
                  </div>
                </div>
              </button>
              <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
                {productChips.map(chip => (
                  <div key={chip.label} className="px-4 py-3 rounded-xl border border-slate-200 bg-slate-50/60">
                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">{chip.label}</p>
                    <p className="font-bold text-slate-700 text-sm mt-1 truncate">{chip.value}</p>
                  </div>
                ))}
              </div>
            </section>

            <section className="bg-gradient-to-r from-[#003b9b] to-[#003366] text-white rounded-2xl shadow-xl p-5 md:p-6 grid grid-cols-1 md:grid-cols-3 gap-6">
              <div>
                <p className="text-xs uppercase tracking-widest text-blue-100">Expected Delivery</p>
                <p className="text-4xl font-black mt-1">{formatDate(latestOrder.deliveryDate)}</p>
                <p className="text-emerald-300 font-semibold">{formatWeekday(latestOrder.deliveryDate)}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-widest text-blue-100">Current Status</p>
                <p className="text-4xl font-black mt-1">{currentStep}</p>
                <p className="text-blue-100">{getReadableStatus(latestOrder)}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-widest text-blue-100">Order ID</p>
                <p className="text-4xl font-black mt-1">{latestOrder.orderNumber}</p>
                <p className="inline-flex items-center gap-2 mt-2 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-200 text-sm font-semibold">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-300" />
                  On Track
                </p>
              </div>
            </section>

            {latestOrder.billing?.paymentRequest?.checkoutUrl && getOutstandingBalance(latestOrder) > 0 && (
              <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5 shadow-lg md:p-6">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.18em] text-amber-700">Secure UPI payment</p>
                    <h3 className="mt-1 text-2xl font-black text-[#003366]">₹{getOutstandingBalance(latestOrder).toLocaleString('en-IN')} pending</h3>
                    <p className="mt-1 text-sm font-semibold text-slate-600">A payment link was created for this order by {latestOrder.billing.paymentRequest.createdBy || 'our team'}.</p>
                  </div>
                  <button onClick={() => { window.location.assign(latestOrder.billing.paymentRequest!.checkoutUrl); }} className="rounded-xl bg-[#003366] px-6 py-3 text-sm font-black text-white shadow-md transition hover:bg-[#00254d]">Pay securely</button>
                </div>
              </section>
            )}

            <section className="bg-white rounded-2xl shadow-lg border border-slate-100 p-5 md:p-6">
              <h3 className="text-4xl font-black text-[#003366] uppercase mb-5">Factory Progress</h3>
              <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
                {timelineSteps.map((step, idx) => (
                  <div key={step.label} className={`${!step.done ? 'opacity-45' : ''}`}>
                    <div className="flex items-center gap-3 md:flex-col md:items-start">
                      <div className={`w-9 h-9 rounded-full border-2 flex items-center justify-center ${step.done ? 'bg-emerald-500 border-emerald-500 text-white' : 'bg-white border-slate-300 text-slate-400'}`}>
                        {step.done ? (
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>
                        ) : (
                          <span className="font-black text-sm">{idx + 1}</span>
                        )}
                      </div>
                      <div>
                        <p className="font-black text-[#003366]">{step.label}</p>
                        <p className="text-sm text-slate-500">{step.desc}</p>
                        {step.date && <p className="text-xs text-slate-400 mt-1">{step.date}</p>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-5 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-[#2d5cae]">
                Your eyewear is being crafted with precision and care. We will notify you once it is ready.
              </div>
            </section>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <section className="bg-white rounded-2xl shadow-lg border border-slate-100 p-5 md:p-6">
                <h4 className="text-2xl font-black text-[#003366] uppercase">Need Help?</h4>
                <p className="text-slate-600 mt-2">Have questions about your order? Our support team is here to help.</p>
                <button className="mt-5 px-5 py-2.5 rounded-xl border border-[#003366] text-[#003366] font-bold hover:bg-blue-50">
                  Contact Support
                </button>
              </section>
              <section className="bg-white rounded-2xl shadow-lg border border-slate-100 p-5 md:p-6">
                <h4 className="text-2xl font-black text-[#003366] uppercase">Useful Actions</h4>
                <div className="grid grid-cols-3 gap-3 mt-4">
                  <button onClick={() => handleDownloadPDF(latestOrder)} className="rounded-xl border border-slate-200 py-3 text-center hover:bg-slate-50">
                    <p className="font-black text-[#003366]">Download</p>
                    <p className="text-xs text-slate-500 mt-1">Order Form (PDF)</p>
                  </button>
                  <button onClick={() => handleNativeShare(latestOrder)} className="rounded-xl border border-slate-200 py-3 text-center hover:bg-slate-50">
                    <p className="font-black text-[#003366]">Share</p>
                    <p className="text-xs text-slate-500 mt-1">Order Details</p>
                  </button>
                  <button onClick={() => setActiveTab('history')} className="rounded-xl border border-slate-200 py-3 text-center hover:bg-slate-50">
                    <p className="font-black text-[#003366]">Get Updates</p>
                    <p className="text-xs text-slate-500 mt-1">On WhatsApp</p>
                  </button>
                </div>
              </section>
            </div>
          </div>
        )}

        {activeTab === 'history' && (
          <section className="bg-white rounded-2xl shadow-lg border border-slate-100 p-5 md:p-6 animate-in fade-in duration-300">
            <div className="flex items-end justify-between mb-4">
              <div>
                <p className="text-[10px] uppercase tracking-[0.25em] text-slate-500 font-black">My Records</p>
                <h2 className="text-3xl font-black text-[#003366] mt-1">All Order History</h2>
              </div>
              <p className="text-slate-500 font-bold">{history.orders.length} total</p>
            </div>
            <div className="space-y-3">
              {history.orders.length > 0 ? history.orders.map(order => (
                <div key={order.id} className="rounded-xl border border-slate-200 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <p className="font-black text-[#003366]">{getOrderNumberDisplay(order)}</p>
                    <p className="text-sm text-slate-500">{formatDate(order.createdAt)} - {order.status}</p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => {
                        setFocusedOrderNumber(order.orderNumber || '');
                        setActiveTab('tracking');
                      }}
                      className="px-4 py-2 rounded-lg bg-[#003366] text-white text-sm font-bold"
                    >
                      Track Order
                    </button>
                    <button onClick={() => handleNativeShare(order)} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-bold text-[#003366]">Share</button>
                  </div>
                </div>
              )) : (
                <div className="py-20 text-center text-slate-500 border-2 border-dashed border-slate-200 rounded-2xl">
                  No historical records found.
                </div>
              )}
            </div>
          </section>
        )}

        {activeTab === 'health' && (
          <div className="space-y-6 animate-in fade-in duration-300">
            <section className="bg-gradient-to-r from-[#184fbf] to-[#003366] rounded-2xl shadow-xl p-6 text-white">
              <h2 className="text-4xl font-black uppercase">Eye Care Reminder</h2>
              <p className="text-blue-100 mt-2">1-year countdown from your last purchase to next eye checkup.</p>
            </section>

            {healthStats ? (
              <section className="bg-white rounded-2xl shadow-lg border border-slate-100 p-6 grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-[10px] uppercase tracking-widest text-slate-500 font-black">Last Purchase</p>
                  <p className="text-xl font-black text-[#003366] mt-1">{healthStats.lastPurchase}</p>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-[10px] uppercase tracking-widest text-slate-500 font-black">Next Checkup Due</p>
                  <p className="text-xl font-black text-[#003366] mt-1">{healthStats.nextCheckup}</p>
                </div>
                <div className="rounded-xl border border-slate-200 p-4 bg-[#003366] text-white">
                  <p className="text-[10px] uppercase tracking-widest text-blue-200 font-black">Countdown</p>
                  <p className="text-4xl font-black mt-1">{healthStats.daysRemaining}</p>
                  <p className="text-blue-100">Days Remaining</p>
                </div>
              </section>
            ) : (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-500">
                Purchase data not available for reminder yet.
              </div>
            )}
          </div>
        )}
      </main>

      {selectedReceipt && (
        <div className="fixed inset-0 bg-slate-950/95 backdrop-blur-2xl z-[9999] overflow-y-auto isolate">
          <button
            onClick={() => setSelectedReceipt(null)}
            className="fixed top-5 right-5 p-3 bg-white text-slate-900 rounded-full z-[10010] shadow-2xl"
          >
            <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>

          <div className="min-h-[100dvh] w-full px-2 sm:px-4 md:px-6 lg:pr-[230px] pt-16 md:pt-24 pb-6 flex justify-center overflow-x-hidden">
            <div className="w-full max-w-[calc(100vw-1rem)] sm:max-w-[min(210mm,calc(100vw-2rem))] shadow-[0_40px_100px_rgba(0,0,0,0.5)] bg-white rounded-sm overflow-hidden animate-in zoom-in duration-300">
              <ReceiptTemplate order={selectedReceipt} storeName="OPTILLIO" rootId="optillio-invoice-root" previewMode />
            </div>
          </div>

          <div className="fixed -left-[9999px] top-0 w-[210mm] h-[297mm] overflow-hidden bg-white">
            <ReceiptTemplate order={selectedReceipt} storeName="OPTILLIO" rootId="optillio-invoice-capture" />
          </div>

          <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 px-4 w-full max-w-xl mx-auto justify-center pb-6 z-[10010] lg:fixed lg:bottom-auto lg:left-auto lg:translate-x-0 lg:top-1/2 lg:-translate-y-1/2 lg:right-6 lg:w-auto lg:max-w-none lg:px-0 lg:pb-0 lg:flex-col">
            <button onClick={() => handleNativeShare(selectedReceipt)} disabled={isProcessing} className="lg:min-w-[180px] px-4 py-3 bg-white text-[#003366] rounded-full font-black uppercase tracking-widest text-[10px] shadow-2xl active:scale-95 italic flex items-center justify-center gap-2">
              {isProcessing ? 'Processing...' : 'System Share / Print'}
            </button>
            <button onClick={() => handleDownloadPDF(selectedReceipt)} disabled={isProcessing} className="lg:min-w-[180px] px-4 py-3 bg-[#003366] text-white rounded-full font-black uppercase tracking-widest text-[10px] shadow-2xl active:scale-95 italic">
              Save Local Copy
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

