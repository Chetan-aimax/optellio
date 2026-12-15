const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const bytesToHex = (bytes) => Array.from(new Uint8Array(bytes)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
const constantTimeEqual = (left, right) => {
  if (!left || !right || left.length !== right.length) return false;
  let mismatch = 0; for (let i = 0; i < left.length; i += 1) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
};
const sign = async (secret, value) => bytesToHex(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), new TextEncoder().encode(value)));
const supabase = async (env, path, options = {}) => {
  const url = String(env.SUPABASE_URL || '').replace(/\/$/, ''); const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase server credentials are not configured.');
  const response = await fetch(`${url}/rest/v1/${path}`, { ...options, headers: { apikey: key, Authorization: `Bearer ${key}`, ...(options.headers || {}) } });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message || 'Supabase request failed.');
  return data;
};

export async function onRequestPost(context) {
  const { request, env } = context;
  try {
    const rawBody = await request.text();
    const signature = String(request.headers.get('x-gateway-signature') || '').replace(/^sha256=/, '');
    const v2Signature = String(request.headers.get('x-gateway-signature-v2') || '').replace(/^sha256=/, '');
    const timestamp = request.headers.get('x-gateway-timestamp') || '';
    const secret = env.YOUPI_WEBHOOK_SECRET;
    if (!secret) return json({ error: 'Webhook secret is not configured.' }, 503);
    const expected = await sign(secret, rawBody);
    const expectedV2 = timestamp ? await sign(secret, `${timestamp}.${rawBody}`) : '';
    if (!constantTimeEqual(expected, signature) && !constantTimeEqual(expectedV2, v2Signature)) return json({ error: 'Invalid gateway signature.' }, 401);

    const event = JSON.parse(rawBody);
    const gatewayOrderId = String(event?.orderId || '');
    const matched = gatewayOrderId.match(/^(OPT-ORD-[^_]+)__UPI__(ADVANCE|BALANCE)__([0-9]+)$/);
    if (!matched) return json({ received: true, ignored: true });
    const [, orderNumber, paymentType, paise] = matched;
    const orders = await supabase(env, `orders?ordernumber=eq.${encodeURIComponent(orderNumber)}&select=id,ordernumber,storeid,customername,customerphone,createdby,createdbyuserid,billing`);
    const order = orders?.[0];
    if (!order) return json({ error: 'Associated OPTILLIO order was not found.' }, 404);
    const billing = order.billing || {};
    const requestInfo = billing.paymentRequest || {};
    const status = ['SUCCESS', 'FAILED', 'EXPIRED', 'CANCELLED'].includes(event?.event) ? event.event : 'PENDING';
    const amount = Number(paise) / 100;
    const paymentId = String(event?.paymentId || requestInfo.paymentId || '');
    let payments = Array.isArray(billing.payments) ? billing.payments : [];
    if (status === 'SUCCESS' && !payments.some((payment) => payment?.id === `YOUPI-${paymentId}`)) {
      payments = [...payments, { id: `YOUPI-${paymentId}`, amount, mode: 'UPI', type: paymentType, timestamp: new Date().toISOString() }];
    }
    const advancePayments = payments.filter((payment) => payment?.type === 'ADVANCE').reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    const otherPayments = payments.filter((payment) => payment?.type !== 'ADVANCE').reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    const legacyAdvance = advancePayments > 0 ? 0 : (Number(billing.advance) || 0);
    const nextBilling = {
      ...billing,
      payments,
      balance: Math.max(0, (Number(billing.total) || 0) - advancePayments - otherPayments - legacyAdvance),
      paymentRequest: { ...requestInfo, provider: 'YOUPI', gatewayOrderId, paymentId, amount, paymentType, status, completedAt: status === 'SUCCESS' ? new Date().toISOString() : requestInfo.completedAt, utr: event?.utr || requestInfo.utr },
    };
    await supabase(env, `orders?id=eq.${encodeURIComponent(order.id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ billing: nextBilling }) });
    return json({ received: true });
  } catch (error) {
    console.error('YOUPI webhook error', error);
    return json({ error: error?.message || 'Webhook processing failed.' }, 500);
  }
}
