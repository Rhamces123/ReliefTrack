import { useState, useMemo } from 'react'
import {
  MapPin,
  Plus,
  Search,
  Edit3,
  Trash2,
  X,
  AlertTriangle,
  ShieldAlert,
  CheckCircle2,
  Filter,
  Loader2,
} from 'lucide-react'
import {
  createHighRiskArea,
  updateHighRiskArea,
  deleteHighRiskArea,
  RISK_LEVELS,
  AREA_STATUSES,
} from '../../firebase/highRiskAreas'
import { NAGA_BARANGAYS_LIST } from '../../firebase/incidents'
import { formatRequestDate } from '../../utils/requestHelpers'

const EMPTY_AREA = {
  areaName: '',
  barangay: '',
  purokSitio: '',
  description: '',
  riskLevel: 'High',
  status: 'Active',
}

export default function HighRiskAreaManager({
  areas = [],
  loading = false,
  isAdmin = false,
  currentUser,
  onAreasChanged,
  showToast,
}) {
  const [search, setSearch] = useState('')
  const [riskFilter, setRiskFilter] = useState('All')
  const [statusFilter, setStatusFilter] = useState('All')
  const [barangayFilter, setBarangayFilter] = useState('All')

  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingArea, setEditingArea] = useState(null)
  const [formData, setFormData] = useState(EMPTY_AREA)
  const [formError, setFormError] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  const [deleteTarget, setDeleteTarget] = useState(null)
  const [isDeleting, setIsDeleting] = useState(false)

  const activeCount = useMemo(
    () => areas.filter((a) => (a.status || 'Active') === 'Active').length,
    [areas]
  )
  const criticalCount = useMemo(
    () => areas.filter((a) => a.riskLevel === 'Critical' && (a.status || 'Active') === 'Active').length,
    [areas]
  )

  const filteredAreas = useMemo(() => {
    const q = search.trim().toLowerCase()
    return areas.filter((a) => {
      const matchesSearch =
        !q ||
        (a.areaName && a.areaName.toLowerCase().includes(q)) ||
        (a.barangay && a.barangay.toLowerCase().includes(q)) ||
        (a.purokSitio && a.purokSitio.toLowerCase().includes(q)) ||
        (a.description && a.description.toLowerCase().includes(q))

      const matchesRisk = riskFilter === 'All' || a.riskLevel === riskFilter
      const matchesStatus = statusFilter === 'All' || (a.status || 'Active') === statusFilter
      const matchesBarangay = barangayFilter === 'All' || a.barangay === barangayFilter

      return matchesSearch && matchesRisk && matchesStatus && matchesBarangay
    })
  }, [areas, search, riskFilter, statusFilter, barangayFilter])

  const openAddModal = () => {
    setEditingArea(null)
    setFormData(EMPTY_AREA)
    setFormError('')
    setIsModalOpen(true)
  }

  const openEditModal = (area) => {
    setEditingArea(area)
    setFormData({
      areaName: area.areaName || '',
      barangay: area.barangay || '',
      purokSitio: area.purokSitio || '',
      description: area.description || '',
      riskLevel: area.riskLevel || 'High',
      status: area.status || 'Active',
    })
    setFormError('')
    setIsModalOpen(true)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!isAdmin) {
      showToast?.('Unauthorized: Admin privileges required.', 'error')
      return
    }
    if (!formData.areaName.trim() || !formData.barangay.trim()) {
      setFormError('Area Name and Barangay are required.')
      return
    }

    setIsSaving(true)
    setFormError('')
    try {
      const adminActor = { ...currentUser, role: 'Admin' }
      if (editingArea) {
        await updateHighRiskArea(editingArea.docId, formData, adminActor)
        showToast?.(`High-risk area "${formData.areaName.trim()}" updated successfully.`)
      } else {
        await createHighRiskArea(formData, adminActor)
        showToast?.(`High-risk area "${formData.areaName.trim()}" added successfully.`)
      }
      setIsModalOpen(false)
      setEditingArea(null)
      setFormData(EMPTY_AREA)
      onAreasChanged?.()
    } catch (err) {
      console.error('Error saving high-risk area:', err)
      setFormError(err?.message || 'Failed to save high-risk area.')
      showToast?.(err?.message || 'Failed to save high-risk area.', 'error')
    } finally {
      setIsSaving(false)
    }
  }

  const handleToggleStatus = async (area) => {
    if (!isAdmin) return
    const nextStatus = (area.status || 'Active') === 'Active' ? 'Inactive' : 'Active'
    try {
      await updateHighRiskArea(
        area.docId,
        {
          areaName: area.areaName,
          barangay: area.barangay,
          purokSitio: area.purokSitio || '',
          description: area.description || '',
          riskLevel: area.riskLevel || 'High',
          status: nextStatus,
        },
        { ...currentUser, role: 'Admin' }
      )
      showToast?.(`"${area.areaName}" marked as ${nextStatus}.`)
      onAreasChanged?.()
    } catch (err) {
      console.error('Error toggling area status:', err)
      showToast?.('Failed to update area status.', 'error')
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !isAdmin) return
    setIsDeleting(true)
    try {
      await deleteHighRiskArea(deleteTarget.docId, { ...currentUser, role: 'Admin' })
      showToast?.(`High-risk area "${deleteTarget.areaName}" deleted.`)
      setDeleteTarget(null)
      onAreasChanged?.()
    } catch (err) {
      console.error('Error deleting high-risk area:', err)
      showToast?.(err?.message || 'Failed to delete high-risk area.', 'error')
    } finally {
      setIsDeleting(false)
    }
  }

  const getRiskBadgeClass = (level) => {
    if (level === 'Critical') return 'risk-badge-critical'
    if (level === 'High') return 'risk-badge-high'
    return 'risk-badge-elevated'
  }

  return (
    <div className="hra-section">
      {/* Header Banner */}
      <div className="hra-header-card">
        <div className="hra-header-info">
          <div className="hra-title-row">
            <ShieldAlert size={22} className="text-red" />
            <h3>High-Risk Area Management</h3>
            <span className="hra-count-pill">{areas.length} Registered</span>
            <span className="hra-active-pill">{activeCount} Active</span>
            {criticalCount > 0 && (
              <span className="hra-critical-pill">{criticalCount} Critical</span>
            )}
          </div>
          <p className="hra-subtitle">
            Register and maintain hazard-prone Barangays, Puroks, and Sitios. Incoming requests from Active high-risk areas are automatically classified as <strong>HIGH-RISK PRIORITY</strong> and placed at the top of the Admin queue.
          </p>
        </div>

        {isAdmin && (
          <button type="button" className="btn-primary" onClick={openAddModal}>
            <Plus size={16} />
            <span>Add High-Risk Area</span>
          </button>
        )}
      </div>

      {/* Search & Filter Toolbar */}
      <div className="admin-controls-card hra-toolbar">
        <div className="admin-search-wrap">
          <Search size={16} className="search-icon" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by area name, barangay, purok/sitio, or hazard description..."
          />
          {search && (
            <button type="button" className="search-clear-btn" onClick={() => setSearch('')}>
              <X size={14} />
            </button>
          )}
        </div>

        <div className="admin-filters-row">
          <div className="admin-filter-item">
            <Filter size={13} className="text-muted" />
            <span className="filter-label">Barangay:</span>
            <select
              value={barangayFilter}
              onChange={(e) => setBarangayFilter(e.target.value)}
              className="admin-select"
            >
              <option value="All">All Barangays</option>
              {NAGA_BARANGAYS_LIST.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div className="admin-filter-item">
            <span className="filter-label">Risk Level:</span>
            <select
              value={riskFilter}
              onChange={(e) => setRiskFilter(e.target.value)}
              className="admin-select"
            >
              <option value="All">All Levels</option>
              {RISK_LEVELS.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {lvl}
                </option>
              ))}
            </select>
          </div>

          <div className="admin-filter-item">
            <span className="filter-label">Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="admin-select"
            >
              <option value="All">All Statuses</option>
              {AREA_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* High-Risk Areas Table */}
      <div className="admin-table-container">
        {loading ? (
          <div className="admin-loading-state">
            <div className="loading-spinner" />
            <span>Loading registered high-risk areas...</span>
          </div>
        ) : filteredAreas.length > 0 ? (
          <div className="table-responsive">
            <table className="admin-data-table">
              <thead>
                <tr>
                  <th>Area Name</th>
                  <th>Barangay</th>
                  <th>Purok / Sitio</th>
                  <th>Description</th>
                  <th>Risk Level</th>
                  <th>Date Added</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredAreas.map((area) => {
                  const isActive = (area.status || 'Active') === 'Active'
                  return (
                    <tr key={area.docId} className={!isActive ? 'row-inactive' : ''}>
                      <td>
                        <div className="hra-name-cell">
                          <AlertTriangle
                            size={15}
                            className={area.riskLevel === 'Critical' ? 'text-red' : 'text-orange'}
                          />
                          <span className="font-semibold text-navy">{area.areaName}</span>
                        </div>
                      </td>
                      <td>
                        <div className="table-loc-cell">
                          <MapPin size={14} className="text-bright-blue loc-icon" />
                          <span>{area.barangay}</span>
                        </div>
                      </td>
                      <td>{area.purokSitio || <span className="text-muted">Entire Barangay</span>}</td>
                      <td>
                        <span className="table-desc-text" title={area.description}>
                          {area.description || '—'}
                        </span>
                      </td>
                      <td>
                        <span className={`risk-level-badge ${getRiskBadgeClass(area.riskLevel)}`}>
                          {area.riskLevel || 'High'}
                        </span>
                      </td>
                      <td className="text-muted">{formatRequestDate(area.dateAdded)}</td>
                      <td>
                        <button
                          type="button"
                          className={`area-status-toggle ${isActive ? 'active' : 'inactive'}`}
                          onClick={() => handleToggleStatus(area)}
                          disabled={!isAdmin}
                          title={isActive ? 'Click to set Inactive' : 'Click to set Active'}
                        >
                          <span className="status-dot" />
                          <span>{area.status || 'Active'}</span>
                        </button>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="table-actions-group">
                          <button
                            type="button"
                            className="btn-table-icon"
                            onClick={() => openEditModal(area)}
                            title="Edit High-Risk Area"
                            disabled={!isAdmin}
                          >
                            <Edit3 size={15} />
                          </button>
                          <button
                            type="button"
                            className="btn-table-icon text-red"
                            onClick={() => setDeleteTarget(area)}
                            title="Delete High-Risk Area"
                            disabled={!isAdmin}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="admin-empty-state">
            <ShieldAlert size={40} className="text-muted" />
            <h4>No high-risk areas found</h4>
            <p>
              {areas.length === 0
                ? 'Register your first high-risk Barangay, Purok, or Sitio to enable automatic HIGH-RISK request prioritization.'
                : 'No high-risk areas match your current search or filter criteria.'}
            </p>
            {areas.length === 0 && isAdmin && (
              <button type="button" className="btn-primary" style={{ marginTop: 12 }} onClick={openAddModal}>
                <Plus size={16} />
                <span>Add High-Risk Area</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Add / Edit High-Risk Area Modal */}
      {isModalOpen && (
        <div className="modal-backdrop" onClick={() => !isSaving && setIsModalOpen(false)}>
          <div className="modal-container" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-group">
                <ShieldAlert size={20} className="text-red" />
                <h3>{editingArea ? 'Edit High-Risk Area' : 'Add New High-Risk Area'}</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => !isSaving && setIsModalOpen(false)}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSubmit}>
              <div className="modal-body">
                {formError && (
                  <div className="hra-form-error">
                    <AlertTriangle size={16} />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="form-group">
                  <label>Area Name *</label>
                  <input
                    type="text"
                    required
                    value={formData.areaName}
                    onChange={(e) => setFormData({ ...formData, areaName: e.target.value })}
                    placeholder="e.g. Tinaan Landslide Zone / Riverside Floodplain"
                  />
                </div>

                <div className="hra-form-row">
                  <div className="form-group">
                    <label>Barangay *</label>
                    <select
                      required
                      value={formData.barangay}
                      onChange={(e) => setFormData({ ...formData, barangay: e.target.value })}
                    >
                      <option value="">Select Barangay</option>
                      {NAGA_BARANGAYS_LIST.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group">
                    <label>Purok / Sitio (Optional — leave blank for entire Barangay)</label>
                    <input
                      type="text"
                      value={formData.purokSitio}
                      onChange={(e) => setFormData({ ...formData, purokSitio: e.target.value })}
                      placeholder="e.g. Sitio Sindulan / Purok 3"
                    />
                  </div>
                </div>

                <div className="hra-form-row">
                  <div className="form-group">
                    <label>Risk Level *</label>
                    <select
                      value={formData.riskLevel}
                      onChange={(e) => setFormData({ ...formData, riskLevel: e.target.value })}
                    >
                      {RISK_LEVELS.map((lvl) => (
                        <option key={lvl} value={lvl}>
                          {lvl}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group">
                    <label>Status *</label>
                    <select
                      value={formData.status}
                      onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                    >
                      {AREA_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="form-group">
                  <label>Hazard Description / Notes</label>
                  <textarea
                    rows={3}
                    value={formData.description}
                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                    placeholder="Describe hazard type (e.g. flash flood prone, landslide zone, coastal storm surge) and evacuation notes..."
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() => setIsModalOpen(false)}
                  disabled={isSaving}
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={isSaving}>
                  {isSaving ? (
                    <>
                      <Loader2 size={15} className="spinning" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={15} />
                      <span>{editingArea ? 'Update High-Risk Area' : 'Save High-Risk Area'}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {deleteTarget && (
        <div className="modal-backdrop" onClick={() => !isDeleting && setDeleteTarget(null)}>
          <div className="modal-container modal-confirm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-group">
                <AlertTriangle size={20} className="text-red" />
                <h3>Delete High-Risk Area</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => !isDeleting && setDeleteTarget(null)}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>
            <div className="modal-body">
              <p>
                Are you sure you want to delete <strong>{deleteTarget.areaName}</strong> (Brgy.{' '}
                <strong>{deleteTarget.barangay}</strong>
                {deleteTarget.purokSitio ? `, ${deleteTarget.purokSitio}` : ''})?
              </p>
              <p className="text-sm text-muted" style={{ marginTop: 8 }}>
                Existing requests from this location will be automatically re-evaluated against remaining active high-risk areas.
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn-outline"
                onClick={() => setDeleteTarget(null)}
                disabled={isDeleting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
              >
                {isDeleting ? 'Deleting...' : 'Delete Area'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
