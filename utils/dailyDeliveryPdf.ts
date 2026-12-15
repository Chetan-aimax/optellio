import { Order } from '../types';

type DeliveryTrackerRow = {
  orderId: string;
  orderDate: string;
  orderNumber: string;
  customerName: string;
  phone: string;
  promisedDate: string;
  daysDelayed: string;
  products: string;
  customerInformed: boolean;
};

export type CustomerInformedByOrder = Record<string, boolean>;

const formatDate = (value?: string) => {
  if (!value) return 'Not set';
  const date = new Date(`${value.length === 10 ? `${value}T12:00:00` : value}`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const formatPhone = (value?: string) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits || '--';
};

const productSummary = (order: Order) => {
  const products = (order.items || []).map((item) => {
    const category = String(item.type || '').trim();
    const name = String(item.productName || '').trim();
    // Product name already includes custom lens details where applicable;
    // retain the recorded wording so brand names such as Ray-Ban/Essilor are
    // never transformed or guessed in the operational report.
    const quantity = Number(item.quantity || 1);
    return `${[category, name].filter(Boolean).join(': ')}${quantity > 1 ? ` x${quantity}` : ''}`;
  }).filter(Boolean);
  return products.join('\n') || '--';
};

const delayedDays = (order: Order) => {
  if (!order.deliveryDate || order.status === 'DELIVERED') return '--';
  const due = new Date(`${order.deliveryDate}T00:00:00`);
  if (Number.isNaN(due.getTime())) return '--';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return String(Math.max(0, Math.floor((today.getTime() - due.getTime()) / 86_400_000)));
};

const toRows = (orders: Order[], customerInformed: CustomerInformedByOrder): DeliveryTrackerRow[] => orders
  .slice()
  .sort((a, b) => String(a.orderNumber || '').localeCompare(String(b.orderNumber || ''), undefined, { numeric: true }))
  .map((order) => ({
    orderId: order.id,
    orderDate: formatDate(order.createdAt),
    orderNumber: order.orderNumber || '--',
    customerName: order.customerName || '--',
    phone: formatPhone(order.customerPhone),
    promisedDate: formatDate(order.deliveryDate),
    daysDelayed: delayedDays(order),
    products: productSummary(order),
    customerInformed: Boolean(customerInformed[order.id]),
  }));

const drawHeader = (pdf: any, storeName: string, reportRange: string, page: number) => {
  const pageWidth = 595;
  const pageHeight = 842;
  pdf.setFillColor(30, 58, 138);
  pdf.rect(0, 0, pageWidth, 54, 'F');
  pdf.setTextColor(255, 255, 255);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(15);
  pdf.text(storeName || 'OPTILLIO', 28, 25);
  pdf.setFontSize(9);
  pdf.text('WALK-INS & DELIVERY TRACKER', 28, 42);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.text(`${reportRange}   |   Page ${page}`, pageWidth - 28, 42, { align: 'right' });

  pdf.setFillColor(241, 245, 249);
  pdf.rect(20, 70, pageWidth - 40, 28, 'F');
  pdf.setTextColor(71, 85, 105);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7);
  pdf.text('DATE', 26, 87);
  pdf.text('ORDER NO.', 70, 87);
  pdf.text('CUSTOMER', 135, 87);
  pdf.text('PHONE', 260, 87);
  pdf.text('PRODUCT', 315, 87);
  pdf.text('PROMISED', 452, 82);
  pdf.text('DELIVERY', 452, 91);
  pdf.text('DAYS', 515, 82);
  pdf.text('DELAYED', 515, 91);
  pdf.text('INFORMED', 552, 87);
};

const createDailyDeliveryTrackerPdf = (
  orders: Order[],
  reportRange: string,
  storeName: string,
  customerInformed: CustomerInformedByOrder,
) => {
  const jsPDF = (window as any).jspdf?.jsPDF;
  if (!jsPDF) throw new Error('PDF generator is not available. Please try again after the page finishes loading.');

  const pdf = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' });
  const rows = toRows(orders, customerInformed);
  const pageHeight = 842;
  const columns = [26, 70, 135, 260, 315, 452, 515, 552];
  const widths = [40, 60, 120, 50, 132, 58, 32, 30];
  let page = 1;
  let y = 116;
  drawHeader(pdf, storeName, reportRange, page);

  rows.forEach((row, index) => {
    const cells = [row.orderDate, row.orderNumber, row.customerName, row.phone, row.products, row.promisedDate, row.daysDelayed]
      .map((text, cellIndex) => pdf.splitTextToSize(String(text), widths[cellIndex]));
    const rowHeight = Math.max(30, ...cells.map((lines: string[]) => lines.length * 11 + 14));

    if (y + rowHeight > pageHeight - 34) {
      pdf.addPage();
      page += 1;
      drawHeader(pdf, storeName, reportRange, page);
      y = 116;
    }

    if (index % 2 === 0) {
      pdf.setFillColor(248, 250, 252);
      pdf.rect(20, y - 11, 555, rowHeight, 'F');
    }
    pdf.setDrawColor(226, 232, 240);
    pdf.line(20, y + rowHeight - 11, 575, y + rowHeight - 11);
    pdf.setTextColor(30, 41, 59);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    cells.forEach((lines: string[], cellIndex) => pdf.text(lines, columns[cellIndex], y));
    const checkboxSize = 11;
    const checkboxX = columns[7];
    const checkboxY = y - 8;
    pdf.setDrawColor(100, 116, 139);
    pdf.rect(checkboxX, checkboxY, checkboxSize, checkboxSize);
    if (row.customerInformed) {
      pdf.setTextColor(5, 150, 105);
      pdf.setDrawColor(5, 150, 105);
      pdf.setLineWidth(1.5);
      pdf.line(checkboxX + 2, checkboxY + 6, checkboxX + 5, checkboxY + 9);
      pdf.line(checkboxX + 5, checkboxY + 9, checkboxX + 10, checkboxY + 2);
      pdf.setLineWidth(0.2);
    }
    y += rowHeight;
  });

  if (rows.length === 0) {
    pdf.setTextColor(100, 116, 139);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(14);
    pdf.text('No walk-in orders were recorded for this date range.', 297, 145, { align: 'center' });
  }

  return pdf;
};

export const downloadDailyDeliveryTrackerPdf = (
  orders: Order[],
  reportRange: string,
  storeName: string,
  customerInformed: CustomerInformedByOrder,
) => {
  const pdf = createDailyDeliveryTrackerPdf(orders, reportRange, storeName, customerInformed);
  pdf.save(`OPTILLIO_Walkins_Delivery_Tracker_${new Date().toISOString().slice(0, 10)}.pdf`);
};

export const printDailyDeliveryTrackerPdf = (
  orders: Order[],
  reportRange: string,
  storeName: string,
  customerInformed: CustomerInformedByOrder,
) => {
  const pdf = createDailyDeliveryTrackerPdf(orders, reportRange, storeName, customerInformed);
  pdf.autoPrint();
  const blob = pdf.output('blob') as Blob;
  const url = URL.createObjectURL(blob);
  const popup = window.open(url, '_blank');
  if (!popup) {
    URL.revokeObjectURL(url);
    throw new Error('Popup blocked. Please allow popups to print the tracker.');
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
