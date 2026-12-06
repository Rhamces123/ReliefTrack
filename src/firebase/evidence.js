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
const MAX_INLINE_IMAGE_BYTES = 180 * 1024 // ~180 KB per image so multiple photos fit inside Firestore's 1 MiB doc limit
const MAX_INLINE_PDF_BYTES = 350 * 1024 // ~350 KB raw PDF (~467 KB base64)
const STORAGE_STALL_TIMEOUT_MS = 10000

// Cached per-session flag: once Firebase Storage is confirmed unavailable (e.g., bucket not provisioned),
// skip redundant failed network calls for subsequent files.
let storageUnavailable = false

function isStorageUnavailableError(error) {
  const code = String(error?.code || '').toLowerCase()
  const message = String(error?.message || '').toLowerCase()
  if (
    code === 'storage/unknown' ||
    code === 'storage/bucket-not-found' ||
    code === 'storage/project-not-found' ||
    code === 'storage/unauthorized' ||
    code === 'storage/unauthenticated' ||
    code === 'storage/retry-limit-exceeded' ||
    code === 'storage/canceled'
  ) {
    return true
  }
  return (
    message.includes('storage/unknown') ||
    message.includes('not found') ||
    message.includes('cors') ||
    message.includes('network')
  )
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error(`Failed to read file "${file.name}".`))
    reader.readAsDataURL(file)
  })
}

function compressImageToDataUrl(file, maxTargetBytes = MAX_INLINE_IMAGE_BYTES) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()

    img.onload = () => {
      try {
        URL.revokeObjectURL(objectUrl)
        const srcW = img.naturalWidth || img.width || 1
        const srcH = img.naturalHeight || img.height || 1

        const dimensionSteps = [1280, 960, 720, 560]
        const qualitySteps = [0.78, 0.65, 0.52, 0.4]

        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('Browser canvas is unavailable for image processing.'))
          return
        }

        let bestDataUrl = ''

        for (const maxDim of dimensionSteps) {
          const scale = Math.min(1, maxDim / Math.max(srcW, srcH))
          const targetW = Math.max(1, Math.round(srcW * scale))
          const targetH = Math.max(1, Math.round(srcH * scale))
          canvas.width = targetW
          canvas.height = targetH

          // Fill white background so transparent PNGs convert cleanly to JPEG
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, targetW, targetH)
          ctx.drawImage(img, 0, 0, targetW, targetH)

          for (const quality of qualitySteps) {
            const candidate = canvas.toDataURL('image/jpeg', quality)
            bestDataUrl = candidate
            if (candidate.length <= maxTargetBytes) {
              resolve(candidate)
              return
            }
          }
        }

        resolve(bestDataUrl)
      } catch (err) {
        reject(err)
      }
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error(`Failed to decode image "${file.name}".`))
    }

    img.src = objectUrl
  })
}

async function encodeEvidenceInline(file, isImage, onProgress) {
  onProgress?.(25)
  if (isImage) {
    const dataUrl = await compressImageToDataUrl(file)
    onProgress?.(100)
    return {
      downloadUrl: dataUrl,
      contentType: 'image/jpeg',
      size: Math.round((dataUrl.length * 3) / 4),
    }
  }

  if (file.size > MAX_INLINE_PDF_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(2)
    throw new Error(
      `Firebase Storage is not enabled on this project. Inline PDF uploads are limited to 350 KB ("${file.name}" is ${mb} MB). Please upload an image or a smaller PDF.`
    )
  }

  const dataUrl = await readFileAsDataUrl(file)
  onProgress?.(100)
  return {
    downloadUrl: dataUrl,
    contentType: file.type || 'application/pdf',
    size: file.size || 0,
  }
}

