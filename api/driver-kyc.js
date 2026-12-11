// Serverless Function: /api/driver-kyc (Production Driver KYC & Super Admin Approval)
const fs = require('fs');
const path = require('path');
const { getStore, saveStore } = require('./_kyc-store');

// Load environment variables locally if present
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

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://hjieeilzfbvubkhmlmdg.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a';
const SUPER_ADMIN_EMAIL = 'shanthankolupula123@gmail.com';

const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

function isSuperAdminEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  return clean === SUPER_ADMIN_EMAIL;
}

function normalizeVehNum(v) {
  return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function parseProfileRoleMeta(roleVal) {
  if (roleVal && typeof roleVal === 'object') return { ...roleVal };
  if (typeof roleVal === 'string' && roleVal.trim().startsWith('{')) {
    try { return JSON.parse(roleVal); } catch (e) {}
  }
  return {};
}

async function fetchProfileRowForDriver({ userId, email }) {
  const cleanId = String(userId || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const filters = [];
  if (cleanId && isUUID(cleanId)) {
    filters.push(`id.eq.${encodeURIComponent(cleanId)}`);
  }
  if (cleanEmail) {
    filters.push(`phone.eq.${encodeURIComponent(cleanEmail)}`);
    filters.push(`role.ilike.*${encodeURIComponent(cleanEmail)}*`);
  }
  if (filters.length === 0 && cleanId) {
    filters.push(`role.ilike.*${encodeURIComponent(cleanId)}*`);
  }
  if (filters.length === 0) return null;

  try {
    const queryUrl = filters.length === 1
      ? `${SUPABASE_URL}/rest/v1/profiles?${filters[0]}&select=*&limit=5`
      : `${SUPABASE_URL}/rest/v1/profiles?or=(${filters.join(',')})&select=*&limit=5`;
    const resp = await fetch(queryUrl, {
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`
      }
    });
    if (!resp.ok) return null;
    const rows = await resp.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;
    // Prefer exact UUID match first
    const exactId = cleanId ? rows.find(r => r.id === cleanId) : null;
    if (exactId) return exactId;
    const exactEmail = cleanEmail ? rows.find(r => {
      const m = parseProfileRoleMeta(r.role);
      return (m.email || m.driver_email || '').toLowerCase() === cleanEmail || (r.phone || '').toLowerCase() === cleanEmail;
    }) : null;
    return exactEmail || rows[0];
  } catch (e) {
    return null;
  }
}

async function pushDriverNotification({ userId, email, type, title, message, status, reason, vehicleId, vehicleNumber, reviewedBy }) {
  const notifObj = {
    id: 'notif_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    type: type || 'kyc_decision',
    title: title || 'Verification Update',
    message: message || '',
    status: status || 'info',
    reason: reason || null,
    vehicle_id: vehicleId || null,
    vehicle_number: vehicleNumber || null,
    reviewed_by: reviewedBy || SUPER_ADMIN_EMAIL,
    created_at: new Date().toISOString()
  };

  // 1. Store notification in driver's profiles.role.driver_notifications (guaranteed live storage)
  try {
    const pRow = await fetchProfileRowForDriver({ userId, email });
    if (pRow) {
      const meta = parseProfileRoleMeta(pRow.role);
      const list = Array.isArray(meta.driver_notifications) ? meta.driver_notifications : [];
      list.unshift(notifObj);
      meta.driver_notifications = list.slice(0, 30);
      await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(pRow.id)}`, {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ role: JSON.stringify(meta) })
      });
    }
  } catch (e) {}

  // 2. Dispatch via Supabase Edge Function `send-push-notification` (writes notifications + sends FCM push)
  let edgeDispatched = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const edgeResp = await fetch(`${SUPABASE_URL}/functions/v1/send-push-notification`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          user_id: String(userId || ''),
          user_email: String(email || ''),
          title: notifObj.title,
          body: notifObj.message,
          type: type || 'kyc_decision',
          action_route: 'drive',
          recipient_role: 'driver',
          data: { ...notifObj, action_route: 'drive', actionTab: 'drive', actionLabel: 'Open Driver Tab' }
        }),
        signal: controller.signal
      });
      const edgeData = await edgeResp.json().catch(() => ({}));
      if (edgeResp.ok && edgeData?.success && (edgeData.insertedCount || 0) > 0) {
        edgeDispatched = true;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {}

  // 3. Best-effort fallback write to public.notifications table when Edge Function did not insert
  if (!edgeDispatched) {
    try {
      await fetch(`${SUPABASE_URL}/rest/v1/notifications`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          user_id: String(userId || email || ''),
          recipient_role: 'driver',
          type: type || 'kyc_decision',
          title: notifObj.title,
          body: notifObj.message,
          message: notifObj.message,
          action_route: 'drive',
          data: notifObj
        })
      });
    } catch (e) {}
  }

  return notifObj;
}

async function syncDedicatedApprovalTables({ entryType, queueId, userId, driverName, driverPhone, driverEmail, status, rejectionReason, reviewedBy, reviewedAt, submittedAt, vehicle }) {
  // Best-effort sync to public.approval_queue & public.driver_vehicles (safe 404 ignore until schema.sql migration is run)
  try {
    if (vehicle && vehicle.id) {
      await fetch(`${SUPABASE_URL}/rest/v1/driver_vehicles`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          id: vehicle.id,
          user_id: String(userId || ''),
          driver_email: String(driverEmail || ''),
          driver_name: String(driverName || 'Driver'),
          driver_phone: String(driverPhone || ''),
          vehicle_number: vehicle.vehicle_number,
          vehicle_type: vehicle.vehicle_type || 'bike',
          vehicle_name: vehicle.vehicle_name || 'Vehicle',
          vehicle_color: vehicle.vehicle_color || 'Standard',
          vehicle_chassis: vehicle.vehicle_chassis || vehicle.chassis_number || '',
          car_seat_capacity: Number(vehicle.car_seat_capacity || 1),
          rc_photo: vehicle.rc_photo || '',
          insurance_photo: vehicle.insurance_photo || null,
          dl_photo: vehicle.dl_photo || null,
          status: status || vehicle.status || 'pending',
          rejection_reason: rejectionReason || null,
          reviewed_by: reviewedBy || null,
          reviewed_at: reviewedAt || null,
          is_default: Boolean(vehicle.is_default),
          submitted_at: vehicle.submitted_at || submittedAt || new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
      }).catch(() => {});
    }

    if (queueId) {
      await fetch(`${SUPABASE_URL}/rest/v1/approval_queue`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          id: queueId,
          entry_type: entryType,
          user_id: String(userId || ''),
          vehicle_id: vehicle?.id || null,
          driver_name: driverName || 'Driver',
          driver_phone: driverPhone || '',
          driver_email: driverEmail || '',
          status: status || 'pending',
          rejection_reason: rejectionReason || null,
          reviewed_by: reviewedBy || null,
          reviewed_at: reviewedAt || null,
          submitted_at: submittedAt || new Date().toISOString()
        })
      }).catch(() => {});
    }
  } catch (e) {}
}

/**
 * Shared server-side guard: verifies BOTH Driver KYC === 'approved' AND the selected vehicle === 'approved'.
 */
