
import React, { useState, useDeferredValue, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import { dataService } from '../services/dataService';
import { InventoryItem, User, UserRole, InventoryCategory } from '../types';
import BarcodeLabel from './BarcodeLabel';
import { createRoot } from 'react-dom/client';
import { subscribeToInventory } from '../services/realtimeService';

interface InventoryModuleProps {
  user: User;
  setBackAction?: (action: (() => void) | null) => void;
}

const INVENTORY_CATEGORIES: InventoryCategory[] = ['Frame', 'Lens', 'Sunglass Lens', 'Sunglasses', 'Contact Lens', 'Accessory', 'Solution'];
const IMPORT_TEMPLATE_COLUMNS = ['Product Name', 'Brand', 'Model No.', 'Colour Code', 'Category', 'Cost Price', 'MRP'];
const emptyInventoryForm = () => ({
  productName: '', brand: '', modelNo: '', colourCode: '', category: 'Frame' as InventoryCategory,
  costPrice: 0, sellingPrice: 0
});
const normalizeImportHeader = (value: unknown) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const readImportCell = (row: Record<string, unknown>, names: string[]) => {
  const match = Object.keys(row).find(key => names.includes(normalizeImportHeader(key)));
  return match === undefined ? '' : row[match];
};
// Supplier spreadsheets frequently use singular labels (for example
// "Sunglass") while OPTILLIO stores the canonical catalog label "Sunglasses".
// Normalize common variations instead of making an otherwise valid import
// fail on spelling/pluralization alone.
const normalizeImportCategory = (value: unknown): InventoryCategory | undefined => {
  const key = normalizeImportHeader(value);
  const aliases: Record<string, InventoryCategory> = {
    frame: 'Frame',
    frames: 'Frame',
    lens: 'Lens',
    lenses: 'Lens',
    sunglass: 'Sunglasses',
    sunglasses: 'Sunglasses',
    sunglasslens: 'Sunglass Lens',
    sunglasslenses: 'Sunglass Lens',
    contactlens: 'Contact Lens',
    contactlenses: 'Contact Lens',
    accessory: 'Accessory',
    accessories: 'Accessory',
    solution: 'Solution',
    solutions: 'Solution',
  };
  return aliases[key] || INVENTORY_CATEGORIES.find(category => normalizeImportHeader(category) === key);
};
const importAmount = (value: unknown) => {
  if (typeof value === 'number') return value;
  const parsed = Number(String(value ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
};
type BarcodePrintFilter = 'ALL' | 'PENDING' | 'PRINTED';

export const InventoryModule: React.FC<InventoryModuleProps> = ({ user, setBackAction }) => {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isAdding, setIsAdding] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [viewingItem, setViewingItem] = useState<InventoryItem | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [activeTab, setActiveTab] = useState<'available' | 'sold'>('available');
  const [barcodePrintFilter, setBarcodePrintFilter] = useState<BarcodePrintFilter>('ALL');
  const [search, setSearch] = useState('');
  
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const deferredSearch = useDeferredValue(search);
  const importInputRef = useRef<HTMLInputElement>(null);

  const [formData, setFormData] = useState(emptyInventoryForm);

  const canManageInventory = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN;
  const isStaff = user.role === UserRole.STAFF;

  useEffect(() => {
    let mounted = true;
    dataService.getInventory(user.store_id).then(data => {
      if (mounted) {
        const sorted = [...data].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setItems(sorted);
      }
    });
    const unsubscribe = subscribeToInventory(user.store_id, (data) => {
      if (mounted) {
        const sorted = [...data].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setItems(sorted);
      }
    });
    return () => {
      mounted = false;
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [user.store_id]);

  useEffect(() => {
    if (setBackAction) {
      if (isAdding || editingItem) setBackAction(() => () => { setIsAdding(false); setEditingItem(null); });
      else if (viewingItem) setBackAction(() => () => setViewingItem(null));
      else if (isScanning) setBackAction(() => () => setIsScanning(false));
      else setBackAction(null);
    }
  }, [isAdding, editingItem, viewingItem, isScanning, setBackAction]);

  const filteredItems = useMemo(() => items.filter(i => {
    const matchesTab = activeTab === 'available' ? i.status === 'AVAILABLE' : i.status === 'SOLD';
    const matchesSearch = i.productName.toLowerCase().includes(deferredSearch.toLowerCase()) ||
                          i.brand.toLowerCase().includes(deferredSearch.toLowerCase()) ||
                          (i.modelNo || '').toLowerCase().includes(deferredSearch.toLowerCase()) ||
                          (i.colourCode || '').toLowerCase().includes(deferredSearch.toLowerCase()) ||
                          i.barcodeValue.includes(deferredSearch);
    let matchesDate = true;
    if (startDate) matchesDate = matchesDate && new Date(i.createdAt) >= new Date(startDate);
    if (endDate) {
      const eDate = new Date(endDate);
      eDate.setHours(23, 59, 59);
      matchesDate = matchesDate && new Date(i.createdAt) <= eDate;
    }
    const matchesBarcodePrint = barcodePrintFilter === 'ALL'
      || (barcodePrintFilter === 'PENDING' ? !i.barcodePrintedAt : !!i.barcodePrintedAt);
    return matchesTab && matchesSearch && matchesDate && matchesBarcodePrint;
  }), [items, activeTab, barcodePrintFilter, deferredSearch, startDate, endDate]);

  const handleSelectAll = () => {
    if (selectedIds.size === filteredItems.length && filteredItems.length > 0) setSelectedIds(new Set());
    else setSelectedIds(new Set(filteredItems.map(i => i.id)));
  };

  const toggleSelect = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const performDirectPrint = (printItems: InventoryItem[]) => {
    setIsPrinting(true);
    const printWindow = window.open('', '_blank', 'width=1200,height=300');
    if (!printWindow) {
      alert("Popup blocked. Please allow popups to print labels.");
      setIsPrinting(false);
      return;
    }

    const styles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))
      .map(node => node.outerHTML)
      .join('\n');

    printWindow.document.write(`
      <html>
        <head>
          <title>OPTILLIO LABEL PRINT</title>
          ${styles}
          <style>
            @page { size: 60mm 11mm; margin: 0; }
            /* The document contains one 60 x 11 mm page per selected label.
               A fixed body height clips every label after the first one. */
            html, body { margin: 0; padding: 0; width: 60mm; min-width: 60mm; min-height: 11mm; height: auto; overflow: visible; }
            #print-root, .print-container-wrapper { width: 60mm; height: auto; overflow: visible; }
            .print-container { width: 60mm; height: 11mm; position: relative; overflow: hidden; break-after: page; page-break-after: always; }
            @media print {
              html, body { width: 60mm !important; height: auto !important; min-height: 11mm !important; overflow: visible !important; }
              #print-root, .print-container-wrapper { width: 60mm !important; height: auto !important; overflow: visible !important; }
              .print-container { width: 60mm !important; height: 11mm !important; }
            }
          </style>
        </head>
        <body>
          <div id="print-root"></div>
        </body>
      </html>
    `);
    printWindow.document.close();

    const root = createRoot(printWindow.document.getElementById('print-root')!);
    root.render(
      <div className="print-container-wrapper">
        {printItems.map(item => (
          <div key={item.id} className="print-container">
            <BarcodeLabel item={item} />
          </div>
        ))}
      </div>
    );

    setTimeout(() => {
      printWindow.focus();
      printWindow.print();
      // Browsers do not expose a dependable "printer completed" event. Mark
      // labels when they are sent to the print dialog; they can still be
      // printed again from the Printed filter whenever needed.
      void dataService.markBarcodeLabelsPrinted(printItems.map(item => item.id))
        .then(updated => {
          const byId = new Map(updated.map(item => [item.id, item]));
          setItems(current => current.map(item => byId.get(item.id) || item));
          setSelectedIds(new Set());
        })
        .catch(error => {
          console.error('Could not mark barcode labels as printed:', error);
          alert('Labels were opened for printing, but their completed status could not be saved. Please try again after applying the latest database migration.');
        });
      setIsPrinting(false);
    }, 800);
  };

  const handlePrintSelected = () => {
    const itemsToPrint = items.filter(i => selectedIds.has(i.id));
    if (itemsToPrint.length === 0) return;
    performDirectPrint(itemsToPrint);
  };

  const selectBarcodePrintFilter = (filter: BarcodePrintFilter) => {
    setBarcodePrintFilter(filter);
    // Keep bulk-selection unambiguous when moving between Pending and Printed.
    setSelectedIds(new Set());
  };

  const handleExportSpreadsheet = async () => {
    if (items.length === 0) return;
    setIsExporting(true);
    const headers = ["Barcode ID", "Product Name", "Brand", "Model No.", "Colour Code", "Category", "MRP (Rs.)", "Cost (Rs.)", "Status", "Created At"];
    let html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><style>table { border-collapse: collapse; } th { background-color: #f1f5f9; font-weight: bold; border: 1px solid #cbd5e1; padding: 10px; text-align: left; text-transform: uppercase; font-size: 12px; } td { border: 1px solid #cbd5e1; padding: 10px; vertical-align: middle; font-size: 11px; }</style></head><body><table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>`;
    for (const item of filteredItems) {
      html += `<tr><td>${item.barcodeValue}</td><td>${item.productName}</td><td>${item.brand}</td><td>${item.modelNo || ''}</td><td>${item.colourCode || ''}</td><td>${item.category}</td><td>${item.sellingPrice}</td><td>${item.costPrice}</td><td>${item.status}</td><td>${new Date(item.createdAt).toLocaleString()}</td></tr>`;
    }
    html += `</tbody></table></body></html>`;
    const blob = new Blob([html], { type: 'application/vnd.ms-excel' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `OPTILLIO_Catalog_Export_${new Date().toISOString().split('T')[0]}.xls`;
    link.click();
    setIsExporting(false);
  };

  const downloadImportTemplate = () => {
    const sheet = XLSX.utils.json_to_sheet([
      {
        'Product Name': 'Example Frame',
        Brand: 'Example Brand',
        'Model No.': 'MODEL-001',
        'Colour Code': 'Black',
        Category: 'Frame',
        'Cost Price': 1200,
        MRP: 2499
      }
    ], { header: IMPORT_TEMPLATE_COLUMNS });
    sheet['!cols'] = [
      { wch: 28 }, { wch: 20 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 14 }, { wch: 14 }
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Inventory Import');
    XLSX.writeFile(workbook, 'OPTILLIO_Inventory_Import_Template.xlsx', { compression: true });
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Allow the same file to be selected again after a failed validation.
    event.target.value = '';
    if (!file || isImporting) return;
    if (!canManageInventory) {
      alert('Unauthorized: Only Admins can import stock.');
      return;
    }

    setIsImporting(true);
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const firstSheet = workbook.SheetNames[0];
      if (!firstSheet) throw new Error('The workbook does not contain a worksheet.');
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[firstSheet], { defval: '' })
        .filter(row => Object.values(row).some(value => String(value ?? '').trim() !== ''));
      if (!rows.length) throw new Error('The worksheet does not contain any inventory rows.');
      if (rows.length > 5000) throw new Error('Import up to 5,000 rows at a time. Split larger files into smaller batches.');

      const errors: string[] = [];
      const entries = rows.map((row, index) => {
        const reportDetails = Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value === '' ? null : value as string | number | boolean]));
        const productName = String(readImportCell(row, ['productname', 'product', 'name', 'description']) || '').trim();
        const brand = String(readImportCell(row, ['brand', 'company']) || '').trim();
        const modelNo = String(readImportCell(row, ['modelno', 'modelnumber', 'model', 'productcode']) || '').trim();
        const colourCode = String(readImportCell(row, ['colourcode', 'colorcode', 'colour', 'color']) || '').trim();
        const categoryValue = readImportCell(row, ['category', 'producttype']);
        const category = normalizeImportCategory(categoryValue);
        const costPrice = importAmount(readImportCell(row, ['costprice', 'cost', 'purchasecost', 'purchaseprice']));
        const sellingPrice = importAmount(readImportCell(row, ['mrp', 'sellingprice', 'price', 'retailprice']));
        const rawBarcode = String(readImportCell(row, ['barcode', 'barcodevalue']) || '').trim().replace(/^'/, '');
        const rowNumber = index + 2;

        if (!productName) errors.push(`Row ${rowNumber}: Product Name is required.`);
        if (!brand) errors.push(`Row ${rowNumber}: Brand is required.`);
        if (!category) errors.push(`Row ${rowNumber}: use a valid Category (for example, Frame, Lens, or Sunglass/Sunglasses).`);
        if (sellingPrice <= 0) errors.push(`Row ${rowNumber}: MRP must be greater than zero.`);
        if (costPrice < 0) errors.push(`Row ${rowNumber}: Cost Price cannot be negative.`);

        return { productName, brand, modelNo, colourCode, category: category || 'Frame', costPrice, sellingPrice, barcodeValue: rawBarcode, reportDetails };
      });

      if (errors.length) {
        const shown = errors.slice(0, 8).join('\n');
        const remainder = errors.length > 8 ? `\n…plus ${errors.length - 8} more issue(s).` : '';
        throw new Error(`Nothing was imported. Fix these spreadsheet entries:\n${shown}${remainder}`);
      }
      if (!confirm(`Add ${entries.length} inventory item${entries.length === 1 ? '' : 's'} from this spreadsheet?`)) return;

      const created = await dataService.addInventoryItems(user.store_id, entries, user.user_id);
      setItems(previous => [...created, ...previous]);
      alert(`${created.length} inventory item${created.length === 1 ? '' : 's'} imported successfully.`);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'The spreadsheet could not be imported.');
    } finally {
      setIsImporting(false);
    }
  };

  const startEditingItem = (item: InventoryItem) => {
    if (!canManageInventory) return;
    setViewingItem(null);
    setEditingItem(item);
    setIsAdding(true);
    setFormData({
      productName: item.productName || '',
      brand: item.brand || '',
      modelNo: item.modelNo || '',
      colourCode: item.colourCode || '',
      category: item.category,
      costPrice: Number(item.costPrice) || 0,
      sellingPrice: Number(item.sellingPrice) || 0
    });
  };

  const handleDeleteItem = async (item: InventoryItem) => {
    if (!canManageInventory) return;
    const confirmed = confirm(`Delete “${item.productName}”? It will be removed from the inventory list but retained in the audit record.`);
    if (!confirmed) return;
    try {
      const result = await dataService.deleteInventoryItem(item.id);
      if (!result?.success) throw new Error(result?.message || 'Delete failed.');
      setItems(previous => previous.filter(entry => entry.id !== item.id));
      setSelectedIds(previous => {
        const next = new Set(previous);
        next.delete(item.id);
        return next;
      });
      if (viewingItem?.id === item.id) setViewingItem(null);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'The inventory entry could not be deleted.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageInventory) {
      alert("Unauthorized: Only Admins can enroll stock.");
      return;
    }
    
    setIsSubmitting(true);
    try {
      if (editingItem) {
        const res = await dataService.updateInventoryItem(editingItem.id, formData);
        if (!res.success) { 
          alert(res.message); 
          return; 
        }
      } else {
        await dataService.addInventoryItem(user.store_id, formData, user.user_id);
      }
      setIsAdding(false);
      setEditingItem(null);
      setFormData(emptyInventoryForm());
    } catch (err: any) {
      alert("Sync failed. Check connection.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-24 md:pb-0">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="space-y-1">
          <h2 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight italic uppercase">Stock Registry</h2>
          <p className="text-slate-500 font-bold uppercase tracking-widest text-[9px] md:text-[10px]">Thermal Label & Inventory Control</p>
        </div>
        <div className="flex flex-wrap gap-2 w-full md:w-auto">
          {canManageInventory && (
            <>
              <input ref={importInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleImportFile} />
              <button onClick={downloadImportTemplate} className="flex-1 md:flex-none px-4 py-3 md:px-5 md:py-3 bg-white border border-indigo-200 text-indigo-700 rounded-2xl font-black text-[9px] md:text-[10px] uppercase tracking-widest shadow-sm hover:bg-indigo-50 transition-all italic">
                Excel Template
              </button>
              <button onClick={() => importInputRef.current?.click()} disabled={isImporting} className="flex-1 md:flex-none px-4 py-3 md:px-5 md:py-3 bg-indigo-600 text-white rounded-2xl font-black text-[9px] md:text-[10px] uppercase tracking-widest shadow-lg shadow-indigo-100 hover:bg-indigo-700 transition-all italic disabled:opacity-50">
                {isImporting ? 'Importing...' : 'Import Excel'}
              </button>
            </>
          )}
          <button onClick={handleExportSpreadsheet} disabled={isExporting} className="flex-1 md:flex-none px-4 py-3 md:px-6 md:py-3 bg-white border border-slate-200 text-slate-900 rounded-2xl font-black text-[9px] md:text-[10px] uppercase tracking-widest shadow-sm hover:bg-slate-50 transition-all italic flex items-center justify-center gap-2 disabled:opacity-50">
            {isExporting ? '...' : 'Export XLS'}
          </button>
          {selectedIds.size > 0 && (
            <button onClick={handlePrintSelected} className="flex-1 md:flex-none px-4 py-3 md:px-6 md:py-3 bg-emerald-600 text-white rounded-2xl font-black text-[9px] md:text-[10px] uppercase tracking-widest shadow-xl shadow-emerald-100 flex items-center justify-center gap-2 hover:bg-emerald-700 transition-all italic">
              Print ({selectedIds.size})
            </button>
          )}
          {canManageInventory && (
            <button onClick={() => { setIsAdding(true); setEditingItem(null); setFormData(emptyInventoryForm()); }} className="flex-1 md:flex-none px-4 py-3 md:px-6 md:py-3 bg-slate-900 text-white rounded-2xl font-black text-[9px] md:text-[10px] uppercase tracking-widest shadow-xl shadow-slate-200 flex items-center justify-center gap-2 hover:bg-indigo-600 transition-all italic"><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 6v6m0 0v6m0-6h6m-6 0H6" /></svg>Add Entry</button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 bg-white p-5 md:p-6 rounded-[32px] border border-slate-200 shadow-sm">
        <div className="sm:col-span-2">
          <label className="text-[9px] font-black uppercase text-slate-400 ml-1 italic">Quick Search</label>
          <input type="text" placeholder="Search product..." className="w-full mt-1 p-3 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-100 transition-all" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div>
          <label className="text-[9px] font-black uppercase text-slate-400 ml-1 italic">From Date</label>
          <input type="date" className="w-full mt-1 p-3 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold outline-none" value={startDate} onChange={e => setStartDate(e.target.value)} />
        </div>
        <div>
          <label className="text-[9px] font-black uppercase text-slate-400 ml-1 italic">To Date</label>
          <input type="date" className="w-full mt-1 p-3 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold outline-none" value={endDate} onChange={e => setEndDate(e.target.value)} />
        </div>
        <div className="sm:col-span-2 lg:col-span-4">
          <label className="text-[9px] font-black uppercase text-slate-400 ml-1 italic">Barcode Label Status</label>
          <div className="mt-1 flex flex-wrap gap-2">
            {([
              ['ALL', `All labels (${items.length})`],
              ['PENDING', `Pending labels (${items.filter(item => !item.barcodePrintedAt).length})`],
              ['PRINTED', `Printed labels (${items.filter(item => !!item.barcodePrintedAt).length})`],
            ] as Array<[BarcodePrintFilter, string]>).map(([filter, label]) => (
              <button key={filter} onClick={() => selectBarcodePrintFilter(filter)} className={`rounded-xl border px-4 py-2 text-[9px] font-black uppercase tracking-widest italic transition-all ${barcodePrintFilter === filter ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-500 hover:border-indigo-200'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="bg-white rounded-[40px] border border-slate-200 shadow-sm overflow-hidden flex flex-col">
        <div className="flex flex-col sm:flex-row items-center border-b border-slate-100">
          <div className="flex w-full sm:w-auto overflow-x-auto no-scrollbar bg-slate-50/50">
            <button onClick={() => setActiveTab('available')} className={`flex-1 sm:flex-none whitespace-nowrap px-6 md:px-8 py-4 md:py-6 text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] transition-all border-b-2 italic ${activeTab === 'available' ? 'border-indigo-600 text-indigo-600 bg-white' : 'border-transparent text-slate-400'}`}>On-Shelf Stock ({items.filter(i => i.status === 'AVAILABLE').length})</button>
            <button onClick={() => setActiveTab('sold')} className={`flex-1 sm:flex-none whitespace-nowrap px-6 md:px-8 py-4 md:py-6 text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] transition-all border-b-2 italic ${activeTab === 'sold' ? 'border-indigo-600 text-indigo-600 bg-white' : 'border-transparent text-slate-400'}`}>Sales History ({items.filter(i => i.status === 'SOLD').length})</button>
          </div>
        </div>

        <div className="overflow-x-auto -webkit-overflow-scrolling-touch scroll-container no-scrollbar">
          <table className="w-full text-left min-w-[700px]">
            <thead>
              <tr className="text-[10px] font-black text-slate-400 uppercase tracking-widest border-b border-slate-50">
                <th className="px-6 md:px-10 py-6 w-10">
                  <input type="checkbox" className="w-4 h-4 rounded accent-indigo-600 cursor-pointer" checked={selectedIds.size === filteredItems.length && filteredItems.length > 0} onChange={handleSelectAll} />
                </th>
                <th className="px-4 py-6">Product Details</th>
                <th className="px-4 py-6 text-center">Barcode</th>
                {!isStaff && <th className="px-4 py-6">Cost</th>}
                <th className="px-4 py-6">MRP</th>
                <th className="px-6 py-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {filteredItems.map(item => (
                <tr key={item.id} className={`group hover:bg-slate-50/50 transition-colors ${selectedIds.has(item.id) ? 'bg-indigo-50/30' : ''}`}>
                  <td className="px-6 md:px-10 py-6">
                    <input type="checkbox" className="w-4 h-4 rounded accent-indigo-600 cursor-pointer" checked={selectedIds.has(item.id)} onChange={() => toggleSelect(item.id)} />
                  </td>
                  <td className="px-4 py-6 italic font-black text-slate-900 uppercase">
                    <span className="block truncate max-w-[200px]">{item.productName}</span>
                    <div className="text-[9px] text-slate-400 font-bold uppercase mt-1">{item.brand} | {item.modelNo || '—'} | {item.colourCode || '—'} | {item.category}</div>
                  </td>
                  <td className="px-4 py-6 font-mono text-xs text-center text-indigo-500 font-bold">{item.barcodeValue}</td>
                  {!isStaff && <td className="px-4 py-6">Rs. {(item.costPrice ?? 0).toLocaleString()}</td>}
                  <td className="px-4 py-6 font-black italic">Rs. {(item.sellingPrice ?? 0).toLocaleString()}</td>
                  <td className="px-6 py-6 text-right">
                    <div className="flex justify-end gap-2">
                      <button onClick={() => setViewingItem(item)} className="px-3 py-2 md:px-4 md:py-2 bg-slate-900 text-white rounded-xl text-[9px] font-black uppercase italic hover:bg-indigo-600 transition-all shadow-md active:scale-95">Preview</button>
                      {canManageInventory && <button onClick={() => startEditingItem(item)} className="px-3 py-2 bg-indigo-600 text-white rounded-xl text-[9px] font-black uppercase italic hover:bg-indigo-700 transition-all active:scale-95">Edit</button>}
                      {canManageInventory && <button onClick={() => handleDeleteItem(item)} className="px-3 py-2 bg-rose-50 text-rose-700 border border-rose-200 rounded-xl text-[9px] font-black uppercase italic hover:bg-rose-100 transition-all active:scale-95">Delete</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filteredItems.length === 0 && (
            <div className="py-20 text-center text-slate-300 font-black uppercase text-[10px] tracking-[0.3em] italic">No catalog entries found</div>
          )}
        </div>
      </div>

      {viewingItem && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[100] flex items-center justify-center p-4">
          <div className="bg-white rounded-[40px] w-full max-w-[440px] shadow-2xl overflow-hidden animate-in zoom-in duration-300">
            <div className="p-6 md:p-8 border-b border-slate-50 bg-[#1e3a8a] text-white flex justify-between items-center shrink-0">
              <h2 className="text-lg font-black italic uppercase">LABEL SPEC: 60 X 11 MM</h2>
              <button onClick={() => setViewingItem(null)} className="text-white hover:text-blue-200 transition-colors"><svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6" /></svg></button>
            </div>
            <div className="p-8 md:p-10 space-y-6 md:space-y-8 flex flex-col items-center overflow-y-auto max-h-[70dvh] no-scrollbar">
              <div className="border border-slate-200 p-2 bg-white shadow-xl rounded-lg shrink-0">
                <BarcodeLabel item={viewingItem} className="border-none" />
              </div>
              {viewingItem.reportDetails && Object.keys(viewingItem.reportDetails).length > 0 && (
                <section className="w-full space-y-3">
                  <h3 className="border-l-4 border-[#1e3a8a] pl-3 text-[10px] font-black uppercase tracking-widest text-slate-700">Imported report details</h3>
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {Object.entries(viewingItem.reportDetails).filter(([, value]) => value !== null && String(value).trim() !== '').map(([label, value]) => (
                      <div key={label} className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
                        <dt className="text-[8px] font-black uppercase tracking-wider text-slate-500">{label}</dt>
                        <dd className="mt-1 break-words text-xs font-bold text-slate-900">{String(value)}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest italic text-center leading-relaxed">EXACT PHYSICAL SIZE: 60MM X 11MM.<br/>PRINT STARTS 2MM FROM THE LEFT EDGE.</p>
              <button onClick={() => performDirectPrint([viewingItem])} className="w-full py-5 bg-[#1e3a8a] text-white rounded-2xl font-black uppercase italic shadow-2xl hover:bg-slate-900 transition-all active:scale-95">
                {isPrinting ? 'Preparing...' : 'SEND TO THERMAL PRINTER'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isAdding && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md z-[100] flex items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full h-full sm:h-auto sm:rounded-[40px] sm:max-w-lg shadow-2xl overflow-hidden animate-in slide-in-from-bottom-10 duration-500 flex flex-col">
            <div className="p-6 md:p-8 border-b border-slate-50 flex justify-between items-center bg-white shrink-0">
              <h2 className="text-xl md:text-2xl font-black text-slate-900 uppercase italic">{editingItem ? 'Edit Stock Entry' : 'Stock Enrollment'}</h2>
              <button onClick={() => { setIsAdding(false); setEditingItem(null); setFormData(emptyInventoryForm()); }} className="text-slate-400 hover:text-red-500 transition-colors p-2"><svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6" /></svg></button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 md:p-10 space-y-5 md:space-y-6 overflow-y-auto">
              <div className="space-y-1"><label className="text-[10px] font-black text-slate-500 uppercase ml-1 italic">Product Name</label><input required className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl font-black italic focus:ring-2 focus:ring-indigo-100 outline-none transition-all" value={formData.productName} onChange={e => setFormData({...formData, productName: e.target.value})} /></div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1"><label className="text-[10px] font-black text-slate-500 uppercase ml-1 italic">Brand</label><input required className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl font-black italic focus:ring-2 focus:ring-indigo-100 outline-none transition-all" value={formData.brand} onChange={e => setFormData({...formData, brand: e.target.value})} /></div>
                <div className="space-y-1"><label className="text-[10px] font-black text-slate-500 uppercase ml-1 italic">Model No.</label><input required className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl font-black italic focus:ring-2 focus:ring-indigo-100 outline-none transition-all" value={formData.modelNo} onChange={e => setFormData({...formData, modelNo: e.target.value})} /></div>
                <div className="space-y-1"><label className="text-[10px] font-black text-slate-500 uppercase ml-1 italic">Colour Code</label><input required className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl font-black italic focus:ring-2 focus:ring-indigo-100 outline-none transition-all" value={formData.colourCode} onChange={e => setFormData({...formData, colourCode: e.target.value})} /></div>
                <div className="space-y-1"><label className="text-[10px] font-black text-slate-500 uppercase ml-1 italic">Category</label><select className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl font-black italic focus:ring-2 focus:ring-indigo-100 outline-none transition-all" value={formData.category} onChange={e => setFormData({...formData, category: e.target.value as InventoryCategory})}><option value="Frame">Frame</option><option value="Lens">Lens</option><option value="Sunglass Lens">Sunglass Lens</option><option value="Sunglasses">Sunglasses</option><option value="Contact Lens">Contact Lens</option><option value="Accessory">Accessory</option><option value="Solution">Solution</option></select></div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1"><label className="text-[10px] font-black text-slate-500 uppercase ml-1 italic">Purchase Cost (Rs.)</label><input type="number" className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl font-black italic focus:ring-2 focus:ring-indigo-100 outline-none transition-all" value={formData.costPrice || ''} onChange={e => setFormData({...formData, costPrice: Number(e.target.value)})} /></div>
                <div className="space-y-1"><label className="text-[10px] font-black text-slate-500 uppercase ml-1 italic">MRP (Rs.)</label><input type="number" required className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl font-black italic focus:ring-2 focus:ring-indigo-100 outline-none transition-all" value={formData.sellingPrice || ''} onChange={e => setFormData({...formData, sellingPrice: Number(e.target.value)})} /></div>
              </div>
              <button 
                type="submit" 
                disabled={isSubmitting}
                className="w-full py-5 mt-4 bg-[#1e3a8a] text-white rounded-3xl font-black uppercase italic shadow-2xl shadow-indigo-100 hover:bg-indigo-600 transition-all active:scale-95 disabled:opacity-50"
              >
                {isSubmitting ? 'Syncing...' : (editingItem ? 'Save Changes' : 'Confirm Entry')}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
