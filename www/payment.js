// Routemate - Razorpay Standard Web Checkout Integration
// Standard Web Integration with Order Creation & HMAC-SHA256 Signature Verification

const RAZORPAY_CONFIG = {
  // Public Key ID only (Key Secret NEVER reaches client code)
  keyId: (typeof window !== 'undefined' && (window.NEXT_PUBLIC_RAZORPAY_KEY_ID || window.RAZORPAY_KEY_ID)) || 'rzp_live_TpL2XODEcrhI1P',
  currency: 'INR',
  brandName: 'Routemate P2P Ride-Sharing',
  brandColor: '#0052CC',
  logoUrl: 'https://www.routemate.pro/app-logo.png',
  createOrderEndpoint: '/api/create-order',
  verifyPaymentEndpoint: '/api/verify-payment'
};

function normalizeRazorpayContact(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return '9848012345';
}

function buildRazorpayCheckoutOptions({
  orderData,
  name,
  description,
  prefillUser = {},
  notes = {},
  handler,
  ondismiss
}) {
  const currentUser = (typeof window !== 'undefined' && window.state && window.state.currentUser) || {};
  const customerName = String(prefillUser.name || currentUser.name || 'Routemate User').trim() || 'Routemate User';
  const rawEmail = String(prefillUser.email || currentUser.email || '').trim();
  const customerEmail = rawEmail.includes('@') ? rawEmail : 'user@routemate.pro';
  const customerContact = normalizeRazorpayContact(prefillUser.phone || prefillUser.contact || currentUser.phone);

  return {
    key: RAZORPAY_CONFIG.keyId,
    amount: Number(orderData.amount),
    currency: orderData.currency || RAZORPAY_CONFIG.currency || 'INR',
    order_id: orderData.order_id,
    name: name || RAZORPAY_CONFIG.brandName,
    description: description || 'Routemate Payment',
    image: RAZORPAY_CONFIG.logoUrl,
    prefill: {
      name: customerName,
      email: customerEmail,
      contact: customerContact
    },
    method: {
      upi: true,
      qr: true,
      card: true,
      netbanking: true,
      wallet: true
    },
    webview_intent: true,
    config: {
      display: {
        blocks: {
          upi_block: {
            name: 'Pay via UPI (QR / UPI ID / Apps)',
            instruments: [{ method: 'upi' }]
          }
        },
        sequence: ['block.upi_block'],
        preferences: {
          show_default_blocks: true
        }
      }
    },
    notes,
    theme: {
      color: RAZORPAY_CONFIG.brandColor
    },
    handler,
    modal: {
      ondismiss
    }
  };
}

function openRazorpayCheckout(options, onFailure, useToast = true) {
  console.log('💳 [RAZORPAY] Opening Checkout:', {
    keyPrefix: String(options.key || '').slice(0, 14) + '...',
    order_id: options.order_id,
    amount: options.amount,
    currency: options.currency,
    prefill: options.prefill,
    method: options.method,
    hasDisplayBlocks: Boolean(options.config?.display?.blocks)
  });

  const rzpInstance = new window.Razorpay(options);

  rzpInstance.on('payment.failed', function (failResponse) {
    const errObj = failResponse?.error || {};
    console.error('❌ [RAZORPAY] payment.failed:', {
      code: errObj.code,
      description: errObj.description,
      source: errObj.source,
      step: errObj.step,
      reason: errObj.reason,
      metadata: errObj.metadata
    });
    const failMessage = errObj.description || errObj.reason || 'Payment failed. Please retry.';
    const detail = errObj.code ? `[${errObj.code}] ${failMessage}` : failMessage;
    if (useToast && typeof showToast === 'function') {
      showToast(`Payment Failed: ${detail}`, 'danger');
    } else if (!useToast) {
      alert(`Payment Failed: ${detail}`);
    }
    if (onFailure) onFailure(errObj);
  });

  rzpInstance.open();
  return rzpInstance;
}

