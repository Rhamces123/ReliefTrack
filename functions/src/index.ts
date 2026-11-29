import * as admin from "firebase-admin";
import * as functions from "firebase-functions";
import * as sgMail from "@sendgrid/mail";

admin.initializeApp();

// Initialize SendGrid - key from functions config or env
const sendgridKey = (functions.config() as any)?.sendgrid?.key || process.env.SENDGRID_API_KEY;
if (sendgridKey) {
  sgMail.setApiKey(sendgridKey);
}

function parseUserAgent(ua: string): string {
  if (!ua) return "Unknown device";
  // simple parse
  let browser = "Unknown Browser";
  if (ua.includes("Chrome") && !ua.includes("Edg")) browser = "Chrome";
  else if (ua.includes("Firefox")) browser = "Firefox";
  else if (ua.includes("Safari") && !ua.includes("Chrome")) browser = "Safari";
  else if (ua.includes("Edg")) browser = "Edge";
  let os = "Unknown OS";
  if (ua.includes("Windows")) os = "Windows";
  else if (ua.includes("Android")) os = "Android";
  else if (ua.includes("iPhone") || ua.includes("iPad")) os = "iOS";
  else if (ua.includes("Mac OS")) os = "macOS";
  else if (ua.includes("Linux")) os = "Linux";
  return `${browser} on ${os}`;
}

async function geolocate(ip: string): Promise<{ city: string; country: string }> {
  if (!ip || ip === "unknown" || ip.startsWith("127.") || ip.startsWith("::1")) {
    return { city: "Unknown", country: "Philippines" };
  }
  // Strip IPv6 prefix ::ffff:
  const cleanIp = ip.replace(/^::ffff:/, "");
  try {
    const res = await fetch(`https://ipinfo.io/${cleanIp}/json`);
    if (!res.ok) throw new Error("geo failed");
    const data: any = await res.json();
    return { city: data.city || "Unknown", country: data.country || "PH" };
  } catch {
    return { city: "Unknown", country: "Philippines" };
  }
}

async function sendAlertEmail(
  to: string,
  data: { name: string; device: string; city: string; country: string; time: string; ip: string }
): Promise<void> {
  if (!sendgridKey) {
    console.warn("SendGrid key not configured, skipping email");
    return;
  }
  const from = "relieftrack@gmail.com";
  const subject = `🔐 New Device Login - ReliefTrack - ${data.time} (PHT)`;
  const text = `Hello ${data.name},

A new device just signed into your ReliefTrack account:

Device: ${data.device}
Location: ${data.city}, ${data.country}
Time: ${data.time} (Philippines Time - Asia/Manila)
IP: ${data.ip}

If this wasn't you, please secure your account immediately:
- Change your password in the app Settings
- Review your login history

If this was you, you can ignore this email. This device will be remembered as trusted.

— ReliefTrack Security`;

  const html = `
  <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:12px">
    <h2 style="color:#1e293b">🔐 New Device Login</h2>
    <p>Hello <strong>${data.name}</strong>,</p>
    <p>A new device just signed into your <strong>ReliefTrack</strong> account:</p>
    <table style="width:100%;background:white;border-radius:8px;padding:16px;border:1px solid #e2e8f0">
      <tr><td style="padding:8px;color:#64748b">📱 Device</td><td style="padding:8px;font-weight:600">${data.device}</td></tr>
      <tr><td style="padding:8px;color:#64748b">📍 Location</td><td style="padding:8px;font-weight:600">${data.city}, ${data.country}</td></tr>
      <tr><td style="padding:8px;color:#64748b">🕐 Time</td><td style="padding:8px;font-weight:600">${data.time} (PHT)</td></tr>
      <tr><td style="padding:8px;color:#64748b">🌐 IP</td><td style="padding:8px;font-family:monospace">${data.ip}</td></tr>
    </table>
    <div style="margin-top:20px;padding:16px;background:#fef2f2;border-radius:8px;border:1px solid #fecaca">
      <strong style="color:#dc2626">If this wasn't you:</strong>
      <p style="margin:8px 0 0">Change your password immediately in the app Settings and review your login history.</p>
    </div>
    <p style="color:#64748b;font-size:12px;margin-top:20px">If this was you, you can ignore this email. This device will be remembered.</p>
    <p style="color:#94a3b8;font-size:12px">— ReliefTrack Security</p>
  </div>`;

  await sgMail.send({ to, from, subject, text, html });
}

