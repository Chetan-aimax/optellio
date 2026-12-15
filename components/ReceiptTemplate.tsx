import React, { useEffect, useState } from 'react';
import { Order } from '../types';
import { isInvoicedOrder } from '../utils/invoiceSeries';
import { calculateInclusiveTaxForItems, getGstBreakdownForItems } from '../utils/tax';

interface ReceiptProps {
  order: Order;
  storeName: string;
  rootId?: string;
  previewMode?: boolean;
}

const fmt = (v?: number) =>
  `Rs.${Math.round(v || 0).toLocaleString('en-IN')}`;

const fmtDate = (v?: string) => {
  if (!v) return '--';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '--' : d.toLocaleDateString('en-IN');
};

const fmtDateBlank = (v?: string) => {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-IN');
};

const fmtPhoneDisplay = (v?: string) => {
  const digits = String(v || '').replace(/\D/g, '');
  if (!digits) return '--';
  return digits.length > 10 ? digits.slice(-10) : digits;
};

export const ReceiptTemplate: React.FC<ReceiptProps> = ({
  order,
  storeName,
  rootId = 'optillio-invoice-root',
  previewMode = false,
}) => {
  const matteBlack = '#cfd4dc';
  const royalBlue = '#01045a';
  const royalBlueDark = '#0a1770';
  const isCaptureMode = rootId === 'optillio-invoice-capture';
  const isResponsivePreview = previewMode && !isCaptureMode;
  const [isMobilePreview, setIsMobilePreview] = useState(
    () => isResponsivePreview && typeof window !== 'undefined' && window.innerWidth < 640,
  );

  useEffect(() => {
    if (!isResponsivePreview || typeof window === 'undefined') return;

    const mediaQuery = window.matchMedia('(max-width: 639px)');
    const updatePreviewMode = () => setIsMobilePreview(mediaQuery.matches);
    updatePreviewMode();
    mediaQuery.addEventListener?.('change', updatePreviewMode);
    window.addEventListener('resize', updatePreviewMode);

    return () => {
      mediaQuery.removeEventListener?.('change', updatePreviewMode);
      window.removeEventListener('resize', updatePreviewMode);
    };
  }, [isResponsivePreview]);

  const mobile = isMobilePreview;
  const trackingUrl = `${window.location.origin}${window.location.pathname}#/order/${encodeURIComponent(order.orderNumber || '')}`;
  const qrApiUrl   = `https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(trackingUrl)}`;

  const hasInvoice = isInvoicedOrder(order);
  const billNumber = order.billing.billNumber || '';
  const billDate   = order.billing.billDate   || order.createdAt;
  const normalizedStatus = String(order.status || '').toUpperCase().trim();
  const deliveredAtSource =
    order.deliveredAt ||
    order.billing.deliveredAt ||
    order.deliveredDate ||
    order.billing.deliveredDate ||
    order.deliveryDate;
  const isDelivered =
    normalizedStatus === 'DELIVERED' ||
    normalizedStatus === 'DELIVERED_READY' ||
    !!order.deliveredAt ||
    !!order.billing.deliveredAt ||
    !!order.deliveredDate ||
    !!order.billing.deliveredDate;
  const deliveryDate = isDelivered ? fmtDateBlank(deliveredAtSource) : '';

  const subtotal      = order.billing.subtotal ?? 0;
  const discount      = order.billing.discount ?? 0;
  const total         = order.billing.total    ?? 0;
  const payments      = order.billing.payments || [];
  const hasAdvanceTxn = payments.some(p => p.type === 'ADVANCE');
  const advance       = hasAdvanceTxn ? 0 : (order.billing.advance ?? 0);
  const paidAmount    = payments.reduce((s, p) => s + (p.amount ?? 0), 0) + advance;
  const balance       = Math.max(0, total - paidAmount);

  const gstBreakdown  = getGstBreakdownForItems(order.items || [], discount);
  const isInterstate = Boolean(order.billing?.isInterstate);
  const billingTaxRows: Array<{ lbl: string; val: string; color: string; bold?: boolean }> = gstBreakdown.length
    ? gstBreakdown.flatMap((entry) => isInterstate
      ? [{ lbl: `IGST @ ${entry.gstRate}%`, val: fmt(entry.cgstAmount + entry.sgstAmount), color: '#222' }]
      : [
          { lbl: `CGST @ ${entry.cgstRate}%`, val: fmt(entry.cgstAmount), color: '#222' },
          { lbl: `SGST @ ${entry.sgstRate}%`, val: fmt(entry.sgstAmount), color: '#222' },
        ])
    : isInterstate
      ? [{ lbl: 'IGST @ 5%', val: fmt(0), color: '#222' }]
      : [
          { lbl: 'CGST @ 2.5%', val: fmt(0), color: '#222' },
          { lbl: 'SGST @ 2.5%', val: fmt(0), color: '#222' },
        ];

  const rx = order.prescription;
  const re = rx?.rightEye;
  const le = rx?.leftEye;
  const gstCustomerName = (
    order.billing?.customerGstName ||
    (order as any)?.customerGstName ||
    (order as any)?.gstCustomerName ||
    (order as any)?.gstName ||
    ''
  ).toString().trim();
  const gstCustomerNumber = (
    order.billing?.customerGstin ||
    (order as any)?.customerGstin ||
    (order as any)?.gstCustomerNumber ||
    (order as any)?.gstin ||
    ''
  ).toString().trim();
  const gstRequired = Boolean(
    order.billing?.customerGstRequired ||
    (order as any)?.customerGstRequired ||
    (order as any)?.gstRequired
  );
  const showGstBillDetails = Boolean(gstRequired || gstCustomerName || gstCustomerNumber);

  /* ─────────────────────────────────────────
     RENDER
  ───────────────────────────────────────── */
  return (
    <div
      id={rootId}
      style={{
        width: isCaptureMode ? '210mm' : '100%',
        maxWidth: '210mm',
        minWidth: isCaptureMode ? '210mm' : '0',
        // The downloadable document must be allowed to grow beyond one A4
        // page while it is being captured. A fixed height clips the footer
        // whenever the order has enough rows or tax details to overflow.
        height: 'auto',
        minHeight: isCaptureMode || !mobile ? '297mm' : 'auto',
        margin: '0 auto',
        background: '#ffffff',
        color: '#1e293b',
        border: `2.5px solid ${royalBlue}`,
        boxSizing: mobile ? 'border-box' : undefined,
        overflow: mobile ? 'hidden' : undefined,
        display: 'flex',
        flexDirection: 'column',
        fontFamily: "'Montserrat', 'Segoe UI', system-ui, sans-serif",
        WebkitFontSmoothing: 'antialiased',
        MozOsxFontSmoothing: 'grayscale',
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
      } as React.CSSProperties}
    >

      {/* ══════════════════════════════════
          HEADER  — navy blue left | white right
      ══════════════════════════════════ */}
      <div style={{ display: 'flex', flexDirection: mobile ? 'column' : 'row', borderBottom: `4px solid ${matteBlack}`, flexShrink: 0 }}>

        {/* Left: store details */}
        <div style={{
          flex: 1,
          background: royalBlue,
          padding: mobile ? '12px' : '20px 20px 20px 18px',
          display: 'flex',
          gap: mobile ? '8px' : '15px',
          alignItems: 'flex-start',
        }}>
          {/* Logo circle */}
          <div
            style={{
              width: mobile ? 38 : 52,
              height: mobile ? 38 : 52,
              borderRadius: 10,
              background: 'transparent',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginTop: 2,
            }}
          >
            <svg width={mobile ? 50 : 86} height={mobile ? 24 : 30} viewBox="0 0 120 74" fill="none" aria-label="OPTILLIO logo">
              <defs>
                <linearGradient id="optillioG" x1="10" y1="14" x2="108" y2="56" gradientUnits="userSpaceOnUse">
                  <stop stopColor="#2c66ff" />
                  <stop offset="1" stopColor="#58d4ff" />
                </linearGradient>
              </defs>
              <circle cx="31" cy="37" r="24" stroke="url(#optillioG)" strokeWidth="10" />
              <circle cx="88" cy="37" r="24" stroke="url(#optillioG)" strokeWidth="10" />
              <rect x="47" y="33" width="24" height="8" rx="4" fill="url(#optillioG)" />
            </svg>
          </div>

          <div>
            <div style={{
              fontSize: mobile ? 18 : 26, fontWeight: 900, fontStyle: 'italic',
              color: '#fff', letterSpacing: 0.3, lineHeight: 1.1,
            }}>
              {storeName || 'OPTILLIO'}
            </div>
            <div style={{
              fontSize: mobile ? 6 : 8, fontWeight: 600, letterSpacing: mobile ? '1.8px' : '3.5px',
              color: '#fff', margin: '6px 0 11px', opacity: 0.9,
              textTransform: 'uppercase', whiteSpace: mobile ? 'normal' : 'nowrap',
            }}>
              V I S I O N &nbsp; A N A L Y S T &nbsp; &amp; &nbsp; C O N T A C T &nbsp; L E N S &nbsp; C L I N I C
            </div>
            <div style={{ fontSize: mobile ? 8.5 : 12, color: '#afc0e8', lineHeight: mobile ? 1.45 : 1.8 }}>
              No. 1-A/39, 27th Cross, 4th Block, Jayanagar, Bangalore - 560011<br/>
              Ph: 080-41477825 | 7975415024 &nbsp;|&nbsp; GSTIN: 29AJZPM6886C1Z9
            </div>
          </div>
        </div>

        {/* Right: invoice meta */}
        <div style={{
          width: mobile ? '100%' : 186, flexShrink: 0, background: '#fff',
          borderLeft: mobile ? 'none' : `4px solid ${matteBlack}`,
          borderTop: mobile ? `3px solid ${matteBlack}` : 'none',
          padding: mobile ? '9px 12px' : '16px 15px',
          display: 'flex', flexDirection: mobile ? 'row' : 'column', flexWrap: mobile ? 'wrap' : 'nowrap', gap: mobile ? 8 : 7,
        }}>
          {[
            { lbl: 'Order No.',     val: order.orderNumber || '--' },
            ...(hasInvoice ? [{ lbl: 'Invoice No.', val: billNumber || '--' }] : []),
            { lbl: hasInvoice ? 'Invoice Date' : 'Date', val: fmtDate(hasInvoice ? billDate : order.createdAt) },
            { lbl: 'Delivery Date', val: deliveryDate },
          ].map(({ lbl, val }) => (
            <div key={lbl}>
              <div style={{
                fontSize: mobile ? 7 : 8, fontWeight: 600, color: '#888',
                textTransform: 'uppercase', letterSpacing: '0.8px',
                display: 'block', marginBottom: 1,
              }}>{lbl}</div>
              <div style={{ fontSize: mobile ? 11 : 16, fontWeight: 800, color: royalBlue, lineHeight: 1.22 }}>
                {val}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ══════════════════════════════════
          PATIENT ROW
      ══════════════════════════════════ */}
      <div style={{
        display: 'flex', alignItems: 'center', flexWrap: mobile ? 'wrap' : 'nowrap',
        padding: mobile ? '10px' : '14px 16px', borderBottom: '1px solid #c8d0ee',
        background: '#e8edf8',
      }}>
        {[
          { lbl: 'Patient Name', val: order.customerName || '--', flex: 1.3 },
          { lbl: 'Mobile',       val: fmtPhoneDisplay(order.customerPhone), flex: 1 },
        ].map(({ lbl, val, flex }) => (
          <div key={lbl} style={{ flex, minWidth: 0 }}>
            <div style={{
              fontSize: mobile ? 7 : 8, fontWeight: 600, color: '#888',
              textTransform: 'uppercase', letterSpacing: '0.8px', marginBottom: 1,
            }}>{lbl}</div>
            <div style={{ fontSize: mobile ? 14 : 20, fontWeight: 800, fontStyle: 'italic', color: royalBlue }}>
              {val}
            </div>
          </div>
        ))}
        {/* Status badge */}
        <div style={{
          border: `3.5px solid ${royalBlue}`, padding: mobile ? '5px 9px' : '7px 16px',
          fontSize: mobile ? 10 : 14.5, fontWeight: 800, fontStyle: 'italic',
          color: royalBlue, letterSpacing: '0.3px', flexShrink: 0,
        }}>
          {order.status}
        </div>
      </div>

      {showGstBillDetails && (
        <div
          style={{
            padding: mobile ? '8px 10px' : '12px 16px',
            borderBottom: '1px solid #c8d0ee',
            background: '#edf2ff',
            color: royalBlue,
            fontSize: mobile ? 11 : 17,
            fontWeight: 900,
            lineHeight: 1.25,
            letterSpacing: '0.2px',
          }}
        >
          Registered Name: {gstCustomerName || '-'} | GST No.: {gstCustomerNumber || '-'}
        </div>
      )}

      {/* ══════════════════════════════════
          BODY
      ══════════════════════════════════ */}
      <div style={{ padding: mobile ? '12px 8px 16px' : '22px 16px 22px', display: 'flex', flexDirection: 'column', gap: mobile ? 12 : 20, flex: 1 }}>

        {/* ── Eye Power Record ── */}
        <div>
          {/* section title */}
          <div style={{
            background: royalBlue, color: '#fff',
            fontSize: mobile ? 10 : 12, fontWeight: 700, letterSpacing: '0.3px',
            padding: mobile ? '6px 8px' : '7px 12px', display: 'flex', justifyContent: 'space-between',
          }}>
            <span>EYE POWER RECORD</span>
            <span>PD: {rx?.pd || '--'}</span>
          </div>

          {/* column headers */}
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <thead>
              <tr style={{ background: royalBlueDark }}>
                {['EYE','SPH','CYL','AXIS','ADD','V/N','PRISM'].map(h => (
                  <th key={h} style={{
                    border: '1px solid #a0aec0', padding: mobile ? '4px 2px' : '6px 8px',
                    textAlign: 'center', color: '#fff',
                    fontSize: mobile ? 8 : 10, fontWeight: 700,
                  }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[
                ['OD (R)', re?.sph||'--', re?.cyl||'--', re?.axis||'--', re?.add||'--', re?.va||'N/6', re?.prism||'--'],
                ['OS (L)', le?.sph||'--', le?.cyl||'--', le?.axis||'--', le?.add||'--', le?.va||'N/6', le?.prism||'--'],
              ].map((row, ri) => (
                <tr key={ri} style={{ borderBottom: '1px solid #e8eaf4' }}>
                  {row.map((cell, ci) => (
                    <td key={ci} style={{
                      border: '1px solid #c8d0ee',
                      padding: mobile ? '7px 2px' : '8px 8px', textAlign: 'center',
                      fontSize: mobile ? (ci === 0 ? 10 : 9) : (ci === 0 ? 13 : 12),
                      fontWeight: 700, fontStyle: 'italic',
                      color: royalBlue,
                    }}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* ── Order Details ── */}
        <div style={{ marginTop: mobile ? 4 : 10 }}>
          <div style={{
            background: royalBlue, color: '#fff',
            fontSize: mobile ? 10 : 12, fontWeight: 700,
            padding: mobile ? '6px 8px' : '7px 12px', letterSpacing: '0.3px',
          }}>
            PARTICULARS / ORDER DETAILS
          </div>

          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <thead>
              <tr style={{ background: royalBlueDark }}>
                {[
                  { l: 'DESCRIPTION', w: '41%', a: 'left'   as const },
                  { l: 'HSN',         w: '11%', a: 'center' as const },
                  { l: 'QTY',         w: '8%',  a: 'center' as const },
                  { l: 'PRICE',       w: '17%', a: 'right'  as const },
                  { l: 'AMOUNT',      w: '17%', a: 'right'  as const },
                ].map(({ l, w, a }) => (
                  <th key={l} style={{
                    border: '1px solid #a0aec0',
                    padding: mobile ? '4px 2px' : '6px 8px', width: w,
                    textAlign: a, color: '#fff',
                    fontSize: mobile ? 8 : 10, fontWeight: 700,
                  }}>{l}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(order.items || []).map((item, idx) => {
                const qty    = item.quantity || 1;
                const price  = item.price    || 0;
                const amount = qty * price;
                return (
                  <tr key={`${item.productId}-${idx}`} style={{ borderBottom: '1px solid #e8eaf4' }}>
                    <td style={{ border: '1px solid #c8d0ee', padding: mobile ? '6px 3px' : '9px 9px', verticalAlign: 'top' }}>
                      <div style={{ fontSize: mobile ? 10 : 12.5, fontWeight: 800, fontStyle: 'italic', color: '#111', overflowWrap: 'anywhere' }}>
                        {item.productName}
                      </div>
                      <div style={{ fontSize: mobile ? 8.5 : 10.5, fontStyle: 'italic', color: '#555' }}>{item.type}</div>
                    </td>
                    <td style={{ border: '1px solid #c8d0ee', padding: mobile ? '6px 2px' : '8px 8px', textAlign: 'center', fontSize: mobile ? 9 : 12, fontWeight: 700, fontStyle: 'italic', color: royalBlue, verticalAlign: 'top', overflowWrap: 'anywhere' }}>{item.hsn || '--'}</td>
                    <td style={{ border: '1px solid #c8d0ee', padding: mobile ? '6px 2px' : '8px 8px', textAlign: 'center', fontSize: mobile ? 9 : 12, fontWeight: 700, fontStyle: 'italic', color: royalBlue, verticalAlign: 'top' }}>{qty}</td>
                    <td style={{ border: '1px solid #c8d0ee', padding: mobile ? '6px 2px' : '8px 9px', textAlign: 'right',  fontSize: mobile ? 9 : 12, fontWeight: 700, fontStyle: 'italic', color: royalBlue, verticalAlign: 'top', overflowWrap: 'anywhere' }}>{fmt(price)}</td>
                    <td style={{ border: '1px solid #c8d0ee', padding: mobile ? '6px 2px' : '8px 9px', textAlign: 'right',  fontSize: mobile ? 9 : 12, fontWeight: 700, fontStyle: 'italic', color: royalBlue, verticalAlign: 'top', overflowWrap: 'anywhere' }}>{fmt(amount)}</td>
                  </tr>
                );
              })}
              {/* Subtotal */}
              <tr>
                  <td colSpan={4} style={{ borderTop: `1.5px solid ${royalBlue}`, padding: mobile ? '6px 3px' : '7px 9px', textAlign: 'right', fontSize: mobile ? 9 : 11.5, fontWeight: 700, fontStyle: 'italic', color: royalBlue }}>
                  SUBTOTAL
                </td>
                <td style={{ borderTop: `1.5px solid ${royalBlue}`, padding: mobile ? '6px 3px' : '7px 9px', textAlign: 'right', fontSize: mobile ? 9 : 12, fontWeight: 700, fontStyle: 'italic', color: royalBlue }}>
                  {fmt(subtotal)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* ── Middle: Instructions + Billing ── */}
        <div style={{ display: 'flex', flexDirection: mobile ? 'column' : 'row', gap: mobile ? 10 : 16, alignItems: 'stretch', marginTop: mobile ? 6 : 14 }}>

          {/* Instructions + QR */}
          <div style={{ flex: 1.2, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{
              background: '#f0f4ff',
              border: '1px solid #c8d0ee',
              borderLeft: `5px solid ${matteBlack}`,
              borderRadius: 12,
              padding: mobile ? '10px 12px' : '14px 16px',
            }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: royalBlue, textDecoration: 'underline', marginBottom: 3 }}>
                INSTRUCTIONS &amp; NOTES:
              </div>
              <div style={{ fontSize: 10.5, fontStyle: 'italic', color: '#444', marginBottom: 10 }}>
                {rx?.notes || 'Standard fitting required.'}
              </div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: royalBlue, textDecoration: 'underline', marginBottom: 3 }}>
                REFERRED BY:
              </div>
              <div style={{ fontSize: 10.5, fontStyle: 'italic', color: '#444' }}>
                {(order as any).referredBy || 'Direct / Walk-in'}
              </div>
            </div>

            {/* QR */}
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '2px 2px 0' }}>
              <div style={{ flexShrink: 0 }}>
                <img
                  src={qrApiUrl}
                  style={{ width: 70, height: 70, border: `1px solid ${royalBlue}`, borderRadius: 8 }}
                  alt="QR"
                />
                <div style={{ fontSize: 7, fontWeight: 700, color: '#666', textTransform: 'uppercase', letterSpacing: '1px', textAlign: 'center', marginTop: 3 }}>
                  SCAN TO TRACK
                </div>
              </div>
              <div style={{ paddingTop: 6 }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, fontStyle: 'italic', color: royalBlue }}>
                  Track your order
                </div>
                <div style={{ fontSize: 10.5, fontStyle: 'italic', color: '#555', marginTop: 3, lineHeight: 1.55 }}>
                  Real-time progress<br/>via our portal
                </div>
              </div>
            </div>
          </div>

          {/* Billing Summary */}
          <div style={{
            width: mobile ? '100%' : 278, flexShrink: mobile ? 1 : 0,
            border: `1.5px solid ${royalBlue}`,
            background: '#f0f4ff',
            borderRadius: 12,
            padding: mobile ? '10px 11px' : '13px 14px',
          }}>
            <div style={{ fontSize: mobile ? 13 : 15.5, fontWeight: 900, color: royalBlue, marginBottom: 10 }}>
              BILLING SUMMARY
            </div>

            {/* rows */}
            {([
              { lbl: 'Gross Total', val: fmt(subtotal), color: '#222' },
              { lbl: 'Less: Discount', val: `- ${fmt(discount)}`, color: '#e07000', bold: true },
              ...billingTaxRows,
            ] as Array<{ lbl: string; val: string; color: string; bold?: boolean }>).map(({ lbl, val, color, bold }) => (
              <div key={lbl} style={{
                display: 'flex', justifyContent: 'space-between',
                fontSize: mobile ? 11 : 13.5, color, fontWeight: bold ? 900 : 800, marginBottom: 7,
              }}>
                <span>{lbl}</span><span>{val}</span>
              </div>
            ))}

            {/* dashed divider */}
            <hr style={{ border: 'none', borderTop: '1px dashed #bbb', margin: '5px 0' }}/>

            {/* Net Payable */}
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              borderTop: `2px solid ${royalBlue}`, paddingTop: 8, marginTop: 4, marginBottom: 6,
            }}>
              <span style={{ fontSize: mobile ? 11 : 12.5, fontWeight: 900, color: royalBlue }}>NET PAYABLE</span>
              <span style={{ fontSize: mobile ? 16 : 20, fontWeight: 900, color: '#111' }}>{fmt(total)}</span>
            </div>

            <hr style={{ border: 'none', borderTop: '1px dashed #bbb', margin: '3px 0' }}/>

            {/* Paid / Balance */}
            <div style={{ background: '#dce4f7', borderRadius: 10, padding: '10px 11px', marginTop: 7 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: mobile ? 11 : 12.5, fontWeight: 800, fontStyle: 'italic', color: royalBlue, marginBottom: 6 }}>
                <span>Paid Amount</span><span>{fmt(paidAmount)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: mobile ? 11 : 12.5, fontWeight: 800, fontStyle: 'italic', color: '#cc2200' }}>
                <span>Balance Due</span><span>{fmt(balance)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* ── Terms + Signatory ── */}
        <div style={{
          display: 'flex', borderTop: `3px solid ${matteBlack}`,
          flexDirection: mobile ? 'column' : 'row', paddingTop: 10, paddingBottom: 10, gap: 0,
        }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: royalBlue, textDecoration: 'underline', marginBottom: 4 }}>
              TERMS &amp; CONDITIONS
            </div>
            <ol style={{ paddingLeft: 14 }}>
              {[
                'Order once placed cannot be cancelled or exchanged.',
                'Goods damaged by mishandling will not be covered under warranty.',
                'All repairs and servicing will be at customers risk only.',
                'Any dispute is subject to Karnataka jurisdiction.',
              ].map((t, i) => (
                <li key={i} style={{ fontSize: 10, color: '#333', lineHeight: 1.65 }}>{t}</li>
              ))}
            </ol>
          </div>
          <div style={{
            width: mobile ? '100%' : 205, flexShrink: 0,
            borderLeft: mobile ? 'none' : '1px solid #c8d0ee',
            borderTop: mobile ? '1px solid #c8d0ee' : 'none',
            paddingLeft: mobile ? 0 : 10, textAlign: 'center', paddingTop: mobile ? 10 : 2, marginTop: mobile ? 8 : 0,
          }}>
            <div style={{ fontSize: 9.5, color: '#555', marginBottom: 2 }}>Authorised Signatory</div>
            <div style={{ fontSize: 19, fontWeight: 600, fontStyle: 'italic', color: royalBlue, lineHeight: 1.2, marginBottom: 4 }}>
              {storeName || 'OPTILLIO'}
            </div>
            <hr style={{ border: 'none', borderTop: '1.5px dotted #555', width: '70%', margin: '5px auto' }}/>
            <div style={{ fontSize: 9.5, color: '#444' }}>
              Powered by <em style={{ fontStyle: 'italic', fontWeight: 700, color: royalBlue }}>OPTILLIO</em>
            </div>
          </div>
        </div>

        {/* ── Job Card ── */}
        
      </div>{/* /body */}
    </div>
  );
};

