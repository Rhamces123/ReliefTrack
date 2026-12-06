import { Clock, User, MessageSquare, Paperclip, ArrowRight, FileText, ExternalLink } from 'lucide-react'
import { getStatusLabel, getStatusClass } from '../../utils/requestHelpers'
import { openEvidenceFile } from '../../firebase/evidence'

function formatTimestamp(ts) {
  if (!ts) return '—'
  const d = ts?.toDate ? ts.toDate() : new Date(ts)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export default function RequestHistoryTimeline({ request }) {
  const history = Array.isArray(request?.activityHistory) ? request.activityHistory : []

  // Fallback initial entry for legacy requests created before activityHistory was introduced
  const entries =
    history.length > 0
      ? [...history].reverse()
      : [
          {
            id: 'legacy-initial',
            action: 'submitted',
            timestamp: request?.createdAt,
            actorName: request?.createdByName || 'Barangay Official',
            remarks: 'Initial household relief request submitted.',
            changes: [],
            evidenceAdded: [],
            status: request?.status || 'pending',
          },
        ]

  return (
    <div className="brgy-history-section">
      <div className="requests-detail-section-title">
        Request History / Activity Logs ({entries.length})
      </div>

      <div className="brgy-timeline">
        {entries.map((entry, idx) => (
          <div key={entry.id || idx} className={`brgy-timeline-item ${entry.action || 'updated'}`}>
            <div className="brgy-timeline-dot" />
            <div className="brgy-timeline-card">
              <div className="brgy-timeline-top">
                <span className="brgy-timeline-action">
                  {entry.action === 'submitted' ? 'Request Submitted' : 'Request Updated'}
                </span>
                <span className={`dashboard-status ${getStatusClass(entry.status || request?.status)}`}>
                  {getStatusLabel(entry.status || request?.status)}
                </span>
              </div>

              <div className="brgy-timeline-meta">
                <span>
                  <Clock size={12} /> {formatTimestamp(entry.timestamp)}
                </span>
                <span>
                  <User size={12} /> {entry.actorName || entry.actorEmail || 'Barangay Official'}
                </span>
              </div>

              {entry.remarks && (
                <div className="brgy-timeline-remark">
                  <MessageSquare size={13} />
                  <span>{entry.remarks}</span>
                </div>
              )}

              {Array.isArray(entry.changes) && entry.changes.length > 0 && (
                <div className="brgy-timeline-changes">
                  {entry.changes.map((ch, cIdx) => (
                    <div key={`${ch.field}-${cIdx}`} className="brgy-change-row">
                      <span className="brgy-change-label">{ch.label}:</span>
                      <span className="brgy-change-prev">{ch.previousValue}</span>
                      <ArrowRight size={11} />
                      <span className="brgy-change-next">{ch.newValue}</span>
                    </div>
                  ))}
                </div>
              )}

              {Array.isArray(entry.evidenceAdded) && entry.evidenceAdded.length > 0 && (
                <div className="brgy-timeline-evidence">
                  <div className="brgy-timeline-ev-label">
                    <Paperclip size={12} /> Uploaded Evidence ({entry.evidenceAdded.length}):
                  </div>
                  <div className="brgy-timeline-ev-chips">
                    {entry.evidenceAdded.map((ev, eIdx) => {
                      const resolvedUrl =
                        ev.downloadUrl ||
                        (Array.isArray(request?.evidenceFiles)
                          ? request.evidenceFiles.find((f) => f.id === ev.id)?.downloadUrl
                          : '') ||
                        ''
                      return (
                        <a
                          key={ev.id || eIdx}
                          href={resolvedUrl && !resolvedUrl.startsWith('data:') ? resolvedUrl : '#'}
                          target="_blank"
                          rel="noreferrer"
                          className="brgy-timeline-ev-chip"
                          onClick={(e) => {
                            if (!resolvedUrl) {
                              e.preventDefault()
                              return
                            }
                            if (resolvedUrl.startsWith('data:')) {
                              e.preventDefault()
                              openEvidenceFile(resolvedUrl)
                            }
                          }}
                        >
                          <FileText size={11} />
                          <span>{ev.fileName}</span>
                          {ev.description && <em>— {ev.description}</em>}
                          <ExternalLink size={10} />
                        </a>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