const routematePayment = {
  // Check if Razorpay Checkout script is loaded
  isAvailable() {
    return typeof window !== 'undefined' && typeof window.Razorpay === 'function';
  },

  // Ensure Razorpay SDK is loaded dynamically if not yet on page
  async ensureSdkLoaded() {
    if (this.isAvailable()) return true;
    if (typeof window === 'undefined') return false;

    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[src*="checkout.razorpay.com"]');
      if (existing) {
        existing.addEventListener('load', () => resolve(true));
        existing.addEventListener('error', () => reject(new Error('Failed to load Razorpay SDK.')));
        setTimeout(() => resolve(this.isAvailable()), 1500);
        return;
      }

      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => reject(new Error('Unable to connect to Razorpay payment gateway SDK.'));
      document.head.appendChild(script);
    });
  },

  // Initialize config from backend if available
  async initConfig() {
    if (this._configLoaded) return;
    try {
      let resp = await fetch('/api/config');
      if (!resp.ok) resp = await fetch('/api/razorpay/config');
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.key_id) {
          RAZORPAY_CONFIG.keyId = data.key_id;
          this._configLoaded = true;
        }
      }
    } catch (e) {
      // Fallback to configured key
    }
  },

  // -------------------------------------------------------------------------
  // DRIVER WALLET RECHARGE VIA RAZORPAY CHECKOUT
  // -------------------------------------------------------------------------
  async initiateWalletRecharge({ amount, user }, onSuccess, onFailure) {
    await this.initConfig();
    try {
      await this.ensureSdkLoaded();
    } catch (e) {
      const errMsg = 'Razorpay Checkout SDK is still loading. Please check your internet connection.';
      if (typeof showToast === 'function') showToast(errMsg, 'danger');
      if (onFailure) onFailure(new Error(errMsg));
      return;
    }

    if (!this.isAvailable()) {
      const errMsg = 'Razorpay Checkout SDK could not be loaded. Please refresh the page.';
      if (typeof showToast === 'function') showToast(errMsg, 'danger');
      if (onFailure) onFailure(new Error(errMsg));
      return;
    }

    const rechargeAmount = parseFloat(amount);
    if (isNaN(rechargeAmount) || rechargeAmount < 10) {
      const errMsg = 'Minimum recharge amount is ₹10.';
      if (typeof showToast === 'function') showToast(errMsg, 'warning');
      if (onFailure) onFailure(new Error(errMsg));
      return;
    }

    const amountInPaise = Math.round(rechargeAmount * 100);

    try {
      // STEP 1: BACKEND - Call /api/create-order
      const orderPayload = {
        amount: amountInPaise,
        currency: RAZORPAY_CONFIG.currency,
        receipt: `rcpt_wallet_${(user && user.id) ? String(user.id).slice(0, 8) : Date.now()}_${Date.now()}`,
        notes: {
          user_id: String((user && user.id) || ''),
          driver_name: String((user && user.name) || 'Driver'),
          driver_phone: String((user && user.phone) || ''),
          purpose: 'Routemate Driver Wallet Online Recharge'
        }
      };

      const createOrderRes = await fetch(RAZORPAY_CONFIG.createOrderEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(orderPayload)
      });

      const orderData = await createOrderRes.json();

      if (!createOrderRes.ok || !orderData.order_id) {
        const errMessage = orderData.error || 'Failed to initialize Razorpay payment order';
        console.error('❌ Razorpay create-order failed:', errMessage);
        if (typeof showToast === 'function') showToast(`Payment Gateway Error: ${errMessage}`, 'danger');
        if (onFailure) onFailure(new Error(errMessage));
        return;
      }

      console.log('✅ Razorpay order created for wallet recharge:', orderData.order_id);

      // STEP 2: FRONTEND - Open Razorpay Modal with UPI enabled & normalized customer prefill
      const options = buildRazorpayCheckoutOptions({
        orderData,
        name: 'Routemate Driver Wallet',
        description: `Wallet Top-Up (+₹${rechargeAmount})`,
        prefillUser: user || {},
        notes: orderPayload.notes,
        handler: async function (response) {
          console.log('💳 Razorpay wallet recharge response:', response);
          try {
            // STEP 3: BACKEND - HMAC Signature Verification
            const verifyRes = await fetch(RAZORPAY_CONFIG.verifyPaymentEndpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature
              })
            });

            const verifyData = await verifyRes.json();

            if (!verifyRes.ok || !verifyData.success) {
              const verifyErr = verifyData.error || 'Payment signature verification failed';
              console.error('❌ Verification Error:', verifyErr);
              if (typeof showToast === 'function') showToast('⚠️ Security Alert: Payment signature verification failed.', 'danger');
              if (onFailure) onFailure(new Error(verifyErr));
              return;
            }

            console.log('✅ Payment signature verified successfully:', verifyData);

            // STEP 4: BACKEND - Credit Driver Wallet immediately upon verified payment
            if (window.db?.kyc?.rechargeDriverWallet) {
              const curBal = (typeof user?.wallet_balance === 'number' && !isNaN(user.wallet_balance))
                ? user.wallet_balance
                : ((typeof window.state?.wallet?.balance === 'number' && !isNaN(window.state?.wallet?.balance))
                  ? window.state.wallet.balance
                  : null);

              const creditRes = await window.db.kyc.rechargeDriverWallet({
                userId: user?.id || window.state?.currentUser?.id,
                email: user?.email || window.state?.currentUser?.email || '',
                amount: rechargeAmount,
                paymentId: response.razorpay_payment_id,
                currentBalance: curBal
              });

              if (onSuccess) {
                onSuccess({
                  paymentId: response.razorpay_payment_id,
                  orderId: response.razorpay_order_id,
                  signature: response.razorpay_signature,
                  amount: rechargeAmount,
                  creditResult: creditRes
                });
              }
            } else {
              if (onSuccess) {
                onSuccess({
                  paymentId: response.razorpay_payment_id,
                  orderId: response.razorpay_order_id,
                  amount: rechargeAmount
                });
              }
            }
          } catch (vErr) {
            console.error('Signature verification / credit error:', vErr);
            if (typeof showToast === 'function') showToast('Payment verification error: ' + vErr.message, 'danger');
            if (onFailure) onFailure(vErr);
          }
        },
        ondismiss: function () {
          console.log('ℹ️ Razorpay checkout modal dismissed by user');
          if (onFailure) onFailure(new Error('Payment cancelled by user'));
        }
      });

      openRazorpayCheckout(options, onFailure, true);
    } catch (err) {
      console.error('❌ [RAZORPAY] Error launching wallet recharge:', err);
      if (typeof showToast === 'function') showToast(`Could not open payment checkout: ${err.message}`, 'danger');
      if (onFailure) onFailure(err);
    }
  },

  // -------------------------------------------------------------------------
  // RIDE BOOKING PAYMENT FLOW
  // -------------------------------------------------------------------------
  async initiatePayment(ride, onSuccess, onFailure) {
    await this.initConfig();
    try {
      await this.ensureSdkLoaded();
    } catch (e) {
      const errMsg = 'Razorpay Checkout SDK is still loading. Please check your internet connection.';
      alert(errMsg);
      if (onFailure) onFailure(new Error(errMsg));
      return;
    }

    if (!this.isAvailable()) {
      const errMsg = 'Razorpay Checkout SDK is still loading. Please check your internet connection.';
      alert(errMsg);
      if (onFailure) onFailure(new Error(errMsg));
      return;
    }

    // Amount in paise (minimum 100 paise = ₹1.00)
    const rawFare = (ride && (ride.perSeatPrice || ride.fare)) || 108;
    const amountInPaise = Math.max(100, Math.round(rawFare * 100));

    try {
      // STEP 1: BACKEND - Call /api/create-order
      const orderPayload = {
        amount: amountInPaise,
        currency: RAZORPAY_CONFIG.currency,
        receipt: `rcpt_${(ride && ride.id) || Date.now()}`,
        notes: {
          ride_id: String((ride && ride.id) || ''),
          driver: String((ride && (ride.driverName || ride.driver_name)) || 'Driver'),
          pickup: String((ride && ride.pickup) || ''),
          drop: String((ride && (ride.drop || ride.drop_location)) || ''),
          purpose: 'Routemate Ride Booking Payment'
        }
      };

      const createOrderRes = await fetch(RAZORPAY_CONFIG.createOrderEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(orderPayload)
      });

      const orderData = await createOrderRes.json();

      if (!createOrderRes.ok || !orderData.order_id) {
        const errMessage = orderData.error || 'Failed to create Razorpay payment order';
        console.error('❌ Razorpay create-order failed:', errMessage);
        alert(`Payment Error: ${errMessage}`);
        if (onFailure) onFailure(new Error(errMessage));
        return;
      }

      console.log('✅ Razorpay order created successfully:', orderData.order_id);

      // STEP 2: FRONTEND - Open Razorpay Modal with UPI enabled & normalized customer prefill
      const options = buildRazorpayCheckoutOptions({
        orderData,
        name: RAZORPAY_CONFIG.brandName,
        description: `Fuel Share • ${(ride && ride.pickup) || 'Pickup'} ➔ ${(ride && (ride.drop || ride.drop_location)) || 'Destination'}`,
        prefillUser: {},
        notes: orderPayload.notes,
        handler: async function (response) {
          console.log('💳 Razorpay popup response received:', response);
          try {
            // STEP 3: BACKEND - Send razorpay_payment_id, razorpay_order_id, razorpay_signature to verify endpoint
            const verifyRes = await fetch(RAZORPAY_CONFIG.verifyPaymentEndpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature
              })
            });

            const verifyData = await verifyRes.json();

            if (!verifyRes.ok || !verifyData.success) {
              const verifyErr = verifyData.error || 'Payment signature verification failed';
              console.error('❌ Verification Error:', verifyErr);
              alert('⚠️ Security Alert: Payment signature verification failed. The transaction was not marked as paid.');
              if (onFailure) onFailure(new Error(verifyErr));
              return;
            }

            console.log('✅ Payment signature verified successfully:', verifyData);
            if (onSuccess) {
              onSuccess({
                paymentId: response.razorpay_payment_id,
                orderId: response.razorpay_order_id,
                signature: response.razorpay_signature,
                amount: amountInPaise / 100,
                currency: RAZORPAY_CONFIG.currency,
                method: 'razorpay'
              });
            }
          } catch (verifyErr) {
            console.error('Error during signature verification:', verifyErr);
            alert('Payment verification connection error. Please contact support.');
            if (onFailure) onFailure(verifyErr);
          }
        },
        ondismiss: function () {
          console.log('ℹ️ Razorpay checkout modal dismissed by user');
          if (onFailure) onFailure(new Error('Payment cancelled by user'));
        }
      });

      openRazorpayCheckout(options, onFailure, false);
    } catch (err) {
      console.error('❌ [RAZORPAY] Error launching checkout:', err);
      alert(`Could not open payment checkout: ${err.message}`);
      if (onFailure) onFailure(err);
    }
  }
};

// Initialize config on load
if (typeof window !== 'undefined') {
  routematePayment.initConfig();
  window.routematePayment = routematePayment;
  window.RAZORPAY_CONFIG = RAZORPAY_CONFIG;
}
