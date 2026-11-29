import {
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore'
import { db } from '../firebase.js'
import {
  DEFAULT_PRIORITY_CRITERIA,
  evaluateRequestPriority,
} from '../utils/priorityEngine.js'
import { ensureHighRiskNotification } from './notifications.js'

const COLLECTION = 'priorityCriteria'
const DOC_ID = 'default'

function assertAdmin(user) {
  const adminEmail = import.meta.env.VITE_ADMIN_EMAIL
  const isAdmin =
    user?.role === 'Admin' ||
    (adminEmail && user?.email?.toLowerCase() === adminEmail.toLowerCase()) ||
    user?.email?.toLowerCase() === 'admin@relieftrack.com'
  if (!isAdmin) {
    throw new Error('Unauthorized: Only administrators can manage priority assessment criteria.')
  }
}

function sanitizeCriteria(raw = {}) {
  const clampWeight = (val, fallback, min = 0, max = 100) => {
    const n = Number(val)
    if (isNaN(n)) return fallback
    return Math.min(max, Math.max(min, Math.round(n)))
  }

  return {
    // High-Risk Area is always enabled so high-risk locations always receive highest priority
    highRiskAreaEnabled: true,
    highRiskAreaWeight: clampWeight(
      raw.highRiskAreaWeight,
      DEFAULT_PRIORITY_CRITERIA.highRiskAreaWeight,
      20,
      100
    ),
    totallyDamagedEnabled: raw.totallyDamagedEnabled !== false,
    totallyDamagedWeight: clampWeight(
      raw.totallyDamagedWeight,
      DEFAULT_PRIORITY_CRITERIA.totallyDamagedWeight
    ),
    partiallyDamagedEnabled: raw.partiallyDamagedEnabled !== false,
    partiallyDamagedWeight: clampWeight(
      raw.partiallyDamagedWeight,
      DEFAULT_PRIORITY_CRITERIA.partiallyDamagedWeight
    ),
    vulnerableMembersEnabled: raw.vulnerableMembersEnabled !== false,
    vulnerableMembersWeight: clampWeight(
      raw.vulnerableMembersWeight,
      DEFAULT_PRIORITY_CRITERIA.vulnerableMembersWeight
    ),
    is4PsBeneficiaryEnabled: raw.is4PsBeneficiaryEnabled !== false,
    is4PsBeneficiaryWeight: clampWeight(
      raw.is4PsBeneficiaryWeight,
      DEFAULT_PRIORITY_CRITERIA.is4PsBeneficiaryWeight
    ),
    informalSettlerEnabled: raw.informalSettlerEnabled !== false,
    informalSettlerWeight: clampWeight(
      raw.informalSettlerWeight,
      DEFAULT_PRIORITY_CRITERIA.informalSettlerWeight
    ),
    largeHouseholdEnabled: raw.largeHouseholdEnabled !== false,
    largeHouseholdWeight: clampWeight(
      raw.largeHouseholdWeight,
      DEFAULT_PRIORITY_CRITERIA.largeHouseholdWeight
    ),
    largeHouseholdThreshold: clampWeight(
      raw.largeHouseholdThreshold,
      DEFAULT_PRIORITY_CRITERIA.largeHouseholdThreshold,
      2,
      20
    ),
    activeReliefOperationId:
      (raw.activeReliefOperationId || DEFAULT_PRIORITY_CRITERIA.activeReliefOperationId).trim(),
    activeReliefOperationName:
      (raw.activeReliefOperationName || DEFAULT_PRIORITY_CRITERIA.activeReliefOperationName).trim(),
  }
}

export function subscribePriorityCriteria(onData, onError) {
  const ref = doc(db, COLLECTION, DOC_ID)
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists()) {
        const data = snap.data()
        onData({
          ...DEFAULT_PRIORITY_CRITERIA,
          ...data,
          updatedAt: data.updatedAt?.toDate?.() ?? null,
        })
      } else {
        onData({ ...DEFAULT_PRIORITY_CRITERIA, updatedAt: null })
      }
    },
    (err) => onError?.(err)
  )
}

export async function getPriorityCriteria() {
  const ref = doc(db, COLLECTION, DOC_ID)
  const snap = await getDoc(ref)
  if (!snap.exists()) {
    return { ...DEFAULT_PRIORITY_CRITERIA }
  }
  return { ...DEFAULT_PRIORITY_CRITERIA, ...snap.data() }
}

export async function savePriorityCriteria(rawCriteria, user) {
  assertAdmin(user)
  const sanitized = sanitizeCriteria(rawCriteria)
  const ref = doc(db, COLLECTION, DOC_ID)
  await setDoc(
    ref,
    {
      ...sanitized,
      updatedBy: user?.uid || 'admin',
      updatedByName: user?.displayName || user?.email || 'Administrator',
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  )
  return sanitized
}

/**
 * Re-evaluates all relief requests in Firestore against the current high-risk areas and criteria,
 * persists updated priority classifications & explanations, and ensures high-risk notifications exist.
 */
export async function recalculateAllRequestPriorities(requests, highRiskAreas, criteria, user) {
  assertAdmin(user)
  if (!Array.isArray(requests) || requests.length === 0) return { updated: 0, highRiskCount: 0 }

  let updated = 0
  let highRiskCount = 0
  const CHUNK_SIZE = 400

  for (let i = 0; i < requests.length; i += CHUNK_SIZE) {
    const chunk = requests.slice(i, i + CHUNK_SIZE)
    const batch = writeBatch(db)

    for (const req of chunk) {
      if (!req.docId) continue
      const evaluation = evaluateRequestPriority(req, highRiskAreas, criteria)
      if (evaluation.priorityLevel === 'HIGH-RISK') {
        highRiskCount += 1
      }
      const reqRef = doc(db, 'reliefRequests', req.docId)
      batch.update(reqRef, {
        priorityLevel: evaluation.priorityLevel,
        priorityScore: evaluation.priorityScore,
        priorityReasons: evaluation.priorityReasons,
        matchedHighRiskArea: evaluation.matchedHighRiskArea,
        assessedAt: serverTimestamp(),
      })
      updated += 1

      if (evaluation.priorityLevel === 'HIGH-RISK') {
        ensureHighRiskNotification({ ...req, docId: req.docId }, evaluation).catch((err) =>
          console.error('Failed to ensure high-risk notification:', err)
        )
      }
    }

    await batch.commit()
  }

  return { updated, highRiskCount }
}
