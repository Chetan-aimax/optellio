const configuredUpiId = String(import.meta.env.VITE_UPI_ID || '').trim();
const configuredQrUrl = String(import.meta.env.VITE_UPI_QR_URL || '').trim();

// Prefer the explicitly configured QR image, but still produce a working QR
// when only VITE_UPI_ID is provided in .env.
export const UPI_ID = configuredUpiId;
export const UPI_QR_URL = configuredQrUrl || (configuredUpiId
  ? `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(`upi://pay?pa=${configuredUpiId}&pn=OPTILLIO`)}`
  : '/optillio-upi-qr.svg');
