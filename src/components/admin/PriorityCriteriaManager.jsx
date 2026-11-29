import { useState, useMemo } from 'react'
import {
  Sliders,
  ShieldAlert,
  Save,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Home,
  Users,
  HeartHandshake,
  Building2,
  Layers,
  Info,
} from 'lucide-react'
import {
  savePriorityCriteria,
  recalculateAllRequestPriorities,
} from '../../firebase/priorityCriteria'
import {
  DEFAULT_PRIORITY_CRITERIA,
  evaluateRequestPriority,
  extractBarangay,
} from '../../utils/priorityEngine'

const CRITERIA_ROWS = [
  {
    key: 'highRiskArea',
    weightKey: 'highRiskAreaWeight',
    enabledKey: 'highRiskAreaEnabled',
    label: 'Household in Registered High-Risk Area',
    description:
      'Matches the household Barangay / Purok / Sitio against active High-Risk Areas. Always enabled to guarantee HIGH-RISK PRIORITY classification.',
    icon: ShieldAlert,
    locked: true,
    min: 20,
    max: 100,
    sourceField: 'barangay / location vs. highRiskAreas',
  },
  {
    key: 'totallyDamaged',
    weightKey: 'totallyDamagedWeight',
    enabledKey: 'totallyDamagedEnabled',
    label: 'Totally Damaged Shelter',
    description: 'Applies priority weight when the household shelter damage is classified as Totally Damaged.',
    icon: Home,
    locked: false,
    min: 0,
    max: 100,
    sourceField: 'shelterDamage === "totally-damaged"',
  },
  {
    key: 'partiallyDamaged',
    weightKey: 'partiallyDamagedWeight',
    enabledKey: 'partiallyDamagedEnabled',
    label: 'Partially Damaged Shelter',
    description: 'Applies priority weight when the household shelter damage is classified as Partially Damaged.',
    icon: Home,
    locked: false,
    min: 0,
    max: 100,
    sourceField: 'shelterDamage === "partially-damaged"',
  },
  {
    key: 'vulnerableMembers',
    weightKey: 'vulnerableMembersWeight',
    enabledKey: 'vulnerableMembersEnabled',
    label: 'Vulnerable Household Members',
    description: 'Applies weight if the household includes PWDs, Pregnant Women, Elders, or Children 7 & below.',
    icon: Users,
    locked: false,
    min: 0,
    max: 100,
    sourceField: 'categories (pwd, pregnantWomen, elders, childrenBelow7)',
  },
  {
    key: 'is4PsBeneficiary',
    weightKey: 'is4PsBeneficiaryWeight',
    enabledKey: 'is4PsBeneficiaryEnabled',
    label: '4Ps Beneficiary Household',
    description: 'Applies weight for verified Pantawid Pamilyang Pilipino Program (4Ps) beneficiary households.',
    icon: HeartHandshake,
    locked: false,
    min: 0,
    max: 100,
    sourceField: 'is4PsBeneficiary',
  },
  {
    key: 'informalSettler',
    weightKey: 'informalSettlerWeight',
    enabledKey: 'informalSettlerEnabled',
    label: 'Informal Settler Ownership',
    description: 'Applies weight when house ownership is recorded as Informal Settler.',
    icon: Building2,
    locked: false,
    min: 0,
    max: 100,
    sourceField: 'houseOwnership === "informal-settler"',
  },
  {
    key: 'largeHousehold',
    weightKey: 'largeHouseholdWeight',
    enabledKey: 'largeHouseholdEnabled',
    label: 'Large Household Size',
    description: 'Applies weight when total household members meet or exceed the configured size threshold.',
    icon: Users,
    locked: false,
    min: 0,
    max: 100,
    sourceField: 'familyMembers >= threshold',
    hasThreshold: true,
  },
]

