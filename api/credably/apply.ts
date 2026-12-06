import crypto from 'node:crypto';

const FIREBASE_PROJECT_ID = 'izzy-power-electronics-hub';
const CREDABLY_API_ORIGIN = 'https://api.credably.ng';
const CREDABLY_CUSTOMER_PORTAL = 'https://customer.credably.ng';

let cachedCerts: { keys: Record<string, string>; expiresAt: number } | null = null;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && now < cachedCerts.expiresAt) return cachedCerts.keys;
  const response = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
  if (!response.ok) throw new Error('Unable to verify Firebase sign-in token.');
  const cacheControl = response.headers.get('cache-control') || '';
  const maxAge = Number(cacheControl.match(/max-age=(\d+)/)?.[1] || 3600);
  const keys = await response.json() as Record<string, string>;
  cachedCerts = { keys, expiresAt: now + maxAge * 1000 };
  return keys;
}

function decodeBase64Url(value: string): Buffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4;
  return Buffer.from(padding ? normalized + '='.repeat(4 - padding) : normalized, 'base64');
}

async function verifyFirebaseUser(req: any): Promise<{ uid: string; email: string }> {
  const authHeader = String(req.headers?.authorization || '');
  if (!authHeader.startsWith('Bearer ')) throw new Error('Please sign in again before applying.');
  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid sign-in token.');
  const header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8'));
  const payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8'));
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Invalid sign-in token.');
  const certs = await getFirebasePublicCerts();
  const cert = certs[header.kid];
  if (!cert) throw new Error('Unable to verify sign-in token.');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parts[0] + '.' + parts[1]);
  verifier.end();
  if (!verifier.verify(cert, decodeBase64Url(parts[2]))) throw new Error('Invalid sign-in token signature.');
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID || payload.iss !== 'https://securetoken.google.com/' + FIREBASE_PROJECT_ID ||
      !payload.sub || payload.exp < now) throw new Error('Your sign-in session is invalid or expired.');
  return { uid: String(payload.sub), email: String(payload.email || '') };
}

function findStringDeep(value: unknown, keys: string[]): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const candidate = record[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  for (const candidate of Object.values(record)) {
    const found = findStringDeep(candidate, keys);
    if (found) return found;
  }
  return undefined;
}

function findBooleanDeep(value: unknown, keys: string[]): boolean | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    if (typeof record[key] === 'boolean') return record[key] as boolean;
  }
  for (const candidate of Object.values(record)) {
    const found = findBooleanDeep(candidate, keys);
    if (found !== undefined) return found;
  }
  return undefined;
}

function findArrayDeep(value: unknown): Array<Record<string, unknown>> | undefined {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object');
  }
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ['data', 'items', 'results', 'products', 'customers']) {
    if (Array.isArray(record[key])) {
      return (record[key] as unknown[]).filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object');
    }
  }
  for (const candidate of Object.values(record)) {
    const found = findArrayDeep(candidate);
    if (found) return found;
  }
  return undefined;
}

function normalizeNigeriaPhone(input: string): string {
  const digits = String(input || '').replace(/\D/g, '');
  let normalized = digits;
  if (digits.startsWith('0') && digits.length === 11) normalized = '234' + digits.slice(1);
  else if (digits.startsWith('234')) normalized = digits;
  else if (digits.length === 10) normalized = '234' + digits;
  if (!/^234[789][01]\d{8}$/.test(normalized)) {
    throw new Error('Enter a valid Nigerian mobile number, for example 08012345678 or +2348012345678.');
  }
  return '+' + normalized;
}

function idempotencyKey(uid: string, applicationRef: string, action: string): string {
  return crypto.createHash('sha256').update('izzy-power:' + uid + ':' + applicationRef + ':' + action).digest('hex');
}

