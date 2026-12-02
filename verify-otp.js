// Serverless Function: POST /api/verify-otp (Persistent Supabase DB & HMAC Verification)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Load environment variables locally if .env is present
const envPath = path.join(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  try {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split(/\r?\n/).forEach(line => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const idx = trimmed.indexOf('=');
        if (idx !== -1) {
          const k = trimmed.slice(0, idx).trim();
          const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
          if (!process.env[k]) process.env[k] = v;
        }
      }
    });
  } catch (e) {}
}

const OTP_SECRET = 'routemate_unified_hmac_secret_key_2026';

function signOtp(identifier, code, expiresAt) {
  return crypto.createHmac('sha256', OTP_SECRET).update(`${identifier}:${code}:${expiresAt}`).digest('hex');
}

function verifyOtpSignature(identifier, code, expiresAt, signature) {
  if (!signature || !expiresAt) return false;
  const expNum = Number(expiresAt);
  if (Date.now() > expNum) return false;
  const expected = signOtp(identifier, code, expNum);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch (e) {
    return false;
  }
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const body = req.body || {};
    const { email, phone, target, code, otpToken, expiresAt } = body;
    const identifier = email || target || phone;
    if (!identifier || !code) {
      return res.status(400).json({ success: false, error: 'Email address and verification code are required.' });
    }

    const cleanIdentifier = String(identifier).trim().toLowerCase();
    const cleanCode = String(code).replace(/\D/g, '').trim();

    if (cleanCode.length !== 6) {
      return res.status(400).json({ success: false, error: 'Please enter all 6 digits of the verification code.' });
    }

    // Reusable non-expiring verification for Google Play Console App Review account
    const reviewEmail = String(process.env.PLAY_REVIEW_EMAIL || 'playreview@routemate.pro').trim().toLowerCase();
    const reviewOtp = String(process.env.PLAY_REVIEW_OTP || '482910').replace(/\D/g, '').trim();
    if (reviewEmail && reviewOtp && cleanIdentifier === reviewEmail && cleanCode === reviewOtp) {
      const supabaseUrl = process.env.SUPABASE_URL || 'https://hjieeilzfbvubkhmlmdg.supabase.co';
      const supabaseKey = process.env.SUPABASE_ANON_KEY || 'sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a';
      const defaultReviewName = (body && body.name) || 'Routemate Reviewer';
      const defaultReviewPhone = (body && body.phone) || '+91 98480 00001';
      let reviewUserId = '701a9c00-0000-4000-8000-000000482910';
      let reviewRating = 5.0;
      let reviewName = defaultReviewName;
      let reviewPhone = defaultReviewPhone;

      try {
        const lookupRes = await fetch(
          `${supabaseUrl}/rest/v1/profiles?or=(role.ilike.*${encodeURIComponent(cleanIdentifier)}*,phone.eq.${encodeURIComponent(cleanIdentifier)})&select=id,name,phone,rating,role&limit=1`,
          {
            headers: {
              'apikey': supabaseKey,
              'Authorization': `Bearer ${supabaseKey}`
            }
          }
        );
        const existingRows = lookupRes.ok ? await lookupRes.json().catch(() => []) : [];
        if (Array.isArray(existingRows) && existingRows.length > 0 && existingRows[0].id) {
          reviewUserId = existingRows[0].id;
          reviewRating = Number(existingRows[0].rating) || 5.0;
          if (existingRows[0].name && existingRows[0].name !== 'User' && !existingRows[0].name.includes('@')) {
            reviewName = existingRows[0].name;
          }
          if (existingRows[0].phone && !existingRows[0].phone.includes('@') && existingRows[0].phone.replace(/\D/g, '').length >= 10) {
            reviewPhone = existingRows[0].phone;
          }
        } else {
          const metaRole = JSON.stringify({
            role: 'Daily Commuter',
            email: cleanIdentifier,
            phone: defaultReviewPhone,
            gender: (body && body.gender) || 'Prefer not to say',
            dob: (body && body.dob) || '1995-01-01',
            kyc_status: 'not_submitted',
            wallet_balance: 0,
            wallet_transactions: [],
            vehicles: []
          });
          const createRes = await fetch(`${supabaseUrl}/rest/v1/profiles`, {
            method: 'POST',
            headers: {
              'apikey': supabaseKey,
              'Authorization': `Bearer ${supabaseKey}`,
              'Content-Type': 'application/json',
              'Prefer': 'return=representation'
            },
            body: JSON.stringify({
              name: defaultReviewName,
              phone: defaultReviewPhone,
              role: metaRole,
              is_verified: true
            })
          });
          const createdRows = createRes.ok ? await createRes.json().catch(() => []) : [];
          if (Array.isArray(createdRows) && createdRows.length > 0 && createdRows[0].id) {
            reviewUserId = createdRows[0].id;
          }
        }
      } catch (reviewDbErr) {
        console.warn('[Verify] Play reviewer profile sync notice:', reviewDbErr.message);
      }

      return res.status(200).json({
        success: true,
        verified: true,
        status: 'approved',
        user: {
          id: reviewUserId,
          email: cleanIdentifier,
          name: reviewName,
          role: 'commuter',
          phone: reviewPhone,
          gender: (body && body.gender) || 'Prefer not to say',
          dob: (body && body.dob) || '1995-01-01',
          rating: reviewRating,
          avatar: null
        },
        to: cleanIdentifier,
        dateUpdated: new Date().toISOString()
      });
    }

    let isVerified = false;
    let isExpired = false;

    // Build candidate variations for phone/email
    const candidates = [cleanIdentifier];
    if (!cleanIdentifier.includes('@')) {
      const digits = cleanIdentifier.replace(/\D/g, '');
      if (digits.length === 10) {
        candidates.push(`+91${digits}`, `+91 ${digits}`, digits);
      } else if (digits.length > 10) {
        candidates.push(`+${digits}`, digits.slice(-10), `+91 ${digits.slice(-10)}`, `+91${digits.slice(-10)}`);
      }
    }

    // 1. Primary Check: Supabase Persistent Database
    let matchedProfile = null;
    try {
      const supabaseUrl = process.env.SUPABASE_URL || 'https://hjieeilzfbvubkhmlmdg.supabase.co';
      const supabaseKey = process.env.SUPABASE_ANON_KEY || 'sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a';
      
      for (const cand of candidates) {
        if (isVerified) break;
        const filterStr = `phone=ilike.${encodeURIComponent(cand)}`;
        const dbRes = await fetch(`${supabaseUrl}/rest/v1/profiles?${filterStr}&select=id,name,role,rating,phone,avatar_url`, {
          headers: {
            'apikey': supabaseKey,
            'Authorization': `Bearer ${supabaseKey}`
          }
        });
        if (dbRes.ok) {
          const rows = await dbRes.json();
          if (rows && rows.length > 0 && rows[0].avatar_url && rows[0].avatar_url.startsWith('OTP:')) {
            const parts = rows[0].avatar_url.split(':');
            const storedCode = String(parts[1] || '').trim();
            const storedExpires = Number(parts[2] || 0);

            if (storedCode === cleanCode) {
              if (Date.now() <= storedExpires) {
                isVerified = true;
                matchedProfile = rows[0];
                console.log(`[Verify] OTP successfully verified via database for ${cand}`);
                
                // Clear stored code to prevent replay attacks and update profile
                const updatePayload = { avatar_url: null, is_verified: true };
                if (body.name) updatePayload.name = body.name;
                if (body.phone) updatePayload.phone = body.phone;

                fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${rows[0].id}`, {
                  method: 'PATCH',
                  headers: {
                    'apikey': supabaseKey,
                    'Authorization': `Bearer ${supabaseKey}`,
                    'Content-Type': 'application/json'
                  },
                  body: JSON.stringify(updatePayload)
                }).catch(() => {});
                break;
              } else {
                isExpired = true;
              }
            }
          }
        }
      }
    } catch (dbErr) {
      console.warn('[Verify] Database verification lookup notice:', dbErr.message);
    }

    // 2. Fallback Check: Stateless HMAC Signature Verification
    if (!isVerified && !isExpired && otpToken && expiresAt) {
      const expNum = Number(expiresAt);
      if (Date.now() > expNum) {
        isExpired = true;
      } else {
        for (const cand of candidates) {
          if (verifyOtpSignature(cand, cleanCode, expNum, otpToken)) {
            isVerified = true;
            console.log(`[Verify] OTP successfully verified via HMAC signature for ${cand}`);
            break;
          }
        }
      }
    }

    if (isVerified) {
      const userObj = {
        id: (matchedProfile && matchedProfile.id) || ('usr_' + Date.now()),
        email: cleanIdentifier,
        name: (body && body.name) || (matchedProfile && matchedProfile.name) || cleanIdentifier.split('@')[0],
        role: 'commuter',
        phone: (body && body.phone) || (matchedProfile && matchedProfile.phone) || '',
        gender: (body && body.gender) || '',
        dob: (body && body.dob) || '',
        rating: (matchedProfile && matchedProfile.rating) || 5.0,
        avatar: null
      };

      return res.status(200).json({
        success: true,
        verified: true,
        status: 'approved',
        user: userObj,
        to: cleanIdentifier,
        dateUpdated: new Date().toISOString()
      });
    }

    if (isExpired) {
      return res.status(400).json({
        success: false,
        error: 'Verification code has expired. Please click Resend Code to receive a fresh OTP.'
      });
    }

    return res.status(400).json({
      success: false,
      error: 'Invalid verification code. Please check the latest 6-digit code sent to your email.'
    });

  } catch (err) {
    console.error('Exception in /api/verify-otp:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Internal server error verifying OTP'
    });
  }
};