export default function PriorityCriteriaManager({
  criteria,
  highRiskAreas = [],
  requests = [],
  incidents = [],
  isAdmin = false,
  currentUser,
  showToast,
}) {
  const [overrides, setOverrides] = useState({})
  const [isSaving, setIsSaving] = useState(false)
  const [isReevaluating, setIsReevaluating] = useState(false)

  const draft = useMemo(
    () => ({ ...DEFAULT_PRIORITY_CRITERIA, ...(criteria || {}), ...overrides }),
    [criteria, overrides]
  )

  const setDraft = (updater) => {
    setOverrides((prev) => {
      const current = { ...DEFAULT_PRIORITY_CRITERIA, ...(criteria || {}), ...prev }
      const next = typeof updater === 'function' ? updater(current) : updater
      return next
    })
  }

  const maxPossibleScore = useMemo(() => {
    let total = Number(draft.highRiskAreaWeight) || 0
    if (draft.totallyDamagedEnabled) total += Number(draft.totallyDamagedWeight) || 0
    if (draft.vulnerableMembersEnabled) total += Number(draft.vulnerableMembersWeight) || 0
    if (draft.is4PsBeneficiaryEnabled) total += Number(draft.is4PsBeneficiaryWeight) || 0
    if (draft.informalSettlerEnabled) total += Number(draft.informalSettlerWeight) || 0
    if (draft.largeHouseholdEnabled) total += Number(draft.largeHouseholdWeight) || 0
    return total
  }, [draft])

  // Live preview of top 5 requests under draft criteria
  const previewEvaluations = useMemo(() => {
    return requests
      .slice(0, 6)
      .map((req) => ({
        req,
        evalResult: evaluateRequestPriority(req, highRiskAreas, draft),
      }))
      .sort((a, b) => {
        const aH = a.evalResult.priorityLevel === 'HIGH-RISK' ? 1 : 0
        const bH = b.evalResult.priorityLevel === 'HIGH-RISK' ? 1 : 0
        if (aH !== bH) return bH - aH
        return b.evalResult.priorityScore - a.evalResult.priorityScore
      })
  }, [requests, highRiskAreas, draft])

  const handleSave = async (e) => {
    e.preventDefault()
    if (!isAdmin) {
      showToast?.('Unauthorized: Admin privileges required.', 'error')
      return
    }
    setIsSaving(true)
    try {
      const adminActor = { ...currentUser, role: 'Admin' }
      const saved = await savePriorityCriteria(draft, adminActor)
      setOverrides({})
      const result = await recalculateAllRequestPriorities(requests, highRiskAreas, saved, adminActor)
      showToast?.(
        `Priority criteria saved! Re-evaluated ${result.updated} request${result.updated === 1 ? '' : 's'} (${result.highRiskCount} High-Risk).`
      )
    } catch (err) {
      console.error('Error saving priority criteria:', err)
      showToast?.(err?.message || 'Failed to save priority criteria.', 'error')
    } finally {
      setIsSaving(false)
    }
  }

  const handleManualReevaluate = async () => {
    if (!isAdmin) return
    setIsReevaluating(true)
    try {
      const adminActor = { ...currentUser, role: 'Admin' }
      const result = await recalculateAllRequestPriorities(requests, highRiskAreas, draft, adminActor)
      showToast?.(
        `Re-evaluated ${result.updated} request${result.updated === 1 ? '' : 's'} (${result.highRiskCount} classified as HIGH-RISK).`
      )
    } catch (err) {
      console.error('Re-evaluation failed:', err)
      showToast?.('Failed to re-evaluate requests.', 'error')
    } finally {
      setIsReevaluating(false)
    }
  }

  const handleResetDefaults = () => {
    setDraft((prev) => ({
      ...DEFAULT_PRIORITY_CRITERIA,
      activeReliefOperationId: prev.activeReliefOperationId,
      activeReliefOperationName: prev.activeReliefOperationName,
    }))
    showToast?.('Criteria weights reset to defaults. Click Save to apply.', 'info')
  }

  const handleSelectIncidentOp = (incidentId) => {
    if (incidentId === 'OP-DEFAULT') {
      setDraft((prev) => ({
        ...prev,
        activeReliefOperationId: 'OP-DEFAULT',
        activeReliefOperationName: 'Current Relief Operation',
      }))
      return
    }
    const found = incidents.find((i) => (i.incidentId || i.docId) === incidentId)
    if (found) {
      setDraft((prev) => ({
        ...prev,
        activeReliefOperationId: found.incidentId || found.docId,
        activeReliefOperationName: found.title || `${found.disasterType} (${found.incidentDate})`,
      }))
    }
  }

  return (
    <div className="criteria-section">
      {/* Header */}
      <div className="hra-header-card">
        <div className="hra-header-info">
          <div className="hra-title-row">
            <Sliders size={22} className="text-bright-blue" />
            <h3>Priority Assessment Criteria</h3>
            <span className="hra-count-pill">Max Score: {maxPossibleScore} pts</span>
          </div>
          <p className="hra-subtitle">
            Configure weights and rules used to automatically score and classify incoming relief requests. Every factor uses existing verified system fields. Households inside active High-Risk Areas always receive <strong>HIGH-RISK PRIORITY</strong>.
          </p>
        </div>

        <div className="criteria-header-actions">
          <button
            type="button"
            className="btn-outline"
            onClick={handleManualReevaluate}
            disabled={!isAdmin || isReevaluating}
          >
            <RefreshCw size={15} className={isReevaluating ? 'spinning' : ''} />
            <span>{isReevaluating ? 'Re-evaluating...' : 'Re-evaluate Requests'}</span>
          </button>
          <button
            type="button"
            className="btn-outline"
            onClick={handleResetDefaults}
            disabled={!isAdmin}
          >
            <RotateCcw size={15} />
            <span>Reset Defaults</span>
          </button>
        </div>
      </div>

      <form onSubmit={handleSave} className="criteria-layout-grid">
        {/* Left Column: Criteria Weights + Relief Operation Scope */}
        <div className="criteria-config-col">
          {/* Active Relief Operation Scope (for Duplicate Prevention) */}
          <div className="admin-panel criteria-op-card">
            <div className="panel-header">
              <div className="panel-title-group">
                <Layers size={18} className="text-bright-blue" />
                <h4 className="panel-title">Active Relief Operation (Duplicate Prevention Scope)</h4>
              </div>
            </div>
            <p className="criteria-helper-text">
              Duplicate household requests are blocked within the same relief operation using the Household Number. Starting a new relief operation allows households to submit requests again in future disasters without being permanently blocked.
            </p>
            <div className="hra-form-row" style={{ marginTop: 12 }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Operation ID</label>
                <input
                  type="text"
                  value={draft.activeReliefOperationId || ''}
                  onChange={(e) =>
                    setDraft({ ...draft, activeReliefOperationId: e.target.value })
                  }
                  placeholder="e.g. OP-2026-TYPHOON-01"
                  disabled={!isAdmin}
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Operation Name</label>
                <input
                  type="text"
                  value={draft.activeReliefOperationName || ''}
                  onChange={(e) =>
                    setDraft({ ...draft, activeReliefOperationName: e.target.value })
                  }
                  placeholder="e.g. Typhoon Odette Response"
                  disabled={!isAdmin}
                />
              </div>
            </div>

            {incidents.length > 0 && (
              <div className="form-group" style={{ marginTop: 12, marginBottom: 0 }}>
                <label>Or Link to Recorded Disaster Incident</label>
                <select
                  value={
                    incidents.some((i) => (i.incidentId || i.docId) === draft.activeReliefOperationId)
                      ? draft.activeReliefOperationId
                      : 'OP-DEFAULT'
                  }
                  onChange={(e) => handleSelectIncidentOp(e.target.value)}
                  disabled={!isAdmin}
                >
                  <option value="OP-DEFAULT">Default Operation (OP-DEFAULT)</option>
                  {incidents.map((inc) => (
                    <option key={inc.docId} value={inc.incidentId || inc.docId}>
                      {inc.incidentId} — {inc.title || inc.disasterType} ({inc.status})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Criteria Factors List */}
          <div className="admin-panel criteria-weights-card">
            <div className="panel-header">
              <div className="panel-title-group">
                <Sliders size={18} className="text-navy" />
                <h4 className="panel-title">Assessment Factors &amp; Weights</h4>
              </div>
              <span className="text-xs text-muted">Existing system fields only</span>
            </div>

            <div className="criteria-list">
              {CRITERIA_ROWS.map((item) => {
                const Icon = item.icon
                const enabled = item.locked ? true : !!draft[item.enabledKey]
                const weight = Number(draft[item.weightKey]) || 0

                return (
                  <div
                    key={item.key}
                    className={`criteria-item-row ${item.locked ? 'is-primary-factor' : ''} ${
                      !enabled ? 'is-disabled' : ''
                    }`}
                  >
                    <div className="criteria-item-main">
                      <div className="criteria-item-header">
                        <div className="criteria-item-title">
                          <Icon
                            size={16}
                            className={item.locked ? 'text-red' : 'text-bright-blue'}
                          />
                          <strong>{item.label}</strong>
                          {item.locked && (
                            <span className="criteria-locked-badge">Required Highest Priority</span>
                          )}
                        </div>

                        <label className="criteria-toggle">
                          <input
                            type="checkbox"
                            checked={enabled}
                            disabled={item.locked || !isAdmin}
                            onChange={(e) =>
                              setDraft({ ...draft, [item.enabledKey]: e.target.checked })
                            }
                          />
                          <span>{enabled ? 'Enabled' : 'Disabled'}</span>
                        </label>
                      </div>

                      <p className="criteria-item-desc">{item.description}</p>
                      <span className="criteria-source-tag">Field: {item.sourceField}</span>

                      {item.hasThreshold && enabled && (
                        <div className="criteria-threshold-row">
                          <span>Minimum household members:</span>
                          <input
                            type="number"
                            min={2}
                            max={20}
                            value={draft.largeHouseholdThreshold || 5}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                largeHouseholdThreshold: Number(e.target.value) || 5,
                              })
                            }
                            disabled={!isAdmin}
                            className="criteria-num-input"
                          />
                        </div>
                      )}
                    </div>

                    <div className="criteria-weight-control">
                      <div className="weight-label-row">
                        <span>Weight</span>
                        <strong className={item.locked ? 'text-red' : 'text-navy'}>
                          +{weight} pts
                        </strong>
                      </div>
                      <input
                        type="range"
                        min={item.min}
                        max={item.max}
                        step={5}
                        value={weight}
                        disabled={!enabled || !isAdmin}
                        onChange={(e) =>
                          setDraft({ ...draft, [item.weightKey]: Number(e.target.value) })
                        }
                      />
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="criteria-save-bar">
              <div className="criteria-save-note">
                <Info size={15} className="text-bright-blue" />
                <span>
                  Saving persists these rules to Firestore and immediately updates priority scores across all existing requests.
                </span>
              </div>
              <button
                type="submit"
                className="btn-primary"
                disabled={!isAdmin || isSaving}
              >
                <Save size={16} />
                <span>{isSaving ? 'Saving & Evaluating...' : 'Save Criteria & Apply'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Live Evaluation Preview */}
        <div className="criteria-preview-col">
          <div className="admin-panel criteria-preview-card">
            <div className="panel-header">
              <div className="panel-title-group">
                <CheckCircle2 size={18} className="text-green" />
                <h4 className="panel-title">Live Assessment Preview</h4>
              </div>
              <span className="text-xs text-muted">Top {previewEvaluations.length} requests</span>
            </div>

            {previewEvaluations.length > 0 ? (
              <div className="preview-eval-list">
                {previewEvaluations.map(({ req, evalResult }) => {
                  const isHigh = evalResult.priorityLevel === 'HIGH-RISK'
                  return (
                    <div
                      key={req.docId}
                      className={`preview-eval-item ${isHigh ? 'is-high' : 'is-low'}`}
                    >
                      <div className="preview-eval-top">
                        <div>
                          <strong className="text-navy">
                            {req.requesterName || req.createdByName || 'Beneficiary'}
                          </strong>
                          <span className="preview-eval-meta">
                            HH: {req.householdNumber || 'N/A'} • Brgy. {extractBarangay(req)}
                          </span>
                        </div>
                        <div className="preview-eval-badges">
                          <span
                            className={`priority-level-pill ${
                              isHigh ? 'pill-high-risk' : 'pill-low-risk'
                            }`}
                          >
                            {isHigh ? 'HIGH-RISK' : 'LOW-RISK'}
                          </span>
                          <span className="preview-score-pill">{evalResult.priorityScore} pts</span>
                        </div>
                      </div>
                      <ul className="preview-reasons-list">
                        {evalResult.priorityReasons.map((reason, idx) => (
                          <li key={idx}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="panel-empty-text">
                No relief requests in the database yet. Once requests arrive, their automatic priority breakdown will preview here.
              </div>
            )}

            <div className="criteria-rule-callout">
              <AlertTriangle size={16} className="text-red" />
              <div>
                <strong>Automatic Classification Guarantee:</strong>
                <p>
                  Requests from any Active High-Risk Area are always assigned <strong>HIGH-RISK PRIORITY</strong> and sorted above all <strong>LOW-RISK PRIORITY</strong> requests. Requestors and Barangay accounts cannot manually override priority levels.
                </p>
              </div>
            </div>
          </div>
        </div>
      </form>
    </div>
  )
}