function uploadToFirebaseStorage(storagePath, file, requestDocId, user, onProgress) {
  return new Promise((resolve, reject) => {
    const storageRef = ref(storage, storagePath)
    const uploadTask = uploadBytesResumable(storageRef, file, {
      contentType: file.type || undefined,
      customMetadata: {
        requestDocId,
        uploadedBy: user?.uid || 'unknown',
      },
    })

    let settled = false
    let hasTransferredBytes = false

    const stallTimer = setTimeout(() => {
      if (!settled && !hasTransferredBytes) {
        settled = true
        try {
          uploadTask.cancel()
        } catch {
          // ignore cancel errors
        }
        const timeoutErr = new Error('Firebase Storage upload timed out.')
        timeoutErr.code = 'storage/retry-limit-exceeded'
        reject(timeoutErr)
      }
    }, STORAGE_STALL_TIMEOUT_MS)

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        if (snapshot.bytesTransferred > 0) {
          hasTransferredBytes = true
          clearTimeout(stallTimer)
        }
        if (snapshot.totalBytes > 0) {
          const pct = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100)
          onProgress?.(pct)
        }
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(stallTimer)
        reject(error)
      },
      async () => {
        if (settled) return
        settled = true
        clearTimeout(stallTimer)
        try {
          const downloadUrl = await getDownloadURL(uploadTask.snapshot.ref)
          resolve(downloadUrl)
        } catch (err) {
          reject(err)
        }
      }
    )
  })
}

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
 * Automatically falls back to compressed inline encoding if Firebase Storage is not provisioned
 * or unreachable (e.g. `storage/unknown` on Spark plan projects without a Storage bucket).
 */
export async function uploadEvidenceFile(requestDocId, file, description, user, onProgress) {
  const validationErr = validateEvidenceFile(file)
  if (validationErr) {
    throw new Error(validationErr)
  }
  if (!requestDocId) {
    throw new Error('Request ID is required for evidence upload.')
  }

  const safeName = sanitizeFileName(file.name)
  const uniqueKey = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const storagePath = `reliefEvidence/${requestDocId}/${uniqueKey}_${safeName}`
  const isImage =
    (file.type || '').startsWith('image/') ||
    /\.(jpe?g|png)$/i.test(file.name || '')

  let downloadUrl = ''
  let finalStoragePath = storagePath
  let finalContentType = file.type || (isImage ? 'image/jpeg' : 'application/pdf')
  let finalSize = file.size || 0
  let storageMode = 'firebase-storage'

  if (!storageUnavailable) {
    try {
      downloadUrl = await uploadToFirebaseStorage(storagePath, file, requestDocId, user, onProgress)
    } catch (err) {
      if (!isStorageUnavailableError(err)) {
        throw err
      }
      storageUnavailable = true
      console.warn(
        'Firebase Storage unavailable, falling back to compressed inline evidence storage:',
        err?.code || err?.message
      )
    }
  }

  if (!downloadUrl) {
    const inline = await encodeEvidenceInline(file, isImage, onProgress)
    downloadUrl = inline.downloadUrl
    finalContentType = inline.contentType
    finalSize = inline.size
    finalStoragePath = ''
    storageMode = 'inline'
  }

  return {
    id: `ev_${uniqueKey}`,
    fileName: file.name || safeName,
    contentType: finalContentType,
    size: finalSize,
    isImage,
    storagePath: finalStoragePath,
    storageMode,
    downloadUrl,
    description: (description || '').trim(),
    uploadedBy: user?.uid || '',
    uploadedByName: user?.displayName || user?.email?.split('@')[0] || 'Barangay Official',
    uploadedAt: new Date().toISOString(),
  }
}

/**
 * Opens an evidence file URL in a new browser tab.
 * Handles `data:` URIs by converting them to temporary Blob URLs so modern browsers
 * do not block top-frame navigation to data URLs.
 */
export function openEvidenceFile(url) {
  if (!url) return
  if (!url.startsWith('data:')) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }

  try {
    const commaIdx = url.indexOf(',')
    if (commaIdx === -1) return
    const header = url.slice(0, commaIdx)
    const base64 = url.slice(commaIdx + 1)
    const mimeMatch = header.match(/data:([^;]+)/i)
    const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream'
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    const blob = new Blob([bytes], { type: mimeType })
    const blobUrl = URL.createObjectURL(blob)
    window.open(blobUrl, '_blank', 'noopener,noreferrer')
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000)
  } catch (err) {
    console.error('Failed to open inline evidence file:', err)
  }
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