async function verifyDriverAndVehicleApproved({ userId, email, vehicleNumber, vehicleType }) {
  const cleanId = String(userId || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const normTargetNum = normalizeVehNum(vehicleNumber);
  const cleanVehType = String(vehicleType || '').trim().toLowerCase();

  let kycStatus = 'not_submitted';
  let vehicles = [];
  let primaryNum = '';
  let primaryType = '';
  let rejectionReason = null;

  // 1. Check Supabase profiles (primary durable store)
  const pRow = await fetchProfileRowForDriver({ userId: cleanId, email: cleanEmail });
  if (pRow) {
    const meta = parseProfileRoleMeta(pRow.role);
    kycStatus = String(meta.kyc_status || meta.verification_status || (pRow.is_verified ? 'approved' : 'not_submitted')).toLowerCase();
    rejectionReason = meta.suspension_reason || meta.rejection_reason || null;
    if (Array.isArray(meta.vehicles)) vehicles = meta.vehicles;
    primaryNum = meta.vehicle_number || '';
    primaryType = String(meta.vehicle_type || '').toLowerCase();
  }

  // 2. Check dedicated driver_kyc / driver_vehicles tables (when migrated)
  try {
    if (cleanId) {
      const kRes = await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc?or=(user_id.eq.${encodeURIComponent(cleanId)},driver_email.eq.${encodeURIComponent(cleanEmail || cleanId)})&select=*&limit=1`, {
        headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
      });
      if (kRes.ok) {
        const kRows = await kRes.json();
        if (kRows && kRows[0]) {
          kycStatus = String(kRows[0].status || kRows[0].kyc_status || kycStatus).toLowerCase();
          if (kRows[0].rejection_reason) rejectionReason = kRows[0].rejection_reason;
          if (!primaryNum && kRows[0].vehicle_number) primaryNum = kRows[0].vehicle_number;
          if (!primaryType && kRows[0].vehicle_type) primaryType = String(kRows[0].vehicle_type).toLowerCase();
        }
      }
      const vRes = await fetch(`${SUPABASE_URL}/rest/v1/driver_vehicles?user_id=eq.${encodeURIComponent(cleanId)}&select=*`, {
        headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
      });
      if (vRes.ok) {
        const vRows = await vRes.json();
        if (Array.isArray(vRows) && vRows.length > 0) vehicles = vRows;
      }
    }
  } catch (e) {}

  // 3. Fallback merge with ephemeral store if still missing
  try {
    const storeList = getStore() || [];
    const sub = storeList.find(s =>
      (cleanId && (s.user_id === cleanId || s.id === cleanId)) ||
      (cleanEmail && (s.driver_email || '').toLowerCase() === cleanEmail)
    );
    if (sub) {
      if (kycStatus === 'not_submitted' && sub.status) kycStatus = String(sub.status).toLowerCase();
      if (vehicles.length === 0 && Array.isArray(sub.vehicles)) vehicles = sub.vehicles;
      if (!primaryNum && sub.vehicle_number) primaryNum = sub.vehicle_number;
      if (!primaryType && sub.vehicle_type) primaryType = String(sub.vehicle_type).toLowerCase();
    }
  } catch (e) {}

  if (kycStatus === 'suspended') {
    return { allowed: false, code: 'DRIVER_SUSPENDED', reason: rejectionReason || 'Driver account is suspended and cannot publish or accept rides.' };
  }
  if (kycStatus !== 'approved') {
    const msg = kycStatus === 'pending'
      ? 'Your Driver KYC is still pending Admin approval. You can publish or accept rides once approved.'
      : (kycStatus === 'rejected'
        ? `Your Driver KYC was rejected (${rejectionReason || 'check rejection note'}). Please re-submit and wait for Admin approval.`
        : 'Driver KYC approval is required before publishing or accepting rides.');
    return { allowed: false, code: 'KYC_NOT_APPROVED', kycStatus, reason: msg };
  }

  // Check vehicle approval specifically
  if (vehicles.length > 0) {
    let matchedVehicle = null;
    if (normTargetNum && normTargetNum !== 'TG08AB1234') {
      matchedVehicle = vehicles.find(v => normalizeVehNum(v.vehicle_number) === normTargetNum);
    }
    if (!matchedVehicle && cleanVehType) {
      matchedVehicle = vehicles.find(v =>
        String(v.vehicle_type || '').toLowerCase() === cleanVehType && v.status === 'approved'
      ) || vehicles.find(v => String(v.vehicle_type || '').toLowerCase() === cleanVehType);
    }
    if (!matchedVehicle) {
      return {
        allowed: false,
        code: 'VEHICLE_NOT_REGISTERED',
        reason: `No approved ${cleanVehType ? cleanVehType.toUpperCase() : 'matching'} vehicle found under your profile.`
      };
    }
    if (matchedVehicle.status !== 'approved') {
      const vMsg = matchedVehicle.status === 'rejected'
        ? `Vehicle ${matchedVehicle.vehicle_number} was rejected by Admin (${matchedVehicle.rejection_reason || 'check documents'}). Please fix and re-submit.`
        : `Vehicle ${matchedVehicle.vehicle_number} is pending Admin approval and cannot be used for rides yet.`;
      return { allowed: false, code: 'VEHICLE_NOT_APPROVED', vehicleStatus: matchedVehicle.status, reason: vMsg };
    }
    return { allowed: true, kycStatus, vehicle: matchedVehicle };
  }

  // Legacy single-vehicle KYC record fallback
  if (cleanVehType && primaryType && cleanVehType !== primaryType) {
    return {
      allowed: false,
      code: 'VEHICLE_TYPE_LOCKED',
      reason: `Only your approved ${primaryType.toUpperCase()} vehicle is verified for rides.`
    };
  }
  if (normTargetNum && primaryNum && normTargetNum !== 'TG08AB1234' && normalizeVehNum(primaryNum) !== normTargetNum) {
    return {
      allowed: false,
      code: 'VEHICLE_NOT_APPROVED',
      reason: `Vehicle ${vehicleNumber} is not yet approved by Admin.`
    };
  }

  return { allowed: true, kycStatus };
}

function buildApprovalQueue(allSubmissions) {
  const queue = [];
  (allSubmissions || []).forEach(sub => {
    const driverId = sub.user_id || sub.id;
    const driverName = sub.driver_name || 'Driver';
    const driverPhone = sub.driver_phone || '';
    const driverEmail = sub.driver_email || '';
    const vehicles = Array.isArray(sub.vehicles) ? sub.vehicles : [];
    const primaryVeh = vehicles.find(v => v.is_primary_kyc || String(v.id || '').startsWith('veh_primary_')) || vehicles[0] || null;

    // 1. Primary Driver KYC Submission entry
    const hasKycDocs = Boolean(sub.dl_number || sub.dl_front_photo || sub.aadhaar_number || sub.status === 'pending' || sub.status === 'approved' || sub.status === 'rejected' || sub.status === 'suspended');
    if (hasKycDocs) {
      queue.push({
        queue_id: 'kyc_' + driverId,
        entry_type: 'driver_kyc',
        entry_label: 'New Driver KYC',
        user_id: driverId,
        submission_id: sub.id || driverId,
        driver_name: driverName,
        driver_phone: driverPhone,
        driver_email: driverEmail,
        driver_photo: sub.driver_photo || '',
        status: sub.status || 'pending',
        rejection_reason: sub.rejection_reason || null,
        reviewed_by: sub.reviewed_by || null,
        reviewed_at: sub.reviewed_at || null,
        submitted_at: sub.submitted_at || new Date().toISOString(),
        dl_number: sub.dl_number || '',
        aadhaar_number: sub.aadhaar_number || '',
        upi_id: sub.upi_id || '',
        wallet_balance: sub.wallet_balance,
        dl_front_photo: sub.dl_front_photo || '',
        dl_back_photo: sub.dl_back_photo || '',
        aadhaar_front_photo: sub.aadhaar_front_photo || '',
        aadhaar_back_photo: sub.aadhaar_back_photo || '',
        rc_photo: sub.rc_photo || primaryVeh?.rc_photo || '',
        insurance_photo: sub.insurance_photo || primaryVeh?.insurance_photo || '',
        vehicle_number: sub.vehicle_number || primaryVeh?.vehicle_number || '',
        vehicle_name: sub.vehicle_name || primaryVeh?.vehicle_name || '',
        vehicle_color: sub.vehicle_color || primaryVeh?.vehicle_color || '',
        vehicle_type: sub.vehicle_type || primaryVeh?.vehicle_type || 'bike',
        vehicle_chassis: sub.vehicle_chassis || sub.chassis_number || primaryVeh?.chassis_number || '',
        submission: sub
      });
    }

    // 2. Secondary Vehicle Additions (Add Vehicle flow + any secondary vehicles)
    vehicles.forEach(v => {
      const isPrimaryKycVehicle = v.addition_type !== 'vehicle_addition' && (v.is_primary_kyc === true || String(v.id || '').startsWith('veh_primary_'));
      if (isPrimaryKycVehicle) return;
      queue.push({
        queue_id: 'veh_' + v.id,
        entry_type: 'vehicle_addition',
        entry_label: 'New Vehicle Addition',
        user_id: driverId,
        vehicle_id: v.id,
        driver_name: driverName,
        driver_phone: driverPhone,
        driver_email: driverEmail,
        driver_photo: sub.driver_photo || '',
        driver_kyc_status: sub.status || 'not_submitted',
        status: v.status || 'pending',
        rejection_reason: v.rejection_reason || null,
        reviewed_by: v.reviewed_by || null,
        reviewed_at: v.reviewed_at || null,
        submitted_at: v.submitted_at || sub.submitted_at || new Date().toISOString(),
        vehicle_number: v.vehicle_number || '',
        vehicle_name: v.vehicle_name || '',
        vehicle_color: v.vehicle_color || '',
        vehicle_type: v.vehicle_type || 'bike',
        vehicle_chassis: v.vehicle_chassis || v.chassis_number || '',
        car_seat_capacity: v.car_seat_capacity || v.seat_capacity || 1,
        rc_photo: v.rc_photo || '',
        insurance_photo: v.insurance_photo || '',
        dl_photo: v.dl_photo || '',
        vehicle: v,
        submission: sub
      });
    });
  });

  // Sort pending first, then newest timestamp first
  const orderWeight = (st) => (st === 'pending' ? 0 : (st === 'rejected' ? 1 : 2));
  queue.sort((a, b) => {
    const wa = orderWeight(a.status);
    const wb = orderWeight(b.status);
    if (wa !== wb) return wa - wb;
    return new Date(b.submitted_at || 0).getTime() - new Date(a.submitted_at || 0).getTime();
  });
  return queue;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, apikey, x-admin-email');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  // -------------------------------------------------------------------------
  // GET: Retrieve Driver KYC Submissions or User Status
  // -------------------------------------------------------------------------
  if (req.method === 'GET') {
    const { userId, email, adminEmail } = req.query || {};

    // Strict route guard: Listing all submissions requires Super Admin authorization
    if (!userId && !email) {
      const cleanAdmin = String(adminEmail || req.headers['x-admin-email'] || '').trim().toLowerCase();
      if (!isSuperAdminEmail(cleanAdmin)) {
        return res.status(403).json({
          success: false,
          error: 'Unauthorized: Only authorized admin can access all driver submissions.'
        });
      }
    }

    let allSubmissions = [];

    // 1. Try fetching directly from Supabase `driver_kyc` table
    try {
      let queryUrl = `${SUPABASE_URL}/rest/v1/driver_kyc?select=*&order=submitted_at.desc`;
      if (userId && email) {
        queryUrl = `${SUPABASE_URL}/rest/v1/driver_kyc?or=(user_id.eq.${encodeURIComponent(userId)},driver_email.eq.${encodeURIComponent(email)})&select=*&order=submitted_at.desc&limit=1`;
      } else if (userId) {
        queryUrl = `${SUPABASE_URL}/rest/v1/driver_kyc?user_id=eq.${encodeURIComponent(userId)}&select=*&order=submitted_at.desc&limit=1`;
      } else if (email) {
        queryUrl = `${SUPABASE_URL}/rest/v1/driver_kyc?driver_email=eq.${encodeURIComponent(email)}&select=*&order=submitted_at.desc&limit=1`;
      }
      const supaRes = await fetch(queryUrl, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`
        }
      });
      if (supaRes.ok) {
        const rows = await supaRes.json();
        if (Array.isArray(rows)) {
          allSubmissions = rows;
        }
      }
    } catch (e) {
      console.warn('[Driver KYC API] Supabase table query notice:', e.message);
    }

    // 2. Fallback / Merge with persistent file store
    const storeSubmissions = getStore() || [];
    storeSubmissions.forEach(item => {
      // STRICT FILTER: Only consider submissions that actually submitted genuine KYC documents!
      const hasKycDocuments = Boolean(
        item.dl_number || item.vehicle_number || item.rc_photo || item.dl_front_photo || item.aadhaar_number
      );
      if (!hasKycDocuments) return; // Do NOT merge wallet-only stubs into KYC queue!

      const exists = allSubmissions.find(s => 
        (s.id && s.id === item.id) || 
        (s.user_id && s.user_id === item.user_id) || 
        (s.driver_email && s.driver_email === item.driver_email)
      );
      if (!exists) {
        allSubmissions.push(item);
      }
    });

    // 3. Fallback / Merge with Supabase `profiles` table
    let queriedProfileExtra = null;
    let queriedProfileRow = null;
    try {
      let profileQuery = `${SUPABASE_URL}/rest/v1/profiles?select=*`;
      if (userId && email) {
        profileQuery = `${SUPABASE_URL}/rest/v1/profiles?or=(id.eq.${encodeURIComponent(userId)},role.ilike.*${encodeURIComponent(email)}*,phone.eq.${encodeURIComponent(email)})&select=*`;
      } else if (userId) {
        profileQuery = `${SUPABASE_URL}/rest/v1/profiles?or=(id.eq.${encodeURIComponent(userId)},role.ilike.*${encodeURIComponent(userId)}*,phone.eq.${encodeURIComponent(userId)})&select=*`;
      } else if (email) {
        profileQuery = `${SUPABASE_URL}/rest/v1/profiles?or=(role.ilike.*${encodeURIComponent(email)}*,phone.eq.${encodeURIComponent(email)})&select=*`;
      }
      const profRes = await fetch(profileQuery, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`
        }
      });
      if (profRes.ok) {
        const pRows = await profRes.json();
        if (Array.isArray(pRows)) {
          const cleanEmail = email ? String(email).trim().toLowerCase() : '';
          pRows.forEach(p => {
            if (p.role === 'PURGED_DUMMY' || p.name === 'Purged Test Account' || p.phone === '0000000000' || p.phone === 'PURGED') return;

            let extra = {};
            if (p.role && typeof p.role === 'string' && (p.role.trim().startsWith('{') || p.role.includes('kyc') || p.role.includes('dl_') || p.role.includes('wallet_balance'))) {
              try { extra = JSON.parse(p.role); } catch (e) {}
            }
            const pEmail = extra.email || (p.phone && p.phone.includes('@') ? p.phone : '');
            const isAdmin = isSuperAdminEmail(pEmail) || isSuperAdminEmail(p.phone) || isSuperAdminEmail(email);

            if ((userId && p.id === userId) || (cleanEmail && (pEmail.toLowerCase() === cleanEmail || (p.phone && p.phone.toLowerCase() === cleanEmail)))) {
              queriedProfileExtra = extra;
              queriedProfileRow = p;
            }

            // Strictly check if this profile actually submitted genuine driver KYC or added vehicles
            const hasRealSubmission = Boolean(
              (extra.dl_number && extra.dl_number !== 'ADMIN-DL-001') ||
              (extra.vehicle_number && extra.vehicle_number !== 'TS08-RM-0001') ||
              (extra.kyc_status && !['not_submitted', 'unverified'].includes(extra.kyc_status)) ||
              (extra.vehicles && Array.isArray(extra.vehicles) && extra.vehicles.length > 0)
            );

            if (hasRealSubmission) {
              const matched = allSubmissions.find(s => s.user_id === p.id || s.id === p.id || (pEmail && s.driver_email === pEmail));
              const computedStatus = (extra.kyc_status === 'suspended')
                ? 'suspended'
                : (extra.kyc_status || 'pending');
              if (!matched) {
                allSubmissions.push({
                  id: p.id,
                  user_id: p.id,
                  driver_name: extra.driver_name || p.name || 'Driver',
                  driver_phone: extra.driver_phone || (p.phone && !p.phone.includes('@') ? p.phone : ''),
                  driver_email: pEmail || email || '',
                  driver_photo: extra.driver_photo || p.avatar_url,
                  dl_number: extra.dl_number || '',
                  dl_front_photo: extra.dl_front_photo || '',
                  dl_back_photo: extra.dl_back_photo || '',
                  aadhaar_number: extra.aadhaar_number || '',
                  aadhaar_front_photo: extra.aadhaar_front_photo || '',
                  aadhaar_back_photo: extra.aadhaar_back_photo || '',
                  vehicle_number: extra.vehicle_number || '',
                  vehicle_chassis: extra.vehicle_chassis || extra.chassis_number || '',
                  vehicle_name: extra.vehicle_name || '',
                  vehicle_color: extra.vehicle_color || '',
                  vehicle_type: extra.vehicle_type || 'bike',
                  rc_photo: extra.rc_photo || '',
                  insurance_photo: extra.insurance_photo || '',
                  upi_id: extra.upi_id || '',
                  upi_qr: extra.upi_qr || '',
                  status: computedStatus,
                  rejection_reason: extra.suspension_reason || extra.rejection_reason || null,
                  reviewed_by: extra.reviewed_by || null,
                  reviewed_at: extra.reviewed_at || null,
                  vehicles: Array.isArray(extra.vehicles) ? extra.vehicles : [],
                  driver_notifications: Array.isArray(extra.driver_notifications) ? extra.driver_notifications : [],
                  warning_alert: extra.warning_alert || null,
                  warning_count: extra.warning_count || (Array.isArray(extra.warnings) ? extra.warnings.length : 0),
                  wallet_balance: extra.wallet_balance !== undefined ? extra.wallet_balance : (computedStatus === 'approved' ? 100 : 0),
                  welcome_bonus_credited: computedStatus === 'approved',
                  wallet_transactions: extra.wallet_transactions || (computedStatus === 'approved' ? [
                    {
                      id: 'tx_bonus_' + p.id,
                      type: 'credit',
                      amount: 100.00,
                      description: '🎁 Routemate ₹100 Welcome Bonus Credited',
                      timestamp: p.created_at || new Date().toISOString()
                    }
                  ] : []),
                  submitted_at: extra.submitted_at || p.created_at || new Date().toISOString()
                });
              } else {
                // Merge vehicles & audit fields from durable profiles row if store missed them
                if (Array.isArray(extra.vehicles) && extra.vehicles.length > 0 && (!Array.isArray(matched.vehicles) || extra.vehicles.length > matched.vehicles.length)) {
                  matched.vehicles = extra.vehicles;
                }
                if (!matched.rejection_reason && (extra.rejection_reason || extra.suspension_reason)) {
                  matched.rejection_reason = extra.suspension_reason || extra.rejection_reason;
                }
                if (!matched.reviewed_by && extra.reviewed_by) matched.reviewed_by = extra.reviewed_by;
                if (!matched.reviewed_at && extra.reviewed_at) matched.reviewed_at = extra.reviewed_at;
                if (!matched.insurance_photo && extra.insurance_photo) matched.insurance_photo = extra.insurance_photo;
                if (Array.isArray(extra.driver_notifications)) matched.driver_notifications = extra.driver_notifications;
              }
            }
          });
        }
      }
    } catch (e) {}

    // Ensure each submission has normalized photos, vehicle details, and populated vehicles array
    allSubmissions.forEach(sub => {
      let notesData = {};
      if (sub.notes && typeof sub.notes === 'string' && sub.notes.trim().startsWith('{')) {
        try { notesData = JSON.parse(sub.notes); } catch (e) {}
      }

      sub.dl_front_photo = sub.dl_front_photo || sub.dlFrontPhoto || sub.dl_front || notesData.dl_front_photo || '';
      sub.dl_back_photo = sub.dl_back_photo || sub.dlBackPhoto || sub.dl_back || notesData.dl_back_photo || '';
      sub.aadhaar_front_photo = sub.aadhaar_front_photo || sub.aadhaarFrontPhoto || sub.aadhaar_front || notesData.aadhaar_front_photo || '';
      sub.aadhaar_back_photo = sub.aadhaar_back_photo || sub.aadhaarBackPhoto || sub.aadhaar_back || notesData.aadhaar_back_photo || '';
      sub.rc_photo = sub.rc_photo || sub.rcPhoto || (sub.vehicles && sub.vehicles[0]?.rc_photo) || notesData.rc_photo || '';
      sub.driver_photo = sub.driver_photo || sub.driverPhoto || sub.avatar_url || notesData.driver_photo || '';
      sub.vehicle_name = sub.vehicle_name || sub.vehicleName || notesData.vehicle_name || (sub.vehicles && sub.vehicles[0]?.vehicle_name) || (sub.vehicle_type === 'car' ? 'Car Seat' : (sub.vehicle_type === 'auto' ? 'Auto' : 'Two-Wheeler / Bike'));
      sub.vehicle_color = sub.vehicle_color || sub.vehicleColor || notesData.vehicle_color || (sub.vehicles && sub.vehicles[0]?.vehicle_color) || 'Standard';
      sub.upi_id = sub.upi_id || sub.upiId || notesData.upi_id || '';
      sub.upi_qr = sub.upi_qr || sub.upiQr || notesData.upi_qr || '';

      const isApproved = sub.status === 'approved';
      if (typeof sub.wallet_balance !== 'number') {
        sub.wallet_balance = isApproved ? 100.00 : 0.00;
        sub.welcome_bonus_credited = isApproved;
      }
      if (!sub.wallet_transactions || !Array.isArray(sub.wallet_transactions)) {
        sub.wallet_transactions = isApproved ? [
          {
            id: 'tx_welcome_' + (sub.id || sub.user_id),
            type: 'credit',
            amount: 100.00,
            description: '🎁 Routemate ₹100 Welcome Bonus Credited',
            timestamp: sub.reviewed_at || sub.submitted_at || new Date().toISOString()
          }
        ] : [];
      }
      sub.warning_count = Number(sub.warning_count || 0);

      if (!sub.vehicles || !Array.isArray(sub.vehicles) || sub.vehicles.length === 0) {
        if (notesData.vehicles && Array.isArray(notesData.vehicles) && notesData.vehicles.length > 0) {
          sub.vehicles = notesData.vehicles;
        } else if (sub.vehicle_number) {
          sub.vehicles = [
            {
              id: 'veh_primary_' + (sub.id || sub.user_id),
              user_id: sub.user_id || sub.id,
              vehicle_number: sub.vehicle_number,
              vehicle_type: sub.vehicle_type || 'bike',
              vehicle_name: sub.vehicle_name,
              vehicle_color: sub.vehicle_color,
              rc_photo: sub.rc_photo,
              status: sub.status || 'pending',
              is_default: true,
              submitted_at: sub.submitted_at || new Date().toISOString()
            }
          ];
        } else {
          sub.vehicles = [];
        }
      } else {
        sub.vehicles.forEach(v => {
          if (!v.vehicle_color && sub.vehicle_color) v.vehicle_color = sub.vehicle_color;
          if (!v.vehicle_name && sub.vehicle_name) v.vehicle_name = sub.vehicle_name;
        });
      }
    });

    if (userId || email) {
      const cleanEmail = email ? String(email).trim().toLowerCase() : '';
      const isAdmin = isSuperAdminEmail(cleanEmail) || (userId && isSuperAdminEmail(userId));
      let userSub = allSubmissions.find(s => 
        (userId && (s.user_id === userId || s.id === userId)) ||
        (cleanEmail && s.driver_email && s.driver_email.trim().toLowerCase() === cleanEmail)
      );

      // Resolve user's wallet balance & transactions strictly from userSub OR queriedProfileExtra
      let resolvedBalance = 0;
      let resolvedTransactions = [];
      let welcomeBonusCredited = false;

      if (userSub && typeof userSub.wallet_balance === 'number') {
        resolvedBalance = userSub.wallet_balance;
        resolvedTransactions = Array.isArray(userSub.wallet_transactions) ? userSub.wallet_transactions : [];
        welcomeBonusCredited = Boolean(userSub.welcome_bonus_credited);
      } else if (queriedProfileExtra && typeof queriedProfileExtra.wallet_balance === 'number') {
        resolvedBalance = queriedProfileExtra.wallet_balance;
        resolvedTransactions = Array.isArray(queriedProfileExtra.wallet_transactions) ? queriedProfileExtra.wallet_transactions : [];
        welcomeBonusCredited = Boolean(queriedProfileExtra.welcome_bonus_credited);
      } else if (isAdmin) {
        resolvedBalance = 100;
        welcomeBonusCredited = true;
      }

      // Strict Unverified / Genuine State:
      // If no genuine KYC submission with real documents exists, status is strictly 'not_submitted'.
      // Adding money to the wallet never alters this status and never requires admin approval!
      const finalStatus = userSub ? (userSub.status || 'not_submitted') : (queriedProfileExtra?.kyc_status === 'suspended' ? 'suspended' : 'not_submitted');
      
      const resolvedSubmission = userSub || (queriedProfileExtra ? {
        id: queriedProfileRow?.id || userId,
        user_id: queriedProfileRow?.id || userId,
        status: finalStatus,
        rejection_reason: queriedProfileExtra.suspension_reason || queriedProfileExtra.rejection_reason || null,
        warning_alert: queriedProfileExtra.warning_alert || null,
        warning_count: queriedProfileExtra.warning_count || (Array.isArray(queriedProfileExtra.warnings) ? queriedProfileExtra.warnings.length : 0)
      } : null);

      if (userSub && queriedProfileExtra) {
        if (!userSub.warning_alert && queriedProfileExtra.warning_alert) userSub.warning_alert = queriedProfileExtra.warning_alert;
        if (!userSub.warning_count && queriedProfileExtra.warning_count) userSub.warning_count = queriedProfileExtra.warning_count;
        if (queriedProfileExtra.suspension_reason && !userSub.rejection_reason) userSub.rejection_reason = queriedProfileExtra.suspension_reason;
      }

      // Auto-expire safety compliance warning after 48 hours (2 days)
      const isWarningActive = (w) => {
        if (!w || !w.notes) return false;
        const issued = w.issuedAt || w.timestamp || w.created_at;
        const expires = w.expires_at || w.expiresAt || (issued ? new Date(new Date(issued).getTime() + 48 * 60 * 60 * 1000).toISOString() : null);
        if (!expires) return true;
        return new Date(expires).getTime() > Date.now();
      };

      if (resolvedSubmission?.warning_alert && !isWarningActive(resolvedSubmission.warning_alert)) {
        resolvedSubmission.warning_alert = null;
      }
      if (userSub?.warning_alert && !isWarningActive(userSub.warning_alert)) {
        userSub.warning_alert = null;
      }

      return res.status(200).json({
        success: true,
        submission: resolvedSubmission,
        vehicles: userSub ? (userSub.vehicles || []) : (queriedProfileExtra?.vehicles || []),
        notifications: userSub?.driver_notifications || queriedProfileExtra?.driver_notifications || [],
        wallet: {
          balance: resolvedBalance,
          welcomeBonusCredited: welcomeBonusCredited,
          transactions: resolvedTransactions
        },
        upi: {
          id: userSub ? (userSub.upi_id || '') : (queriedProfileExtra?.upi_id || ''),
          qr: userSub ? (userSub.upi_qr || '') : (queriedProfileExtra?.upi_qr || '')
        },
        status: finalStatus
      });
    }

    return res.status(200).json({
      success: true,
      submissions: allSubmissions,
      approvalQueue: buildApprovalQueue(allSubmissions)
    });
  }

  // -------------------------------------------------------------------------
  // POST: Submit KYC or Admin Decision (Approve / Reject)
  // -------------------------------------------------------------------------
  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (e) { body = {}; }
    }
    body = body || {};

    const action = body.action || 'submit';

    // -----------------------------------------------------------------------
    // ACTION: Admin Decision (Approve or Reject Driver KYC)
    // -----------------------------------------------------------------------
    if (action === 'decision') {
      const { id, userId, status, rejectionReason } = body;
      const cleanAdmin = String(body.adminEmail || body.admin_email || req.headers['x-admin-email'] || '').trim().toLowerCase();

      if (!isSuperAdminEmail(cleanAdmin)) {
        return res.status(403).json({
          success: false,
          error: 'Unauthorized: Only authorized compliance management team can review driver KYC submissions.'
        });
      }

      if (!status || !['approved', 'rejected', 'pending'].includes(status)) {
        return res.status(400).json({ success: false, error: 'Invalid status parameter.' });
      }

      const cleanReason = String(rejectionReason || body.rejection_reason || '').trim();
      if (status === 'rejected' && !cleanReason) {
        return res.status(400).json({
          success: false,
          error: 'A rejection reason is required when rejecting Driver KYC.'
        });
      }

      const targetId = userId || id || body.user_id || body.targetId || body.target_id;
      if (!targetId) {
        return res.status(400).json({ success: false, error: 'Target driver ID is required.' });
      }

      const isApproved = status === 'approved';
      const reviewedAt = new Date().toISOString();
      const savedReason = isApproved ? null : (cleanReason || 'Documents did not meet verification criteria.');

      // 1. Update ephemeral store if present
      const list = getStore();
      const idx = list.findIndex(s => s.id === targetId || s.user_id === targetId || (body.email && s.driver_email === body.email));
      if (idx !== -1) {
        list[idx].status = status;
        list[idx].kyc_status = status;
        list[idx].verification_status = status;
        list[idx].rejection_reason = savedReason;
        list[idx].reviewed_at = reviewedAt;
        list[idx].reviewed_by = cleanAdmin;
        if (list[idx].vehicles) {
          list[idx].vehicles.forEach(v => {
            const isPrimaryKycVeh = v.addition_type !== 'vehicle_addition' && (v.is_primary_kyc === true || String(v.id || '').startsWith('veh_primary_'));
            if (isPrimaryKycVeh) {
              v.status = status;
              v.rejection_reason = savedReason;
              v.reviewed_at = reviewedAt;
              v.reviewed_by = cleanAdmin;
            }
          });
        }
        if (isApproved && !list[idx].welcome_bonus_credited) {
          list[idx].wallet_balance = 100.00;
          list[idx].welcome_bonus_credited = true;
          if (!list[idx].wallet_transactions) list[idx].wallet_transactions = [];
          list[idx].wallet_transactions.unshift({
            id: 'tx_welcome_' + Date.now().toString(36),
            type: 'credit',
            amount: 100.00,
            description: '🎁 Routemate ₹100 Welcome Bonus Credited',
            timestamp: reviewedAt
          });
        }
        saveStore(list);
      }

      // 2. Update durable Supabase `profiles` table
      let resolvedEmail = body.email || body.driverEmail || body.driver_email || (idx !== -1 ? list[idx].driver_email : '');
      let resolvedName = idx !== -1 ? list[idx].driver_name : 'Driver';
      let resolvedPhone = idx !== -1 ? list[idx].driver_phone : '';
      let resolvedPrimaryVehicle = null;
      try {
        const pRow = await fetchProfileRowForDriver({ userId: targetId, email: resolvedEmail });
        if (pRow) {
          const meta = parseProfileRoleMeta(pRow.role);
          resolvedEmail = meta.email || meta.driver_email || resolvedEmail;
          resolvedName = meta.driver_name || pRow.name || resolvedName;
          resolvedPhone = meta.driver_phone || pRow.phone || resolvedPhone;
          meta.kyc_status = status;
          meta.verification_status = status;
          meta.is_verified = isApproved;
          meta.rejection_reason = savedReason;
          meta.reviewed_at = reviewedAt;
          meta.reviewed_by = cleanAdmin;
          if (Array.isArray(meta.vehicles)) {
            meta.vehicles.forEach(v => {
              const isPrimaryKycVeh = v.addition_type !== 'vehicle_addition' && (v.is_primary_kyc === true || String(v.id || '').startsWith('veh_primary_'));
              if (isPrimaryKycVeh) {
                v.status = status;
                v.rejection_reason = savedReason;
                v.reviewed_at = reviewedAt;
                v.reviewed_by = cleanAdmin;
                resolvedPrimaryVehicle = v;
              }
            });
          }
          if (isApproved && !meta.welcome_bonus_credited) {
            meta.wallet_balance = (meta.wallet_balance !== undefined) ? Number(meta.wallet_balance) + 100 : 100;
            meta.welcome_bonus_credited = true;
            if (!meta.wallet_transactions) meta.wallet_transactions = [];
            meta.wallet_transactions.unshift({
              id: 'tx_welcome_' + Date.now().toString(36),
              type: 'credit',
              amount: 100.00,
              description: '🎁 Routemate ₹100 Welcome Bonus Credited',
              timestamp: reviewedAt
            });
          }
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(pRow.id)}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              is_verified: isApproved,
              role: JSON.stringify(meta)
            })
          });
        }
      } catch (e) {
        console.warn('[KYC Decision] Supabase profiles sync notice:', e.message);
      }

      // 3. Best-effort sync to driver_kyc & approval_queue tables
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc?user_id=eq.${encodeURIComponent(targetId)}`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            status,
            kyc_status: status,
            verification_status: status,
            rejection_reason: savedReason,
            reviewed_by: cleanAdmin,
            reviewed_at: reviewedAt
          })
        }).catch(() => {});
      } catch (e) {}

      await syncDedicatedApprovalTables({
        entryType: 'driver_kyc',
        queueId: 'kyc_' + targetId,
        userId: targetId,
        driverName: resolvedName,
        driverPhone: resolvedPhone,
        driverEmail: resolvedEmail,
        status,
        rejectionReason: savedReason,
        reviewedBy: cleanAdmin,
        reviewedAt,
        vehicle: resolvedPrimaryVehicle
      });

      // 4. Send in-app notification to the driver
      await pushDriverNotification({
        userId: targetId,
        email: resolvedEmail,
        type: 'kyc_decision',
        title: isApproved ? '✅ Driver KYC Approved!' : '❌ Driver KYC Rejected',
        message: isApproved
          ? 'Your Driver KYC and primary vehicle are approved. You can now go Online and publish/accept rides!'
          : `Your Driver KYC was rejected: ${savedReason}. Please fix the issues and re-submit.`,
        status,
        reason: savedReason,
        reviewedBy: cleanAdmin
      });

      return res.status(200).json({
        success: true,
        message: isApproved ? 'Driver successfully approved! Notification sent & Welcome Bonus credited.' : 'Driver KYC rejected with reason saved.',
        status,
        rejectionReason: savedReason,
        reviewedBy: cleanAdmin,
        reviewedAt,
        targetId
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Driver Updates Personal UPI ID & QR Code
    // -----------------------------------------------------------------------
    if (action === 'update_upi') {
      const { userId, upiId, upiQr, vpa } = body;
      const cleanUserId = userId || body.user_id;
      const cleanUpi = String(upiId || vpa || body.upi_id || '').trim();
      const cleanEmail = String(body.email || body.driver_email || '').toLowerCase().trim();

      if ((!cleanUserId && !cleanEmail) || !cleanUpi) {
        return res.status(400).json({ success: false, error: 'User ID or Email, and UPI ID are required.' });
      }

      const list = getStore();
      const idx = list.findIndex(s => (cleanUserId && (s.id === cleanUserId || s.user_id === cleanUserId)) || (cleanEmail && (s.driver_email || '').toLowerCase() === cleanEmail));
      if (idx !== -1) {
        list[idx].upi_id = cleanUpi;
        list[idx].vpa = cleanUpi;
        if (upiQr || body.upi_qr) list[idx].upi_qr = upiQr || body.upi_qr;
        saveStore(list);
      }

      // 1. Update Supabase `profiles` table against auth.uid()
      try {
        let profFilter = (cleanUserId && isUUID(cleanUserId))
          ? `id=eq.${encodeURIComponent(cleanUserId)}`
          : (cleanEmail ? `or=(role.ilike.*${encodeURIComponent(cleanEmail)}*,phone.eq.${encodeURIComponent(cleanEmail)})` : `id=eq.${encodeURIComponent(cleanUserId)}`);

        // Fetch existing role JSON to avoid overwriting metadata
        let existingRole = {};
        const profGet = await fetch(`${SUPABASE_URL}/rest/v1/profiles?${profFilter}&select=*&limit=1`, {
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`
          }
        });
        if (profGet.ok) {
          const profRows = await profGet.json();
          if (profRows && profRows[0]) {
            try {
              if (profRows[0].role && typeof profRows[0].role === 'string' && profRows[0].role.includes('{')) {
                existingRole = JSON.parse(profRows[0].role);
              }
            } catch (e) {}
          }
        }

        existingRole.upi_id = cleanUpi;
        existingRole.vpa = cleanUpi;
        if (upiQr || body.upi_qr) existingRole.upi_qr = upiQr || body.upi_qr;

        await fetch(`${SUPABASE_URL}/rest/v1/profiles?${profFilter}`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            role: JSON.stringify(existingRole)
          })
        });

        // Also attempt direct column update in case upi_id/vpa columns exist
        try {
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?${profFilter}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              upi_id: cleanUpi,
              vpa: cleanUpi
            })
          });
        } catch (colErr) {}
      } catch (profErr) {
        console.warn('[Driver KYC API] profiles table UPI sync notice:', profErr.message);
      }

      // 2. Update Supabase `drivers` table against auth.uid()
      try {
        let drvFilter = (cleanUserId && isUUID(cleanUserId))
          ? `or=(id.eq.${encodeURIComponent(cleanUserId)},user_id.eq.${encodeURIComponent(cleanUserId)})`
          : (cleanEmail ? `or=(email.eq.${encodeURIComponent(cleanEmail)},user_id.eq.${encodeURIComponent(cleanUserId)})` : `user_id.eq.${encodeURIComponent(cleanUserId)}`);

        const drvPatch = await fetch(`${SUPABASE_URL}/rest/v1/drivers?${drvFilter}`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=representation'
          },
          body: JSON.stringify({
            upi_id: cleanUpi,
            vpa: cleanUpi,
            ...((upiQr || body.upi_qr) ? { upi_qr: upiQr || body.upi_qr } : {}),
            updated_at: new Date().toISOString()
          })
        });

        // If no rows updated or table exists, try upserting
        if (drvPatch.ok) {
          const drvRows = await drvPatch.json().catch(() => []);
          if (!drvRows || drvRows.length === 0) {
            await fetch(`${SUPABASE_URL}/rest/v1/drivers`, {
              method: 'POST',
              headers: {
                'apikey': SUPABASE_KEY,
                'Authorization': `Bearer ${SUPABASE_KEY}`,
                'Content-Type': 'application/json',
                'Prefer': 'resolution=merge-duplicates,return=representation'
              },
              body: JSON.stringify({
                id: cleanUserId,
                user_id: cleanUserId,
                upi_id: cleanUpi,
                vpa: cleanUpi,
                ...((upiQr || body.upi_qr) ? { upi_qr: upiQr || body.upi_qr } : {}),
                updated_at: new Date().toISOString()
              })
            });
          }
        }
      } catch (drvErr) {
        console.warn('[Driver KYC API] drivers table UPI sync notice:', drvErr.message);
      }

      // 3. Update Supabase `driver_kyc` table if available
      try {
        let kycFilter = cleanUserId && cleanEmail
          ? `or=(user_id.eq.${encodeURIComponent(cleanUserId)},driver_email.eq.${encodeURIComponent(cleanEmail)})`
          : (cleanUserId ? `or=(id.eq.${encodeURIComponent(cleanUserId)},user_id.eq.${encodeURIComponent(cleanUserId)})` : `driver_email.eq.${encodeURIComponent(cleanEmail)}`);
        await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc?${kycFilter}`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            upi_id: cleanUpi,
            vpa: cleanUpi,
            ...((upiQr || body.upi_qr) ? { upi_qr: upiQr || body.upi_qr } : {})
          })
        });
      } catch (e) {}

      return res.status(200).json({
        success: true,
        message: 'Direct P2P UPI ID saved successfully!',
        upiId: cleanUpi,
        vpa: cleanUpi
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Distance & Fare-Slab Based Dynamic Commission Deduction
    // Short Rides (Fare < ₹50 / Local <= 5km): Minimal micro-commission (₹2 Bike, ₹3 Auto/Car)
    // Medium Rides (₹50 - ₹150): Scaled moderate commission
    // Long Rides (Fare > ₹150 / Inter-city): Capped at standard (₹5 Bike, ₹10 Auto, ₹18 Car)
    // -----------------------------------------------------------------------
    if (action === 'deduct_commission') {
      const { userId, driverId, vehicleType, fare, distance, rideId, email, driverEmail, paymentMethod } = body;
      const targetId = userId || driverId || body.user_id;
      const cleanEmail = String(email || driverEmail || '').trim().toLowerCase();

      if (!targetId && !cleanEmail) {
        return res.status(400).json({ success: false, error: 'Driver identifier is required.' });
      }

      const vType = String(vehicleType || 'bike').toLowerCase();
      const numFare = Math.max(0, Number(fare) || 0);
      const numDist = Math.max(0, Number(distance) || 0);

      // Determine vehicle category
      let category = 'bike';
      if (vType.includes('car')) category = 'car';
      else if (vType.includes('auto')) category = 'auto';

      let commission = 5;
      let slab = 'long';
      let slabLabel = 'Standard Cap';

      if (numFare < 50 || (numDist > 0 && numDist <= 5 && numFare < 75)) {
        // Short / Local Rides (< ₹50)
        slab = 'short';
        slabLabel = 'Micro-Fee (Short Ride)';
        if (category === 'bike') commission = 2;
        else if (category === 'auto') commission = 3;
        else commission = 3;
      } else if (numFare <= 150) {
        // Medium Rides (₹50 - ₹150)
        slab = 'medium';
        slabLabel = 'Scaled Fee (Medium Ride)';
        if (category === 'bike') {
          commission = numFare <= 100 ? 3 : 4;
        } else if (category === 'auto') {
          commission = numFare <= 100 ? 6 : 8;
        } else {
          commission = numFare <= 100 ? 8 : 12;
        }
      } else {
        // Long Rides (Fare > ₹150 / Inter-city like Jangaon to Uppal)
        // Strictly capped at standard vehicle-category caps
        slab = 'long';
        slabLabel = 'Standard Cap (Long Ride)';
        if (category === 'bike') commission = 5;
        else if (category === 'auto') commission = 10;
        else commission = 18;
      }

      // 1. Fetch from Supabase profiles
      let profileRow = null;
      let meta = {};
      let curBal = null;
      let txs = [];

      try {
        let profUrl = `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(targetId)}&select=*&limit=1`;
        if (cleanEmail) {
          profUrl = `${SUPABASE_URL}/rest/v1/profiles?or=(id.eq.${encodeURIComponent(targetId)},phone.eq.${encodeURIComponent(cleanEmail)},role.ilike.*${encodeURIComponent(cleanEmail)}*)&select=*&limit=1`;
        }
        const profRes = await fetch(profUrl, {
          headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
        });
        if (profRes.ok) {
          const rows = await profRes.json();
          if (rows && rows.length > 0) {
            profileRow = rows[0];
            try {
              if (typeof profileRow.role === 'string' && (profileRow.role.startsWith('{') || profileRow.role.includes('{'))) {
                meta = JSON.parse(profileRow.role);
              }
            } catch (e) {}
            if (typeof meta.wallet_balance === 'number' && !isNaN(meta.wallet_balance)) {
              curBal = Number(meta.wallet_balance);
            }
            if (Array.isArray(meta.wallet_transactions)) {
              txs = [...meta.wallet_transactions];
            }
          }
        }
      } catch (e) {}

      // 2. Fallback to getStore
      const list = getStore();
      const idx = list.findIndex(s => 
        (targetId && (s.id === targetId || s.user_id === targetId)) ||
        (cleanEmail && s.driver_email && s.driver_email.trim().toLowerCase() === cleanEmail)
      );

      if (curBal === null && idx !== -1 && typeof list[idx].wallet_balance === 'number') {
        curBal = list[idx].wallet_balance;
        if (Array.isArray(list[idx].wallet_transactions) && txs.length === 0) {
          txs = [...list[idx].wallet_transactions];
        }
      }

      if (curBal === null) {
        curBal = 100;
      }

      const newBalance = Math.round((curBal - commission) * 100) / 100;
      const payMethodLabel = paymentMethod === 'cash' ? 'Cash' : 'UPI';
      const commTx = {
        id: 'tx_comm_' + Date.now().toString(36),
        type: 'debit',
        amount: commission,
        commission_amount: commission,
        fare_amount: numFare,
        driver_payout: Math.max(0, numFare - commission),
        vehicleType: category,
        slab: slab,
        fare: numFare,
        distance: numDist,
        description: `Platform fee for ${payMethodLabel} Ride #${rideId || 'TRIP'} (${category.toUpperCase()} • ${slabLabel} ₹${commission})`,
        timestamp: new Date().toISOString()
      };
      txs.unshift(commTx);

      // Save to Supabase profiles
      if (profileRow) {
        meta.wallet_balance = newBalance;
        meta.wallet_transactions = txs;
        try {
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(profileRow.id)}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ role: JSON.stringify(meta) })
          });
        } catch (e) {}
      }

      if (idx !== -1) {
        list[idx].wallet_balance = newBalance;
        list[idx].wallet_transactions = txs;
        saveStore(list);
      }

      return res.status(200).json({
        success: true,
        commissionDeducted: commission,
        commission_amount: commission,
        fare_amount: numFare,
        driver_payout: Math.max(0, numFare - commission),
        slab,
        slabLabel,
        fare: numFare,
        distance: numDist,
        newBalance,
        wallet_balance: newBalance,
        wallet_transactions: txs,
        isNegative: newBalance < 0
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Driver In-App Wallet Recharge (Instantaneous, No Admin Approval Required)
    // -----------------------------------------------------------------------
    if (action === 'recharge_wallet') {
      const { userId, amount, paymentId, currentBalance } = body;
      const cleanUserId = userId || body.user_id;
      const rechargeAmount = parseFloat(amount);

      if (!cleanUserId || isNaN(rechargeAmount) || rechargeAmount <= 0) {
        return res.status(400).json({ success: false, error: 'Valid user ID and recharge amount are required.' });
      }

      // Step 1: Query existing balance & transactions from Supabase profiles
      let profileRow = null;
      let roleMeta = {};
      let curBal = null;
      let txs = [];

      try {
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(cleanUserId || ''));
        const cleanEmail = String(body.email || body.userEmail || '').trim().toLowerCase();
        let rows = [];
        if (isUUID) {
          const profRes = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(cleanUserId)}&select=*&limit=1`, {
            headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
          });
          if (profRes.ok) rows = await profRes.json().catch(() => []);
        }
        if ((!rows || rows.length === 0) && cleanEmail) {
          const emailRes = await fetch(`${SUPABASE_URL}/rest/v1/profiles?or=(role.ilike.*${encodeURIComponent(cleanEmail)}*,phone.eq.${encodeURIComponent(cleanEmail)})&select=*&limit=1`, {
            headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
          });
          if (emailRes.ok) rows = await emailRes.json().catch(() => []);
        }
        if (rows && rows.length > 0) {
          profileRow = rows[0];
          try {
            if (typeof profileRow.role === 'string' && (profileRow.role.startsWith('{') || profileRow.role.includes('{'))) {
              roleMeta = JSON.parse(profileRow.role);
            }
          } catch (e) {}

          if (typeof roleMeta.wallet_balance === 'number' && !isNaN(roleMeta.wallet_balance)) {
            curBal = Number(roleMeta.wallet_balance);
          }
          if (Array.isArray(roleMeta.wallet_transactions)) {
            txs = [...roleMeta.wallet_transactions];
          }
        }
      } catch (e) {
        console.warn('[recharge_wallet] Profile fetch error:', e.message);
      }

      // Step 2: Check in-memory store if profile didn't specify balance
      const list = getStore();
      const idx = list.findIndex(s => s.id === cleanUserId || s.user_id === cleanUserId);
      if (curBal === null && idx !== -1 && typeof list[idx].wallet_balance === 'number') {
        curBal = list[idx].wallet_balance;
        if (Array.isArray(list[idx].wallet_transactions) && txs.length === 0) {
          txs = [...list[idx].wallet_transactions];
        }
      }

      // Step 3: Check client-supplied currentBalance
      if (curBal === null && typeof currentBalance === 'number' && !isNaN(currentBalance)) {
        curBal = Number(currentBalance);
      }

      // Step 4: If still null, check if admin / welcome bonus or default 0
      if (curBal === null) {
        const userEmail = roleMeta.email || (profileRow?.phone?.includes('@') ? profileRow.phone : '');
        curBal = isSuperAdminEmail(userEmail) || isSuperAdminEmail(cleanUserId) ? 100 : 0;
      }

      // Step 5: CUMULATIVE CALCULATION: strictly (curBal + rechargeAmount)
      // E.g. If balance is 100 and recharge is 10, new balance is 110!
      const newBalance = Math.round((curBal + rechargeAmount) * 100) / 100;

      // Step 6: Create new transaction
      const newTx = {
        id: 'tx_rech_' + Date.now().toString(36),
        type: 'credit',
        amount: rechargeAmount,
        paymentId: paymentId || ('RZP-' + Date.now().toString(36).toUpperCase()),
        description: `⚡ Wallet Online Top-Up (+₹${rechargeAmount})`,
        timestamp: new Date().toISOString()
      };
      txs.unshift(newTx);

      // Step 7: Update Supabase `profiles` table
      // CRITICAL: We preserve all user credentials and roleMeta, NEVER touching kyc_status!
      // Money top-up is instantaneous and does NOT require admin approval.
      roleMeta.wallet_balance = newBalance;
      roleMeta.wallet_transactions = txs;

      if (profileRow) {
        try {
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(profileRow.id)}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              role: JSON.stringify(roleMeta)
            })
          });
        } catch (e) {
          console.warn('[recharge_wallet] Supabase profile patch error:', e.message);
        }
      }

      // Step 8: Update persistent store ONLY if user already had a KYC submission
      // NEVER push a bare stub into list when idx === -1!
      if (idx !== -1) {
        list[idx].wallet_balance = newBalance;
        list[idx].wallet_transactions = txs;
        saveStore(list);
      }

      return res.status(200).json({
        success: true,
        message: `Wallet successfully recharged with ₹${rechargeAmount}!`,
        newBalance,
        wallet_balance: newBalance,
        wallet_transactions: txs
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Super Admin Driver Safety Action (Warning, Block, Unblock)
    // -----------------------------------------------------------------------
    if (action === 'safety_action') {
      const { targetId, actionType, notes } = body;
      const cleanAdmin = String(body.adminEmail || body.admin_email || req.headers['x-admin-email'] || '').trim().toLowerCase();
      if (!isSuperAdminEmail(cleanAdmin)) {
        return res.status(403).json({ success: false, error: 'Unauthorized: Only authorized compliance management team can take safety actions.' });
      }

      const list = getStore();
      const idx = list.findIndex(s => s.id === targetId || s.user_id === targetId);

      if (idx !== -1) {
        if (actionType === 'block' || actionType === 'suspend') {
          list[idx].status = 'suspended';
          list[idx].rejection_reason = notes || 'Driver account suspended by Super Admin due to safety compliance report';
        } else if (actionType === 'warning') {
          list[idx].warning_count = (list[idx].warning_count || 0) + 1;
          list[idx].warning_alert = { notes: notes || 'Official Safety Warning', issuedAt: new Date().toISOString() };
        } else if (actionType === 'unblock' || actionType === 'unsuspend') {
          list[idx].status = 'approved';
          list[idx].rejection_reason = null;
          list[idx].warning_alert = null;
        }
        saveStore(list);
      }

      // Update Supabase `profiles` table
      try {
        const profRes = await fetch(`${SUPABASE_URL}/rest/v1/profiles?or=(id.eq.${encodeURIComponent(targetId)},phone.eq.${encodeURIComponent(targetId)},role.ilike.*${encodeURIComponent(targetId)}*)&select=*&limit=1`, {
          headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
        });
        if (profRes.ok) {
          const rows = await profRes.json();
          if (rows && rows.length > 0) {
            const pRow = rows[0];
            let meta = {};
            try {
              if (typeof pRow.role === 'string' && (pRow.role.startsWith('{') || pRow.role.includes('{'))) {
                meta = JSON.parse(pRow.role);
              }
            } catch (e) {}

            if (actionType === 'block' || actionType === 'suspend') {
              meta.kyc_status = 'suspended';
              meta.is_suspended = true;
              meta.suspension_reason = notes || 'Driver account suspended due to passenger safety report.';
              meta.suspended_at = new Date().toISOString();
              meta.suspended_by = cleanAdmin;
              if (meta.vehicles) {
                meta.vehicles.forEach(v => { v.status = 'suspended'; });
              }
              await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(pRow.id)}`, {
                method: 'PATCH',
                headers: {
                  'apikey': SUPABASE_KEY,
                  'Authorization': `Bearer ${SUPABASE_KEY}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  role: JSON.stringify(meta),
                  is_verified: false
                })
              });

              // Insert suspension notice into public.notifications
              try {
                await fetch(`${SUPABASE_URL}/rest/v1/notifications`, {
                  method: 'POST',
                  headers: {
                    'apikey': SUPABASE_KEY,
                    'Authorization': `Bearer ${SUPABASE_KEY}`,
                    'Content-Type': 'application/json'
                  },
                  body: JSON.stringify({
                    user_id: pRow.id,
                    recipient_role: 'driver',
                    type: 'safety',
                    title: '🚫 Driver Account Suspended',
                    message: notes || 'Driver account suspended due to passenger safety report.',
                    data: {
                      suspendedBy: cleanAdmin,
                      suspendedAt: new Date().toISOString()
                    }
                  })
                });
              } catch (nErr) {}
            } else if (actionType === 'warning') {
              const now = new Date();
              const expiresAt = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
              const warningObj = {
                id: 'warn_' + Date.now().toString(36),
                notes: notes || 'Official Compliance Warning: Please adhere strictly to Routemate safety and speed guidelines.',
                issuedAt: now.toISOString(),
                expires_at: expiresAt,
                expiresAt: expiresAt,
                issuedBy: cleanAdmin
              };
              if (!Array.isArray(meta.warnings)) meta.warnings = [];
              meta.warnings.unshift(warningObj);
              meta.warning_count = meta.warnings.length;
              meta.warning_alert = warningObj;

              await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(pRow.id)}`, {
                method: 'PATCH',
                headers: {
                  'apikey': SUPABASE_KEY,
                  'Authorization': `Bearer ${SUPABASE_KEY}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  role: JSON.stringify(meta)
                })
              });

              // Insert warning alert into public.notifications
              try {
                await fetch(`${SUPABASE_URL}/rest/v1/notifications`, {
                  method: 'POST',
                  headers: {
                    'apikey': SUPABASE_KEY,
                    'Authorization': `Bearer ${SUPABASE_KEY}`,
                    'Content-Type': 'application/json'
                  },
                  body: JSON.stringify({
                    user_id: pRow.id,
                    recipient_role: 'driver',
                    type: 'safety',
                    title: '⚠️ Safety & Compliance Notice',
                    message: warningObj.notes,
                    data: {
                      warningId: warningObj.id,
                      issuedBy: cleanAdmin,
                      issuedAt: warningObj.issuedAt,
                      expires_at: expiresAt,
                      expiresAt: expiresAt
                    }
                  })
                });
              } catch (nErr) {}
            } else if (actionType === 'unblock' || actionType === 'unsuspend') {
              meta.kyc_status = 'approved';
              meta.is_suspended = false;
              meta.suspension_reason = null;
              meta.warning_alert = null;
              await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(pRow.id)}`, {
                method: 'PATCH',
                headers: {
                  'apikey': SUPABASE_KEY,
                  'Authorization': `Bearer ${SUPABASE_KEY}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  role: JSON.stringify(meta),
                  is_verified: true
                })
              });
            }
          }
        }
      } catch (e) {
        console.warn('[driver-kyc safety_action] Error patching profile:', e.message);
      }

      return res.status(200).json({
        success: true,
        message: `Safety action '${actionType}' completed successfully.`
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Clear User Notifications & Safety Alerts
    // -----------------------------------------------------------------------
    if (action === 'clear_notifications') {
      const cleanUserId = String(body.userId || body.user_id || '').trim();
      if (!cleanUserId) {
        return res.status(400).json({ success: false, error: 'User ID is required' });
      }

      // 1. Delete user-specific rows in Supabase notifications table
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/notifications?user_id=eq.${encodeURIComponent(cleanUserId)}`, {
          method: 'DELETE',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`
          }
        });
      } catch (err) {
        console.warn('[clear_notifications] delete notifications table warning:', err.message);
      }

      // 2. Clear warnings, warning_alert, broadcast_notifications in profiles.role
      try {
        const profRes = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(cleanUserId)}`, {
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`
          }
        });
        if (profRes.ok) {
          const profData = await profRes.json();
          const pRow = profData?.[0];
          if (pRow) {
            let meta = {};
            try {
              if (typeof pRow.role === 'string' && pRow.role.includes('{')) {
                meta = JSON.parse(pRow.role);
              }
            } catch (e) {}

            meta.warnings = [];
            meta.warning_count = 0;
            meta.warning_alert = null;
            meta.broadcast_notifications = [];
            meta.driver_notifications = [];
            meta.notifications_cleared_at = Date.now();

            await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(cleanUserId)}`, {
              method: 'PATCH',
              headers: {
                'apikey': SUPABASE_KEY,
                'Authorization': `Bearer ${SUPABASE_KEY}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ role: JSON.stringify(meta) })
            });
          }
        }
      } catch (pErr) {
        console.warn('[clear_notifications] profile patch warning:', pErr.message);
      }

      // 3. Clear from in-memory submissions store
      const list = getStore();
      const sIdx = list.findIndex(item => item.user_id === cleanUserId || item.id === cleanUserId);
      if (sIdx !== -1) {
        list[sIdx].warning_alert = null;
        list[sIdx].warning_count = 0;
        saveStore(list);
      }

      return res.status(200).json({
        success: true,
        message: 'Notifications cleared successfully.'
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Add Another Vehicle (or Re-submit Rejected Vehicle)
    // -----------------------------------------------------------------------
    if (action === 'add_vehicle') {
      const cleanUserId = String(body.user_id || body.userId || '').trim();
      const cleanDriverEmail = String(body.driver_email || body.driverEmail || '').trim().toLowerCase();
      const cleanVehNum = String(body.vehicle_number || body.vehicleNumber || '').trim().toUpperCase();
      const cleanVehType = String(body.vehicle_type || body.vehicleType || 'bike').toLowerCase();
      const cleanVehName = body.vehicle_name || body.vehicleName || (cleanVehType === 'car' ? 'Car Seat' : (cleanVehType === 'auto' ? 'Auto' : 'Bike'));
      const cleanVehColor = body.vehicle_color || body.vehicleColor || body.vehicle_colour || body.vehicleColour || 'Standard';
      const cleanVehChassis = String(body.vehicle_chassis || body.vehicleChassis || body.chassis_number || body.chassisNumber || '').trim().toUpperCase();
      const cleanRcPhoto = body.rc_photo || body.rcPhoto;
      const cleanInsurancePhoto = body.insurance_photo || body.insurancePhoto || null;
      const cleanCarDlPhoto = body.car_dl_photo || body.carDlPhoto || body.dl_photo || body.dlPhoto || null;
      const resubmitVehicleId = body.resubmit_vehicle_id || body.resubmitVehicleId || body.vehicle_id || body.vehicleId || null;

      if (!cleanUserId || !cleanVehNum || !cleanRcPhoto) {
        return res.status(400).json({
          success: false,
          error: 'Vehicle Number and Registration Certificate (RC) photo are mandatory.'
        });
      }

      // Load durable driver record from Supabase `profiles` + store fallback
      const pRow = await fetchProfileRowForDriver({ userId: cleanUserId, email: cleanDriverEmail });
      let profileMeta = pRow ? parseProfileRoleMeta(pRow.role) : {};
      const list = getStore();
      let sub = list.find(s =>
        s.user_id === cleanUserId || s.id === cleanUserId ||
        (cleanDriverEmail && (s.driver_email || '').toLowerCase() === cleanDriverEmail)
      );

      const resolvedKycStatus = profileMeta.kyc_status || sub?.status || 'not_submitted';
      if (resolvedKycStatus !== 'approved') {
        return res.status(403).json({
          success: false,
          error: 'Your primary Driver KYC must be approved by Admin before adding additional vehicles.'
        });
      }

      const mergedVehicles = Array.isArray(profileMeta.vehicles) && profileMeta.vehicles.length > 0
        ? [...profileMeta.vehicles]
        : (Array.isArray(sub?.vehicles) ? [...sub.vehicles] : []);

      // Ensure legacy approved primary vehicle is represented in vehicles array before adding a secondary one
      if (mergedVehicles.length === 0 && (profileMeta.vehicle_number || sub?.vehicle_number)) {
        mergedVehicles.push({
          id: 'veh_primary_' + cleanUserId,
          user_id: cleanUserId,
          vehicle_number: profileMeta.vehicle_number || sub.vehicle_number,
          vehicle_chassis: profileMeta.vehicle_chassis || sub?.vehicle_chassis || '',
          chassis_number: profileMeta.vehicle_chassis || sub?.chassis_number || '',
          vehicle_type: profileMeta.vehicle_type || sub?.vehicle_type || 'bike',
          vehicle_name: profileMeta.vehicle_name || sub?.vehicle_name || 'Primary Vehicle',
          vehicle_color: profileMeta.vehicle_color || sub?.vehicle_color || 'Standard',
          rc_photo: profileMeta.rc_photo || sub?.rc_photo || '',
          insurance_photo: profileMeta.insurance_photo || sub?.insurance_photo || null,
          status: resolvedKycStatus,
          is_primary_kyc: true,
          addition_type: 'initial_kyc',
          is_default: true,
          submitted_at: profileMeta.submitted_at || sub?.submitted_at || new Date().toISOString()
        });
      }

      if (cleanVehType === 'car') {
        const hasExistingDl = Boolean(profileMeta.dl_front_photo || profileMeta.dl_number || sub?.dl_front_photo || sub?.dl_number);
        if (!hasExistingDl && !cleanCarDlPhoto) {
          return res.status(400).json({
            success: false,
            error: 'A valid Car Driving License (LMV / 4-Wheeler) document is required to register a Car.'
          });
        }
      }

      const normNewNum = normalizeVehNum(cleanVehNum);
      const duplicateOther = mergedVehicles.find(v =>
        v.id !== resubmitVehicleId &&
        normalizeVehNum(v.vehicle_number) === normNewNum &&
        v.status !== 'rejected'
      );
      if (duplicateOther) {
        return res.status(400).json({
          success: false,
          error: `Vehicle ${cleanVehNum} is already ${duplicateOther.status || 'registered'} under your account.`
        });
      }

      const carSeatCapacity = cleanVehType === 'car'
        ? Math.min(8, Math.max(1, parseInt(body.car_seat_capacity || body.carSeatCapacity || body.seat_capacity || 4, 10)))
        : (cleanVehType === 'auto' ? 3 : 1);

      const submittedAt = new Date().toISOString();
      const existingRejIdx = mergedVehicles.findIndex(v =>
        (resubmitVehicleId && v.id === resubmitVehicleId) ||
        (normalizeVehNum(v.vehicle_number) === normNewNum && v.status === 'rejected')
      );

      let savedVehicle;
      if (existingRejIdx !== -1) {
        const prevVeh = mergedVehicles[existingRejIdx];
        savedVehicle = {
          ...prevVeh,
          vehicle_number: cleanVehNum,
          vehicle_chassis: cleanVehChassis || prevVeh.vehicle_chassis,
          chassis_number: cleanVehChassis || prevVeh.chassis_number,
          vehicle_type: cleanVehType,
          vehicle_name: cleanVehName,
          vehicle_color: cleanVehColor,
          car_seat_capacity: carSeatCapacity,
          seat_capacity: carSeatCapacity,
          rc_photo: cleanRcPhoto,
          insurance_photo: cleanInsurancePhoto || prevVeh.insurance_photo || null,
          dl_photo: cleanCarDlPhoto || prevVeh.dl_photo || null,
          status: 'pending',
          verification_status: 'pending',
          rejection_reason: null,
          reviewed_by: null,
          reviewed_at: null,
          addition_type: prevVeh.addition_type || 'vehicle_addition',
          submitted_at: submittedAt
        };
        mergedVehicles[existingRejIdx] = savedVehicle;
      } else {
        savedVehicle = {
          id: 'veh_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
          user_id: cleanUserId,
          vehicle_number: cleanVehNum,
          vehicle_chassis: cleanVehChassis,
          chassis_number: cleanVehChassis,
          vehicle_type: cleanVehType,
          vehicle_name: cleanVehName,
          vehicle_color: cleanVehColor,
          car_seat_capacity: carSeatCapacity,
          seat_capacity: carSeatCapacity,
          rc_photo: cleanRcPhoto,
          insurance_photo: cleanInsurancePhoto,
          dl_photo: cleanCarDlPhoto,
          status: 'pending', // Strictly Pending Admin approval (no auto-approval)
          verification_status: 'pending',
          is_primary_kyc: false,
          addition_type: 'vehicle_addition',
          rejection_reason: null,
          reviewed_by: null,
          reviewed_at: null,
          is_default: false,
          submitted_at: submittedAt
        };
        mergedVehicles.push(savedVehicle);
      }

      if (!sub) {
        sub = {
          id: pRow?.id || cleanUserId,
          user_id: cleanUserId,
          driver_name: body.driver_name || body.driverName || profileMeta.driver_name || pRow?.name || 'Driver',
          driver_email: cleanDriverEmail || profileMeta.email || '',
          driver_phone: body.driver_phone || body.driverPhone || profileMeta.driver_phone || pRow?.phone || '',
          dl_number: profileMeta.dl_number || '',
          vehicle_number: profileMeta.vehicle_number || cleanVehNum,
          status: resolvedKycStatus,
          vehicles: mergedVehicles
        };
        list.push(sub);
      } else {
        sub.vehicles = mergedVehicles;
      }
      saveStore(list);

      // Persist durably into Supabase `profiles.role` JSON
      if (pRow) {
        try {
          profileMeta.vehicles = mergedVehicles;
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(pRow.id)}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ role: JSON.stringify(profileMeta) })
          });
        } catch (profErr) {
          console.warn('[add_vehicle] Supabase profiles sync error:', profErr.message);
        }
      }

      // Best-effort sync to driver_kyc, driver_vehicles & approval_queue
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc?or=(id.eq.${encodeURIComponent(cleanUserId)},user_id.eq.${encodeURIComponent(cleanUserId)})`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            notes: JSON.stringify({ vehicles: mergedVehicles })
          })
        }).catch(() => {});
      } catch (e) {}

      await syncDedicatedApprovalTables({
        entryType: 'vehicle_addition',
        queueId: 'veh_' + savedVehicle.id,
        userId: cleanUserId,
        driverName: sub.driver_name,
        driverPhone: sub.driver_phone,
        driverEmail: sub.driver_email,
        status: 'pending',
        rejectionReason: null,
        reviewedBy: null,
        reviewedAt: null,
        submittedAt,
        vehicle: savedVehicle
      });

      return res.status(200).json({
        success: true,
        message: 'Vehicle submitted! Status is Pending Admin Approval and queued for review.',
        vehicle: savedVehicle,
        vehicles: mergedVehicles
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Switch Active Vehicle
    // -----------------------------------------------------------------------
    if (action === 'switch_vehicle') {
      const { user_id, userId, vehicle_id, vehicleId, email } = body;
      const cleanUserId = String(user_id || userId || '').trim();
      const targetVehId = String(vehicle_id || vehicleId || '').trim();

      const pRow = await fetchProfileRowForDriver({ userId: cleanUserId, email });
      const profileMeta = pRow ? parseProfileRoleMeta(pRow.role) : {};
      const list = getStore();
      const sub = list.find(s => s.user_id === cleanUserId || s.id === cleanUserId);

      const vehicles = (Array.isArray(profileMeta.vehicles) && profileMeta.vehicles.length > 0)
        ? [...profileMeta.vehicles]
        : (Array.isArray(sub?.vehicles) ? [...sub.vehicles] : []);

      if (vehicles.length === 0) {
        return res.status(404).json({ success: false, error: 'Vehicle records not found.' });
      }

      const target = vehicles.find(v => v.id === targetVehId);
      if (!target) {
        return res.status(404).json({ success: false, error: 'Vehicle not found.' });
      }

      if (target.status !== 'approved') {
        return res.status(403).json({
          success: false,
          error: `Vehicle ${target.vehicle_number} is currently ${target.status || 'pending'}. Only Admin-approved vehicles can be activated for rides.`
        });
      }

      vehicles.forEach(v => {
        v.is_default = (v.id === targetVehId);
      });

      if (sub) {
        sub.vehicles = vehicles;
        sub.vehicle_number = target.vehicle_number;
        sub.vehicle_type = target.vehicle_type;
        if (target.car_seat_capacity) sub.car_seat_capacity = target.car_seat_capacity;
        saveStore(list);
      }

      if (pRow) {
        try {
          profileMeta.vehicles = vehicles;
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(pRow.id)}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ role: JSON.stringify(profileMeta) })
          });
        } catch (e) {}
      }

      return res.status(200).json({
        success: true,
        message: `Switched active driving vehicle to ${target.vehicle_name || target.vehicle_number}`,
        activeVehicle: target,
        vehicles
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Super Admin Decision for Secondary Vehicle
    // -----------------------------------------------------------------------
    if (action === 'vehicle_decision') {
      const targetUserId = body.user_id || body.userId || body.targetId || body.id;
      const targetVehicleId = body.vehicle_id || body.vehicleId;
      const targetEmail = body.email || body.driverEmail || body.driver_email || '';
      const { status, rejectionReason } = body;
      const cleanAdmin = String(body.adminEmail || body.admin_email || req.headers['x-admin-email'] || '').trim().toLowerCase();

      if (!isSuperAdminEmail(cleanAdmin)) {
        return res.status(403).json({
          success: false,
          error: 'Unauthorized: Only authorized compliance management team can verify vehicles.'
        });
      }

      if (!status || !['approved', 'rejected', 'pending'].includes(status)) {
        return res.status(400).json({ success: false, error: 'Invalid vehicle status parameter.' });
      }

      const cleanReason = String(rejectionReason || body.rejection_reason || '').trim();
      if (status === 'rejected' && !cleanReason) {
        return res.status(400).json({
          success: false,
          error: 'Rejection reason is required when rejecting a vehicle.'
        });
      }

      const pRow = await fetchProfileRowForDriver({ userId: targetUserId, email: targetEmail });
      const profileMeta = pRow ? parseProfileRoleMeta(pRow.role) : {};
      const list = getStore();
      const sub = list.find(s =>
        (targetUserId && (s.user_id === targetUserId || s.id === targetUserId)) ||
        (s.vehicles && s.vehicles.some(v => v.id === targetVehicleId))
      );

      let vehicles = (Array.isArray(profileMeta.vehicles) && profileMeta.vehicles.length > 0)
        ? [...profileMeta.vehicles]
        : (Array.isArray(sub?.vehicles) ? [...sub.vehicles] : []);

      const targetVeh = vehicles.find(v => v.id === targetVehicleId);
      if (!targetVeh) {
        return res.status(404).json({ success: false, error: 'Target vehicle not found.' });
      }

      const reviewedAt = new Date().toISOString();
      const savedReason = (status === 'rejected') ? (cleanReason || 'RC / Vehicle document did not pass verification.') : null;
      targetVeh.status = status;
      targetVeh.verification_status = status;
      targetVeh.rejection_reason = savedReason;
      targetVeh.reviewed_at = reviewedAt;
      targetVeh.reviewed_by = cleanAdmin;

      if (status === 'approved' && !vehicles.some(v => v.is_default && v.status === 'approved')) {
        targetVeh.is_default = true;
      } else if (status === 'rejected' && targetVeh.is_default) {
        targetVeh.is_default = false;
        const firstApproved = vehicles.find(v => v.status === 'approved');
        if (firstApproved) firstApproved.is_default = true;
      }

      if (sub) {
        sub.vehicles = vehicles;
        saveStore(list);
      }

      const driverEmail = profileMeta.email || profileMeta.driver_email || sub?.driver_email || targetEmail;
      const driverName = profileMeta.driver_name || pRow?.name || sub?.driver_name || 'Driver';
      const driverPhone = profileMeta.driver_phone || pRow?.phone || sub?.driver_phone || '';

      if (pRow) {
        try {
          profileMeta.vehicles = vehicles;
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(pRow.id)}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ role: JSON.stringify(profileMeta) })
          });
        } catch (e) {}
      }

      await syncDedicatedApprovalTables({
        entryType: 'vehicle_addition',
        queueId: 'veh_' + targetVeh.id,
        userId: pRow?.id || targetUserId,
        driverName,
        driverPhone,
        driverEmail,
        status,
        rejectionReason: savedReason,
        reviewedBy: cleanAdmin,
        reviewedAt,
        submittedAt: targetVeh.submitted_at,
        vehicle: targetVeh
      });

      await pushDriverNotification({
        userId: pRow?.id || targetUserId,
        email: driverEmail,
        type: 'vehicle_decision',
        title: status === 'approved'
          ? `✅ Vehicle Approved: ${targetVeh.vehicle_number}`
          : `❌ Vehicle Rejected: ${targetVeh.vehicle_number}`,
        message: status === 'approved'
          ? `Your vehicle ${targetVeh.vehicle_name || ''} (${targetVeh.vehicle_number}) is approved and ready to publish/accept rides.`
          : `Vehicle ${targetVeh.vehicle_number} was rejected: ${savedReason}. Please fix and re-submit.`,
        status,
        reason: savedReason,
        vehicleId: targetVeh.id,
        vehicleNumber: targetVeh.vehicle_number,
        reviewedBy: cleanAdmin
      });

      return res.status(200).json({
        success: true,
        message: `Vehicle ${targetVeh.vehicle_number} status updated to ${status}!`,
        vehicle: targetVeh,
        vehicles,
        reviewedBy: cleanAdmin,
        reviewedAt
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Delete Account & Associated Data (Database-Level Purge)
    // -----------------------------------------------------------------------
    if (action === 'delete_account') {
      const { userId, email } = body;
      const cleanUserId = userId || body.user_id;
      const cleanEmail = String(email || body.driver_email || '').toLowerCase().trim();

      if (!cleanUserId && !cleanEmail) {
        return res.status(400).json({ success: false, error: 'User ID or Email is required to delete account.' });
      }

      console.log('🗑️ [DELETE ACCOUNT REQUEST] Database-level purge for user:', cleanUserId, cleanEmail);

      // 1. Remove from local file store fallback
      try {
        const list = getStore();
        const updatedList = list.filter(s => {
          const matchesId = cleanUserId && (s.id === cleanUserId || s.user_id === cleanUserId);
          const matchesEmail = cleanEmail && (s.driver_email || '').toLowerCase() === cleanEmail;
          return !matchesId && !matchesEmail;
        });
        saveStore(updatedList);
      } catch (storeErr) {
        console.warn('Store delete notice:', storeErr);
      }

      // 2. Delete from Supabase `profiles` table using auth.uid() & email match
      try {
        if (cleanUserId && isUUID(cleanUserId)) {
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(cleanUserId)}`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
        if (cleanEmail) {
          await fetch(`${SUPABASE_URL}/rest/v1/profiles?role.ilike.*${encodeURIComponent(cleanEmail)}*`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
      } catch (profErr) {
        console.warn('Profiles delete notice:', profErr.message);
      }

      // 3. Delete from Supabase `drivers` table using auth.uid() & email
      try {
        if (cleanUserId) {
          await fetch(`${SUPABASE_URL}/rest/v1/drivers?or=(id.eq.${encodeURIComponent(cleanUserId)},user_id.eq.${encodeURIComponent(cleanUserId)})`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
        if (cleanEmail) {
          await fetch(`${SUPABASE_URL}/rest/v1/drivers?or=(email.eq.${encodeURIComponent(cleanEmail)},driver_email.eq.${encodeURIComponent(cleanEmail)})`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
      } catch (drvErr) {
        console.warn('Drivers delete notice:', drvErr.message);
      }

      // 4. Delete from Supabase `vehicles` table using auth.uid()
      try {
        if (cleanUserId) {
          await fetch(`${SUPABASE_URL}/rest/v1/vehicles?or=(user_id.eq.${encodeURIComponent(cleanUserId)},driver_id.eq.${encodeURIComponent(cleanUserId)})`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
      } catch (vehErr) {
        console.warn('Vehicles delete notice:', vehErr.message);
      }

      // 5. Delete from Supabase `driver_kyc` table
      try {
        if (cleanUserId) {
          await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc?or=(id.eq.${encodeURIComponent(cleanUserId)},user_id.eq.${encodeURIComponent(cleanUserId)})`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
        if (cleanEmail) {
          await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc?driver_email.eq.${encodeURIComponent(cleanEmail)}`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
      } catch (kycErr) {
        console.warn('Driver KYC delete notice:', kycErr.message);
      }

      // 6. Delete user rides
      try {
        if (cleanUserId) {
          await fetch(`${SUPABASE_URL}/rest/v1/rides?or=(rider_id.eq.${encodeURIComponent(cleanUserId)},driver_id.eq.${encodeURIComponent(cleanUserId)})`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
        if (cleanEmail) {
          await fetch(`${SUPABASE_URL}/rest/v1/rides?rider_email.eq.${encodeURIComponent(cleanEmail)}`, {
            method: 'DELETE',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
        }
      } catch (ridesErr) {
        console.warn('Rides delete notice:', ridesErr.message);
      }

      // 7. If Supabase Service Role Key is configured, purge user from auth.users
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (serviceRoleKey && cleanUserId && isUUID(cleanUserId)) {
        try {
          await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(cleanUserId)}`, {
            method: 'DELETE',
            headers: {
              'apikey': serviceRoleKey,
              'Authorization': `Bearer ${serviceRoleKey}`
            }
          });
          console.log('✅ [ADMIN AUTH PURGE] User deleted from auth.users:', cleanUserId);
        } catch (authPurgeErr) {
          console.warn('Auth admin user purge notice:', authPurgeErr.message);
        }
      }

      return res.status(200).json({
        success: true,
        message: 'Account, profile, driver records, vehicles, and all associated data have been permanently deleted.'
      });
    }

    // -----------------------------------------------------------------------
    // ACTION: Expire Ride Request (60s Expiry Timeout)
    // -----------------------------------------------------------------------
    if (action === 'expire_ride') {
      const { requestId, rideId } = body;
      const targetId = requestId || rideId || body.id;
      if (!targetId) return res.status(400).json({ success: false, error: 'Ride ID is required' });

      try {
        const filter = isUUID(targetId)
          ? `or=(id.eq.${encodeURIComponent(targetId)},vehicle_number.eq.${encodeURIComponent(targetId)})`
          : `vehicle_number=eq.${encodeURIComponent(targetId)}`;

        await fetch(`${SUPABASE_URL}/rest/v1/rides?${filter}`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            status: 'cancelled'
          })
        });
      } catch (e) {
        console.warn('Expire ride API notice:', e.message);
      }

      return res.status(200).json({ success: true, message: 'Ride expired' });
    }

    // -----------------------------------------------------------------------
    // ACTION: Atomic Accept Ride Request (Conflict Prevention & DB Lock Fix)
    // -----------------------------------------------------------------------
    if (action === 'accept_ride') {
      const { requestId, rideId, dbId, driver } = body;
      const targetId = dbId || requestId || rideId || body.id;
      if (!targetId || !driver) {
        return res.status(400).json({ success: false, error: 'Ride target identifier and Driver payload are required' });
      }

      // Enforce strict Admin Approval for BOTH Driver KYC and Active Vehicle
      const approvalCheck = await verifyDriverAndVehicleApproved({
        userId: driver.id,
        email: driver.email,
        vehicleNumber: driver.vehicleNumber || driver.vehicle_number,
        vehicleType: driver.vehicleType || driver.vehicle_type
      });
      if (!approvalCheck.allowed) {
        return res.status(403).json({
          success: false,
          kycBlocked: true,
          code: approvalCheck.code,
          error: approvalCheck.reason,
          message: approvalCheck.reason
        });
      }

      try {
        let filter = '';
        if (dbId && isUUID(dbId)) {
          filter = `id=eq.${encodeURIComponent(dbId)}`;
        } else if (isUUID(targetId)) {
          filter = `id=eq.${encodeURIComponent(targetId)}`;
        } else {
          filter = `vehicle_number=eq.${encodeURIComponent(targetId)}`;
        }

        const getRes = await fetch(`${SUPABASE_URL}/rest/v1/rides?${filter}&select=*&limit=1`, {
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`
          }
        });
        const rows = await getRes.json().catch(() => []);
        let existingRow = Array.isArray(rows) && rows[0] ? rows[0] : null;

        if (!existingRow && !isUUID(targetId)) {
          // Fallback search by notes
          const noteRes = await fetch(`${SUPABASE_URL}/rest/v1/rides?notes=ilike.*${encodeURIComponent(targetId)}*&select=*&limit=1`, {
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`
            }
          });
          const noteRows = await noteRes.json().catch(() => []);
          if (Array.isArray(noteRows) && noteRows[0]) {
            existingRow = noteRows[0];
          }
        }

        if (!existingRow) {
          return res.status(404).json({ success: false, notFound: true, message: 'Ride request not found or has already expired.' });
        }

        let existingNotes = {};
        try {
          existingNotes = typeof existingRow.notes === 'string' ? JSON.parse(existingRow.notes || '{}') : (existingRow.notes || {});
        } catch (_) {}

        const currentStatus = String(existingRow.status || existingNotes.status || '').toLowerCase();
        const assignedDriverId = existingRow.driver_id || existingNotes.driverId || existingNotes.driver?.id;
        const assignedDriverEmail = existingNotes.driverEmail || existingNotes.driver?.email;

        // Idempotency: Driver already accepted this trip
        if (assignedDriverId && (assignedDriverId === driver.id || (driver.email && assignedDriverEmail === driver.email))) {
          return res.status(200).json({ success: true, alreadyAccepted: true, row: existingRow });
        }

        // Conflict: Another driver already assigned
        if ((currentStatus === 'accepted' || existingNotes.status === 'driver_accepted' || existingNotes.status === 'ride_started') && assignedDriverId && assignedDriverId !== driver.id) {
          return res.status(200).json({ success: false, alreadyTaken: true, message: 'This ride has already been accepted by another driver.' });
        }

        if (currentStatus === 'cancelled' || existingNotes.status === 'cancelled') {
          return res.status(200).json({ success: false, cancelled: true, message: 'This ride was cancelled by the commuter.' });
        }

        // Vehicle Mode Lock Check: Ensure driver's active vehicle matches ride's required vehicle
        const reqVehicleType = String(existingNotes.vehicleType || existingRow.vehicle_type || 'bike').toLowerCase();
        const driverVehicleType = String(driver.vehicleType || driver.vehicle_type || 'bike').toLowerCase();
        if (reqVehicleType && driverVehicleType && reqVehicleType !== driverVehicleType) {
          return res.status(400).json({
            success: false,
            vehicleMismatch: true,
            message: `Vehicle mismatch: This ride requires a ${reqVehicleType}, but your active vehicle is ${driverVehicleType}.`
          });
        }

        const mergedNotes = {
          ...existingNotes,
          isRequest: true,
          status: 'driver_accepted',
          driverId: driver.id,
          driverName: driver.name,
          driverPhone: driver.phone,
          driverEmail: driver.email,
          driver: driver,
          acceptedAt: new Date().toISOString()
        };

        const patchBody = {
          status: 'accepted',
          driver_name: driver.name || 'Verified Driver',
          driver_role: 'Driver',
          notes: JSON.stringify(mergedNotes)
        };
        if (isUUID(driver.id)) {
          patchBody.driver_id = driver.id;
        }

        let patchRes = await fetch(`${SUPABASE_URL}/rest/v1/rides?id=eq.${encodeURIComponent(existingRow.id)}`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=representation'
          },
          body: JSON.stringify(patchBody)
        });
        let patchData = await patchRes.json().catch(() => []);

        // Safe Fallback: If status check constraint (code 23514) blocks 'accepted', retry with status: 'active'
        if (!patchRes.ok && (patchData?.code === '23514' || String(patchData?.message || '').includes('check constraint'))) {
          console.log('⚠️ Status check constraint detected in API, retrying with status: active and notes.status: driver_accepted');
          patchBody.status = 'active';
          patchRes = await fetch(`${SUPABASE_URL}/rest/v1/rides?id=eq.${encodeURIComponent(existingRow.id)}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json',
              'Prefer': 'return=representation'
            },
            body: JSON.stringify(patchBody)
          });
          patchData = await patchRes.json().catch(() => []);
        }

        const finalRow = Array.isArray(patchData) && patchData[0] ? patchData[0] : { ...existingRow, ...patchBody, notes: mergedNotes };

        return res.status(200).json({
          success: true,
          message: 'Ride accepted successfully',
          row: finalRow
        });
      } catch (e) {
        console.warn('Accept ride API error:', e.message);
        return res.status(500).json({ success: false, error: e.message });
      }
    }

    // -----------------------------------------------------------------------
    // ACTION: Driver Document Upload & Submission
    // -----------------------------------------------------------------------
    const cleanUserId = body.user_id || body.userId;
    const cleanDriverName = body.driver_name || body.driverName;
    const cleanDriverPhone = body.driver_phone || body.driverPhone || '';
    const cleanDriverEmail = body.driver_email || body.driverEmail || '';
    const cleanDriverPhoto = body.driver_photo || body.driverPhoto || null;
    const cleanDlNumber = body.dl_number || body.dlNumber;
    const cleanDlFront = body.dl_front_photo || body.dlFrontPhoto || body.dl_front;
    const cleanDlBack = body.dl_back_photo || body.dlBackPhoto || body.dl_back;
    const cleanAadhaarNumber = body.aadhaar_number || body.aadhaarNumber;
    const cleanAadhaarFront = body.aadhaar_front_photo || body.aadhaarFrontPhoto || body.aadhaar_front;
    const cleanAadhaarBack = body.aadhaar_back_photo || body.aadhaarBackPhoto || body.aadhaar_back;
    const cleanVehicleNumber = body.vehicle_number || body.vehicleNumber;
    const cleanVehicleChassis = String(body.vehicle_chassis || body.vehicleChassis || body.chassis_number || body.chassisNumber || '').trim().toUpperCase();
    const cleanVehicleType = body.vehicle_type || body.vehicleType || 'bike';
    const cleanVehicleName = body.vehicle_name || body.vehicleName || (cleanVehicleType === 'car' ? 'Car Seat' : (cleanVehicleType === 'auto' ? 'Auto' : 'Two-Wheeler / Bike'));
    const cleanVehicleColor = body.vehicle_color || body.vehicleColor || body.vehicle_colour || body.vehicleColour || 'Standard';
    const cleanRcPhoto = body.rc_photo || body.rcPhoto;
    const cleanInsurancePhoto = body.insurance_photo || body.insurancePhoto || null;
    const cleanUpiId = String(body.upi_id || body.upiId || body.driver_upi_id || body.driverUpiId || '').trim();
    const cleanUpiQr = body.upi_qr || body.upiQr || body.driver_upi_qr || body.driverUpiQr || null;

    if (!cleanUserId || !cleanDriverName || !cleanDlNumber || !cleanAadhaarNumber || !cleanVehicleNumber) {
      return res.status(400).json({
        success: false,
        error: 'Missing mandatory fields: Name, DL Number, Aadhaar Number, and Vehicle Number are required.'
      });
    }

    if (!cleanUpiId) {
      return res.status(400).json({
        success: false,
        error: 'Direct P2P UPI ID (VPA) is mandatory so commuter payments route directly to you from day one.'
      });
    }

    const upiRegex = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z0-9.\-_]{2,32}$/;
    if (!upiRegex.test(cleanUpiId)) {
      return res.status(400).json({
        success: false,
        error: 'Please enter a valid personal UPI ID format (e.g. yourname@oksbi or 9848012345@paytm).'
      });
    }

    if (!cleanDlFront || !cleanDlBack) {
      return res.status(400).json({
        success: false,
        error: 'Both front and back photos of your Driving License are mandatory.'
      });
    }

    if (!cleanAadhaarFront || !cleanAadhaarBack) {
      return res.status(400).json({
        success: false,
        error: 'Both front and back photos of your Aadhaar Card are mandatory.'
      });
    }

    if (!cleanRcPhoto) {
      return res.status(400).json({
        success: false,
        error: 'Vehicle Registration Certificate (RC) document photo is mandatory.'
      });
    }

    const primaryVehSubmittedAt = new Date().toISOString();
    const primaryVehicleRecord = {
      id: 'veh_primary_' + cleanUserId,
      user_id: cleanUserId,
      vehicle_number: String(cleanVehicleNumber).trim().toUpperCase(),
      vehicle_chassis: cleanVehicleChassis,
      chassis_number: cleanVehicleChassis,
      vehicle_type: cleanVehicleType,
      vehicle_name: cleanVehicleName,
      vehicle_color: cleanVehicleColor,
      car_seat_capacity: cleanVehicleType === 'car' ? Math.min(8, Math.max(1, parseInt(body.car_seat_capacity || body.carSeatCapacity || body.seat_capacity || 4, 10))) : (cleanVehicleType === 'auto' ? 3 : 1),
      seat_capacity: cleanVehicleType === 'car' ? Math.min(8, Math.max(1, parseInt(body.car_seat_capacity || body.carSeatCapacity || body.seat_capacity || 4, 10))) : (cleanVehicleType === 'auto' ? 3 : 1),
      rc_photo: cleanRcPhoto,
      insurance_photo: cleanInsurancePhoto,
      status: 'pending',
      verification_status: 'pending',
      is_primary_kyc: true,
      addition_type: 'initial_kyc',
      rejection_reason: null,
      reviewed_by: null,
      reviewed_at: null,
      is_default: true,
      submitted_at: primaryVehSubmittedAt
    };

    const existingPRow = await fetchProfileRowForDriver({ userId: cleanUserId, email: cleanDriverEmail });
    const existingMeta = existingPRow ? parseProfileRoleMeta(existingPRow.role) : {};
    const preservedSecondaryVehicles = (Array.isArray(existingMeta.vehicles) ? existingMeta.vehicles : []).filter(
      v => v && v.id !== primaryVehicleRecord.id && v.addition_type === 'vehicle_addition'
    );
    const mergedKycVehicles = [primaryVehicleRecord, ...preservedSecondaryVehicles];

    const submissionRecord = {
      id: cleanUserId,
      user_id: cleanUserId,
      driver_name: String(cleanDriverName).trim(),
      driver_phone: String(cleanDriverPhone).trim(),
      driver_email: String(cleanDriverEmail).trim().toLowerCase(),
      driver_photo: cleanDriverPhoto,
      dl_number: String(cleanDlNumber).trim().toUpperCase(),
      dl_front_photo: cleanDlFront,
      dl_back_photo: cleanDlBack,
      aadhaar_number: String(cleanAadhaarNumber).replace(/\s/g, '').trim(),
      aadhaar_front_photo: cleanAadhaarFront,
      aadhaar_back_photo: cleanAadhaarBack,
      vehicle_number: String(cleanVehicleNumber).trim().toUpperCase(),
      vehicle_chassis: cleanVehicleChassis,
      chassis_number: cleanVehicleChassis,
      vehicle_type: cleanVehicleType,
      vehicle_name: cleanVehicleName,
      vehicle_color: cleanVehicleColor,
      rc_photo: cleanRcPhoto,
      insurance_photo: cleanInsurancePhoto,
      upi_id: cleanUpiId,
      upi_qr: cleanUpiQr,
      wallet_balance: existingMeta.wallet_balance || 0,
      welcome_bonus_credited: Boolean(existingMeta.welcome_bonus_credited),
      wallet_transactions: Array.isArray(existingMeta.wallet_transactions) ? existingMeta.wallet_transactions : [],
      status: 'pending', // Strictly Pending Approval (never auto-approved)
      kyc_status: 'pending',
      verification_status: 'pending',
      rejection_reason: null,
      reviewed_by: null,
      reviewed_at: null,
      submitted_at: primaryVehSubmittedAt,
      car_seat_capacity: primaryVehicleRecord.car_seat_capacity,
      vehicles: mergedKycVehicles
    };

    // 1. Save / Upsert to Supabase `driver_kyc` table
    try {
      // Check if row exists for user_id
      const checkRes = await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc?user_id=eq.${encodeURIComponent(cleanUserId)}&select=id`, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`
        }
      });
      let existingRows = [];
      if (checkRes.ok) existingRows = await checkRes.json();

      const supaPayload = {
        user_id: cleanUserId,
        driver_name: submissionRecord.driver_name,
        driver_phone: submissionRecord.driver_phone,
        driver_email: submissionRecord.driver_email,
        driver_photo: submissionRecord.driver_photo,
        dl_number: submissionRecord.dl_number,
        dl_front_photo: submissionRecord.dl_front_photo,
        dl_back_photo: submissionRecord.dl_back_photo,
        aadhaar_number: submissionRecord.aadhaar_number,
        aadhaar_front_photo: submissionRecord.aadhaar_front_photo,
        aadhaar_back_photo: submissionRecord.aadhaar_back_photo,
        vehicle_number: submissionRecord.vehicle_number,
        rc_photo: submissionRecord.rc_photo,
        upi_id: cleanUpiId,
        upi_qr: cleanUpiQr,
        vehicle_name: cleanVehicleName,
        vehicle_color: cleanVehicleColor,
        vehicle_type: cleanVehicleType,
        status: 'pending',
        submitted_at: submissionRecord.submitted_at
      };

      if (existingRows && Array.isArray(existingRows) && existingRows.length > 0) {
        await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc?user_id=eq.${encodeURIComponent(cleanUserId)}`, {
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(supaPayload)
        });
      } else {
        if (isUUID(cleanUserId)) supaPayload.id = cleanUserId;
        await fetch(`${SUPABASE_URL}/rest/v1/driver_kyc`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(supaPayload)
        });
      }
    } catch (supaErr) {
      console.warn('[Driver KYC API] driver_kyc table insert notice:', supaErr.message);
    }

    // 2. Sync to Supabase `profiles` table (Non-destructive merge to protect user session & credentials)
    try {
      let profFilter = (cleanUserId && isUUID(cleanUserId))
        ? `id=eq.${encodeURIComponent(cleanUserId)}`
        : `or=(phone.eq.${encodeURIComponent(submissionRecord.driver_email)},role.ilike.*${encodeURIComponent(submissionRecord.driver_email)}*)`;

      let existingRoleData = {};
      try {
        const getProf = await fetch(`${SUPABASE_URL}/rest/v1/profiles?${profFilter}&select=*&limit=1`, {
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`
          }
        });
        if (getProf.ok) {
          const rows = await getProf.json();
          if (rows && rows[0]) {
            if (rows[0].role && typeof rows[0].role === 'string' && rows[0].role.includes('{')) {
              try { existingRoleData = JSON.parse(rows[0].role); } catch (e) {}
            }
          }
        }
      } catch (e) {}

      const mergedRole = {
        ...existingRoleData,
        email: existingRoleData.email || submissionRecord.driver_email,
        phone: existingRoleData.phone || submissionRecord.driver_phone,
        kyc_status: 'pending',
        verification_status: 'pending',
        is_verified: false,
        rejection_reason: null,
        reviewed_by: null,
        reviewed_at: null,
        driver_name: submissionRecord.driver_name,
        driver_email: submissionRecord.driver_email,
        driver_phone: submissionRecord.driver_phone,
        driver_photo: submissionRecord.driver_photo,
        dl_number: submissionRecord.dl_number,
        dl_front_photo: submissionRecord.dl_front_photo,
        dl_back_photo: submissionRecord.dl_back_photo,
        aadhaar_number: submissionRecord.aadhaar_number,
        aadhaar_front_photo: submissionRecord.aadhaar_front_photo,
        aadhaar_back_photo: submissionRecord.aadhaar_back_photo,
        vehicle_number: submissionRecord.vehicle_number,
        vehicle_chassis: cleanVehicleChassis,
        chassis_number: cleanVehicleChassis,
        vehicle_name: submissionRecord.vehicle_name,
        vehicle_color: submissionRecord.vehicle_color,
        vehicle_type: submissionRecord.vehicle_type,
        rc_photo: submissionRecord.rc_photo,
        insurance_photo: submissionRecord.insurance_photo,
        upi_id: cleanUpiId,
        vpa: cleanUpiId,
        upi_qr: cleanUpiQr,
        submitted_at: submissionRecord.submitted_at,
        vehicles: submissionRecord.vehicles
      };

      await fetch(`${SUPABASE_URL}/rest/v1/profiles?${profFilter}`, {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          role: JSON.stringify(mergedRole),
          is_verified: false // Strictly pending Admin approval (no auto-approval)
        })
      });
    } catch (profErr) {
      console.warn('[Driver KYC API] profiles table sync notice:', profErr.message);
    }

    // 2b. Sync to Supabase `drivers` table against auth.uid()
    try {
      let drvFilter = (cleanUserId && isUUID(cleanUserId))
        ? `or=(id.eq.${encodeURIComponent(cleanUserId)},user_id.eq.${encodeURIComponent(cleanUserId)})`
        : `user_id.eq.${encodeURIComponent(cleanUserId)}`;

      const drvPatch = await fetch(`${SUPABASE_URL}/rest/v1/drivers?${drvFilter}`, {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=representation'
        },
        body: JSON.stringify({
          upi_id: cleanUpiId,
          vpa: cleanUpiId,
          upi_qr: cleanUpiQr,
          status: 'pending',
          updated_at: new Date().toISOString()
        })
      });

      if (drvPatch.ok) {
        const drvRows = await drvPatch.json().catch(() => []);
        if (!drvRows || drvRows.length === 0) {
          await fetch(`${SUPABASE_URL}/rest/v1/drivers`, {
            method: 'POST',
            headers: {
              'apikey': SUPABASE_KEY,
              'Authorization': `Bearer ${SUPABASE_KEY}`,
              'Content-Type': 'application/json',
              'Prefer': 'resolution=merge-duplicates,return=representation'
            },
            body: JSON.stringify({
              id: cleanUserId,
              user_id: cleanUserId,
              upi_id: cleanUpiId,
              vpa: cleanUpiId,
              upi_qr: cleanUpiQr,
              name: submissionRecord.driver_name,
              phone: submissionRecord.driver_phone,
              email: submissionRecord.driver_email,
              vehicle_number: submissionRecord.vehicle_number,
              vehicle_type: submissionRecord.vehicle_type,
              status: 'pending',
              updated_at: new Date().toISOString()
            })
          });
        }
      }
    } catch (drvErr) {
      console.warn('[Driver KYC API] drivers table sync notice on submit:', drvErr.message);
    }

    await syncDedicatedApprovalTables({
      entryType: 'driver_kyc',
      queueId: 'kyc_' + cleanUserId,
      userId: cleanUserId,
      driverName: submissionRecord.driver_name,
      driverPhone: submissionRecord.driver_phone,
      driverEmail: submissionRecord.driver_email,
      status: 'pending',
      rejectionReason: null,
      reviewedBy: null,
      reviewedAt: null,
      submittedAt: submissionRecord.submitted_at,
      vehicle: primaryVehicleRecord
    });

    // 3. Save to persistent store
    const list = getStore();
    const existingIdx = list.findIndex(s => s.user_id === cleanUserId || s.id === cleanUserId);
    if (existingIdx !== -1) {
      list[existingIdx] = submissionRecord;
    } else {
      list.unshift(submissionRecord);
    }
    saveStore(list);

    return res.status(200).json({
      success: true,
      message: 'Documents Under Review - Pending Verification. Your account will be verified and approved within 24 to 48 hours.',
      status: 'pending',
      verification_status: 'pending',
      submission: submissionRecord
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
};

module.exports.verifyDriverAndVehicleApproved = verifyDriverAndVehicleApproved;
