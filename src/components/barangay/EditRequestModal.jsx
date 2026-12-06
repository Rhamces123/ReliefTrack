import { useState, useMemo, useRef } from 'react'
import {
  X,
  Edit3,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  Upload,
  FileText,
  Trash2,
  CheckCircle2,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  ExternalLink,
} from 'lucide-react'
import { NAGA_BARANGAYS_LIST, DISASTER_TYPES } from '../../firebase/incidents'
import { updateReliefRequest } from '../../firebase/requests'
import {
  validateEvidenceFile,
  uploadEvidenceFile,
  formatFileSize,
  openEvidenceFile,
} from '../../firebase/evidence'
import {
  evaluateRequestPriority,
  extractBarangay,
  extractPurokSitio,
  normalizeHouseholdNumber,
  getRequestOperationKey,
} from '../../utils/priorityEngine'
import LocationAutocomplete from '../LocationAutocomplete'

const DAMAGE_OPTIONS = [
  { id: 'partially-damaged', label: 'Partially Damaged' },
  { id: 'totally-damaged', label: 'Totally Damaged' },
]

const HOUSE_OWNERSHIP_OPTIONS = [
  { id: 'owner', label: 'Owner' },
  { id: 'renter', label: 'Renter' },
  { id: 'sharer', label: 'Sharer' },
  { id: 'informal-settler', label: 'Informal Settler' },
]

const PRIMARY_NEED_OPTIONS = [
  'Family Food Pack',
  'Hygiene Kit',
  'Kitchen Kit',
  'Sleeping Kit',
  'Drinking Water',
  'Shelter Kit',
]

