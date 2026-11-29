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

const COLLECTION = 'highRiskAreas'

export const RISK_LEVELS = ['Critical', 'High', 'Elevated']
export const AREA_STATUSES = ['Active', 'Inactive']

function assertAdmin(user) {
  const adminEmail = import.meta.env.VITE_ADMIN_EMAIL
  const isAdmin =
    user?.role === 'Admin' ||
    (adminEmail && user?.email?.toLowerCase() === adminEmail.toLowerCase()) ||
    user?.email?.toLowerCase() === 'admin@relieftrack.com'
  if (!isAdmin) {
    throw new Error('Unauthorized: Only administrators can manage high-risk areas.')
  }
}

function validateAreaFields(fields) {
  const areaName = (fields?.areaName || '').trim()
  const barangay = (fields?.barangay || '').trim()
  const purokSitio = (fields?.purokSitio || '').trim()
  const description = (fields?.description || '').trim()
  const riskLevel = RISK_LEVELS.includes(fields?.riskLevel) ? fields.riskLevel : 'High'
  const status = AREA_STATUSES.includes(fields?.status) ? fields.status : 'Active'

  if (!areaName) {
    throw new Error('Area Name is required.')
  }
  if (!barangay) {
    throw new Error('Barangay is required.')
  }

  return { areaName, barangay, purokSitio, description, riskLevel, status }
}

function mapAreaDoc(d) {
  const data = d.data()
  return {
    docId: d.id,
    ...data,
    dateAdded: data.dateAdded?.toDate?.() ?? data.createdAt?.toDate?.() ?? null,
    updatedAt: data.updatedAt?.toDate?.() ?? null,
  }
}

export function subscribeHighRiskAreas(onData, onError) {
  const q = query(collection(db, COLLECTION), orderBy('dateAdded', 'desc'))
  return onSnapshot(
    q,
    (snap) => onData(snap.docs.map(mapAreaDoc)),
    (err) => {
      // Fallback if some legacy docs lack dateAdded index
      if (err?.code === 'failed-precondition') {
        getDocs(collection(db, COLLECTION))
          .then((s) => onData(s.docs.map(mapAreaDoc)))
          .catch((e) => onError?.(e))
      } else {
        onError?.(err)
      }
    }
  )
}

export async function getHighRiskAreas() {
  const snap = await getDocs(collection(db, COLLECTION))
  return snap.docs.map(mapAreaDoc)
}

export async function createHighRiskArea(fields, user) {
  assertAdmin(user)
  const validated = validateAreaFields(fields)
  const ref = await addDoc(collection(db, COLLECTION), {
    ...validated,
    dateAdded: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdBy: user?.uid || 'admin',
    createdByName: user?.displayName || user?.email || 'Administrator',
  })
  return { docId: ref.id, ...validated }
}

export async function updateHighRiskArea(docId, fields, user) {
  assertAdmin(user)
  if (!docId) throw new Error('High-risk area ID is required.')
  const validated = validateAreaFields(fields)
  await updateDoc(doc(db, COLLECTION, docId), {
    ...validated,
    updatedAt: serverTimestamp(),
    updatedBy: user?.uid || 'admin',
  })
  return { docId, ...validated }
}

export async function deleteHighRiskArea(docId, user) {
  assertAdmin(user)
  if (!docId) throw new Error('High-risk area ID is required.')
  await deleteDoc(doc(db, COLLECTION, docId))
}
