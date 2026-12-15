import { Order, Payment, PaymentRequest, User } from '../types';

type CreatePaymentLinkResponse = { paymentRequest: PaymentRequest; message?: string };

// Gateway secrets stay in the server-side endpoint; the browser only sends an order request.
export async function createPaymentLink(order: Order, user: User, amount: number, paymentType: Payment['type']): Promise<CreatePaymentLinkResponse> {
  const response = await fetch('/api/payment-link', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: order.id, amount, paymentType, createdBy: user.name, createdByUserId: user.user_id }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || 'Could not create a payment link.');
  return data;
}
