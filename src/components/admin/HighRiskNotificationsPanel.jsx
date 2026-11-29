import { useState } from 'react'
import {
  BellRing,
  AlertTriangle,
  MapPin,
  CheckCheck,
  Eye,
  ChevronDown,
  ChevronUp,
  Trash2,
  Check,
} from 'lucide-react'
import {
  markNotificationAsRead,
  markAllNotificationsAsRead,
  deleteAdminNotification,
} from '../../firebase/notifications'
import { formatRequestDate } from '../../utils/requestHelpers'

export default function HighRiskNotificationsPanel({
  notifications = [],
  requests = [],
  onInspectRequest,
  showToast,
}) {
  const [expanded, setExpanded] = useState(true)
  const [busyId, setBusyId] = useState(null)

  const unreadCount = notifications.filter((n) => !n.read).length

  if (notifications.length === 0) {
    return null
  }

  const handleMarkRead = async (notif) => {
    setBusyId(notif.docId)
    try {
      await markNotificationAsRead(notif.docId)
    } catch (err) {
      console.error('Failed to mark notification read:', err)
      showToast?.('Failed to mark notification as read.', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleMarkAllRead = async () => {
    setBusyId('all')
    try {
      await markAllNotificationsAsRead(notifications)
      showToast?.('All high-risk alerts marked as read.')
    } catch (err) {
      console.error('Failed to mark all notifications read:', err)
      showToast?.('Failed to update notifications.', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (notif) => {
    setBusyId(notif.docId)
    try {
      await deleteAdminNotification(notif.docId)
    } catch (err) {
      console.error('Failed to dismiss notification:', err)
      showToast?.('Failed to dismiss alert.', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleInspect = async (notif) => {
    if (!notif.read) {
      markNotificationAsRead(notif.docId).catch(() => {})
    }
    const matchingReq = requests.find(
      (r) => r.docId === notif.requestDocId || (notif.requestId && r.requestId === notif.requestId)
    )
    if (matchingReq) {
      onInspectRequest?.(matchingReq)
    } else {
      showToast?.('The associated relief request record was not found or may have been deleted.', 'error')
    }
  }

  return (
    <div className={`hr-notif-panel ${unreadCount > 0 ? 'has-unread' : ''}`}>
      <div className="hr-notif-header">
        <div className="hr-notif-title-group">
          <div className="hr-notif-icon-wrap">
            <BellRing size={18} />
          </div>
          <div>
            <div className="hr-notif-title-row">
              <h4>High-Risk Area Request Alerts</h4>
              <span className={`hr-notif-count-badge ${unreadCount > 0 ? 'unread' : 'read'}`}>
                {unreadCount > 0 ? `${unreadCount} Unread` : `${notifications.length} Total`}
              </span>
            </div>
            <p className="hr-notif-subtitle">
              Automatic alerts generated when incoming requests match registered active High-Risk Areas.
            </p>
          </div>
        </div>

        <div className="hr-notif-header-actions">
          {unreadCount > 0 && (
            <button
              type="button"
              className="btn-outline-small"
              onClick={handleMarkAllRead}
              disabled={busyId === 'all'}
            >
              <CheckCheck size={14} />
              <span>Mark All Read</span>
            </button>
          )}
          <button
            type="button"
            className="btn-outline-small"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span>{expanded ? 'Hide Alerts' : `Show Alerts (${notifications.length})`}</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="hr-notif-list">
          {notifications.slice(0, 6).map((notif) => (
            <div
              key={notif.docId}
              className={`hr-notif-item ${!notif.read ? 'is-unread' : 'is-read'}`}
            >
              <div className="hr-notif-item-left">
                <div className="hr-notif-item-top">
                  <span className="priority-level-pill pill-high-risk">
                    <AlertTriangle size={11} />
                    <span>HIGH-RISK ALERT</span>
                  </span>
                  <span className="hr-notif-hh">
                    Household #: <strong>{notif.householdNumber || 'N/A'}</strong>
                  </span>
                  <span className="hr-notif-loc">
                    <MapPin size={12} />
                    <span>
                      Brgy. {notif.barangay || 'Unknown'}
                      {notif.purokSitio && notif.purokSitio !== '—' ? `, ${notif.purokSitio}` : ''}
                    </span>
                  </span>
                  <span className="hr-notif-time">{formatRequestDate(notif.createdAt)}</span>
                </div>
                <div className="hr-notif-reason">
                  <strong>{notif.requesterName || 'Beneficiary'}:</strong> {notif.reason}
                </div>
              </div>

              <div className="hr-notif-item-actions">
                <button
                  type="button"
                  className="btn-action-small"
                  onClick={() => handleInspect(notif)}
                >
                  <Eye size={13} />
                  <span>Inspect</span>
                </button>
                {!notif.read && (
                  <button
                    type="button"
                    className="btn-table-icon"
                    onClick={() => handleMarkRead(notif)}
                    disabled={busyId === notif.docId}
                    title="Mark as read"
                  >
                    <Check size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="btn-table-icon text-red"
                  onClick={() => handleDelete(notif)}
                  disabled={busyId === notif.docId}
                  title="Dismiss alert"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