export default function EditRequestModal({
  request,
  allRequests = [],
  highRiskAreas = [],
  priorityCriteria,
  currentUser,
  onClose,
  onSaved,
  onViewDuplicate,
}) {
  const initialBarangay = (() => {
    const b = extractBarangay(request)
    return b === '—' ? '' : b
  })()

  const initialPurok = (() => {
    const p = extractPurokSitio(request)
    return p === '—' ? '' : p
  })()

  const initialDamage =
    request?.shelterDamage === 'totally-damaged' ? 'totally-damaged' : 'partially-damaged'

  const [form, setForm] = useState({
    disasterType: request?.disasterType || 'Typhoon',
    householdNumber: request?.householdNumber || '',
    requesterName: request?.requesterName || '',
    contactNumber: request?.contactNumber || '',
    barangay: initialBarangay,
    purokSitio: initialPurok,
    location: request?.location || '',
    lat: request?.lat ?? null,
    lng: request?.lng ?? null,
    familyMembers: String(request?.familyMembers || 1),
    houseOwnership: request?.houseOwnership || 'owner',
    shelterDamage: initialDamage,
    is4PsBeneficiary: !!request?.is4PsBeneficiary,
    hasEvacuationCenter: !!request?.hasEvacuationCenter,
    primaryNeeds:
      Array.isArray(request?.primaryNeeds) && request.primaryNeeds.length > 0
        ? request.primaryNeeds
        : request?.primaryNeed
        ? request.primaryNeed.split(',').map((s) => s.trim()).filter(Boolean)
        : [],
    description: request?.description || '',
    categories: {
      pregnantWomen: { count: String(request?.categories?.pregnantWomen?.count || '') },
      elders: { count: String(request?.categories?.elders?.count || '') },
      pwd: { count: String(request?.categories?.pwd?.count || '') },
      childrenBelow7: { count: String(request?.categories?.childrenBelow7?.count || '') },
    },
  })

  const [remarks, setRemarks] = useState('')
  const [existingEvidence, setExistingEvidence] = useState(() =>
    Array.isArray(request?.evidenceFiles) ? request.evidenceFiles : []
  )
  // Pending local files queued for upload on save: { id, file, previewUrl, isImage, description }
  const [pendingFiles, setPendingFiles] = useState([])
  const [fileError, setFileError] = useState('')
  const [formError, setFormError] = useState('')
  const [showConfirm, setShowConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(null) // { current, total, pct }
  const fileInputRef = useRef(null)

  // Live automatic priority preview (read-only — controlled strictly by Admin High-Risk Areas & Criteria)
  const livePriority = useMemo(() => {
    return evaluateRequestPriority(
      {
        ...request,
        barangay: form.barangay,
        purokSitio: form.purokSitio,
        location: form.location,
        shelterDamage: form.shelterDamage,
        houseOwnership: form.houseOwnership,
        familyMembers: Number(form.familyMembers) || 0,
        is4PsBeneficiary: form.is4PsBeneficiary,
        categories: {
          pregnantWomen: { count: Number(form.categories.pregnantWomen?.count) || 0 },
          elders: { count: Number(form.categories.elders?.count) || 0 },
          pwd: { count: Number(form.categories.pwd?.count) || 0 },
          childrenBelow7: { count: Number(form.categories.childrenBelow7?.count) || 0 },
        },
      },
      highRiskAreas,
      priorityCriteria
    )
  }, [request, form, highRiskAreas, priorityCriteria])

  // Check for duplicate household number against OTHER requests in same relief operation
  const duplicateConflict = useMemo(() => {
    const hhNorm = normalizeHouseholdNumber(form.householdNumber)
    if (!hhNorm) return null
    const targetOp = getRequestOperationKey(
      request,
      priorityCriteria?.activeReliefOperationId || 'OP-DEFAULT'
    )
    return (
      allRequests.find((r) => {
        if (r.docId === request.docId) return false
        if (r.status === 'rejected') return false
        if (normalizeHouseholdNumber(r.householdNumber) !== hhNorm) return false
        return getRequestOperationKey(r, targetOp) === targetOp
      }) || null
    )
  }, [form.householdNumber, allRequests, request, priorityCriteria])

  const toggleNeed = (opt) => {
    setForm((prev) => {
      const next = prev.primaryNeeds.includes(opt)
        ? prev.primaryNeeds.filter((item) => item !== opt)
        : [...prev.primaryNeeds, opt]
      return { ...prev, primaryNeeds: next }
    })
  }

  const handleFileSelect = (e) => {
    setFileError('')
    const selected = Array.from(e.target.files || [])
    if (selected.length === 0) return

    const validAdditions = []
    const errors = []

    for (const file of selected) {
      const err = validateEvidenceFile(file)
      if (err) {
        errors.push(err)
        continue
      }
      const isImage =
        (file.type || '').startsWith('image/') || /\.(jpe?g|png)$/i.test(file.name || '')
      validAdditions.push({
        id: `pending_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(file) : null,
        description: '',
      })
    }

    if (errors.length > 0) {
      setFileError(errors.join(' '))
    }
    if (validAdditions.length > 0) {
      setPendingFiles((prev) => [...prev, ...validAdditions])
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const handleRemovePendingFile = (id) => {
    setPendingFiles((prev) => {
      const target = prev.find((f) => f.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((f) => f.id !== id)
    })
  }

  const handlePendingDescChange = (id, value) => {
    setPendingFiles((prev) =>
      prev.map((item) => (item.id === id ? { ...item, description: value } : item))
    )
  }

  const handleRemoveExistingEvidence = (id) => {
    setExistingEvidence((prev) => prev.filter((ev) => ev.id !== id))
  }

  const validateBeforeConfirm = () => {
    setFormError('')
    if (!form.householdNumber.trim()) {
      setFormError('Household Number is required.')
      return false
    }
    if (duplicateConflict) {
      setFormError(
        `Household Number "${form.householdNumber}" already belongs to another active request (${duplicateConflict.requestId}) in this relief operation.`
      )
      return false
    }
    if (!form.requesterName.trim()) {
      setFormError('Requestor Name is required.')
      return false
    }
    if (!form.contactNumber.trim()) {
      setFormError('Contact Number is required.')
      return false
    }
    if (!form.barangay.trim()) {
      setFormError('Please select the household Barangay.')
      return false
    }
    if (!form.location.trim()) {
      setFormError('Household Address / Location is required.')
      return false
    }
    if (!form.familyMembers || Number(form.familyMembers) <= 0) {
      setFormError('Number of Family Members must be at least 1.')
      return false
    }
    if (!['partially-damaged', 'totally-damaged'].includes(form.shelterDamage)) {
      setFormError('Damage Classification must be Partially Damaged or Totally Damaged.')
      return false
    }
    if (!remarks.trim()) {
      setFormError(
        'Please enter Correction Remarks / Additional Information explaining the update.'
      )
      return false
    }
    return true
  }

  const handleRequestSave = (e) => {
    e.preventDefault()
    if (!validateBeforeConfirm()) return
    setShowConfirm(true)
  }

  const handleConfirmedSave = async () => {
    setSaving(true)
    setFormError('')
    try {
      // 1. Upload any newly selected evidence files to Firebase Storage
      const uploadedEvidence = []
      if (pendingFiles.length > 0) {
        for (let i = 0; i < pendingFiles.length; i++) {
          const item = pendingFiles[i]
          setUploadProgress({ current: i + 1, total: pendingFiles.length, pct: 0 })
          const uploaded = await uploadEvidenceFile(
            request.docId,
            item.file,
            item.description,
            currentUser,
            (pct) => setUploadProgress({ current: i + 1, total: pendingFiles.length, pct })
          )
          uploadedEvidence.push(uploaded)
        }
      }
      setUploadProgress(null)

      // 2. Save updated request record, remarks, evidence references & immutable activity log
      await updateReliefRequest(
        request.docId,
        request,
        {
          disasterType: form.disasterType,
          householdNumber: form.householdNumber,
          requesterName: form.requesterName,
          contactNumber: form.contactNumber,
          barangay: form.barangay,
          purokSitio: form.purokSitio,
          location: form.location,
          lat: form.lat,
          lng: form.lng,
          familyMembers: Number(form.familyMembers) || 1,
          houseOwnership: form.houseOwnership,
          shelterDamage: form.shelterDamage,
          is4PsBeneficiary: form.is4PsBeneficiary,
          hasEvacuationCenter: form.hasEvacuationCenter,
          primaryNeeds: form.primaryNeeds,
          primaryNeed: form.primaryNeeds.join(', '),
          description: form.description,
          categories: form.categories,
        },
        {
          remarks,
          newEvidenceFiles: uploadedEvidence,
          retainedEvidenceFiles: existingEvidence,
        },
        currentUser
      )

      pendingFiles.forEach((p) => {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl)
      })
      setShowConfirm(false)
      onSaved?.(`Request ${request.requestId} updated successfully.`)
    } catch (err) {
      console.error('Failed to update relief request:', err)
      setShowConfirm(false)
      setFormError(err?.message || 'Failed to save request changes.')
    } finally {
      setSaving(false)
      setUploadProgress(null)
    }
  }

  const isHighRisk = livePriority.priorityLevel === 'HIGH-RISK'

  return (
    <div className="requests-modal-backdrop" onClick={() => !saving && onClose?.()}>
      <div
        className="requests-modal brgy-edit-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="brgy-edit-header">
          <div className="brgy-edit-title-group">
            <Edit3 size={20} className="text-bright-blue" />
            <div>
              <h3>Edit Submitted Request — {request.requestId}</h3>
              <p>
                Update household information, add correction remarks, and attach supporting evidence. Changes are logged in the request history.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="requests-detail-close"
            onClick={() => !saving && onClose?.()}
            aria-label="Close edit modal"
          >
            <X size={16} />
          </button>
        </div>

        {/* Automatic Priority Indicator (Read-Only) */}
        <div className={`brgy-priority-banner ${isHighRisk ? 'is-high' : 'is-low'}`}>
          <div className="brgy-priority-banner-left">
            {isHighRisk ? (
              <ShieldAlert size={20} className="text-red" />
            ) : (
              <ShieldCheck size={20} className="text-bright-blue" />
            )}
            <div>
              <div className="brgy-priority-banner-title">
                <span className={`brgy-prio-badge ${isHighRisk ? 'high-risk' : 'low-risk'}`}>
                  {isHighRisk ? 'HIGH-RISK PRIORITY' : 'LOW-RISK PRIORITY'}
                </span>
                <span className="brgy-prio-readonly-tag">System-Controlled (Read-Only)</span>
              </div>
              <p className="brgy-priority-banner-desc">
                {isHighRisk
                  ? `This household's location matches registered High-Risk Area "${livePriority.matchedHighRiskArea?.areaName}" (${livePriority.matchedHighRiskArea?.riskLevel} Risk).`
                  : 'This household is not currently located in an active registered High-Risk Area. Updating the Barangay/Purok automatically recalculates priority.'}
              </p>
            </div>
          </div>
        </div>

        {request.adminRemarks && (
          <div className="brgy-admin-remark-callout">
            <AlertTriangle size={16} />
            <div>
              <strong>Admin Correction / Review Note:</strong>
              <p>{request.adminRemarks}</p>
            </div>
          </div>
        )}

        {formError && (
          <div className="requests-error" style={{ marginBottom: 14 }}>
            <AlertTriangle size={16} style={{ flexShrink: 0 }} />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleRequestSave} className="brgy-edit-form">
          {/* Section 1: Household & Requestor Info */}
          <div className="brgy-form-section">
            <h4 className="brgy-form-section-title">1. Household &amp; Requestor Information</h4>
            <div className="requests-form-grid">
              <div className="requests-form-field">
                <label>Household Number *</label>
                <input
                  type="text"
                  required
                  value={form.householdNumber}
                  onChange={(e) => setForm({ ...form, householdNumber: e.target.value })}
                  placeholder="e.g. HH-2026-001"
                  disabled={saving}
                />
                {duplicateConflict && (
                  <div className="brgy-inline-dup-warn">
                    <span>
                      Conflicts with existing request <strong>{duplicateConflict.requestId}</strong>.
                    </span>
                    <button
                      type="button"
                      onClick={() => onViewDuplicate?.(duplicateConflict)}
                    >
                      View Existing
                    </button>
                  </div>
                )}
              </div>

              <div className="requests-form-field">
                <label>Requestor / Head of Family *</label>
                <input
                  type="text"
                  required
                  value={form.requesterName}
                  onChange={(e) => setForm({ ...form, requesterName: e.target.value })}
                  placeholder="Full name"
                  disabled={saving}
                />
              </div>
            </div>

            <div className="requests-form-grid">
              <div className="requests-form-field">
                <label>Contact Number *</label>
                <input
                  type="tel"
                  required
                  value={form.contactNumber}
                  onChange={(e) => setForm({ ...form, contactNumber: e.target.value })}
                  placeholder="e.g. 0917-123-4567"
                  disabled={saving}
                />
              </div>

              <div className="requests-form-field">
                <label>Number of Family Members *</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={form.familyMembers}
                  onChange={(e) => setForm({ ...form, familyMembers: e.target.value })}
                  disabled={saving}
                />
              </div>
            </div>

            <div className="requests-form-grid">
              <div className="requests-form-field">
                <label>Disaster Type</label>
                <select
                  className="requests-form-select"
                  value={form.disasterType}
                  onChange={(e) => setForm({ ...form, disasterType: e.target.value })}
                  disabled={saving}
                >
                  {DISASTER_TYPES.map((dt) => (
                    <option key={dt} value={dt}>
                      {dt}
                    </option>
                  ))}
                </select>
              </div>

              <div className="requests-form-field">
                <label>House Ownership</label>
                <select
                  className="requests-form-select"
                  value={form.houseOwnership}
                  onChange={(e) => setForm({ ...form, houseOwnership: e.target.value })}
                  disabled={saving}
                >
                  {HOUSE_OWNERSHIP_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Section 2: Location & Damage Classification */}
          <div className="brgy-form-section">
            <h4 className="brgy-form-section-title">2. Location &amp; Damage Classification</h4>
            <div className="requests-form-grid">
              <div className="requests-form-field">
                <label>Barangay *</label>
                <select
                  className="requests-form-select"
                  required
                  value={form.barangay}
                  onChange={(e) => setForm({ ...form, barangay: e.target.value })}
                  disabled={saving}
                >
                  <option value="">Select Barangay</option>
                  {NAGA_BARANGAYS_LIST.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <div className="requests-form-field">
                <label>Purok / Sitio</label>
                <input
                  type="text"
                  value={form.purokSitio}
                  onChange={(e) => setForm({ ...form, purokSitio: e.target.value })}
                  placeholder="e.g. Purok 3 / Sitio Sindulan"
                  disabled={saving}
                />
              </div>
            </div>

            <div className="requests-form-field">
              <label>Full Household Address *</label>
              <LocationAutocomplete
                id="edit-rr-location"
                value={form.location}
                onChange={(v) => setForm({ ...form, location: v })}
                onCoordChange={(c) => setForm((f) => ({ ...f, lat: c.lat, lng: c.lng }))}
                disabled={saving}
                placeholder="Street, Purok/Sitio, Barangay, City of Naga"
              />
            </div>

            <div className="requests-form-grid">
              <div className="requests-form-field">
                <label>Damage Classification * (Partially or Totally Damaged only)</label>
                <select
                  className="requests-form-select"
                  required
                  value={form.shelterDamage}
                  onChange={(e) => setForm({ ...form, shelterDamage: e.target.value })}
                  disabled={saving}
                >
                  {DAMAGE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="requests-form-field">
                <label>Household Flags</label>
                <div className="brgy-checkbox-row">
                  <label className="requests-checkbox">
                    <input
                      type="checkbox"
                      checked={form.is4PsBeneficiary}
                      onChange={(e) => setForm({ ...form, is4PsBeneficiary: e.target.checked })}
                      disabled={saving}
                    />
                    <span>4Ps Beneficiary</span>
                  </label>
                  <label className="requests-checkbox">
                    <input
                      type="checkbox"
                      checked={form.hasEvacuationCenter}
                      onChange={(e) => setForm({ ...form, hasEvacuationCenter: e.target.checked })}
                      disabled={saving}
                    />
                    <span>In Evacuation Center</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="requests-form-field">
              <label>Most Needed Relief Items</label>
              <div className="requests-needs-multiselect">
                {PRIMARY_NEED_OPTIONS.map((opt) => {
                  const isSelected = form.primaryNeeds.includes(opt)
                  return (
                    <button
                      key={opt}
                      type="button"
                      className={`requests-need-btn ${isSelected ? 'active' : ''}`}
                      onClick={() => toggleNeed(opt)}
                      disabled={saving}
                    >
                      <span className="need-btn-check">{isSelected ? '✓' : '+'}</span>
                      <span>{opt}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="requests-form-field">
              <label>Additional Situation Notes</label>
              <textarea
                rows={2}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Additional details about the household's needs..."
                disabled={saving}
              />
            </div>
          </div>

          {/* Section 3: Correction Remarks / Additional Information */}
          <div className="brgy-form-section brgy-remarks-section">
            <h4 className="brgy-form-section-title">
              <MessageSquarePlus size={16} />
              <span>3. Correction Remarks / Additional Information *</span>
            </h4>
            <p className="brgy-section-hint">
              Explain why this request is being updated (e.g., corrected address, updated damage classification, Admin clarification). Previous remarks are permanently preserved in the activity history.
            </p>
            <div className="requests-form-field" style={{ marginBottom: 0 }}>
              <textarea
                rows={3}
                required
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="e.g. Verified actual shelter condition during Barangay ocular inspection — roof and walls completely collapsed (updated to Totally Damaged)."
                disabled={saving}
              />
            </div>
          </div>

          {/* Section 4: Upload Evidence */}
          <div className="brgy-form-section brgy-evidence-section">
            <div className="brgy-evidence-header">
              <h4 className="brgy-form-section-title" style={{ marginBottom: 0 }}>
                <Paperclip size={16} />
                <span>4. Upload Supporting Evidence (JPG, PNG, PDF — max 10 MB)</span>
              </h4>
              <button
                type="button"
                className="brgy-upload-trigger-btn"
                onClick={() => fileInputRef.current?.click()}
                disabled={saving}
              >
                <Upload size={14} />
                <span>Select Files</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
                onChange={handleFileSelect}
                style={{ display: 'none' }}
              />
            </div>

            {fileError && (
              <div className="brgy-file-error">
                <AlertTriangle size={14} />
                <span>{fileError}</span>
              </div>
            )}

            {/* Existing Stored Evidence */}
            {existingEvidence.length > 0 && (
              <div className="brgy-evidence-group">
                <span className="brgy-evidence-sublabel">
                  Previously Uploaded Evidence ({existingEvidence.length})
                </span>
                <div className="brgy-evidence-list">
                  {existingEvidence.map((ev) => (
                    <div key={ev.id} className="brgy-evidence-item">
                      {ev.isImage ? (
                        <img src={ev.downloadUrl} alt={ev.fileName} className="brgy-evidence-thumb" />
                      ) : (
                        <div className="brgy-evidence-doc-icon">
                          <FileText size={20} />
                        </div>
                      )}
                      <div className="brgy-evidence-meta">
                        <a
                          href={ev.downloadUrl && !ev.downloadUrl.startsWith('data:') ? ev.downloadUrl : '#'}
                          target="_blank"
                          rel="noreferrer"
                          className="brgy-evidence-name"
                          onClick={(e) => {
                            if (ev.downloadUrl?.startsWith('data:')) {
                              e.preventDefault()
                              openEvidenceFile(ev.downloadUrl)
                            }
                          }}
                        >
                          <span>{ev.fileName}</span>
                          <ExternalLink size={12} />
                        </a>
                        <span className="brgy-evidence-desc">
                          {ev.description || 'No description'} • {formatFileSize(ev.size)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="brgy-evidence-remove"
                        onClick={() => handleRemoveExistingEvidence(ev.id)}
                        disabled={saving}
                        title="Remove attachment"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Newly Queued Files */}
            {pendingFiles.length > 0 && (
              <div className="brgy-evidence-group">
                <span className="brgy-evidence-sublabel">
                  New Attachments Ready to Upload ({pendingFiles.length})
                </span>
                <div className="brgy-evidence-list">
                  {pendingFiles.map((item) => (
                    <div key={item.id} className="brgy-evidence-item pending">
                      {item.isImage ? (
                        <img src={item.previewUrl} alt={item.file.name} className="brgy-evidence-thumb" />
                      ) : (
                        <div className="brgy-evidence-doc-icon">
                          <FileText size={20} />
                        </div>
                      )}
                      <div className="brgy-evidence-meta">
                        <span className="brgy-evidence-name">{item.file.name}</span>
                        <span className="brgy-evidence-size">{formatFileSize(item.file.size)}</span>
                        <input
                          type="text"
                          className="brgy-evidence-desc-input"
                          value={item.description}
                          onChange={(e) => handlePendingDescChange(item.id, e.target.value)}
                          placeholder="Describe what this photo or document shows..."
                          disabled={saving}
                        />
                      </div>
                      <button
                        type="button"
                        className="brgy-evidence-remove"
                        onClick={() => handleRemovePendingFile(item.id)}
                        disabled={saving}
                        title="Remove file before saving"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {existingEvidence.length === 0 && pendingFiles.length === 0 && (
              <div className="brgy-evidence-empty">
                No evidence attached yet. Upload photos of shelter damage or supporting Barangay documents (JPG, PNG, PDF).
              </div>
            )}

            {uploadProgress && (
              <div className="brgy-upload-progress">
                <div className="brgy-upload-progress-text">
                  <Loader2 size={14} className="spin-icon" />
                  <span>
                    Uploading file {uploadProgress.current} of {uploadProgress.total} ({uploadProgress.pct}%)...
                  </span>
                </div>
                <div className="brgy-upload-bar">
                  <div className="brgy-upload-bar-fill" style={{ width: `${uploadProgress.pct}%` }} />
                </div>
              </div>
            )}
          </div>

          <div className="requests-modal-actions">
            <button
              type="button"
              className="requests-btn-secondary"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="requests-btn-primary"
              disabled={saving || !!duplicateConflict}
            >
              <CheckCircle2 size={16} />
              <span>{saving ? 'Saving Update...' : 'Review & Save Changes'}</span>
            </button>
          </div>
        </form>

        {/* Confirmation Dialog before Saving Changes */}
        {showConfirm && (
          <div className="brgy-confirm-overlay" onClick={() => !saving && setShowConfirm(false)}>
            <div className="brgy-confirm-dialog" onClick={(e) => e.stopPropagation()}>
              <div className="brgy-confirm-header">
                <AlertTriangle size={20} className="text-bright-blue" />
                <h4>Confirm Request Update</h4>
              </div>
              <p>
                Save corrections to existing request <strong>{request.requestId}</strong> (Household{' '}
                <strong>{form.householdNumber}</strong>)?
              </p>
              <ul className="brgy-confirm-summary">
                <li>
                  <strong>Location:</strong> Brgy. {form.barangay}
                  {form.purokSitio ? `, ${form.purokSitio}` : ''}
                </li>
                <li>
                  <strong>Damage Classification:</strong>{' '}
                  {form.shelterDamage === 'totally-damaged' ? 'Totally Damaged' : 'Partially Damaged'}
                </li>
                <li>
                  <strong>Correction Remark:</strong> {remarks.trim()}
                </li>
                <li>
                  <strong>New Evidence Files:</strong> {pendingFiles.length} file
                  {pendingFiles.length === 1 ? '' : 's'}
                </li>
                <li>
                  <strong>Calculated Priority:</strong>{' '}
                  {isHighRisk ? 'HIGH-RISK PRIORITY' : 'LOW-RISK PRIORITY'} (auto-assessed by Admin rules)
                </li>
              </ul>
              <div className="brgy-confirm-actions">
                <button
                  type="button"
                  className="requests-btn-secondary"
                  onClick={() => setShowConfirm(false)}
                  disabled={saving}
                >
                  Back to Form
                </button>
                <button
                  type="button"
                  className="requests-btn-primary"
                  onClick={handleConfirmedSave}
                  disabled={saving}
                >
                  {saving ? (
                    <>
                      <Loader2 size={15} className="spin-icon" />
                      <span>{uploadProgress ? 'Uploading Evidence...' : 'Saving...'}</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={15} />
                      <span>Confirm &amp; Save Update</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
