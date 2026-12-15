const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const asMoney = (value) => { const amount = Number(value); return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null; };

const supabaseRequest = async (env, path, options = {}) => {
  const url = String(env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase server credentials are not configured.');
  const response = await fetch(`${url}/rest/v1/${path}`, { ...options, headers: { apikey: key, Authorization: `Bearer ${key}`, ...(options.headers || {}) } });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message || data?.hint || 'Supabase request failed.');
  return data;
};

export async function onRequestPost(context) {
  const { env, request } = context;
  try {
    const body = await request.json();
    const orderId = String(body?.orderId || '').trim();
    const requestedAmount = asMoney(body?.amount);
    const paymentType = body?.paymentType === 'ADVANCE' ? 'ADVANCE' : 'BALANCE';
    if (!orderId || !requestedAmount) return json({ error: 'A valid order and amount are required.' }, 400);
    if (!env.YOUPI_API_BASE_URL || !env.YOUPI_MERCHANT_ID || !env.YOUPI_MERCHANT_KEY) return json({ error: 'YOUPI is not configured on the server.' }, 503);

    const orders = await supabaseRequest(env, `orders?id=eq.${encodeURIComponent(orderId)}&select=id,ordernumber,billing`);
    const order = orders?.[0];
    if (!order) return json({ error: 'Order not found.' }, 404);
    const billing = order.billing || {};
    const payments = Array.isArray(billing.payments) ? billing.payments : [];
    const ledgerPaid = payments.reduce((total, payment) => total + (Number(payment?.amount) || 0), 0);
    const legacyAdvance = payments.some((payment) => payment?.type === 'ADVANCE') ? 0 : (Number(billing.advance) || 0);
    const balance = Math.max(0, (Number(billing.total) || 0) - ledgerPaid - legacyAdvance);
    if (requestedAmount > balance + 0.001) return json({ error: `The requested amount exceeds the outstanding balance of ₹${balance.toFixed(2)}.` }, 400);

    const gatewayOrderId = `${order.ordernumber}__UPI__${paymentType}__${Math.round(requestedAmount * 100)}`;
    const appUrl = new URL(request.url);
    const gateway = await fetch(`${String(env.YOUPI_API_BASE_URL).replace(/\/$/, '')}/api/v1/payments`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-merchant-id': env.YOUPI_MERCHANT_ID, 'x-merchant-key': env.YOUPI_MERCHANT_KEY, 'idempotency-key': gatewayOrderId },
      body: JSON.stringify({ orderId: gatewayOrderId, amount: requestedAmount.toFixed(2), currency: 'INR', returnUrl: `${appUrl.origin}/#/order/${encodeURIComponent(order.ordernumber)}`, metadata: { optillioOrderId: order.id, paymentType } }),
    });
    const gatewayData = await gateway.json().catch(() => ({}));
    if (!gateway.ok || !gatewayData?.checkoutUrl) return json({ error: gatewayData?.error || 'YOUPI could not create the checkout session.' }, gateway.status || 502);
    const paymentRequest = { provider: 'YOUPI', gatewayOrderId, paymentId: String(gatewayData.paymentId || ''), checkoutUrl: gatewayData.checkoutUrl, amount: requestedAmount, paymentType, status: 'PENDING', createdAt: new Date().toISOString(), createdBy: String(body?.createdBy || '').slice(0, 120) };
    await supabaseRequest(env, `orders?id=eq.${encodeURIComponent(order.id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ billing: { ...billing, paymentRequest } }) });
    return json({ paymentRequest, message: 'Payment link is ready.' });
  } catch (error) {
    console.error('YOUPI payment-link error', error);
    return json({ error: error?.message || 'Unable to create payment link.' }, 500);
  }
}
