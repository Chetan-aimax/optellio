
/**
 * OPTILLIO PDF Generation Utility
 * Optimized for Enterprise Records & Single Page Captures
 */

export async function generateInvoicePDF(elementId: string, pageFormat: 'a4' | 'a5' | 'a6' | 'a7' = 'a4') {
  const element = document.getElementById(elementId);
  if (!element) throw new Error(`Document root "${elementId}" not found in DOM.`);

  // Ensure fonts and images are fully loaded before capture
  try {
    await (document as any).fonts?.ready;
  } catch {
    // Ignore font readiness errors
  }
  const images = Array.from(element.querySelectorAll('img')) as HTMLImageElement[];
  if (images.length > 0) {
    await Promise.all(images.map(img => (
      img.complete
        ? Promise.resolve()
        : new Promise(resolve => {
            img.onload = () => resolve(null);
            img.onerror = () => resolve(null);
          })
    )));
  }
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  const rect = element.getBoundingClientRect();
  const targetWidth = Math.max(element.scrollWidth, Math.round(rect.width));
  const targetHeight = Math.max(element.scrollHeight, Math.round(rect.height));

  const canvas = await (window as any).html2canvas(element, {
    scale: 4,
    width: targetWidth,
    height: targetHeight,
    useCORS: true,
    letterRendering: true,
    logging: false,
    // Force a stable "desktop-ish" viewport so Tailwind `md:` styles match admin preview
    // while still capturing the full element dimensions.
    windowWidth: Math.max(targetWidth, 1024),
    windowHeight: Math.max(targetHeight, 768),
    backgroundColor: '#ffffff',
    removeContainer: true
  });

  const imgData = canvas.toDataURL('image/jpeg', 1.0);
  
  const { jsPDF } = (window as any).jspdf;
  const pdf = new jsPDF({
    unit: 'px',
    format: [794, 1123],
    orientation: 'portrait',
  });

  // Fit the complete capture inside A4. The previous fixed 794 x 1123 image
  // size cut off content that extended past the template's nominal page
  // height, particularly on invoices with multiple GST rows.
  const pageWidth = 794;
  const pageHeight = 1123;
  const imageScale = Math.min(pageWidth / canvas.width, pageHeight / canvas.height);
  const imageWidth = canvas.width * imageScale;
  const imageHeight = canvas.height * imageScale;
  const imageX = (pageWidth - imageWidth) / 2;

  pdf.addImage(imgData, 'JPEG', imageX, 0, imageWidth, imageHeight, undefined, 'FAST');

  return pdf;
}
