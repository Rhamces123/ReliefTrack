import {
  collection,
  addDoc,
  setDoc,
  getDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  doc,
  query,
  orderBy,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore'
import { auth, db } from '../firebase.js'
import { syncFamilyFromRequest } from './families.js'
import { getHighRiskAreas } from './highRiskAreas.js'
import { getPriorityCriteria } from './priorityCriteria.js'
import { ensureHighRiskNotification } from './notifications.js'
import {
  evaluateRequestPriority,
  extractBarangay,
  extractPurokSitio,
  getDamageClassification,
  getRequestOperationKey,
  normalizeHouseholdNumber,
} from '../utils/priorityEngine.js'

const COLLECTION = 'reliefRequests'

export const REQUEST_STATUSES = ['pending', 'approved', 'in-progress', 'completed', 'rejected']

export const VALID_SHELTER_DAMAGES = ['partially-damaged', 'totally-damaged']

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
    activityHistory: Array.isArray(data.activityHistory) ? data.activityHistory : [],
    correctionRemarks: Array.isArray(data.correctionRemarks) ? data.correctionRemarks : [],
    evidenceFiles: Array.isArray(data.evidenceFiles) ? data.evidenceFiles : [],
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

export function resolveUserBarangay(user) {
  if (!user) return ''
  const detected = extractBarangay({
    barangay: user.barangay || '',
    location: user.location || '',
  })
  return detected === '—' ? '' : detected
}

export function canUserAccessRequest(request, user) {
  if (!request || !user) return false
  if (user.role === 'Admin') return true
  if (request.createdBy && user.uid && request.createdBy === user.uid) return true
  const userBarangay = resolveUserBarangay(user)
  if (!userBarangay) return false
  const reqBarangay = extractBarangay(request)
  return reqBarangay !== '—' && reqBarangay.toLowerCase() === userBarangay.toLowerCase()
}

export function computeRequestChanges(previousReq = {}, nextData = {}) {
  const trackedFields = [
    { key: 'householdNumber', label: 'Household Number' },
    { key: 'requesterName', label: 'Requestor Name' },
    { key: 'contactNumber', label: 'Contact Number' },
    { key: 'barangay', label: 'Barangay' },
    { key: 'purokSitio', label: 'Purok / Sitio' },
    { key: 'location', label: 'Household Address' },
    {
      key: 'shelterDamage',
      label: 'Damage Classification',
      format: (v) => getDamageClassification(v).label,
    },
    { key: 'houseOwnership', label: 'House Ownership' },
    { key: 'familyMembers', label: 'Family Members', format: (v) => String(v ?? 0) },
    {
      key: 'is4PsBeneficiary',
      label: '4Ps Beneficiary',
      format: (v) => (v ? 'Yes' : 'No'),
    },
    {
      key: 'hasEvacuationCenter',
      label: 'In Evacuation Center',
      format: (v) => (v ? 'Yes' : 'No'),
    },
    { key: 'primaryNeed', label: 'Most Needed Relief Items' },
    { key: 'description', label: 'Notes / Description' },
  ]

  const changes = []
  for (const field of trackedFields) {
    const rawPrev = previousReq[field.key]
    const rawNext = nextData[field.key]
    const prevVal = field.format ? field.format(rawPrev) : String(rawPrev ?? '').trim()
    const nextVal = field.format ? field.format(rawNext) : String(rawNext ?? '').trim()
    if (prevVal !== nextVal) {
      changes.push({
        field: field.key,
        label: field.label,
        previousValue: prevVal || '—',
        newValue: nextVal || '—',
      })
    }
  }
  return changes
}

export async function checkDuplicateHouseholdRequest(
  householdNumber,
  reliefOperationId,
  excludeDocId = null
) {
  const hhNorm = normalizeHouseholdNumber(householdNumber)
  if (!hhNorm) return null

  const criteria = await getPriorityCriteria().catch(() => ({}))
  const targetOpId =
    (reliefOperationId && String(reliefOperationId).trim()) ||
    criteria.activeReliefOperationId ||
    'OP-DEFAULT'

  const allRequests = await getReliefRequests()
  const duplicate = allRequests.find((r) => {
    if (excludeDocId && r.docId === excludeDocId) return false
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
    evidenceFiles,
    preGeneratedDocId,
    lat,
    lng,
  },
  user
) {
  if (!VALID_SHELTER_DAMAGES.includes(shelterDamage)) {
    throw new Error(
      'Invalid damage classification. Please select either Partially Damaged or Totally Damaged.'
    )
  }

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

  const resolvedBarangay =
    (barangay || '').trim() ||
    (() => {
      const extracted = extractBarangay({ location })
      return extracted === '—' ? '' : extracted
    })()

  const actorName = user.displayName || user.email?.split('@')[0] || 'User'
  const nowIso = new Date().toISOString()

  const data = {
    requestId,
    disasterType: (disasterType || 'Typhoon').trim(),
    reliefOperationId: activeOpId,
    reliefOperationName: activeOpName,
    location: (location || '').trim(),
    barangay: resolvedBarangay,
    purokSitio: resolvedPurokSitio,
    contactNumber: (contactNumber || '').trim(),
    is4PsBeneficiary: !!is4PsBeneficiary,
    houseOwnership: houseOwnership || 'owner',
    shelterDamage,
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
    correctionRemarks: [],
    evidenceFiles: Array.isArray(evidenceFiles) ? evidenceFiles : [],
    activityHistory: [
      {
        id: `hist_${Date.now()}`,
        action: 'submitted',
        timestamp: nowIso,
        actorUid: user.uid,
        actorName,
        actorEmail: user.email || '',
        remarks: 'Initial household relief request submitted.',
        changes: [],
        evidenceAdded: Array.isArray(evidenceFiles)
          ? evidenceFiles.map((ev) => ({
              id: ev.id,
              fileName: ev.fileName,
              description: ev.description || '',
              isImage: !!ev.isImage,
              downloadUrl:
                ev.downloadUrl && !String(ev.downloadUrl).startsWith('data:')
                  ? ev.downloadUrl
                  : '',
            }))
          : [],
        status: 'pending',
      },
    ],
    createdBy: user.uid,
    createdByName: actorName,
    lastUpdatedBy: user.uid,
    lastUpdatedByName: actorName,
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

  let docId
  if (preGeneratedDocId) {
    const preRef = doc(db, COLLECTION, preGeneratedDocId)
    await setDoc(preRef, data)
    docId = preRef.id
  } else {
    const ref = await addDoc(collection(db, COLLECTION), data)
    docId = ref.id
  }

  // Automatic High-Risk Notification (deduplicated by request docId)
  if (evaluation.priorityLevel === 'HIGH-RISK') {
    try {
      await ensureHighRiskNotification({ ...data, docId }, evaluation)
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
  return { docId, requestId, evaluation }
}

/**
 * Updates an existing relief request in-place with correction remarks, evidence attachments,
 * and an immutable activityHistory log entry.
 * Barangay officials cannot manually alter priority classifications or approval status;
 * server-side Cloud Function `onReliefRequestUpdated` recalculates authoritative priority on update.
 */
export async function updateReliefRequest(
  docId,
  existingRequest,
  updatedFields,
  { remarks = '', newEvidenceFiles = [], retainedEvidenceFiles = null } = {},
  user
) {
  if (!docId || !existingRequest) {
    throw new Error('Existing request record is required for editing.')
  }
  if (!canUserAccessRequest(existingRequest, user)) {
    throw new Error('Unauthorized: You can only edit requests belonging to your Barangay.')
  }
  if (existingRequest.status === 'completed') {
    throw new Error('Completed requests cannot be edited.')
  }

  const shelterDamage = updatedFields.shelterDamage
  if (!VALID_SHELTER_DAMAGES.includes(shelterDamage)) {
    throw new Error(
      'Invalid damage classification. Please select either Partially Damaged or Totally Damaged.'
    )
  }

  const requesterName = (updatedFields.requesterName || '').trim()
  const householdNumber = (updatedFields.householdNumber || '').trim()
  const location = (updatedFields.location || '').trim()
  const contactNumber = (updatedFields.contactNumber || '').trim()
  const familyMembers = Math.max(0, Number(updatedFields.familyMembers) || 0)

  if (!requesterName) throw new Error('Requestor Name is required.')
  if (!householdNumber) throw new Error('Household Number is required.')
  if (!location) throw new Error('Household Address / Location is required.')
  if (!contactNumber) throw new Error('Contact Number is required.')
  if (familyMembers <= 0) throw new Error('Number of Family Members must be at least 1.')

  // Duplicate check if household number changed (never conflicts with itself via excludeDocId)
  const opId = existingRequest.reliefOperationId || 'OP-DEFAULT'
  const existingDuplicate = await checkDuplicateHouseholdRequest(householdNumber, opId, docId)
  if (existingDuplicate) {
    const err = new Error(
      `Duplicate household number: Household ${householdNumber} already has another active request (${existingDuplicate.requestId}) in this relief operation.`
    )
    err.code = 'DUPLICATE_HOUSEHOLD_REQUEST'
    err.existingRequest = existingDuplicate
    throw err
  }

  const resolvedBarangay =
    (updatedFields.barangay || '').trim() ||
    (() => {
      const extracted = extractBarangay({ location })
      return extracted === '—' ? existingRequest.barangay || '' : extracted
    })()

  const resolvedPurokSitio =
    (updatedFields.purokSitio || '').trim() ||
    (() => {
      const extracted = extractPurokSitio({ location })
      return extracted === '—' ? '' : extracted
    })()

  const primaryNeeds = Array.isArray(updatedFields.primaryNeeds)
    ? updatedFields.primaryNeeds
    : updatedFields.primaryNeed
    ? [updatedFields.primaryNeed]
    : existingRequest.primaryNeeds || []
  const primaryNeed = primaryNeeds.join(', ')

  const nextPayload = {
    disasterType: (updatedFields.disasterType || existingRequest.disasterType || 'Typhoon').trim(),
    householdNumber,
    householdNumberNormalized: normalizeHouseholdNumber(householdNumber),
    requesterName,
    contactNumber,
    barangay: resolvedBarangay,
    purokSitio: resolvedPurokSitio,
    location,
    shelterDamage,
    houseOwnership: updatedFields.houseOwnership || existingRequest.houseOwnership || 'owner',
    familyMembers,
    is4PsBeneficiary: !!updatedFields.is4PsBeneficiary,
    hasEvacuationCenter: !!updatedFields.hasEvacuationCenter,
    primaryNeeds,
    primaryNeed,
    assistiveDevice: (updatedFields.assistiveDevice ?? existingRequest.assistiveDevice ?? '').trim(),
    description: (updatedFields.description ?? '').trim(),
    lat: updatedFields.lat !== undefined ? updatedFields.lat : (existingRequest.lat ?? null),
    lng: updatedFields.lng !== undefined ? updatedFields.lng : (existingRequest.lng ?? null),
  }

  if (updatedFields.categories) {
    const cleanCategories = {}
    for (const key of CATEGORY_FIELDS) {
      const cat = updatedFields.categories?.[key]
      if (cat?.count || cat?.needs) {
        cleanCategories[key] = {
          count: Number(cat.count) || 0,
          needs: (cat.needs || '').trim(),
        }
      }
    }
    nextPayload.categories = cleanCategories
  }

  const changes = computeRequestChanges(existingRequest, nextPayload)
  const trimmedRemarks = (remarks || '').trim()
  const nowIso = new Date().toISOString()
  const actorName = user.displayName || user.email?.split('@')[0] || 'Barangay Official'

  // Preserve previous remarks (append-only)
  const prevRemarks = Array.isArray(existingRequest.correctionRemarks)
    ? existingRequest.correctionRemarks
    : []
  const nextRemarks = trimmedRemarks
    ? [
        ...prevRemarks,
        {
          id: `rem_${Date.now()}`,
          message: trimmedRemarks,
          authorUid: user.uid,
          authorName: actorName,
          authorEmail: user.email || '',
          createdAt: nowIso,
        },
      ]
    : prevRemarks

  // Merge existing/retained evidence with newly uploaded evidence
  const baseEvidence = Array.isArray(retainedEvidenceFiles)
    ? retainedEvidenceFiles
    : Array.isArray(existingRequest.evidenceFiles)
    ? existingRequest.evidenceFiles
    : []
  const nextEvidence = [...baseEvidence, ...(Array.isArray(newEvidenceFiles) ? newEvidenceFiles : [])]

  // Preserve previous activity history (append-only, never overwritten)
  const prevHistory = Array.isArray(existingRequest.activityHistory)
    ? existingRequest.activityHistory
    : []
  const historyEntry = {
    id: `hist_${Date.now()}`,
    action: 'updated',
    timestamp: nowIso,
    actorUid: user.uid,
    actorName,
    actorEmail: user.email || '',
    remarks: trimmedRemarks,
    changes,
    evidenceAdded: (newEvidenceFiles || []).map((ev) => ({
      id: ev.id,
      fileName: ev.fileName,
      description: ev.description || '',
      isImage: !!ev.isImage,
      downloadUrl:
        ev.downloadUrl && !String(ev.downloadUrl).startsWith('data:')
          ? ev.downloadUrl
          : '',
    })),
    status: existingRequest.status || 'pending',
  }

  const firestoreUpdate = {
    ...nextPayload,
    correctionRemarks: nextRemarks,
    evidenceFiles: nextEvidence,
    activityHistory: [...prevHistory, historyEntry],
    lastUpdatedBy: user.uid,
    lastUpdatedByName: actorName,
    updatedAt: serverTimestamp(),
  }

  // If caller is Admin, also recalculate & write priority immediately.
  // For non-Admin (Barangay), priority fields are left untouched by client write
  // so Firestore security rules prevent tampering, while Cloud Function `onReliefRequestUpdated`
  // automatically recalculates and updates the authoritative priority server-side.
  if (user?.role === 'Admin') {
    const [highRiskAreas, criteria] = await Promise.all([
      getHighRiskAreas().catch(() => []),
      getPriorityCriteria().catch(() => ({})),
    ])
    const evaluation = evaluateRequestPriority(
      { ...existingRequest, ...nextPayload },
      highRiskAreas,
      criteria
    )
    firestoreUpdate.priorityLevel = evaluation.priorityLevel
    firestoreUpdate.priorityScore = evaluation.priorityScore
    firestoreUpdate.priorityReasons = evaluation.priorityReasons
    firestoreUpdate.matchedHighRiskArea = evaluation.matchedHighRiskArea
    firestoreUpdate.assessedAt = serverTimestamp()

    if (evaluation.priorityLevel === 'HIGH-RISK') {
      ensureHighRiskNotification({ ...existingRequest, ...nextPayload, docId }, evaluation).catch(
        (err) => console.error('High-risk notification check error:', err)
      )
    }
  }

  await updateDoc(doc(db, COLLECTION, docId), firestoreUpdate)
  return { docId, changes, historyEntry }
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
        onData(all.filter((r) => canUserAccessRequest(r, user)))
      } else {
        onData(all)
      }
    },
    (err) => {
      onError?.(err)
    }
  )
}

export async function updateReliefRequestStatus(docId, status, actor = null) {
  if (!REQUEST_STATUSES.includes(status)) {
    throw new Error(`Invalid request status: ${status}`)
  }

  const reqRef = doc(db, COLLECTION, docId)
  const snap = await getDoc(reqRef)
  const existing = snap.exists() ? snap.data() : {}
  const prevStatus = existing.status || 'pending'
  const prevHistory = Array.isArray(existing.activityHistory) ? existing.activityHistory : []

  const currentUser = actor || auth.currentUser
  const actorUid = currentUser?.uid || ''
  const actorEmail = currentUser?.email || ''
  const actorName =
    currentUser?.displayName ||
    (actorEmail ? actorEmail.split('@')[0] : '') ||
    'Administrator'

  const updatePayload = {
    status,
    lastUpdatedBy: actorUid,
    lastUpdatedByName: actorName,
    updatedAt: serverTimestamp(),
  }

  if (prevStatus !== status) {
    const prevLabel = STATUS_LABELS[prevStatus] || prevStatus
    const nextLabel = STATUS_LABELS[status] || status
    const historyEntry = {
      id: `hist_${Date.now()}`,
      action: 'status_changed',
      timestamp: new Date().toISOString(),
      actorUid,
      actorName,
      actorEmail,
      remarks: `Status updated from ${prevLabel} to ${nextLabel}.`,
      changes: [
        {
          field: 'status',
          label: 'Status',
          previousValue: prevLabel,
          newValue: nextLabel,
        },
      ],
      evidenceAdded: [],
      status,
    }
    updatePayload.activityHistory = [...prevHistory, historyEntry]
  }

  await updateDoc(reqRef, updatePayload)
}

export async function updateReliefRequestCoordinates(docId, lat, lng) {
  await updateDoc(doc(db, COLLECTION, docId), { lat, lng, updatedAt: serverTimestamp() })
}

export async function deleteReliefRequest(docId) {
  await deleteDoc(doc(db, COLLECTION, docId))
}