export const registerDevice = functions
  .region("asia-southeast1")
  .https.onCall(async (data: any, context: functions.https.CallableContext) => {
    if (!context.auth) {
      throw new functions.https.HttpsError("unauthenticated", "Must be logged in");
    }
    const uid = context.auth.uid;
    const ipRaw = (context.rawRequest as any)?.ip || (context.rawRequest.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || "unknown";
    const { fingerprintHash, userAgent } = data || {};
    if (!fingerprintHash || typeof fingerprintHash !== "string") {
      throw new functions.https.HttpsError("invalid-argument", "fingerprintHash required");
    }

    const userDoc = await admin.firestore().doc(`users/${uid}`).get();
    if (!userDoc.exists) {
      throw new functions.https.HttpsError("not-found", "User profile not found");
    }
    const userEmail: string = userDoc.get("email");
    const displayName: string = userDoc.get("displayName") || userEmail?.split("@")[0] || "User";
    if (!userEmail) throw new functions.https.HttpsError("failed-precondition", "User has no email");

    // Check known devices
    const devicesRef = admin.firestore().collection(`users/${uid}/knownDevices`);
    const snap = await devicesRef.where("fingerprintHash", "==", fingerprintHash).limit(1).get();

    const now = admin.firestore.Timestamp.now();
    let isNewDevice = false;
    let deviceId = "";

    if (snap.empty) {
      isNewDevice = true;
      const geo = await geolocate(ipRaw);
      // Only Philippines-focused, but keep country for display
      const deviceRef = devicesRef.doc();
      deviceId = deviceRef.id;
      await deviceRef.set({
        fingerprintHash,
        userAgent: userAgent || "",
        ip: ipRaw,
        city: geo.city,
        country: geo.country,
        firstSeen: now,
        lastSeen: now,
        isTrusted: false,
      });

      const phTime = now.toDate().toLocaleString("en-PH", {
        timeZone: "Asia/Manila",
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      });

      // Try send email, but don't fail the whole call if email fails (log only)
      try {
        await sendAlertEmail(userEmail, {
          name: displayName,
          device: parseUserAgent(userAgent || ""),
          city: geo.city,
          country: geo.country,
          time: phTime,
          ip: ipRaw,
        });
      } catch (e) {
        console.error("SendGrid email failed:", e);
      }
    } else {
      const doc = snap.docs[0];
      deviceId = doc.id;
      await doc.ref.update({ lastSeen: now, userAgent: userAgent || doc.get("userAgent") });
    }

    await admin.firestore().collection(`users/${uid}/loginHistory`).add({
      timestamp: now,
      deviceId,
      isNewDevice,
      emailSent: isNewDevice,
      ip: ipRaw,
    });

    return { isNewDevice, deviceId };
  });

export const deleteUserAccount = functions
  .region("asia-southeast1")
  .https.onCall(async (data: { uid?: string; email?: string }, context: functions.https.CallableContext) => {
    if (!context.auth) {
      throw new functions.https.HttpsError("unauthenticated", "Must be logged in as an administrator.");
    }
    const callerUid = context.auth.uid;
    const callerDoc = await admin.firestore().doc(`users/${callerUid}`).get();
    const callerRole = callerDoc.get("role");
    const callerEmail = callerDoc.get("email");
    const isAdmin = callerRole === "Admin" || callerEmail === "admin@relieftrack.com";
    if (!isAdmin) {
      throw new functions.https.HttpsError("permission-denied", "Only administrators can delete user accounts.");
    }

    const { uid, email } = data || {};
    let targetUid = uid;

    if (!targetUid && email) {
      try {
        const userRecord = await admin.auth().getUserByEmail(email);
        targetUid = userRecord.uid;
      } catch (err: any) {
        console.warn("Could not find user by email in auth:", err?.message);
      }
    }

    // 1. Delete from Firebase Authentication
    if (targetUid) {
      try {
        await admin.auth().deleteUser(targetUid);
      } catch (authErr: any) {
        console.warn("Error deleting from Firebase Auth:", authErr?.message);
      }
    } else if (email) {
      try {
        const userRecord = await admin.auth().getUserByEmail(email);
        await admin.auth().deleteUser(userRecord.uid);
      } catch (authErr: any) {
        console.warn("Error deleting by email from Firebase Auth:", authErr?.message);
      }
    }

    // 2. Delete from Cloud Firestore
    if (targetUid) {
      try {
        await admin.firestore().doc(`users/${targetUid}`).delete();
      } catch (err) {}
    }
    if (email) {
      const cleanEmail = email.toLowerCase().trim();
      const placeholderId = `user_${cleanEmail.replace(/[^a-zA-Z0-9]/g, "_")}`;
      try {
        await admin.firestore().doc(`users/${placeholderId}`).delete();
      } catch (err) {}
      const snap = await admin.firestore().collection("users").where("email", "==", cleanEmail).get();
      for (const d of snap.docs) {
        await d.ref.delete();
      }
      // Record in deletedUsers tracking collection so seeded mock list never recreates it
      await admin.firestore().doc(`deletedUsers/${cleanEmail.replace(/[^a-zA-Z0-9]/g, "_")}`).set({
        email: cleanEmail,
        deletedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    return { success: true };
  });

function normalizeLoc(value: string): string {
  if (!value || typeof value !== "string") return "";
  return value
    .toLowerCase()
    .replace(/\b(brgy\.?|barangay|purok|prk\.?|sitio|st\.?)\b/gi, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const RISK_RANK: Record<string, number> = { Critical: 3, High: 2, Elevated: 1 };

async function evaluateAndPersistRequestPriority(
  docRef: admin.firestore.DocumentReference,
  reqData: admin.firestore.DocumentData,
  requestDocId: string
): Promise<void> {
  const db = admin.firestore();

  const [areasSnap, criteriaSnap] = await Promise.all([
    db.collection("highRiskAreas").where("status", "==", "Active").get(),
    db.doc("priorityCriteria/default").get(),
  ]);

  const criteria = {
    highRiskAreaWeight: 50,
    totallyDamagedEnabled: true,
    totallyDamagedWeight: 30,
    partiallyDamagedEnabled: true,
    partiallyDamagedWeight: 15,
    vulnerableMembersEnabled: true,
    vulnerableMembersWeight: 15,
    is4PsBeneficiaryEnabled: true,
    is4PsBeneficiaryWeight: 10,
    informalSettlerEnabled: true,
    informalSettlerWeight: 5,
    largeHouseholdEnabled: true,
    largeHouseholdWeight: 5,
    largeHouseholdThreshold: 5,
    ...(criteriaSnap.exists ? criteriaSnap.data() : {}),
  };

  const reqBrgy = normalizeLoc(reqData.barangay || "");
  const reqPurok = normalizeLoc(reqData.purokSitio || "");
  const reqLoc = normalizeLoc(reqData.location || "");

  const matchedAreas: any[] = [];
  for (const d of areasSnap.docs) {
    const area = { docId: d.id, ...d.data() } as any;
    const aBrgy = normalizeLoc(area.barangay || "");
    const aPurok = normalizeLoc(area.purokSitio || "");
    const aName = normalizeLoc(area.areaName || "");
    if (!aBrgy && !aPurok && !aName) continue;

    const brgyMatch = !!aBrgy && (reqBrgy === aBrgy || reqBrgy.includes(aBrgy) || reqLoc.includes(aBrgy));
    const purokMatch = !!aPurok && (reqPurok === aPurok || reqPurok.includes(aPurok) || reqLoc.includes(aPurok));
    const nameMatch = !!aName && reqLoc.includes(aName);

    let isMatch = false;
    if (aBrgy && aPurok) isMatch = brgyMatch && (purokMatch || nameMatch);
    else if (aBrgy) isMatch = brgyMatch || nameMatch;
    else if (aPurok) isMatch = purokMatch || nameMatch;
    else if (aName) isMatch = nameMatch;

    if (isMatch) matchedAreas.push(area);
  }

  matchedAreas.sort((a, b) => (RISK_RANK[b.riskLevel] || 0) - (RISK_RANK[a.riskLevel] || 0));
  const best = matchedAreas[0] || null;
  const isHighRisk = !!best;

  const reasons: string[] = [];
  let score = 0;

  if (isHighRisk) {
    const w = Math.max(1, Number(criteria.highRiskAreaWeight) || 50);
    score += w;
    const locLabel = [best.areaName, best.barangay ? `Brgy. ${best.barangay}` : "", best.purokSitio || ""]
      .filter(Boolean)
      .join(", ");
    reasons.push(`Household located in registered High-Risk Area (${locLabel} — ${best.riskLevel || "High"} Risk) [+${w} pts]`);
  } else {
    reasons.push("Household is not located in any registered active High-Risk Area (Low-Risk Location)");
  }

  const damage = String(reqData.shelterDamage || "").toLowerCase();
  if (damage === "totally-damaged" && criteria.totallyDamagedEnabled) {
    const w = Math.max(0, Number(criteria.totallyDamagedWeight) || 0);
    score += w;
    reasons.push(`Shelter classified as Totally Damaged [+${w} pts]`);
  } else if (damage === "partially-damaged" && criteria.partiallyDamagedEnabled) {
    const w = Math.max(0, Number(criteria.partiallyDamagedWeight) || 0);
    score += w;
    reasons.push(`Shelter classified as Partially Damaged [+${w} pts]`);
  }

  if (criteria.vulnerableMembersEnabled && reqData.categories) {
    const cats = reqData.categories;
    const hasVuln =
      Number(cats.pwd?.count) > 0 ||
      Number(cats.pregnantWomen?.count) > 0 ||
      Number(cats.elders?.count) > 0 ||
      Number(cats.childrenBelow7?.count) > 0;
    if (hasVuln) {
      const w = Math.max(0, Number(criteria.vulnerableMembersWeight) || 0);
      score += w;
      reasons.push(`Vulnerable household members present [+${w} pts]`);
    }
  }

  if (criteria.is4PsBeneficiaryEnabled && reqData.is4PsBeneficiary) {
    const w = Math.max(0, Number(criteria.is4PsBeneficiaryWeight) || 0);
    score += w;
    reasons.push(`Registered 4Ps Beneficiary household [+${w} pts]`);
  }

  if (criteria.informalSettlerEnabled && String(reqData.houseOwnership || "").toLowerCase() === "informal-settler") {
    const w = Math.max(0, Number(criteria.informalSettlerWeight) || 0);
    score += w;
    reasons.push(`Informal settler household classification [+${w} pts]`);
  }

  const threshold = Math.max(1, Number(criteria.largeHouseholdThreshold) || 5);
  if (criteria.largeHouseholdEnabled && Number(reqData.familyMembers || 0) >= threshold) {
    const w = Math.max(0, Number(criteria.largeHouseholdWeight) || 0);
    score += w;
    reasons.push(`Large household size (${reqData.familyMembers} members, ≥ ${threshold}) [+${w} pts]`);
  }

  const matchedHighRiskArea = best
    ? {
        docId: best.docId,
        areaName: best.areaName || "",
        barangay: best.barangay || "",
        purokSitio: best.purokSitio || "",
        riskLevel: best.riskLevel || "High",
      }
    : null;

  await docRef.update({
    priorityLevel: isHighRisk ? "HIGH-RISK" : "LOW-RISK",
    priorityScore: score,
    priorityReasons: reasons,
    matchedHighRiskArea,
    assessedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  if (isHighRisk) {
    const notifId = `highrisk_${requestDocId}`;
    const notifRef = db.doc(`adminNotifications/${notifId}`);
    const existing = await notifRef.get();
    if (!existing.exists) {
      await notifRef.set({
        type: "HIGH_RISK_REQUEST",
        requestDocId,
        requestId: reqData.requestId || "",
        householdNumber: reqData.householdNumber || "N/A",
        requesterName: reqData.requesterName || reqData.createdByName || "Beneficiary",
        barangay: reqData.barangay || "",
        purokSitio: reqData.purokSitio || "",
        location: reqData.location || reqData.barangay || "",
        matchedAreaName: best.areaName || "",
        riskLevel: best.riskLevel || "High",
        priorityLevel: "HIGH-RISK",
        priorityScore: score,
        reason: reasons[0],
        reasons,
        read: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
  }
}

export const onReliefRequestCreated = functions
  .region("asia-southeast1")
  .firestore.document("reliefRequests/{requestId}")
  .onCreate(async (snap, context) => {
    const reqData = snap.data() || {};
    await evaluateAndPersistRequestPriority(snap.ref, reqData, context.params.requestId);
  });

export const onReliefRequestUpdated = functions
  .region("asia-southeast1")
  .firestore.document("reliefRequests/{requestId}")
  .onUpdate(async (change, context) => {
    const before = change.before.data() || {};
    const after = change.after.data() || {};

    // Only recalculate when priority-relevant household/location/damage fields changed
    const relevantChanged =
      before.location !== after.location ||
      before.barangay !== after.barangay ||
      before.purokSitio !== after.purokSitio ||
      before.shelterDamage !== after.shelterDamage ||
      before.is4PsBeneficiary !== after.is4PsBeneficiary ||
      before.houseOwnership !== after.houseOwnership ||
      before.familyMembers !== after.familyMembers ||
      JSON.stringify(before.categories || {}) !== JSON.stringify(after.categories || {});

    if (!relevantChanged) {
      return;
    }

    await evaluateAndPersistRequestPriority(change.after.ref, after, context.params.requestId);
  });
