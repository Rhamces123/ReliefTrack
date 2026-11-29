import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  onSnapshot,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore'
import { db } from '../firebase.js'
import { extractBarangay, extractPurokSitio } from '../utils/priorityEngine.js'

const COLLECTION = 'adminNotifications'

function mapNotificationDoc(d) {
  const data = d.data()
  return {
    docId: d.id,
    ...data,
    createdAt: data.createdAt?.toDate?.() ?? null,
    readAt: data.readAt?.toDate?.() ?? null,
  }
}

export function subscribeAdminNotifications(onData, onError) {
  const q = query(collection(db, COLLECTION), orderBy('createdAt', 'desc'))
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map(mapNotificationDoc)),
    (err) => onError?.(err)
  )
}

/**
 * Generates a High-Risk Notification for a request if one does not already exist.
 * Uses deterministic document ID `highrisk_${requestDocId}` to guarantee zero duplicates.
 */
export async function ensureHighRiskNotification(request, evaluation) {
  if (!request?.docId || evaluation?.priorityLevel !== 'HIGH-RISK') {
    return { created: false }
  }

  const notifId = `highrisk_${request.docId}`
  const notifRef = doc(db, COLLECTION, notifId)

  // Check if notification already exists (admins can read; non-admins will get permission-denied on read,
  // in which case we proceed directly to setDoc which is allowed on create and blocked on overwrite).
  try {
    const existing = await getDoc(notifRef)
    if (existing.exists()) {
      return { created: false, docId: notifId }
    }
  } catch (readErr) {
    if (readErr?.code !== 'permission-denied') {
      throw readErr
    }
  }

  const barangay = extractBarangay(request)
  const purokSitio = extractPurokSitio(request)
  const matchedArea = evaluation.matchedHighRiskArea
  const primaryReason =
    evaluation.priorityReasons?.[0] ||
    `Household located in registered High-Risk Area (${matchedArea?.areaName || barangay})`

  try {
    await setDoc(notifRef, {
      type: 'HIGH_RISK_REQUEST',
      requestDocId: request.docId,
      requestId: request.requestId || '',
      householdNumber: request.householdNumber || 'N/A',
      requesterName: request.requesterName || request.createdByName || 'Beneficiary',
      barangay,
      purokSitio,
      location: request.location || barangay,
      matchedAreaName: matchedArea?.areaName || '',
      riskLevel: matchedArea?.riskLevel || 'High',
      priorityLevel: 'HIGH-RISK',
      priorityScore: evaluation.priorityScore || 0,
      reason: primaryReason,
      reasons: evaluation.priorityReasons || [primaryReason],
      read: false,
      createdAt: serverTimestamp(),
    })
  } catch (writeErr) {
    // If doc already exists, Firestore rules block non-admin update (deduplication enforced at DB level)
    if (writeErr?.code === 'permission-denied') {
      return { created: false, docId: notifId }
    }
    throw writeErr
  }

  return { created: true, docId: notifId }
}

export async function markNotificationAsRead(notifId) {
  if (!notifId) return
  await updateDoc(doc(db, COLLECTION, notifId), {
    read: true,
    readAt: serverTimestamp(),
  })
}

export async function markAllNotificationsAsRead(notifications = []) {
  const unread = notifications.filter((n) => !n.read && n.docId)
  if (unread.length === 0) return
  const batch = writeBatch(db)
  for (const n of unread) {
    batch.update(doc(db, COLLECTION, n.docId), {
      read: true,
      readAt: serverTimestamp(),
    })
  }
  await batch.commit()
}

export async function deleteAdminNotification(notifId) {
  if (!notifId) return
  await deleteDoc(doc(db, COLLECTION, notifId))
}
