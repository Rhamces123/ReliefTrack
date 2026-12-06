import { useEffect, useState, useMemo, useRef, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import {
  getUserProfile,
  subscribeUsers,
  setUserStatus,
  deleteUserProfile,
  syncAuthUsersToFirestore,
  addUserAccount,
  updateUserLocation,
  INITIAL_AUTH_USERS,
  formatOfflineDuration,
} from '../firebase/users'
import {
  subscribeReliefRequests,
  updateReliefRequestStatus,
  deleteReliefRequest,
} from '../firebase/requests'
import { subscribeInventoryItems } from '../firebase/inventory'
import { subscribeFamilies } from '../firebase/families'
import { subscribeHighRiskAreas, getHighRiskAreas } from '../firebase/highRiskAreas'
import {
  subscribePriorityCriteria,
  recalculateAllRequestPriorities,
} from '../firebase/priorityCriteria'
import {
  subscribeAdminNotifications,
  ensureHighRiskNotification,
} from '../firebase/notifications'
import { subscribeDisasterIncidents } from '../firebase/incidents'
import {
  DEFAULT_PRIORITY_CRITERIA,
  evaluateRequestPriority,
  sortRequestsByPriority,
  extractBarangay,
  extractPurokSitio,
  getDamageClassification,
  findDuplicateHouseholdGroups,
  normalizeHouseholdNumber,
} from '../utils/priorityEngine'
import { getBrowserLocation } from '../utils/getBrowserLocation'
import { FALLBACK_SCHOOLS } from '../utils/nearbyEvacCenters'
import { formatRequestDate, getStatusLabel, getStatusClass } from '../utils/requestHelpers'
import { validatePassword } from '../utils/passwordValidator'
import DashboardLayout from '../components/DashboardLayout'
import PieChart from '../components/PieChart'
import HighRiskAreaManager from '../components/admin/HighRiskAreaManager'
import PriorityCriteriaManager from '../components/admin/PriorityCriteriaManager'
import HighRiskNotificationsPanel from '../components/admin/HighRiskNotificationsPanel'
import { MapContainer, TileLayer, Marker, Popup } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import '../styles/AdminDashboard.css'
import {
  Files,
  Hourglass,
  CircleCheck,
  Siren,
  Users,
  Package,
  Search,
  RefreshCw,
  Eye,
  CheckCircle2,
  XCircle,
  X,
  AlertTriangle,
  MapPin,
  ShieldCheck,
  ShieldAlert,
  Sliders,
  BellRing,
  Map,
  ArrowRight,
  UserPlus,
  Trash2,
  Clock,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  Home,
  CopyCheck,
  Check,
} from 'lucide-react'

const NAGA_CENTER = [10.2085, 123.7591]

const evacMarkerIcon = L.divIcon({
  className: 'custom-evac-marker',
  html: `
    <div style="
      width: 26px; height: 26px;
      background: #39A935;
      border: 2.5px solid #ffffff;
      border-radius: 50%;
      box-shadow: 0 3px 10px rgba(0,0,0,0.3);
      display: flex;
      align-items: center;
      justify-content: center;
      color: #fff;
      font-weight: bold;
      font-size: 13px;
    ">
      🏫
    </div>
  `,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
})

const requestMarkerIcon = (status, priorityLevel) => {
  const color =
    priorityLevel === 'HIGH-RISK' && status !== 'completed'
      ? '#DC2626'
      : status === 'completed'
      ? '#39A935'
      : status === 'in-progress' || status === 'approved'
      ? '#1674D1'
      : status === 'rejected'
      ? '#64748B'
      : '#F59E0B'
  return L.divIcon({
    className: 'custom-req-marker',
    html: `
      <div style="
        width: 24px; height: 24px;
        background: ${color};
        border: 2px solid #ffffff;
        border-radius: 50%;
        box-shadow: 0 2px 8px rgba(0,0,0,0.3);
        display: flex;
        align-items: center;
        justify-content: center;
      ">
        <div style="width: 8px; height: 8px; background: #ffffff; border-radius: 50%;"></div>
      </div>
    `,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  })
}

const REQUEST_FILTER_OPTIONS = [
  { id: 'All Requests', label: 'All Requests' },
  { id: 'High-Risk Priority', label: 'High-Risk Priority' },
  { id: 'Low-Risk Priority', label: 'Low-Risk Priority' },
  { id: 'Partially Damaged', label: 'Partially Damaged' },
  { id: 'Totally Damaged', label: 'Totally Damaged' },
  { id: 'Pending', label: 'Pending' },
  { id: 'Approved', label: 'Approved' },
  { id: 'Rejected', label: 'Rejected' },
  { id: 'In Progress', label: 'In Progress' },
  { id: 'Completed', label: 'Completed' },
]

export default function AdminDashboard() {
  const { user, userProfile } = useAuth()
  const navigate = useNavigate()

  const [profile, setProfile] = useState(null)
  const [activeTab, setActiveTab] = useState('operations') // 'operations' | 'high-risk' | 'criteria' | 'users'
  const [dateFilter, setDateFilter] = useState('all') // 'all' | 'today' | '7d' | '30d'

  // Data Collections
  const [requests, setRequests] = useState([])
  const [inventory, setInventory] = useState([])
  const [families, setFamilies] = useState([])
  const [highRiskAreas, setHighRiskAreas] = useState([])
  const [priorityCriteria, setPriorityCriteria] = useState(DEFAULT_PRIORITY_CRITERIA)
  const [notifications, setNotifications] = useState([])
  const [incidents, setIncidents] = useState([])
  const [users, setUsers] = useState(() =>
    INITIAL_AUTH_USERS.map((a) => ({
      docId: `user_${a.email.replace(/[^a-zA-Z0-9]/g, '_')}`,
      ...a,
    }))
  )
  const [loading, setLoading] = useState(true)
  const [areasLoading, setAreasLoading] = useState(true)

  // Filters & Pagination for Operations
  const [requestSearch, setRequestSearch] = useState('')
  const [requestFilter, setRequestFilter] = useState('All Requests')
  const [requestPage, setRequestPage] = useState(1)
  const REQUESTS_PER_PAGE = 8

  // Modals for Operations
  const [selectedRequest, setSelectedRequest] = useState(null)
  const [confirmModal, setConfirmModal] = useState(null) // { action, requestId, docId, targetStatus }
  const [duplicateReviewGroup, setDuplicateReviewGroup] = useState(null)
  const [actionLoading, setActionLoading] = useState(false)

  // User Management Filters & Modals (Preserved 100%)
  const [userSearch, setUserSearch] = useState('')
  const [userStatusFilter, setUserStatusFilter] = useState('All')
  const [userRoleFilter, setUserRoleFilter] = useState('All')

  const [deleteTarget, setDeleteTarget] = useState(null)
  const [isDeleting, setIsDeleting] = useState(false)

  const [holdTarget, setHoldTarget] = useState(null)
  const [isHolding, setIsHolding] = useState(false)

  const [editLocationTarget, setEditLocationTarget] = useState(null)
  const [editLocationValue, setEditLocationValue] = useState('')
  const [isSavingLocation, setIsSavingLocation] = useState(false)
  const [isDetectingLoc, setIsDetectingLoc] = useState(false)

  const [isAddUserOpen, setIsAddUserOpen] = useState(false)
  const [newUserData, setNewUserData] = useState({
    name: '',
    email: '',
    location: '',
    role: 'Member',
    password: '',
  })
  const [isAddingUser, setIsAddingUser] = useState(false)

  const [isSyncing, setIsSyncing] = useState(false)
  const autoSyncedRef = useRef(false)
  const ensuredNotifIdsRef = useRef(new Set())
  const notifSectionRef = useRef(null)
  const [toast, setToast] = useState(null)

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type })
    setTimeout(() => setToast(null), 4000)
  }, [])

  const adminEmail = import.meta.env.VITE_ADMIN_EMAIL
  const isAdmin =
    (adminEmail && user?.email?.toLowerCase() === adminEmail.toLowerCase()) ||
    user?.email?.toLowerCase() === 'admin@relieftrack.com' ||
    userProfile?.role === 'Admin' ||
    profile?.role === 'Admin'

  const displayName =
    profile?.displayName || user?.displayName || user?.email?.split('@')[0] || 'Administrator'
  const email = profile?.email || user?.email || ''

  useEffect(() => {
    if (!user?.uid) return
    getUserProfile(user.uid).then(setProfile).catch(() => setProfile(null))
  }, [user?.uid])

  // Live Firestore subscriptions
  useEffect(() => {
    const unsubUsers = subscribeUsers(
      (data) => setUsers(data),
      (err) => console.error('Error fetching users:', err)
    )

    const unsubRequests = subscribeReliefRequests(
      (data) => {
        setRequests(data)
        setLoading(false)
      },
      (err) => {
        console.error('Error fetching requests:', err)
        setLoading(false)
      },
      { uid: user?.uid, role: 'Admin' }
    )

    const unsubInventory = subscribeInventoryItems(
      (data) => setInventory(data),
      (err) => console.error('Error fetching inventory:', err)
    )

    const unsubFamilies = subscribeFamilies(
      (data) => setFamilies(data),
      (err) => console.error('Error fetching families:', err),
      { uid: user?.uid, role: 'Admin' }
    )

    const unsubAreas = subscribeHighRiskAreas(
      (data) => {
        setHighRiskAreas(data)
        setAreasLoading(false)
      },
      (err) => {
        console.error('Error fetching high-risk areas:', err)
        setAreasLoading(false)
      }
    )

    const unsubCriteria = subscribePriorityCriteria(
      (data) => setPriorityCriteria(data),
      (err) => console.error('Error fetching priority criteria:', err)
    )

    const unsubNotifs = subscribeAdminNotifications(
      (data) => setNotifications(data),
      (err) => console.error('Error fetching admin notifications:', err)
    )

    const unsubIncidents = subscribeDisasterIncidents(
      (data) => setIncidents(data),
      (err) => console.error('Error fetching disaster incidents:', err)
    )

    return () => {
      unsubUsers()
      unsubRequests()
      unsubInventory()
      unsubFamilies()
      unsubAreas()
      unsubCriteria()
      unsubNotifs()
      unsubIncidents()
    }
  }, [user?.uid])

  // Auto-sync missing accounts from Firebase Auth on initial load
  useEffect(() => {
    if (!loading && !autoSyncedRef.current && users.length > 0) {
      autoSyncedRef.current = true
      syncAuthUsersToFirestore(users)
        .then((addedCount) => {
          if (addedCount > 0) {
            showToast(
              `Synchronized ${addedCount} registered account${addedCount === 1 ? '' : 's'} from Firebase!`,
              'success'
            )
          }
        })
        .catch((err) => console.error('Auto-sync error:', err))
    }
  }, [loading, users, showToast])

  // Enrich every request with live automatic priority evaluation (and sort HIGH-RISK first)
  const evaluatedRequests = useMemo(() => {
    const enriched = requests.map((req) => {
      const evaluation = evaluateRequestPriority(req, highRiskAreas, priorityCriteria)
      return {
        ...req,
        barangayResolved: extractBarangay(req),
        purokSitioResolved: extractPurokSitio(req),
        damageInfo: getDamageClassification(req.shelterDamage),
        priorityLevel: evaluation.priorityLevel,
        priorityScore: evaluation.priorityScore,
        priorityReasons: evaluation.priorityReasons,
        matchedHighRiskArea: evaluation.matchedHighRiskArea,
      }
    })
    return sortRequestsByPriority(enriched)
  }, [requests, highRiskAreas, priorityCriteria])

  // Automatically generate high-risk notifications for any HIGH-RISK request not yet alerted (zero duplicates)
  useEffect(() => {
    if (!isAdmin || loading || areasLoading || evaluatedRequests.length === 0) return
    const existingNotifReqIds = new Set(notifications.map((n) => n.requestDocId))

    for (const req of evaluatedRequests) {
      if (
        req.priorityLevel === 'HIGH-RISK' &&
        req.docId &&
        !existingNotifReqIds.has(req.docId) &&
        !ensuredNotifIdsRef.current.has(req.docId)
      ) {
        ensuredNotifIdsRef.current.add(req.docId)
        ensureHighRiskNotification(req, {
          priorityLevel: req.priorityLevel,
          priorityScore: req.priorityScore,
          priorityReasons: req.priorityReasons,
          matchedHighRiskArea: req.matchedHighRiskArea,
        }).catch((err) => {
          ensuredNotifIdsRef.current.delete(req.docId)
          console.error('Auto high-risk notification error:', err)
        })
      }
    }
  }, [isAdmin, loading, areasLoading, evaluatedRequests, notifications])

  // Re-evaluate & persist priorities in Firestore whenever high-risk areas are modified by Admin
  const handleAreasChanged = useCallback(async () => {
    if (!isAdmin || requests.length === 0) return
    try {
      // Wait briefly for snapshot to reflect latest areas, or trigger recalculation on next tick
      setTimeout(async () => {
        try {
          const latestAreas = await getHighRiskAreas()
          await recalculateAllRequestPriorities(
            requests,
            latestAreas,
            priorityCriteria,
            { ...user, role: 'Admin' }
          )
        } catch (err) {
          console.error('Auto re-evaluation after area update failed:', err)
        }
      }, 300)
    } catch (err) {
      console.error('Re-evaluation schedule error:', err)
    }
  }, [isAdmin, requests, priorityCriteria, user])

  // Duplicate Household Detection (scoped per relief operation)
  const duplicateGroups = useMemo(
    () =>
      findDuplicateHouseholdGroups(
        evaluatedRequests,
        priorityCriteria.activeReliefOperationId || 'OP-DEFAULT'
      ),
    [evaluatedRequests, priorityCriteria.activeReliefOperationId]
  )

  const duplicateHouseholdSet = useMemo(() => {
    const set = new Set()
    for (const g of duplicateGroups) {
      set.add(g.householdNumber)
    }
    return set
  }, [duplicateGroups])

  // Date Filter calculations for Requests
  const dateFilteredRequests = useMemo(() => {
    if (dateFilter === 'all') return evaluatedRequests
    // eslint-disable-next-line react-hooks/purity
    const now = Date.now()
    const msInDay = 24 * 60 * 60 * 1000

    return evaluatedRequests.filter((r) => {
      if (!r.createdAt) return false
      const reqMs = r.createdAt.getTime ? r.createdAt.getTime() : new Date(r.createdAt).getTime()
      if (isNaN(reqMs)) return false

      if (dateFilter === 'today') return now - reqMs < msInDay
      if (dateFilter === '7d') return now - reqMs < 7 * msInDay
      if (dateFilter === '30d') return now - reqMs < 30 * msInDay
      return true
    })
  }, [evaluatedRequests, dateFilter])

  // Required Admin Dashboard Statistics (Section 7 — all from live Firestore records)
  const totalHighRiskAreasCount = highRiskAreas.length
  const activeHighRiskAreasCount = highRiskAreas.filter((a) => (a.status || 'Active') === 'Active').length
  const totalHighRiskRequestsCount = dateFilteredRequests.filter(
    (r) => r.priorityLevel === 'HIGH-RISK'
  ).length
  const totalLowRiskRequestsCount = dateFilteredRequests.filter(
    (r) => r.priorityLevel === 'LOW-RISK'
  ).length
  const totalPartiallyDamagedCount = dateFilteredRequests.filter(
    (r) => r.damageInfo.code === 'partially-damaged'
  ).length
  const totalTotallyDamagedCount = dateFilteredRequests.filter(
    (r) => r.damageInfo.code === 'totally-damaged'
  ).length
  const pendingRequestsCount = dateFilteredRequests.filter((r) => r.status === 'pending').length

  // Preserved Secondary Operational Metrics
  const approvedRequestsCount = dateFilteredRequests.filter((r) => r.status === 'approved').length
  const activeOpsCount = dateFilteredRequests.filter((r) => r.status === 'in-progress').length
  const completedOpsCount = dateFilteredRequests.filter((r) => r.status === 'completed').length
  const rejectedRequestsCount = dateFilteredRequests.filter((r) => r.status === 'rejected').length
  const registeredBeneficiariesCount = families.length
  const totalSuppliesCount = inventory.reduce((acc, it) => acc + (Number(it.quantity) || 0), 0)
  const unreadNotificationsCount = notifications.filter((n) => !n.read).length

  // Chart Data for Operations Analytics
  const requestStatusChartData = useMemo(
    () => [
      { label: 'Pending', value: pendingRequestsCount, color: '#F59E0B' },
      { label: 'Approved', value: approvedRequestsCount, color: '#0EA5E9' },
      { label: 'In Progress', value: activeOpsCount, color: '#1674D1' },
      { label: 'Completed', value: completedOpsCount, color: '#39A935' },
      { label: 'Rejected', value: rejectedRequestsCount, color: '#DC2626' },
    ].filter((d) => d.value > 0 || d.label === 'Pending' || d.label === 'Completed'),
    [pendingRequestsCount, approvedRequestsCount, activeOpsCount, completedOpsCount, rejectedRequestsCount]
  )

  const inventoryCategoryData = useMemo(() => {
    const counts = {}
    inventory.forEach((item) => {
      const cat = item.category || 'other'
      counts[cat] = (counts[cat] || 0) + 1
    })
    const CATEGORY_COLORS = {
      food: '#1674D1',
      water: '#0284C7',
      medical: '#DC2626',
      shelter: '#8B5CF6',
      hygiene: '#14B8A6',
      clothing: '#F59E0B',
      other: '#64748B',
    }
    return Object.entries(counts).map(([cat, count]) => ({
      label: cat.charAt(0).toUpperCase() + cat.slice(1),
      value: count,
      color: CATEGORY_COLORS[cat] || '#64748B',
    }))
  }, [inventory])

  // Filtered Requests for Table (Always remains sorted with HIGH-RISK first)
  const filteredRequests = useMemo(() => {
    const q = requestSearch.trim().toLowerCase()
    return dateFilteredRequests.filter((r) => {
      const matchesSearch =
        !q ||
        (r.householdNumber && r.householdNumber.toLowerCase().includes(q)) ||
        (r.requesterName && r.requesterName.toLowerCase().includes(q)) ||
        (r.createdByName && r.createdByName.toLowerCase().includes(q)) ||
        (r.requestId && r.requestId.toLowerCase().includes(q)) ||
        (r.barangayResolved && r.barangayResolved.toLowerCase().includes(q)) ||
        (r.purokSitioResolved && r.purokSitioResolved.toLowerCase().includes(q)) ||
        (r.location && r.location.toLowerCase().includes(q))

      let matchesFilter
      switch (requestFilter) {
        case 'High-Risk Priority':
          matchesFilter = r.priorityLevel === 'HIGH-RISK'
          break
        case 'Low-Risk Priority':
          matchesFilter = r.priorityLevel === 'LOW-RISK'
          break
        case 'Partially Damaged':
          matchesFilter = r.damageInfo.code === 'partially-damaged'
          break
        case 'Totally Damaged':
          matchesFilter = r.damageInfo.code === 'totally-damaged'
          break
        case 'Pending':
          matchesFilter = r.status === 'pending'
          break
        case 'Approved':
          matchesFilter = r.status === 'approved'
          break
        case 'Rejected':
          matchesFilter = r.status === 'rejected'
          break
        case 'In Progress':
          matchesFilter = r.status === 'in-progress'
          break
        case 'Completed':
          matchesFilter = r.status === 'completed'
          break
        default:
          matchesFilter = true
      }

      return matchesSearch && matchesFilter
    })
  }, [dateFilteredRequests, requestSearch, requestFilter])

  // Pagination
  const totalRequestPages = Math.max(1, Math.ceil(filteredRequests.length / REQUESTS_PER_PAGE))
  const safeRequestPage = Math.min(Math.max(1, requestPage), totalRequestPages)
  const paginatedRequests = useMemo(() => {
    const startIndex = (safeRequestPage - 1) * REQUESTS_PER_PAGE
    return filteredRequests.slice(startIndex, startIndex + REQUESTS_PER_PAGE)
  }, [filteredRequests, safeRequestPage])

  const getPageNumbers = () => {
    const pages = []
    if (totalRequestPages <= 7) {
      for (let i = 1; i <= totalRequestPages; i++) pages.push(i)
    } else if (safeRequestPage <= 4) {
      pages.push(1, 2, 3, 4, 5, '...', totalRequestPages)
    } else if (safeRequestPage >= totalRequestPages - 3) {
      pages.push(
        1,
        '...',
        totalRequestPages - 4,
        totalRequestPages - 3,
        totalRequestPages - 2,
        totalRequestPages - 1,
        totalRequestPages
      )
    } else {
      pages.push(1, '...', safeRequestPage - 1, safeRequestPage, safeRequestPage + 1, '...', totalRequestPages)
    }
    return pages
  }

  const handlePageChange = useCallback((newPage, e) => {
    if (e) {
      e.preventDefault()
      e.stopPropagation()
      if (typeof e.currentTarget?.blur === 'function') e.currentTarget.blur()
    }
    const dashContent = document.querySelector('.dashboard-content')
    const currentDashScroll = dashContent ? dashContent.scrollTop : 0
    const currentWindowScroll = window.scrollY || window.pageYOffset || 0
    setRequestPage(newPage)
    requestAnimationFrame(() => {
      if (dashContent && dashContent.scrollTop !== currentDashScroll) {
        dashContent.scrollTop = currentDashScroll
      }
      if (window.scrollY !== currentWindowScroll) {
        window.scrollTo({ top: currentWindowScroll, behavior: 'instant' })
      }
    })
  }, [])

  // Status update confirmation
  const handleConfirmStatusChange = async () => {
    if (!confirmModal) return
    setActionLoading(true)
    try {
      if (confirmModal.action === 'delete') {
        await deleteReliefRequest(confirmModal.docId)
        showToast(`Request ${confirmModal.requestId} has been removed.`)
      } else {
        await updateReliefRequestStatus(confirmModal.docId, confirmModal.targetStatus, {
          uid: user?.uid,
          email: user?.email,
          displayName,
        })
        showToast(
          `Request ${confirmModal.requestId} updated to ${getStatusLabel(confirmModal.targetStatus)}!`
        )
      }
      setConfirmModal(null)
    } catch (err) {
      console.error('Status change error:', err)
      showToast('Failed to update request status.', 'error')
    } finally {
      setActionLoading(false)
    }
  }

  // Keep selectedRequest synced with live updates
  const liveSelectedRequest = useMemo(() => {
    if (!selectedRequest) return null
    return evaluatedRequests.find((r) => r.docId === selectedRequest.docId) || selectedRequest
  }, [selectedRequest, evaluatedRequests])

  const selectedRequestDuplicates = useMemo(() => {
    if (!liveSelectedRequest?.householdNumber) return []
    const hhNorm = normalizeHouseholdNumber(liveSelectedRequest.householdNumber)
    return evaluatedRequests.filter(
      (r) =>
        r.docId !== liveSelectedRequest.docId &&
        normalizeHouseholdNumber(r.householdNumber) === hhNorm
    )
  }, [liveSelectedRequest, evaluatedRequests])

  // Live tick to keep offline durations and active presence freshly updated
  const [, setPresenceTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setPresenceTick((t) => t + 1), 30000)
    return () => clearInterval(timer)
  }, [])

  // User Management Presence Helpers (Preserved 100%)
  const isUserOnline = useCallback(
    (u) => {
      if (user?.uid && (u.docId === user.uid || u.uid === user.uid)) return true
      if (
        user?.email &&
        u.email &&
        user.email.toLowerCase().trim() === u.email.toLowerCase().trim()
      )
        return true
      if (u.isOnline === false) return false
      if (!u.lastActiveAt) return false
      const ms = u.lastActiveAt?.toMillis
        ? u.lastActiveAt.toMillis()
        : typeof u.lastActiveAt === 'number'
        ? u.lastActiveAt
        : new Date(u.lastActiveAt).getTime()
      if (!ms || isNaN(ms)) return false
      return Date.now() - ms < 4 * 60 * 1000
    },
    [user]
  )

  const userStats = useMemo(() => {
    const total = users.length
    const online = users.filter((u) => isUserOnline(u)).length
    const onHold = users.filter((u) => u.status === 'On Hold').length
    const admins = users.filter((u) => u.role === 'Admin').length
    return { total, online, onHold, admins }
  }, [users, isUserOnline])

  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      const q = userSearch.trim().toLowerCase()
      const matchesSearch =
        !q ||
        (u.displayName && u.displayName.toLowerCase().includes(q)) ||
        (u.email && u.email.toLowerCase().includes(q)) ||
        (u.location && u.location.toLowerCase().includes(q))

      const online = isUserOnline(u)
      const matchesStatus =
        userStatusFilter === 'All' ||
        (userStatusFilter === 'Online' && online) ||
        (userStatusFilter === 'Offline' && !online) ||
        (userStatusFilter === 'Active' && u.status !== 'On Hold') ||
        (userStatusFilter === 'On Hold' && u.status === 'On Hold')

      const role = u.role === 'Admin' ? 'Admin' : 'Member'
      const matchesRole = userRoleFilter === 'All' || role === userRoleFilter

      return matchesSearch && matchesStatus && matchesRole
    })
  }, [users, userSearch, userStatusFilter, userRoleFilter, isUserOnline])

  // User Management Actions (Preserved 100%)
  const handleManualSync = async () => {
    setIsSyncing(true)
    try {
      const addedCount = await syncAuthUsersToFirestore(users)
      if (addedCount > 0) {
        showToast(
          `Synchronized ${addedCount} account${addedCount === 1 ? '' : 's'} from Firebase Authentication!`
        )
      } else {
        showToast('All registered accounts are already up-to-date.', 'info')
      }
    } catch (err) {
      console.error('Sync failed:', err)
      showToast('Failed to synchronize accounts.', 'error')
    } finally {
      setIsSyncing(false)
    }
  }

  const handleAddUserSubmit = async (e) => {
    e.preventDefault()
    if (!newUserData.email) return
    if (newUserData.password && newUserData.password.trim()) {
      const pwError = validatePassword(newUserData.password.trim())
      if (pwError) {
        showToast(pwError, 'error')
        return
      }
    }
    setIsAddingUser(true)
    try {
      const res = await addUserAccount(newUserData)
      showToast(
        res?.hasAuth
          ? `User account ${res.email} created with login credentials!`
          : `User account ${res?.email || newUserData.email} added successfully!`,
        'success'
      )
      setIsAddUserOpen(false)
      setNewUserData({ name: '', email: '', location: '', role: 'Member', password: '' })
    } catch (err) {
      console.error('Failed to add user account:', err)
      showToast(err?.message || 'Failed to add user account.', 'error')
    } finally {
      setIsAddingUser(false)
    }
  }

  const confirmHoldToggle = async () => {
    if (!holdTarget) return
    setIsHolding(true)
    try {
      await setUserStatus(holdTarget.docId, holdTarget.nextStatus, holdTarget.email)
      showToast(
        `Account ${holdTarget.nextStatus === 'On Hold' ? 'placed On Hold' : 'Reactivated'} for ${holdTarget.displayName || holdTarget.email}`
      )
      setHoldTarget(null)
    } catch (err) {
      console.error('Error updating status:', err)
      showToast('Failed to update account status.', 'error')
    } finally {
      setIsHolding(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setIsDeleting(true)
    try {
      await deleteUserProfile(deleteTarget.docId, deleteTarget.email)
      showToast(`Account removed for ${deleteTarget.displayName || deleteTarget.email}`)
      setDeleteTarget(null)
    } catch (err) {
      console.error('Error deleting account:', err)
      showToast('Failed to delete account.', 'error')
    } finally {
      setIsDeleting(false)
    }
  }

  const handleSaveLocation = async (e) => {
    e.preventDefault()
    if (!editLocationTarget) return
    setIsSavingLocation(true)
    try {
      await updateUserLocation(editLocationTarget.docId, editLocationValue)
      showToast(`Location updated for ${editLocationTarget.displayName || editLocationTarget.email}!`)
      setEditLocationTarget(null)
    } catch (err) {
      console.error('Error updating location:', err)
      showToast('Failed to update location.', 'error')
    } finally {
      setIsSavingLocation(false)
    }
  }

  const handleDetectForTarget = async () => {
    setIsDetectingLoc(true)
    try {
      const loc = await getBrowserLocation()
      if (loc) {
        setEditLocationValue(loc)
        showToast(`Detected location: ${loc}`)
      } else {
        showToast('Could not detect device location. Check permissions.', 'warning')
      }
    } catch {
      showToast('Location detection failed.', 'error')
    } finally {
      setIsDetectingLoc(false)
    }
  }

  // Security Access Control
  if (!loading && !isAdmin) {
    return (
      <DashboardLayout title="Access Denied" userLabel={displayName} userEmail={email}>
        <div className="admin-access-denied">
          <div className="access-denied-card">
            <AlertTriangle size={48} className="text-red" />
            <h2>Administrator Access Restricted</h2>
            <p>
              Your account ({email}) does not have administrative privileges to manage city-wide relief operations, high-risk areas, or priority criteria.
            </p>
            <button
              type="button"
              className="btn-primary"
              onClick={() => navigate('/home')}
            >
              Return to Community Dashboard
            </button>
          </div>
        </div>
      </DashboardLayout>
    )
  }

  return (
    <DashboardLayout
      title="Admin Dashboard"
      userLabel={displayName}
      userEmail={email}
      headerActions={
        unreadNotificationsCount > 0 ? (
          <button
            type="button"
            className="admin-header-alert-pill"
            onClick={() => {
              setActiveTab('operations')
              setTimeout(() => {
                notifSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }, 80)
            }}
            title="Jump to High-Risk Request Alerts"
          >
            <BellRing size={15} />
            <span>
              {unreadNotificationsCount} High-Risk Alert{unreadNotificationsCount === 1 ? '' : 's'}
            </span>
          </button>
        ) : null
      }
    >
      {toast && (
        <div className={`admin-toast ${toast.type}`}>
          {toast.type === 'error' ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
          <span>{toast.message}</span>
        </div>
      )}

      {/* Admin Dashboard Header */}
      <div className="admin-dashboard-header">
        <div className="admin-header-main">
          <div className="admin-title-row">
            <h2 className="admin-title">Admin Dashboard</h2>
            <span className="admin-badge-eoc">
              <span className="live-pulse" /> Naga EOC Live Operations
            </span>
            {priorityCriteria.activeReliefOperationName && (
              <span className="admin-op-pill">
                Op: {priorityCriteria.activeReliefOperationName}
              </span>
            )}
          </div>
          <p className="admin-subtitle">
            Manage High-Risk Areas, configure Priority Assessment Criteria, monitor automatic high-risk alerts, and coordinate relief requests across the City of Naga, Cebu.
          </p>
        </div>

        {/* Date Filter & Tab Controls */}
        <div className="admin-header-controls">
          <div className="date-filter-group">
            <span className="filter-label">Date Filter:</span>
            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="admin-select"
            >
              <option value="all">All Time</option>
              <option value="today">Today</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
          </div>

          <div className="admin-tabs-toggle">
            <button
              type="button"
              className={`tab-btn ${activeTab === 'operations' ? 'active' : ''}`}
              onClick={() => setActiveTab('operations')}
            >
              <Siren size={15} />
              <span>Operations &amp; Requests</span>
              {unreadNotificationsCount > 0 && (
                <span className="tab-badge-red">{unreadNotificationsCount}</span>
              )}
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'high-risk' ? 'active' : ''}`}
              onClick={() => setActiveTab('high-risk')}
            >
              <ShieldAlert size={15} />
              <span>High-Risk Areas ({totalHighRiskAreasCount})</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'criteria' ? 'active' : ''}`}
              onClick={() => setActiveTab('criteria')}
            >
              <Sliders size={15} />
              <span>Priority Criteria</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'users' ? 'active' : ''}`}
              onClick={() => setActiveTab('users')}
            >
              <Users size={15} />
              <span>Users ({users.length})</span>
            </button>
          </div>
        </div>
      </div>

      {/* 6 Required Administrative Overview Statistic Cards (Calculated from Actual Firestore Records) */}
      <div className="admin-stats-grid-six">
        {/* 1. Total Registered High-Risk Areas */}
        <div
          className="admin-stat-card card-high-risk-areas"
          onClick={() => setActiveTab('high-risk')}
          style={{ cursor: 'pointer' }}
          title="Click to manage High-Risk Areas"
        >
          <div className="stat-card-top">
            <div className="stat-icon-wrap icon-red">
              <ShieldAlert size={20} />
            </div>
            <span className="stat-badge-red">{activeHighRiskAreasCount} Active</span>
          </div>
          <div className="stat-value text-red">
            {areasLoading ? '—' : totalHighRiskAreasCount.toLocaleString()}
          </div>
          <div className="stat-label">Registered High-Risk Areas</div>
        </div>

        {/* 2. Total High-Risk Requests */}
        <div
          className="admin-stat-card card-high-risk-req"
          onClick={() => {
            setActiveTab('operations')
            setRequestFilter('High-Risk Priority')
          }}
          style={{ cursor: 'pointer' }}
          title="Click to filter High-Risk Priority requests"
        >
          <div className="stat-card-top">
            <div className="stat-icon-wrap icon-red">
              <AlertTriangle size={20} />
            </div>
            <span className="stat-badge-red">HIGH-RISK</span>
          </div>
          <div className="stat-value text-red">
            {loading ? '—' : totalHighRiskRequestsCount.toLocaleString()}
          </div>
          <div className="stat-label">High-Risk Requests</div>
        </div>

        {/* 3. Total Low-Risk Requests */}
        <div
          className="admin-stat-card card-low-risk-req"
          onClick={() => {
            setActiveTab('operations')
            setRequestFilter('Low-Risk Priority')
          }}
          style={{ cursor: 'pointer' }}
          title="Click to filter Low-Risk Priority requests"
        >
          <div className="stat-card-top">
            <div className="stat-icon-wrap icon-blue">
              <ShieldCheck size={20} />
            </div>
            <span className="stat-badge-blue">LOW-RISK</span>
          </div>
          <div className="stat-value text-bright-blue">
            {loading ? '—' : totalLowRiskRequestsCount.toLocaleString()}
          </div>
          <div className="stat-label">Low-Risk Requests</div>
        </div>

        {/* 4. Total Partially Damaged Households */}
        <div
          className="admin-stat-card card-partial-damage"
          onClick={() => {
            setActiveTab('operations')
            setRequestFilter('Partially Damaged')
          }}
          style={{ cursor: 'pointer' }}
          title="Click to filter Partially Damaged households"
        >
          <div className="stat-card-top">
            <div className="stat-icon-wrap icon-orange">
              <Home size={20} />
            </div>
            <span className="stat-badge-orange">Partial</span>
          </div>
          <div className="stat-value text-orange">
            {loading ? '—' : totalPartiallyDamagedCount.toLocaleString()}
          </div>
          <div className="stat-label">Partially Damaged Households</div>
        </div>

        {/* 5. Total Totally Damaged Households */}
        <div
          className="admin-stat-card card-total-damage"
          onClick={() => {
            setActiveTab('operations')
            setRequestFilter('Totally Damaged')
          }}
          style={{ cursor: 'pointer' }}
          title="Click to filter Totally Damaged households"
        >
          <div className="stat-card-top">
            <div className="stat-icon-wrap icon-red">
              <Home size={20} />
            </div>
            <span className="stat-badge-red">Total</span>
          </div>
          <div className="stat-value text-red">
            {loading ? '—' : totalTotallyDamagedCount.toLocaleString()}
          </div>
          <div className="stat-label">Totally Damaged Households</div>
        </div>

        {/* 6. Total Pending Requests */}
        <div
          className="admin-stat-card card-pending"
          onClick={() => {
            setActiveTab('operations')
            setRequestFilter('Pending')
          }}
          style={{ cursor: 'pointer' }}
          title="Click to filter Pending requests"
        >
          <div className="stat-card-top">
            <div className="stat-icon-wrap icon-navy">
              <Hourglass size={20} />
            </div>
            <span className="stat-badge-orange">Pending</span>
          </div>
          <div className="stat-value">
            {loading ? '—' : pendingRequestsCount.toLocaleString()}
          </div>
          <div className="stat-label">Pending Requests</div>
        </div>
      </div>

      {/* Secondary Compact Operations Summary Strip (Preserves existing operational metrics) */}
      <div className="admin-secondary-stats-strip">
        <div className="secondary-stat-item" onClick={() => navigate('/incidents')} style={{ cursor: 'pointer' }}>
          <Siren size={15} className="text-bright-blue" />
          <span>Active Ops:</span>
          <strong>{loading ? '—' : activeOpsCount}</strong>
        </div>
        <div className="secondary-stat-item">
          <CircleCheck size={15} className="text-green" />
          <span>Completed:</span>
          <strong>{loading ? '—' : completedOpsCount}</strong>
        </div>
        <div className="secondary-stat-item" onClick={() => navigate('/beneficiaries')} style={{ cursor: 'pointer' }}>
          <Users size={15} className="text-navy" />
          <span>Beneficiaries:</span>
          <strong>{loading ? '—' : registeredBeneficiariesCount}</strong>
        </div>
        <div className="secondary-stat-item" onClick={() => navigate('/inventory')} style={{ cursor: 'pointer' }}>
          <Package size={15} className="text-bright-blue" />
          <span>Relief Inventory Units:</span>
          <strong>{loading ? '—' : totalSuppliesCount.toLocaleString()}</strong>
        </div>
      </div>

      {/* TAB 1: OPERATIONS & REQUEST MANAGEMENT */}
      {activeTab === 'operations' && (
        <div className="admin-tab-content">
          {/* Automatic High-Risk Notifications Panel */}
          <div ref={notifSectionRef}>
            <HighRiskNotificationsPanel
              notifications={notifications}
              requests={evaluatedRequests}
              onInspectRequest={(req) => setSelectedRequest(req)}
              showToast={showToast}
            />
          </div>

          {/* Duplicate Household Request Warning Banner */}
          {duplicateGroups.length > 0 && (
            <div className="duplicate-warning-banner">
              <div className="duplicate-warning-left">
                <AlertTriangle size={20} className="text-orange" />
                <div>
                  <strong>
                    Duplicate Household Request{duplicateGroups.length === 1 ? '' : 's'} Detected ({duplicateGroups.length})
                  </strong>
                  <p>
                    The following household number{duplicateGroups.length === 1 ? ' has' : 's have'} multiple non-rejected requests in the same relief operation. New duplicate submissions are automatically blocked; review existing records below.
                  </p>
                </div>
              </div>
              <div className="duplicate-warning-chips">
                {duplicateGroups.map((group) => (
                  <button
                    key={group.key}
                    type="button"
                    className="duplicate-chip-btn"
                    onClick={() => setDuplicateReviewGroup(group)}
                  >
                    <CopyCheck size={14} />
                    <span>
                      HH #{group.householdNumber} ({group.requests.length} records)
                    </span>
                    <ArrowRight size={13} />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Enhanced Relief Request Management Table Section */}
          <div className="admin-requests-section">
            <div className="requests-section-header">
              <div className="requests-header-left">
                <h3 className="section-title">Admin Request Management</h3>
                <span className="section-subtitle">
                  Automatically sorted with <strong>HIGH-RISK PRIORITY</strong> requests first • Search by Household Number or Requestor Name
                </span>
              </div>

              {/* Search Toolbar */}
              <div className="requests-toolbar">
                <div className="toolbar-search-box">
                  <Search size={16} className="search-icon" />
                  <input
                    type="text"
                    value={requestSearch}
                    onChange={(e) => setRequestSearch(e.target.value)}
                    placeholder="Search Household #, requestor name, barangay..."
                  />
                  {requestSearch && (
                    <button
                      type="button"
                      className="search-clear-btn"
                      onClick={() => setRequestSearch('')}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Filter Pills Bar (All Required Filters) */}
            <div className="requests-filter-bar">
              {REQUEST_FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`status-pill-btn ${requestFilter === opt.id ? 'active' : ''} ${
                    opt.id === 'High-Risk Priority' ? 'pill-filter-danger' : ''
                  }`}
                  onClick={() => setRequestFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="admin-table-container">
              {loading ? (
                <div className="admin-loading-state">
                  <div className="loading-spinner" />
                  <span>Loading relief requests &amp; priority evaluations...</span>
                </div>
              ) : filteredRequests.length > 0 ? (
                <>
                  <div className="table-responsive">
                    <table className="admin-data-table">
                      <thead>
                        <tr>
                          <th>Household #</th>
                          <th>Requestor Name</th>
                          <th>Barangay</th>
                          <th>Purok / Sitio</th>
                          <th>Damage Classification</th>
                          <th>Priority Level</th>
                          <th>Date Submitted</th>
                          <th>Request Status</th>
                          <th style={{ textAlign: 'right' }}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {paginatedRequests.map((req) => {
                          const isHighRisk = req.priorityLevel === 'HIGH-RISK'
                          const hhNorm = normalizeHouseholdNumber(req.householdNumber)
                          const isDuplicate = hhNorm && duplicateHouseholdSet.has(hhNorm)

                          return (
                            <tr
                              key={req.docId}
                              className={isHighRisk ? 'row-high-risk' : ''}
                            >
                              <td>
                                <div className="hh-num-cell">
                                  <span className="font-semibold text-navy">
                                    {req.householdNumber || '—'}
                                  </span>
                                  {isDuplicate && (
                                    <span
                                      className="dup-inline-badge"
                                      title="Duplicate household detected in same relief operation"
                                    >
                                      Duplicate
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>
                                <div className="req-name-cell">
                                  <span className="font-semibold text-navy">
                                    {req.requesterName || req.createdByName || 'Beneficiary'}
                                  </span>
                                  <span className="text-xs text-muted">{req.requestId}</span>
                                </div>
                              </td>
                              <td>
                                <div className="table-loc-cell" title={req.location || req.barangayResolved}>
                                  <MapPin size={14} className="text-bright-blue loc-icon" />
                                  <span>{req.barangayResolved}</span>
                                </div>
                              </td>
                              <td>{req.purokSitioResolved}</td>
                              <td>
                                <span className={`damage-badge ${req.damageInfo.badgeClass}`}>
                                  {req.damageInfo.label}
                                </span>
                              </td>
                              <td>
                                <div className="priority-cell-stack">
                                  <span
                                    className={`priority-level-pill ${
                                      isHighRisk ? 'pill-high-risk' : 'pill-low-risk'
                                    }`}
                                    title={req.priorityReasons?.[0] || ''}
                                  >
                                    {isHighRisk && <AlertTriangle size={11} />}
                                    <span>{isHighRisk ? 'HIGH-RISK' : 'LOW-RISK'}</span>
                                  </span>
                                  <span className="priority-score-sub">
                                    Score: {req.priorityScore} pts
                                  </span>
                                </div>
                              </td>
                              <td className="text-muted">{formatRequestDate(req.createdAt)}</td>
                              <td>
                                <span className={`status-badge ${getStatusClass(req.status)}`}>
                                  {req.status === 'pending' && <Hourglass size={12} />}
                                  {req.status === 'approved' && <Check size={12} />}
                                  {req.status === 'in-progress' && <Clock size={12} />}
                                  {req.status === 'completed' && <CircleCheck size={12} />}
                                  {req.status === 'rejected' && <XCircle size={12} />}
                                  <span>{getStatusLabel(req.status)}</span>
                                </span>
                              </td>
                              <td style={{ textAlign: 'right' }}>
                                <div className="table-actions-group">
                                  <button
                                    type="button"
                                    className="btn-table-icon"
                                    onClick={() => setSelectedRequest(req)}
                                    title="View Complete Details & Priority Explanation"
                                  >
                                    <Eye size={15} />
                                  </button>

                                  {req.status === 'pending' && (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-table-action approve"
                                        onClick={() =>
                                          setConfirmModal({
                                            action: 'approve',
                                            requestId: req.requestId,
                                            docId: req.docId,
                                            targetStatus: 'approved',
                                          })
                                        }
                                        title="Approve Request"
                                      >
                                        Approve
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-table-action reject"
                                        onClick={() =>
                                          setConfirmModal({
                                            action: 'reject',
                                            requestId: req.requestId,
                                            docId: req.docId,
                                            targetStatus: 'rejected',
                                          })
                                        }
                                        title="Reject Request"
                                      >
                                        Reject
                                      </button>
                                    </>
                                  )}

                                  {req.status === 'approved' && (
                                    <button
                                      type="button"
                                      className="btn-table-action approve"
                                      onClick={() =>
                                        setConfirmModal({
                                          action: 'dispatch',
                                          requestId: req.requestId,
                                          docId: req.docId,
                                          targetStatus: 'in-progress',
                                        })
                                      }
                                      title="Dispatch Aid (In Progress)"
                                    >
                                      Dispatch
                                    </button>
                                  )}

                                  {req.status === 'in-progress' && (
                                    <button
                                      type="button"
                                      className="btn-table-action complete"
                                      onClick={() =>
                                        setConfirmModal({
                                          action: 'complete',
                                          requestId: req.requestId,
                                          docId: req.docId,
                                          targetStatus: 'completed',
                                        })
                                      }
                                      title="Mark Completed"
                                    >
                                      Complete
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    className="btn-table-icon text-red"
                                    onClick={() =>
                                      setConfirmModal({
                                        action: 'delete',
                                        requestId: req.requestId,
                                        docId: req.docId,
                                      })
                                    }
                                    title="Delete Request"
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

                  {/* Pagination Controls */}
                  <div className="admin-table-pagination">
                    <div className="pagination-info">
                      Showing <strong>{(safeRequestPage - 1) * REQUESTS_PER_PAGE + 1}</strong> to{' '}
                      <strong>{Math.min(safeRequestPage * REQUESTS_PER_PAGE, filteredRequests.length)}</strong> of{' '}
                      <strong>{filteredRequests.length}</strong> requests
                    </div>

                    <div className="pagination-controls">
                      <button
                        type="button"
                        className="pagination-btn nav-btn"
                        onClick={(e) => handlePageChange(Math.max(1, safeRequestPage - 1), e)}
                        disabled={safeRequestPage === 1}
                        title="Previous Page"
                      >
                        <ChevronLeft size={15} />
                        <span>Prev</span>
                      </button>

                      <div className="pagination-pages">
                        {getPageNumbers().map((item, idx) =>
                          item === '...' ? (
                            <span key={`dots-${idx}`} className="pagination-ellipsis">
                              …
                            </span>
                          ) : (
                            <button
                              key={`page-${item}`}
                              type="button"
                              className={`pagination-btn page-num ${safeRequestPage === item ? 'active' : ''}`}
                              onClick={(e) => handlePageChange(item, e)}
                            >
                              {item}
                            </button>
                          )
                        )}
                      </div>

                      <button
                        type="button"
                        className="pagination-btn nav-btn"
                        onClick={(e) => handlePageChange(Math.min(totalRequestPages, safeRequestPage + 1), e)}
                        disabled={safeRequestPage === totalRequestPages}
                        title="Next Page"
                      >
                        <span>Next</span>
                        <ChevronRight size={15} />
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="admin-empty-state">
                  <Files size={40} className="text-muted" />
                  <h4>No relief requests found</h4>
                  <p>No matching requests with current search or filter criteria.</p>
                </div>
              )}
            </div>
          </div>

          {/* Operations Distribution & Analytics Pie Charts (Preserved) */}
          <div
            className="admin-charts-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              gap: '20px',
              marginBottom: '28px',
            }}
          >
            <PieChart
              title="Requests by Status"
              subtitle="Current status distribution of all submitted relief requests"
              data={requestStatusChartData}
              totalLabel="Requests"
            />
            <PieChart
              title="Inventory by Category"
              subtitle="Supply classification across available relief stock"
              data={inventoryCategoryData}
              totalLabel="Categories"
            />
          </div>

          {/* Two-Column Operations Layout: Inventory Overview + Relief Operations Map (Preserved) */}
          <div className="admin-grid-two-col">
            <div className="admin-panel inventory-snapshot-panel">
              <div className="panel-header">
                <div className="panel-title-group">
                  <Package size={18} className="text-bright-blue" />
                  <h4 className="panel-title">Relief Supplies &amp; Inventory</h4>
                </div>
                <button
                  type="button"
                  className="btn-link-small"
                  onClick={() => navigate('/inventory')}
                >
                  Manage Full Inventory <ExternalLink size={14} />
                </button>
              </div>

              <div className="inventory-snapshot-body">
                {inventory.length > 0 ? (
                  <div className="inventory-snapshot-list">
                    {inventory.slice(0, 5).map((item) => {
                      const qty = Number(item.quantity) || 0
                      const isLow = qty < 20 && qty >= 5
                      const isCritical = qty < 5
                      return (
                        <div key={item.docId} className="inventory-snapshot-item">
                          <div className="item-meta">
                            <span className="item-name">{item.name}</span>
                            <span className="item-category">
                              {item.category} • {item.storageLocation || 'Naga Warehouse'}
                            </span>
                          </div>
                          <div className="item-stock-box">
                            <span className="item-qty">
                              {qty} {item.unit || 'units'}
                            </span>
                            <span
                              className={`stock-badge ${
                                isCritical ? 'critical' : isLow ? 'low' : 'sufficient'
                              }`}
                            >
                              {isCritical ? 'Critical' : isLow ? 'Low Stock' : 'Sufficient'}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="panel-empty-text">
                    No inventory records found. Go to Inventory Management to register supplies.
                  </div>
                )}
              </div>
            </div>

            {/* Operations Map Preview */}
            <div className="admin-panel operations-map-panel">
              <div className="panel-header">
                <div className="panel-title-group">
                  <Map size={18} className="text-navy" />
                  <h4 className="panel-title">Relief Operations Map Preview</h4>
                </div>
                <button
                  type="button"
                  className="btn-link-small"
                  onClick={() => navigate('/map')}
                >
                  Open Operations Map <ExternalLink size={14} />
                </button>
              </div>

              <div className="operations-map-wrap">
                <MapContainer
                  center={NAGA_CENTER}
                  zoom={12}
                  scrollWheelZoom={false}
                  style={{ width: '100%', height: '240px', borderRadius: '8px', zIndex: 1 }}
                >
                  <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                  />

                  {FALLBACK_SCHOOLS.slice(0, 8).map((school) => (
                    <Marker
                      key={school.name}
                      position={[school.lat, school.lng]}
                      icon={evacMarkerIcon}
                    >
                      <Popup>
                        <strong>🏫 Evacuation Center</strong>
                        <br />
                        {school.name}
                        <br />
                        <small>{school.address}</small>
                      </Popup>
                    </Marker>
                  ))}

                  {evaluatedRequests
                    .filter((r) => r.lat != null && r.lng != null)
                    .map((r) => (
                      <Marker
                        key={r.docId}
                        position={[Number(r.lat), Number(r.lng)]}
                        icon={requestMarkerIcon(r.status, r.priorityLevel)}
                      >
                        <Popup>
                          <strong>{r.requestId}</strong> ({r.priorityLevel})
                          <br />
                          {r.requesterName || 'Beneficiary'}
                          <br />
                          Status: {getStatusLabel(r.status)}
                        </Popup>
                      </Marker>
                    ))}
                </MapContainer>

                <div className="map-legend-row">
                  <div className="legend-chip">
                    <span className="dot dot-red" /> High-Risk Requests
                  </div>
                  <div className="legend-chip">
                    <span className="dot dot-green" /> Evacuation Centers
                  </div>
                  <div className="legend-chip">
                    <span className="dot dot-orange" /> Pending
                  </div>
                  <div className="legend-chip">
                    <span className="dot dot-blue" /> Approved / Dispatched
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: HIGH-RISK AREA MANAGEMENT */}
      {activeTab === 'high-risk' && (
        <div className="admin-tab-content">
          <HighRiskAreaManager
            areas={highRiskAreas}
            loading={areasLoading}
            isAdmin={isAdmin}
            currentUser={user}
            onAreasChanged={handleAreasChanged}
            showToast={showToast}
          />
        </div>
      )}

      {/* TAB 3: PRIORITY ASSESSMENT CRITERIA */}
      {activeTab === 'criteria' && (
        <div className="admin-tab-content">
          <PriorityCriteriaManager
            criteria={priorityCriteria}
            highRiskAreas={highRiskAreas}
            requests={requests}
            incidents={incidents}
            isAdmin={isAdmin}
            currentUser={user}
            showToast={showToast}
          />
        </div>
      )}

      {/* TAB 4: USER MANAGEMENT & ACCOUNTS (PRESERVED 100%) */}
      {activeTab === 'users' && (
        <div className="admin-tab-content">
          <div className="admin-stats user-stats-grid">
            <div className="admin-stat-card">
              <div className="stat-card-top">
                <Users size={20} className="text-navy" />
              </div>
              <div className="admin-stat-value">{loading ? '—' : userStats.total}</div>
              <div className="admin-stat-label">Total Accounts</div>
            </div>

            <div className="admin-stat-card stat-online">
              <div className="stat-card-top">
                <span className={`live-pulse ${userStats.online > 0 ? 'online' : 'offline'}`} />
              </div>
              <div className="admin-stat-value text-online">
                {loading ? '—' : userStats.online}
              </div>
              <div className="admin-stat-label">Online Now</div>
            </div>

            <div className="admin-stat-card">
              <div className="stat-card-top">
                <Hourglass size={20} className="text-orange" />
              </div>
              <div className="admin-stat-value text-orange">
                {loading ? '—' : userStats.onHold}
              </div>
              <div className="admin-stat-label">On Hold</div>
            </div>

            <div className="admin-stat-card">
              <div className="stat-card-top">
                <ShieldCheck size={20} className="text-bright-blue" />
              </div>
              <div className="admin-stat-value text-bright-blue">
                {loading ? '—' : userStats.admins}
              </div>
              <div className="admin-stat-label">Administrators</div>
            </div>
          </div>

          <div className="admin-controls-card">
            <div className="admin-search-wrap">
              <Search size={16} className="search-icon" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search registered accounts by name, email, or barangay..."
              />
              {userSearch && (
                <button
                  type="button"
                  className="search-clear-btn"
                  onClick={() => setUserSearch('')}
                >
                  <X size={14} />
                </button>
              )}
            </div>

            <div className="admin-filters-row">
              <div className="admin-filter-item">
                <span className="filter-label">Status:</span>
                <select
                  value={userStatusFilter}
                  onChange={(e) => setUserStatusFilter(e.target.value)}
                  className="admin-select"
                >
                  <option value="All">All Statuses</option>
                  <option value="Online">Online Now</option>
                  <option value="Offline">Offline</option>
                  <option value="Active">Active</option>
                  <option value="On Hold">On Hold</option>
                </select>
              </div>

              <div className="admin-filter-item">
                <span className="filter-label">Role:</span>
                <select
                  value={userRoleFilter}
                  onChange={(e) => setUserRoleFilter(e.target.value)}
                  className="admin-select"
                >
                  <option value="All">All Roles</option>
                  <option value="Admin">Admin</option>
                  <option value="Member">Member</option>
                </select>
              </div>

              <div className="admin-actions-group">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setIsAddUserOpen(true)}
                >
                  <UserPlus size={16} />
                  <span>Add User</span>
                </button>
                <button
                  type="button"
                  className="btn-outline"
                  onClick={handleManualSync}
                  disabled={isSyncing}
                >
                  <RefreshCw size={15} className={isSyncing ? 'spinning' : ''} />
                  <span>{isSyncing ? 'Syncing...' : 'Sync Auth'}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="admin-table-container">
            {filteredUsers.length > 0 ? (
              <div className="table-responsive">
                <table className="admin-data-table">
                  <thead>
                    <tr>
                      <th>User Account</th>
                      <th>Assigned Location</th>
                      <th>System Role</th>
                      <th>Account Status</th>
                      <th style={{ textAlign: 'right' }}>Management Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((u) => {
                      const online = isUserOnline(u)
                      const offlineText = formatOfflineDuration(u.lastActiveAt)
                      return (
                        <tr key={u.docId}>
                          <td>
                            <div className="user-account-cell">
                              <div className="user-avatar-wrapper">
                                <div
                                  className={`user-avatar ${
                                    u.role === 'Admin' ? 'admin' : 'member'
                                  } ${online ? 'is-online' : 'is-offline'}`}
                                >
                                  {(u.displayName || u.email || 'U').slice(0, 2).toUpperCase()}
                                </div>
                                <span
                                  className={`avatar-presence-badge ${online ? 'online' : 'offline'}`}
                                  title={online ? 'Online Now' : offlineText}
                                />
                              </div>
                              <div className="user-text-meta">
                                <span className="font-semibold text-navy">
                                  {u.displayName || 'No Name'}
                                </span>
                                <span className="text-xs text-muted">{u.email}</span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <div className="user-loc-cell">
                              <MapPin size={14} className="text-bright-blue" />
                              <span>{u.location || 'City of Naga, Cebu'}</span>
                              <button
                                type="button"
                                className="btn-table-icon"
                                onClick={() => {
                                  setEditLocationTarget(u)
                                  setEditLocationValue(u.location || '')
                                }}
                                title="Edit Location"
                              >
                                ✏️
                              </button>
                            </div>
                          </td>
                          <td>
                            <span
                              className={`role-badge ${
                                u.role === 'Admin' ? 'admin' : 'member'
                              }`}
                            >
                              {u.role === 'Admin' ? 'Administrator' : 'Member'}
                            </span>
                          </td>
                          <td>
                            <div className="user-status-cell">
                              <div className="status-indicator-wrapper">
                                <span
                                  className={`online-indicator ${online ? 'online' : 'offline'}`}
                                />
                              </div>
                              <div className="user-status-text-group">
                                <div className="status-primary-row">
                                  <span
                                    className={`status-label ${online ? 'text-online' : 'text-offline'}`}
                                  >
                                    {online ? 'Online' : 'Offline'}
                                  </span>
                                  {u.status === 'On Hold' && (
                                    <span className="badge-on-hold">On Hold</span>
                                  )}
                                </div>
                                <span className="status-duration-subtext">
                                  {online ? 'Active now' : offlineText}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div className="table-actions-group">
                              <button
                                type="button"
                                className={`btn-table-action ${
                                  u.status === 'On Hold' ? 'reactivate' : 'hold'
                                }`}
                                onClick={() =>
                                  setHoldTarget({
                                    ...u,
                                    nextStatus: u.status === 'On Hold' ? 'Active' : 'On Hold',
                                  })
                                }
                              >
                                {u.status === 'On Hold' ? 'Reactivate' : 'Hold'}
                              </button>
                              <button
                                type="button"
                                className="btn-table-icon text-red"
                                onClick={() => setDeleteTarget(u)}
                                title="Delete user account"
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
                <Users size={40} className="text-muted" />
                <h4>No users found</h4>
                <p>No matching user accounts with current filters.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Complete Request Details Modal with Priority Assessment Explanation */}
      {liveSelectedRequest && (
        <div className="modal-backdrop" onClick={() => setSelectedRequest(null)}>
          <div className="modal-container modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-group">
                <Files size={20} className="text-bright-blue" />
                <h3>Relief Request: {liveSelectedRequest.requestId}</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setSelectedRequest(null)}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>

            <div className="modal-body">
              <div className="detail-status-row">
                <span className="detail-label">Status:</span>
                <span className={`status-badge ${getStatusClass(liveSelectedRequest.status)}`}>
                  {getStatusLabel(liveSelectedRequest.status)}
                </span>
                <span
                  className={`priority-level-pill ${
                    liveSelectedRequest.priorityLevel === 'HIGH-RISK'
                      ? 'pill-high-risk'
                      : 'pill-low-risk'
                  }`}
                >
                  {liveSelectedRequest.priorityLevel === 'HIGH-RISK'
                    ? 'HIGH-RISK PRIORITY'
                    : 'LOW-RISK PRIORITY'}
                </span>
                <span className="detail-date">
                  Submitted: {formatRequestDate(liveSelectedRequest.createdAt)}
                </span>
              </div>

              {/* Priority Assessment Explanation Card */}
              <div
                className={`priority-explanation-box ${
                  liveSelectedRequest.priorityLevel === 'HIGH-RISK' ? 'is-high' : 'is-low'
                }`}
              >
                <div className="priority-explanation-header">
                  <div className="priority-explanation-title">
                    {liveSelectedRequest.priorityLevel === 'HIGH-RISK' ? (
                      <ShieldAlert size={18} className="text-red" />
                    ) : (
                      <ShieldCheck size={18} className="text-bright-blue" />
                    )}
                    <strong>Automatic Priority Assessment Explanation</strong>
                  </div>
                  <span className="priority-score-badge">
                    Total Score: {liveSelectedRequest.priorityScore} pts
                  </span>
                </div>

                {liveSelectedRequest.matchedHighRiskArea && (
                  <div className="matched-area-strip">
                    <AlertTriangle size={14} className="text-red" />
                    <span>
                      Matched High-Risk Area:{' '}
                      <strong>{liveSelectedRequest.matchedHighRiskArea.areaName}</strong> (Brgy.{' '}
                      {liveSelectedRequest.matchedHighRiskArea.barangay}
                      {liveSelectedRequest.matchedHighRiskArea.purokSitio
                        ? `, ${liveSelectedRequest.matchedHighRiskArea.purokSitio}`
                        : ''}{' '}
                      — {liveSelectedRequest.matchedHighRiskArea.riskLevel} Risk)
                    </span>
                  </div>
                )}

                <ul className="priority-reasons-ul">
                  {(liveSelectedRequest.priorityReasons || []).map((reason, i) => (
                    <li key={i}>{reason}</li>
                  ))}
                </ul>
              </div>

              {/* Duplicate Check Notice */}
              {selectedRequestDuplicates.length > 0 && (
                <div className="modal-duplicate-alert">
                  <AlertTriangle size={16} className="text-orange" />
                  <div>
                    <strong>
                      Other record{selectedRequestDuplicates.length === 1 ? '' : 's'} found for Household #
                      {liveSelectedRequest.householdNumber}:
                    </strong>
                    <div className="modal-dup-links">
                      {selectedRequestDuplicates.map((dup) => (
                        <button
                          key={dup.docId}
                          type="button"
                          className="btn-outline-small"
                          onClick={() => setSelectedRequest(dup)}
                        >
                          Review {dup.requestId} ({getStatusLabel(dup.status)})
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div className="detail-card">
                <div className="detail-field">
                  <span className="field-label">Household Number</span>
                  <div className="field-value">{liveSelectedRequest.householdNumber || '—'}</div>
                </div>

                <div className="detail-field">
                  <span className="field-label">Requestor Name</span>
                  <div className="field-value">
                    {liveSelectedRequest.requesterName ||
                      liveSelectedRequest.createdByName ||
                      'Community Beneficiary'}
                  </div>
                </div>

                <div className="detail-field">
                  <span className="field-label">Barangay</span>
                  <div className="field-value">{liveSelectedRequest.barangayResolved}</div>
                </div>

                <div className="detail-field">
                  <span className="field-label">Purok / Sitio</span>
                  <div className="field-value">{liveSelectedRequest.purokSitioResolved}</div>
                </div>

                <div className="detail-field">
                  <span className="field-label">Damage Classification</span>
                  <div className="field-value">
                    <span className={`damage-badge ${liveSelectedRequest.damageInfo.badgeClass}`}>
                      {liveSelectedRequest.damageInfo.label}
                    </span>
                  </div>
                </div>

                <div className="detail-field">
                  <span className="field-label">Household Size &amp; Ownership</span>
                  <div className="field-value">
                    {liveSelectedRequest.familyMembers || 1} members •{' '}
                    {liveSelectedRequest.houseOwnership || 'Owner'}
                    {liveSelectedRequest.is4PsBeneficiary ? ' • 4Ps Beneficiary' : ''}
                  </div>
                </div>

                <div className="detail-field full-width">
                  <span className="field-label">Full Location / Address</span>
                  <div className="field-value">
                    <MapPin size={16} className="text-bright-blue" />
                    <span>{liveSelectedRequest.location || 'City of Naga, Cebu'}</span>
                  </div>
                </div>

                <div className="detail-field full-width">
                  <span className="field-label">Needs &amp; Notes</span>
                  <div className="field-value-box">
                    {liveSelectedRequest.description ||
                      liveSelectedRequest.primaryNeed ||
                      'General relief aid package required.'}
                  </div>
                </div>

                {liveSelectedRequest.categories &&
                  Object.keys(liveSelectedRequest.categories).length > 0 && (
                    <div className="detail-field full-width">
                      <span className="field-label">Vulnerable Demographics</span>
                      <div className="detail-tags-list">
                        {liveSelectedRequest.categories.pregnantWomen?.count > 0 && (
                          <span className="category-pill">
                            Pregnant Women: {liveSelectedRequest.categories.pregnantWomen.count}
                          </span>
                        )}
                        {liveSelectedRequest.categories.elders?.count > 0 && (
                          <span className="category-pill">
                            Elders: {liveSelectedRequest.categories.elders.count}
                          </span>
                        )}
                        {liveSelectedRequest.categories.pwd?.count > 0 && (
                          <span className="category-pill">
                            PWD: {liveSelectedRequest.categories.pwd.count}
                          </span>
                        )}
                        {liveSelectedRequest.categories.childrenBelow7?.count > 0 && (
                          <span className="category-pill">
                            Children ≤ 7: {liveSelectedRequest.categories.childrenBelow7.count}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn-outline"
                onClick={() => setSelectedRequest(null)}
              >
                Close
              </button>
              {liveSelectedRequest.status === 'pending' && (
                <>
                  <button
                    type="button"
                    className="btn-danger"
                    onClick={() => {
                      setConfirmModal({
                        action: 'reject',
                        requestId: liveSelectedRequest.requestId,
                        docId: liveSelectedRequest.docId,
                        targetStatus: 'rejected',
                      })
                      setSelectedRequest(null)
                    }}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      setConfirmModal({
                        action: 'approve',
                        requestId: liveSelectedRequest.requestId,
                        docId: liveSelectedRequest.docId,
                        targetStatus: 'approved',
                      })
                      setSelectedRequest(null)
                    }}
                  >
                    Approve Request
                  </button>
                </>
              )}
              {liveSelectedRequest.status === 'approved' && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setConfirmModal({
                      action: 'dispatch',
                      requestId: liveSelectedRequest.requestId,
                      docId: liveSelectedRequest.docId,
                      targetStatus: 'in-progress',
                    })
                    setSelectedRequest(null)
                  }}
                >
                  Dispatch Aid
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Duplicate Household Review Modal */}
      {duplicateReviewGroup && (
        <div className="modal-backdrop" onClick={() => setDuplicateReviewGroup(null)}>
          <div className="modal-container modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-group">
                <CopyCheck size={20} className="text-orange" />
                <h3>
                  Duplicate Household Review — HH #{duplicateReviewGroup.householdNumber}
                </h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setDuplicateReviewGroup(null)}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>
            <div className="modal-body">
              <p className="text-sm text-muted" style={{ marginBottom: 14 }}>
                Found <strong>{duplicateReviewGroup.requests.length}</strong> non-rejected requests for Household{' '}
                <strong>#{duplicateReviewGroup.householdNumber}</strong> in relief operation{' '}
                <strong>{duplicateReviewGroup.operationKey}</strong>. Inspect or reject duplicate entries below.
              </p>

              <div className="dup-review-list">
                {duplicateReviewGroup.requests.map((r) => (
                  <div key={r.docId} className="dup-review-card">
                    <div>
                      <div className="dup-review-top">
                        <strong>{r.requestId}</strong>
                        <span className={`status-badge ${getStatusClass(r.status)}`}>
                          {getStatusLabel(r.status)}
                        </span>
                        <span
                          className={`priority-level-pill ${
                            r.priorityLevel === 'HIGH-RISK' ? 'pill-high-risk' : 'pill-low-risk'
                          }`}
                        >
                          {r.priorityLevel}
                        </span>
                      </div>
                      <div className="text-sm text-muted" style={{ marginTop: 4 }}>
                        {r.requesterName || 'Beneficiary'} • Brgy. {r.barangayResolved} • Submitted{' '}
                        {formatRequestDate(r.createdAt)}
                      </div>
                    </div>
                    <div className="table-actions-group">
                      <button
                        type="button"
                        className="btn-action-small"
                        onClick={() => {
                          setDuplicateReviewGroup(null)
                          setSelectedRequest(r)
                        }}
                      >
                        Inspect
                      </button>
                      {r.status !== 'rejected' && (
                        <button
                          type="button"
                          className="btn-table-action reject"
                          onClick={() => {
                            setDuplicateReviewGroup(null)
                            setConfirmModal({
                              action: 'reject',
                              requestId: r.requestId,
                              docId: r.docId,
                              targetStatus: 'rejected',
                            })
                          }}
                        >
                          Reject Duplicate
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn-outline"
                onClick={() => setDuplicateReviewGroup(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Approve / Reject / Dispatch / Complete / Delete */}
      {confirmModal && (
        <div className="modal-backdrop" onClick={() => setConfirmModal(null)}>
          <div className="modal-container modal-confirm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-group">
                <AlertTriangle
                  size={20}
                  className={
                    confirmModal.action === 'delete' || confirmModal.action === 'reject'
                      ? 'text-red'
                      : 'text-bright-blue'
                  }
                />
                <h3>
                  {confirmModal.action === 'delete'
                    ? 'Delete Relief Request'
                    : confirmModal.action === 'reject'
                    ? 'Reject Relief Request'
                    : confirmModal.action === 'approve'
                    ? 'Approve Relief Request'
                    : confirmModal.action === 'dispatch'
                    ? 'Dispatch Relief Aid'
                    : 'Mark Request as Completed'}
                </h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setConfirmModal(null)}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>

            <div className="modal-body">
              <p>
                Are you sure you want to {confirmModal.action}{' '}
                <strong>{confirmModal.requestId}</strong>?
                {confirmModal.action === 'approve' &&
                  ' This will approve the request for relief distribution.'}
                {confirmModal.action === 'reject' &&
                  ' This will mark the request as Rejected.'}
                {confirmModal.action === 'dispatch' &&
                  ' This will transition the request to In Progress and dispatch relief operations.'}
                {confirmModal.action === 'complete' &&
                  ' This confirms all requested supplies have been successfully delivered to the beneficiary.'}
                {confirmModal.action === 'delete' &&
                  ' This action will permanently remove the relief request record.'}
              </p>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn-outline"
                onClick={() => setConfirmModal(null)}
                disabled={actionLoading}
              >
                Cancel
              </button>
              <button
                type="button"
                className={
                  confirmModal.action === 'delete' || confirmModal.action === 'reject'
                    ? 'btn-danger'
                    : 'btn-primary'
                }
                onClick={handleConfirmStatusChange}
                disabled={actionLoading}
              >
                {actionLoading ? 'Processing...' : 'Confirm Action'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add User Modal (Preserved) */}
      {isAddUserOpen && (
        <div className="modal-backdrop" onClick={() => setIsAddUserOpen(false)}>
          <div className="modal-container" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-group">
                <UserPlus size={20} className="text-bright-blue" />
                <h3>Create New User Account</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setIsAddUserOpen(false)}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleAddUserSubmit}>
              <div className="modal-body">
                <div className="form-group">
                  <label>Full Name</label>
                  <input
                    type="text"
                    required
                    value={newUserData.name}
                    onChange={(e) => setNewUserData({ ...newUserData, name: e.target.value })}
                    placeholder="e.g. Maria Santos"
                  />
                </div>
                <div className="form-group">
                  <label>Email Address</label>
                  <input
                    type="email"
                    required
                    value={newUserData.email}
                    onChange={(e) => setNewUserData({ ...newUserData, email: e.target.value })}
                    placeholder="e.g. maria@relieftrack.com"
                  />
                </div>
                <div className="form-group">
                  <label>Password (optional for quick profile)</label>
                  <input
                    type="password"
                    value={newUserData.password}
                    onChange={(e) => setNewUserData({ ...newUserData, password: e.target.value })}
                    placeholder="Min. 8 chars, 1st letter capital, number, symbol"
                  />
                </div>
                <div className="form-group">
                  <label>Assigned Barangay / Location</label>
                  <input
                    type="text"
                    value={newUserData.location}
                    onChange={(e) => setNewUserData({ ...newUserData, location: e.target.value })}
                    placeholder="e.g. Brgy. Tinaan, City of Naga, Cebu"
                  />
                </div>
                <div className="form-group">
                  <label>Role</label>
                  <select
                    value={newUserData.role}
                    onChange={(e) => setNewUserData({ ...newUserData, role: e.target.value })}
                  >
                    <option value="Member">Community Member</option>
                    <option value="Admin">Administrator</option>
                  </select>
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() => setIsAddUserOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={isAddingUser}>
                  {isAddingUser ? 'Creating...' : 'Create Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Location Modal (Preserved) */}
      {editLocationTarget && (
        <div className="modal-backdrop" onClick={() => setEditLocationTarget(null)}>
          <div className="modal-container" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-group">
                <MapPin size={20} className="text-bright-blue" />
                <h3>Update User Location</h3>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setEditLocationTarget(null)}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveLocation}>
              <div className="modal-body">
                <p className="text-sm text-muted">
                  Updating assigned location for{' '}
                  <strong>{editLocationTarget.displayName || editLocationTarget.email}</strong>.
                </p>
                <div className="form-group">
                  <label>Location / Barangay</label>
                  <input
                    type="text"
                    required
                    value={editLocationValue}
                    onChange={(e) => setEditLocationValue(e.target.value)}
                    placeholder="e.g. Brgy. Inoburan, City of Naga, Cebu"
                  />
                </div>
                <button
                  type="button"
                  className="btn-outline-small"
                  onClick={handleDetectForTarget}
                  disabled={isDetectingLoc}
                >
                  <MapPin size={14} />
                  <span>{isDetectingLoc ? 'Detecting GPS...' : 'Detect Device Location'}</span>
                </button>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() => setEditLocationTarget(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={isSavingLocation}>
                  {isSavingLocation ? 'Saving...' : 'Save Location'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Hold / Reactivate Modal (Preserved) */}
      {holdTarget && (
        <div className="modal-backdrop" onClick={() => setHoldTarget(null)}>
          <div className="modal-container modal-confirm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>
                {holdTarget.nextStatus === 'On Hold'
                  ? 'Place Account On Hold'
                  : 'Reactivate Account'}
              </h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setHoldTarget(null)}
              >
                <X size={20} />
              </button>
            </div>
            <div className="modal-body">
              <p>
                Are you sure you want to change status to{' '}
                <strong>{holdTarget.nextStatus}</strong> for user{' '}
                <strong>{holdTarget.displayName || holdTarget.email}</strong>?
              </p>
              <div
                style={{
                  marginTop: '12px',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  fontSize: '12.5px',
                  lineHeight: '1.5',
                  background: holdTarget.nextStatus === 'On Hold' ? '#FEF2F2' : '#EFF6FF',
                  border:
                    holdTarget.nextStatus === 'On Hold'
                      ? '1px solid #FECACA'
                      : '1px solid #BFDBFE',
                  color: holdTarget.nextStatus === 'On Hold' ? '#991B1B' : '#1E40AF',
                }}
              >
                {holdTarget.nextStatus === 'On Hold' ? (
                  <>
                    ⏸️ <strong>What this does:</strong> Immediately suspends this user&apos;s active session and prevents them from logging in or modifying relief operations.
                  </>
                ) : (
                  <>
                    ▶️ <strong>What this does:</strong> Re-enables this account, allowing the user to log back in and participate in relief operations.
                  </>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-outline" onClick={() => setHoldTarget(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={holdTarget.nextStatus === 'On Hold' ? 'btn-danger' : 'btn-primary'}
                onClick={confirmHoldToggle}
                disabled={isHolding}
              >
                {isHolding ? 'Updating...' : `Confirm ${holdTarget.nextStatus}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete User Modal (Preserved) */}
      {deleteTarget && (
        <div className="modal-backdrop" onClick={() => setDeleteTarget(null)}>
          <div className="modal-container modal-confirm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Confirm Delete Account</h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setDeleteTarget(null)}
              >
                <X size={20} />
              </button>
            </div>
            <div className="modal-body">
              <p>
                Are you sure you want to remove the account for{' '}
                <strong>{deleteTarget.displayName || deleteTarget.email}</strong>? This action cannot be undone.
              </p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-outline" onClick={() => setDeleteTarget(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={confirmDelete}
                disabled={isDeleting}
              >
                {isDeleting ? 'Deleting...' : 'Delete Account'}
              </button>
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  )
}
