import React, { useEffect, useRef } from 'react';
import { InventoryItem } from '../types';

interface BarcodeLabelProps {
  item: InventoryItem;
  className?: string;
}

const BarcodeLabel: React.FC<BarcodeLabelProps> = ({ item, className = "" }) => {
  const barcodeRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (barcodeRef.current && (window as any).JsBarcode) {
      try {
        (window as any).JsBarcode(barcodeRef.current, item.barcodeValue, {
          format: "CODE128",
          lineColor: "#000",
          width: 0.9,
          height: 17,
          displayValue: false,
          margin: 0,
          background: "transparent"
        });
      } catch (err) {
        console.error("JsBarcode failed:", err);
      }
    }
  }, [item.barcodeValue]);

  return (
    <div
      className={`optillio-sticker-print-mode bg-white overflow-hidden box-border ${className}`}
      style={{
        width: '60mm',
        height: '11mm',
        minWidth: '60mm',
        minHeight: '11mm',
        maxWidth: '60mm',
        maxHeight: '11mm',
        padding: '0.4mm 0 0.4mm 1.5mm',
        margin: '0',
        display: 'flex',
        flexDirection: 'row'
      }}
    >
      <div
        className="text-black uppercase overflow-hidden"
        style={{
          width: '50%',
          height: '100%',
          paddingRight: '1mm',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-evenly',
          minWidth: 0
        }}
      >
        <p className="whitespace-nowrap overflow-hidden text-ellipsis" style={{ fontSize: '5.2pt', fontWeight: 800, lineHeight: 1 }}>Brand: {item.brand || '--'}</p>
        <p className="whitespace-nowrap overflow-hidden text-ellipsis" style={{ fontSize: '5.2pt', fontWeight: 800, lineHeight: 1 }}>Model No: {item.modelNo || '--'}</p>
        <p className="whitespace-nowrap overflow-hidden text-ellipsis" style={{ fontSize: '5.2pt', fontWeight: 800, lineHeight: 1 }}>Colour Code: {item.colourCode || '--'}</p>
      </div>

      <div
        className="text-black overflow-hidden"
        style={{
          width: '50%',
          height: '100%',
          borderLeft: '0.15mm solid #000',
          paddingLeft: '1mm',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          justifyContent: 'center',
          minWidth: 0
        }}
      >
        <svg ref={barcodeRef} style={{ width: '27.5mm', height: '5.2mm', maxWidth: '100%' }}></svg>
        <p className="font-bold text-black font-mono tracking-tighter whitespace-nowrap overflow-hidden" style={{ fontSize: '4pt', lineHeight: 1 }}>
          {item.barcodeValue}
        </p>
        <p className="text-black uppercase whitespace-nowrap" style={{ marginTop: '0.35mm', fontSize: '5.5pt', fontWeight: 900, lineHeight: 1 }}>
          MRP: Rs. {(item.sellingPrice ?? 0).toLocaleString()}
        </p>
      </div>
    </div>
  );
};

export default BarcodeLabel;
