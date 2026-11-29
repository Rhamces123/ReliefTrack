import { ref, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage'
import { storage } from '../firebase.js'

export const ALLOWED_EVIDENCE_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'application/pdf',
]

export const ALLOWED_EVIDENCE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.pdf']
export const MAX_EVIDENCE_SIZE_BYTES = 10 * 1024 * 1024 // 10 MB

export function validateEvidenceFile(file) {
  if (!file) return 'No file selected.'
  const ext = file.name ? `.${file.name.split('.').pop().toLowerCase()}` : ''
  const validMime = ALLOWED_EVIDENCE_TYPES.includes(file.type)
  const validExt = ALLOWED_EVIDENCE_EXTENSIONS.includes(ext)
  if (!validMime && !validExt) {
    return `Unsupported file format "${file.name}". Only JPG, JPEG, PNG, and PDF files are allowed.`
  }
  if (file.size > MAX_EVIDENCE_SIZE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1)
    return `"${file.name}" is too large (${mb} MB). Maximum allowed file size is 10 MB.`
  }
  return null
}

function sanitizeFileName(name = 'evidence') {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
}

/**
 * Uploads a single evidence file to Firebase Storage under `reliefEvidence/{requestDocId}/`
 * and returns a clean metadata object to be stored in Firestore.
 */
export function uploadEvidenceFile(requestDocId, file, description, user, onProgress) {
  return new Promise((resolve, reject) => {
    const validationErr = validateEvidenceFile(file)
    if (validationErr) {
      reject(new Error(validationErr))
      return
    }
    if (!requestDocId) {
      reject(new Error('Request ID is required for evidence upload.'))
      return
    }

    const safeName = sanitizeFileName(file.name)
    const uniqueKey = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const storagePath = `reliefEvidence/${requestDocId}/${uniqueKey}_${safeName}`
    const storageRef = ref(storage, storagePath)

    const uploadTask = uploadBytesResumable(storageRef, file, {
      contentType: file.type || undefined,
      customMetadata: {
        requestDocId,
        uploadedBy: user?.uid || 'unknown',
      },
    })

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        if (snapshot.totalBytes > 0) {
          const pct = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100)
          onProgress?.(pct)
        }
      },
      (error) => {
        reject(error)
      },
      async () => {
        try {
          const downloadUrl = await getDownloadURL(uploadTask.snapshot.ref)
          const isImage =
            (file.type || '').startsWith('image/') ||
            /\.(jpe?g|png)$/i.test(file.name || '')

          resolve({
            id: `ev_${uniqueKey}`,
            fileName: file.name || safeName,
            contentType: file.type || (isImage ? 'image/jpeg' : 'application/pdf'),
            size: file.size || 0,
            isImage,
            storagePath,
            downloadUrl,
            description: (description || '').trim(),
            uploadedBy: user?.uid || '',
            uploadedByName: user?.displayName || user?.email?.split('@')[0] || 'Barangay Official',
            uploadedAt: new Date().toISOString(),
          })
        } catch (err) {
          reject(err)
        }
      }
    )
  })
}

export async function deleteEvidenceFile(storagePath) {
  if (!storagePath) return
  try {
    const storageRef = ref(storage, storagePath)
    await deleteObject(storageRef)
  } catch (err) {
    // Ignore if already deleted
    if (err?.code !== 'storage/object-not-found') {
      console.error('Failed to delete evidence file from storage:', err)
    }
  }
}

export function formatFileSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}
