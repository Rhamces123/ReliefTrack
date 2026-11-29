import {
  collection,
  addDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  doc,
  query,
  orderBy,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore'
import { db } from '../firebase.js'
import { syncFamilyFromRequest } from './families.js'
import { getHighRiskAreas } from './highRiskAreas.js'
import { getPriorityCriteria } from './priorityCriteria.js'
import { ensureHighRiskNotification } from './notifications.js'
import {
  evaluateRequestPriority,
  extractPurokSitio,
  getRequestOperationKey,
  normalizeHouseholdNumber,
} from '../utils/priorityEngine.js'

const COLLECTION = 'reliefRequests'

export const REQUEST_STATUSES = ['pending', 'approved', 'in-progress', 'completed', 'rejected']

export const STATUS_LABELS = {
  pending: 'Pending',
  approved: 'Approved',
  'in-progress': 'In Progress',
  completed: 'Completed',
  rejected: 'Rejected',
}

function mapRequestDoc(d) {
  const data = d.data()
  return {
    docId: d.id,
    ...data,
    createdAt: data.createdAt?.toDate?.() ?? null,
    updatedAt: data.updatedAt?.toDate?.() ?? null,
    assessedAt: data.assessedAt?.toDate?.() ?? null,
  }
}

function generateRequestId() {
  return `REQ-${Date.now()}`
}

const CATEGORY_FIELDS = ['pregnantWomen', 'elders', 'pwd', 'childrenBelow7']

export const CATEGORY_LABELS = {
  pregnantWomen: 'Pregnant Women',
  elders: 'Elders',
  pwd: 'PWD',
  childrenBelow7: 'Children 7 & Below',
}

export async function checkDuplicateHouseholdRequest(householdNumber, reliefOperationId) {
  const hhNorm = normalizeHouseholdNumber(householdNumber)
  if (!hhNorm) return null

  const criteria = await getPriorityCriteria().catch(() => ({}))
  const targetOpId =
    (reliefOperationId && String(reliefOperationId).trim()) ||
    criteria.activeReliefOperationId ||
    'OP-DEFAULT'

  const allRequests = await getReliefRequests()
  const duplicate = allRequests.find((r) => {
    if (r.status === 'rejected') return false
    const existingHh = normalizeHouseholdNumber(r.householdNumber)
    if (!existingHh || existingHh !== hhNorm) return false
    const existingOp = getRequestOperationKey(r, targetOpId)
    return existingOp === targetOpId
  })

  return duplicate || null
}

export async function createReliefRequest(
  {
    disasterType,
    location,
    barangay,
    purokSitio,
    reliefOperationId,
    reliefOperationName,
    contactNumber,
    is4PsBeneficiary,
    houseOwnership,
    shelterDamage,
    householdNumber,
    description,
    requesterName,
    familyMembers,
    hasEvacuationCenter,
    categories,
    primaryNeed,
    primaryNeeds,
    assistiveDevice,
    repBirthDate,
    repAge,
    repSex,
    repCivilStatus,
    repOccupation,
    repMonthlyIncome,
    familyMembersList,
    lat,
    lng,
  },
  user
) {
  // Load active high-risk areas & priority criteria for automatic classification
  const [highRiskAreas, criteria] = await Promise.all([
    getHighRiskAreas().catch(() => []),
    getPriorityCriteria().catch(() => ({})),
  ])

  const activeOpId =
    (reliefOperationId && String(reliefOperationId).trim()) ||
    criteria.activeReliefOperationId ||
    'OP-DEFAULT'
  const activeOpName =
    (reliefOperationName && String(reliefOperationName).trim()) ||
    criteria.activeReliefOperationName ||
    'Current Relief Operation'

  // Duplicate Household Request Prevention (scoped per relief operation)
  const trimmedHouseholdNumber = (householdNumber || '').trim()
  if (trimmedHouseholdNumber) {
    const existingDuplicate = await checkDuplicateHouseholdRequest(trimmedHouseholdNumber, activeOpId)
    if (existingDuplicate) {
      const err = new Error(
        `Duplicate request detected: Household ${trimmedHouseholdNumber} already has an active request (${existingDuplicate.requestId}) in relief operation "${activeOpName}".`
      )
      err.code = 'DUPLICATE_HOUSEHOLD_REQUEST'
      err.existingRequest = existingDuplicate
      throw err
    }
  }

  const requestId = generateRequestId()
  const resolvedPurokSitio =
    (purokSitio || '').trim() ||
    (() => {
      const extracted = extractPurokSitio({ location })
      return extracted === '—' ? '' : extracted
    })()

  const data = {
    requestId,
    disasterType: (disasterType || 'Typhoon').trim(),
    reliefOperationId: activeOpId,
    reliefOperationName: activeOpName,
    location: (location || '').trim(),
    barangay: (barangay || '').trim(),
    purokSitio: resolvedPurokSitio,
    contactNumber: (contactNumber || '').trim(),
    is4PsBeneficiary: !!is4PsBeneficiary,
    houseOwnership: houseOwnership || 'owner',
    shelterDamage: shelterDamage || 'none',
    householdNumber: trimmedHouseholdNumber,
    householdNumberNormalized: normalizeHouseholdNumber(trimmedHouseholdNumber),
    lat: lat ?? null,
    lng: lng ?? null,
    description: (description || '').trim(),
    requesterName: (requesterName || '').trim(),
    familyMembers: Math.max(0, Number(familyMembers) || 0),
    hasEvacuationCenter: !!hasEvacuationCenter,
    primaryNeeds: Array.isArray(primaryNeeds) ? primaryNeeds : (primaryNeed ? [primaryNeed] : []),
    primaryNeed: (primaryNeed || (Array.isArray(primaryNeeds) ? primaryNeeds.join(', ') : '') || '').trim(),
    assistiveDevice: (assistiveDevice || '').trim(),
    repBirthDate: (repBirthDate || '').trim(),
    repAge: repAge ? (Number(repAge) || repAge) : '',
    repSex: (repSex || '').trim(),
    repCivilStatus: (repCivilStatus || '').trim(),
    repOccupation: (repOccupation || '').trim(),
    repMonthlyIncome: (repMonthlyIncome || '').trim(),
    familyMembersList: Array.isArray(familyMembersList)
      ? familyMembersList
          .map((m) => ({
            name: (m.name || '').trim(),
            relation: (m.relation || '').trim(),
            age: m.age ? (Number(m.age) || m.age) : '',
            sex: (m.sex || '').trim(),
          }))
          .filter((m) => m.name || m.relation || m.age || m.sex)
      : [],
    categories: {},
    status: 'pending',
    createdBy: user.uid,
    createdByName: user.displayName || user.email?.split('@')[0] || 'User',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }
  for (const key of CATEGORY_FIELDS) {
    const cat = categories?.[key]
    if (cat?.count || cat?.needs) {
      data.categories[key] = {
        count: Number(cat.count) || 0,
        needs: (cat.needs || '').trim(),
      }
    }
  }

  // Automatic Priority Classification (cannot be manually assigned by Requestor or Barangay)
  const evaluation = evaluateRequestPriority(data, highRiskAreas, criteria)
  data.priorityLevel = evaluation.priorityLevel
  data.priorityScore = evaluation.priorityScore
  data.priorityReasons = evaluation.priorityReasons
  data.matchedHighRiskArea = evaluation.matchedHighRiskArea
  data.assessedAt = serverTimestamp()

  const ref = await addDoc(collection(db, COLLECTION), data)

  // Automatic High-Risk Notification (deduplicated by request docId)
  if (evaluation.priorityLevel === 'HIGH-RISK') {
    try {
      await ensureHighRiskNotification({ ...data, docId: ref.id }, evaluation)
    } catch (notifErr) {
      console.error('Failed to generate high-risk notification:', notifErr)
    }
  }

  try {
    await syncFamilyFromRequest(
      {
        requestId,
        disasterType: data.disasterType,
        requesterName: data.requesterName,
        contactNumber: data.contactNumber,
        barangay: data.barangay,
        location: data.location,
        familyMembers: data.familyMembers,
        categories: data.categories,
        is4PsBeneficiary: data.is4PsBeneficiary,
        houseOwnership: data.houseOwnership,
        shelterDamage: data.shelterDamage,
        householdNumber: data.householdNumber,
        repBirthDate: data.repBirthDate,
        repAge: data.repAge,
        repSex: data.repSex,
        repCivilStatus: data.repCivilStatus,
        repOccupation: data.repOccupation,
        repMonthlyIncome: data.repMonthlyIncome,
        familyMembersList: data.familyMembersList,
        description: data.description,
      },
      user
    )
  } catch (syncErr) {
    console.error('Failed to auto-sync family to Beneficiaries:', syncErr)
  }
  return { docId: ref.id, requestId, evaluation }
}

export async function getReliefRequests() {
  const q = query(collection(db, COLLECTION), orderBy('createdAt', 'desc'))
  const snap = await getDocs(q)
  return snap.docs.map(mapRequestDoc)
}

export function subscribeReliefRequests(onData, onError, user) {
  const q = query(collection(db, COLLECTION), orderBy('createdAt', 'desc'))
  return onSnapshot(
    q,
    (snap) => {
      const all = snap.docs.map(mapRequestDoc)
      if (user && user.role !== 'Admin') {
        onData(all.filter((r) => r.createdBy === user.uid))
      } else {
        onData(all)
      }
    },
    (err) => {
      onError?.(err)
    }
  )
}

export async function updateReliefRequestStatus(docId, status) {
  if (!REQUEST_STATUSES.includes(status)) {
    throw new Error(`Invalid request status: ${status}`)
  }
  await updateDoc(doc(db, COLLECTION, docId), {
    status,
    updatedAt: serverTimestamp(),
  })
}

export async function updateReliefRequestCoordinates(docId, lat, lng) {
  await updateDoc(doc(db, COLLECTION, docId), { lat, lng, updatedAt: serverTimestamp() })
}

export async function deleteReliefRequest(docId) {
  await deleteDoc(doc(db, COLLECTION, docId))
}