async function credablyRequest(
  pathName: string,
  apiKey: string,
  options: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; idempotencyKey?: string } = {}
): Promise<{ status: number; data: any }> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {
    Authorization: 'Bearer ' + apiKey,
    Accept: 'application/json',
  };
  if (method === 'POST') headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  const response = await fetch(new URL('/v1' + pathName, CREDABLY_API_ORIGIN), {
    method,
    headers,
    ...(method === 'POST' ? { body: JSON.stringify(options.body || {}) } : {}),
  });
  const raw = await response.text();
  let data: any = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: raw.slice(0, 300) }; }
  if (!response.ok) {
    const message = data?.message || data?.error || 'Credably request failed (' + response.status + ')';
    const error = new Error(Array.isArray(message) ? message.join('; ') : String(message)) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return { status: response.status, data };
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  // Luxe integration uses CREDIBLY_API_KEY. Neo's existing Vercel variable
  // was entered as CREDABLY_API_KEY, so accept both spellings without asking
  // the merchant to recreate or expose the secret.
  const apiKey = process.env.CREDABLY_API_KEY || process.env.CREDIBLY_API_KEY;
  if (!apiKey) return res.status(503).json({ success: false, error: 'Credably API key is missing from the production environment.' });

  try {
    const user = await verifyFirebaseUser(req);
    const body = req.body || {};
    const customerName = String(body.customerName || '').trim();
    const customerEmail = String(body.customerEmail || user.email || '').trim();
    const customerPhone = normalizeNigeriaPhone(String(body.customerPhone || ''));
    const productId = String(body.productId || '').trim();
    const productName = String(body.productName || '').trim();
    const price = Number(body.productPrice);
    const quantity = Number(body.quantity || 1);

    if (!customerName || !customerEmail || !customerPhone || !productId || !productName ||
        !Number.isFinite(price) || price <= 0 || quantity !== 1 ||
        !/^\+?[1-9]\d{7,14}$/.test(customerPhone.replace(/\s/g, ''))) {
      return res.status(400).json({ success: false, error: 'Please provide valid customer contact details and one product unit for Credably financing.' });
    }

    const appRef = String(body.applicationNumber || ('NTG_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex')));
    const catalogResponse = await credablyRequest('/products?page=1&limit=100', apiKey);
    let products = findArrayDeep(catalogResponse.data) || [];
    const localName = productName.toLowerCase();
    const match = products.find(product => {
      const sku = String(product.sku || product.SKU || product.externalId || product.externalReference || '').trim();
      const name = String(product.name || product.title || product.productName || '').trim().toLowerCase();
      return sku === productId || name === localName;
    });
    let credablyProductId = match ? findStringDeep(match, ['id', 'productId']) : undefined;

    if (!credablyProductId) {
      const created = await credablyRequest('/products', apiKey, {
        method: 'POST',
        idempotencyKey: idempotencyKey('catalog', productId, 'product-create'),
        body: {
          name: productName,
          description: productName,
          brand: String(body.brand || 'Izzy Power Electronics Hub'),
          category: 'ELECTRONICS',
          sku: productId,
          price,
          stockQuantity: 1,
        },
      });
      credablyProductId = findStringDeep(created.data, ['productId', 'id']);
      if (!credablyProductId) {
        const refreshed = await credablyRequest('/products?page=1&limit=100', apiKey);
        products = findArrayDeep(refreshed.data) || [];
        const createdMatch = products.find(product => {
          const sku = String(product.sku || product.SKU || product.externalId || product.externalReference || '').trim();
          const name = String(product.name || product.title || product.productName || '').trim().toLowerCase();
          return sku === productId || name === localName;
        });
        credablyProductId = createdMatch ? findStringDeep(createdMatch, ['id', 'productId']) : undefined;
      }
      if (!credablyProductId) throw new Error('Credably did not return a product ID. No financing application was submitted.');
    }

    let lookupData: any = null;
    try {
      const lookup = await credablyRequest('/customers/lookup', apiKey, {
        method: 'POST',
        idempotencyKey: idempotencyKey(user.uid, appRef, 'customer-lookup'),
        body: { phone: customerPhone },
      });
      lookupData = lookup.data;
    } catch (lookupError) {
      const message = lookupError instanceof Error ? lookupError.message.toLowerCase() : '';
      const status = Number((lookupError as any)?.status || 0);
      const notFound = status === 404 || message.includes('customer not found') ||
        message.includes('no customer found') || message.includes('no customer has this phone number');
      if (!notFound) throw lookupError;
    }

    let customerId = lookupData ? findStringDeep(lookupData, ['customerId', 'id']) : undefined;
    let readyToApply = lookupData ? findBooleanDeep(lookupData, ['readyToApply', 'canApply']) : undefined;
    let newlyCreated = false;

    if (!customerId) {
      const parts = customerName.split(/\s+/);
      const firstName = parts.shift() || customerName;
      const lastName = parts.join(' ') || firstName;
      const created = await credablyRequest('/customers', apiKey, {
        method: 'POST',
        idempotencyKey: idempotencyKey(user.uid, appRef, 'customer-create'),
        body: { firstName, lastName, email: customerEmail, phone: customerPhone },
      });
      customerId = findStringDeep(created.data, ['customerId', 'id']);
      readyToApply = findBooleanDeep(created.data, ['readyToApply', 'canApply']) ?? false;
      newlyCreated = true;
      if (!customerId) throw new Error('Credably did not return a customer ID after creating the customer profile.');
    }

    if (readyToApply === false) {
      if (!newlyCreated) {
        await credablyRequest('/customers/' + encodeURIComponent(customerId) + '/resend-invite', apiKey, {
          method: 'POST',
          idempotencyKey: idempotencyKey(user.uid, appRef, 'customer-invite'),
        });
      }
      return res.status(200).json({
        success: true,
        status: 'customer_invited',
        applicationId: customerId,
        checkoutUrl: CREDABLY_CUSTOMER_PORTAL,
        message: 'Credably has sent the customer a secure profile invitation. Continue in Credably to complete the application.',
      });
    }

    let started: { status: number; data: any };
    try {
      started = await credablyRequest('/installments', apiKey, {
        method: 'POST',
        idempotencyKey: idempotencyKey(user.uid, appRef, 'installment-start'),
        body: { productId: credablyProductId, downPayment: 0, tenureMonths: 6, customerId },
      });
    } catch (installmentError) {
      const message = installmentError instanceof Error ? installmentError.message : '';
      if (/dateOfBirth/i.test(message)) {
        return res.status(200).json({
          success: true,
          status: 'awaiting_credentials',
          applicationId: customerId,
          checkoutUrl: CREDABLY_CUSTOMER_PORTAL,
          message: 'Credably needs the customer to complete their identity profile in its secure portal. Continue there to finish the application.',
        });
      }
      throw installmentError;
    }

    const installmentId = findStringDeep(started.data, ['installmentId', 'id']);
    const state = String(findStringDeep(started.data, ['state', 'status']) || '').toLowerCase();
    if (!installmentId) throw new Error('Credably did not return an installment ID. No checkout link was created.');

    if (state === 'declined') {
      const reason = findStringDeep(started.data, ['reason', 'declineReason', 'message']) || 'Credably declined this financing request.';
      return res.status(422).json({ success: false, status: 'declined', applicationId: installmentId, error: reason });
    }

    if (state === 'requires_device') {
      const identifier = String(body.deviceIdentifier || '').trim();
      if (!identifier) {
        return res.status(409).json({
          success: false,
          status: 'requires_device',
          applicationId: installmentId,
          error: 'Credably requires the device IMEI or serial number before this application can continue.',
        });
      }
      await credablyRequest('/installments/' + encodeURIComponent(installmentId) + '/device', apiKey, {
        method: 'POST',
        idempotencyKey: idempotencyKey(user.uid, appRef, 'device-verify'),
        body: { identifier },
      });
    }

    const confirmed = await credablyRequest('/installments/' + encodeURIComponent(installmentId) + '/confirm', apiKey, {
      method: 'POST',
      idempotencyKey: idempotencyKey(user.uid, appRef, 'installment-confirm'),
      body: { tenureMonths: 6, paymentInterval: 'WEEKLY' },
    });
    const checkoutUrl = findStringDeep(confirmed.data, ['checkoutUrl', 'checkoutURL', 'checkout_url', 'paymentUrl', 'url']);

    if (!checkoutUrl) {
      const finalState = findStringDeep(confirmed.data, ['state', 'status']) || state || 'pending';
      return res.status(200).json({
        success: false,
        status: finalState,
        applicationId: installmentId,
        error: findStringDeep(confirmed.data, ['message']) || 'Credably has not returned a checkout link yet.',
      });
    }

    const parsedCheckout = new URL(checkoutUrl);
    if (parsedCheckout.protocol !== 'https:' ||
        (parsedCheckout.hostname !== 'credably.ng' && !parsedCheckout.hostname.endsWith('.credably.ng'))) {
      throw new Error('Credably returned a checkout URL outside its trusted domain.');
    }

    return res.status(200).json({
      success: true,
      status: 'submitted',
      applicationId: installmentId,
      checkoutUrl: parsedCheckout.toString(),
      message: 'Credably returned its secure customer checkout link.',
    });
  } catch (error) {
    const providerMessage = error instanceof Error ? error.message : 'Unable to start Credably checkout.';

    // Match the Luxe checkout behaviour: Credably may require the customer
    // to complete their date of birth and identity profile in its own portal.
    // Never fabricate a DOB or ask the merchant storefront to submit one.
    // Handle this validation response globally because it can be returned by
    // customer lookup/creation as well as installment creation.
    if (/dateOfBirth|date of birth|ISO 8601 date/i.test(providerMessage)) {
      return res.status(200).json({
        success: true,
        status: 'awaiting_credentials',
        checkoutUrl: CREDABLY_CUSTOMER_PORTAL,
        message: 'Credably needs the customer to complete their identity profile, including date of birth, in its secure portal. Continue to Credably to complete those details. No financing approval has been assumed.',
      });
    }

    if (/phone|mobile|msisdn/i.test(providerMessage)) {
      return res.status(400).json({
        success: false,
        error: 'Credably could not validate this phone number. Use an active Nigerian mobile number, preferably in 080… or +234… format, and try again.',
      });
    }

    const status = Number((error as any)?.status) || 502;
    return res.status(status >= 400 && status < 600 ? status : 502).json({
      success: false,
      error: providerMessage,
    });
  }
}
