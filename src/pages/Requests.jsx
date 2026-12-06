import { useEffect, useState, useMemo, useCallback, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { collection, doc } from 'firebase/firestore'
import { db } from '../firebase'
import { useAuth } from '../context/AuthContext'
import { getUserProfile } from '../firebase/users'
import {
  createReliefRequest,
  subscribeReliefRequests,
  updateReliefRequestStatus,
  deleteReliefRequest,
  resolveUserBarangay,
  REQUEST_STATUSES,
} from '../firebase/requests'
import { subscribeHighRiskAreas } from '../firebase/highRiskAreas'
import { subscribePriorityCriteria } from '../firebase/priorityCriteria'
import { DISASTER_TYPES, NAGA_BARANGAYS_LIST as ALL_NAGA_BARANGAYS } from '../firebase/incidents'
import {
  formatFileSize,
  validateEvidenceFile,
  uploadEvidenceFile,
  openEvidenceFile,
} from '../firebase/evidence'
import {
  DEFAULT_PRIORITY_CRITERIA,
  evaluateRequestPriority,
  extractBarangay,
  extractPurokSitio,
  getDamageClassification,
  normalizeHouseholdNumber,
  getRequestOperationKey,
  sortRequestsByPriority,
} from '../utils/priorityEngine'
import DashboardLayout from '../components/DashboardLayout'
import LocationAutocomplete from '../components/LocationAutocomplete'
import RequestMiniMap from '../components/RequestMiniMap'
import EditRequestModal from '../components/barangay/EditRequestModal'
import RequestHistoryTimeline from '../components/barangay/RequestHistoryTimeline'
import {
  formatRequestDate,
  getStatusLabel,
  getStatusClass,
} from '../utils/requestHelpers'
import '../styles/Requests.css'
import {
  Plus,
  ClipboardList,
  Users,
  UsersRound,
  Home,
  Hourglass,
  Search,
  CheckCircle2,
  X,
  MapPin,
  Trash2,
  Loader2,
  HeartPulse,
  Baby,
  Accessibility,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
  Edit3,
  Eye,
  ShieldAlert,
  ShieldCheck,
  FileText,
  ExternalLink,
  Paperclip,
  MessageSquare,
  Upload,
  Image as ImageIcon,
  ZoomIn,
} from 'lucide-react'

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'in-progress', label: 'In Progress' },
  { id: 'completed', label: 'Completed' },
  { id: 'rejected', label: 'Rejected' },
]

const CATEGORY_META = {
  pregnantWomen: { label: 'Pregnant Women', icon: HeartPulse },
  elders: { label: 'Elderly / Seniors', icon: Users },
  pwd: { label: 'PWD', icon: Accessibility },
  childrenBelow7: { label: 'Children ≤ 7', icon: Baby },
}

const PRIMARY_NEED_OPTIONS = [
  'Family Food Pack',
  'Hygiene Kit',
  'Kitchen Kit',
  'Sleeping Kit',
  'Drinking Water',
  'Shelter Kit',
]

const ASSISTIVE_DEVICE_OPTIONS = [
  'Wheelchair',
  'Crutches',
  'Walker',
  'Walking Cane',
  'White Cane (Visually Impaired)',
  'Hearing Aid',
  'Prosthetic Limb',
  'Commode Chair',
]

const NAGA_BARANGAYS_LIST = [
  'Alpaco',
  'Bairan',
  'Balirong',
  'Cabungahan',
  'Cantao-an',
  'Central Poblacion',
  'Cogon',
  'Colon',
  'Inayagan',
  'Inoburan',
  'Langtad',
  'Lutac',
  'Mainit',
  'Mayana',
  'Naalad',
  'North Poblacion',
  'Pangdan',
  'Patag',
  'South Poblacion',
  'Tagjaguimit',
  'Tangke',
  'Tinaan',
  'Tuyan',
  'Uling',
]

const HOUSE_OWNERSHIP_OPTIONS = [
  { id: 'owner', label: 'Owner' },
  { id: 'renter', label: 'Renter' },
  { id: 'sharer', label: 'Sharer' },
  { id: 'informal-settler', label: 'Informal Settler' },
]

const SHELTER_DAMAGE_OPTIONS = [
  { id: 'partially-damaged', label: 'Partially Damaged' },
  { id: 'totally-damaged', label: 'Totally Damaged' },
]

const CIVIL_STATUS_OPTIONS = [
  'Single',
  'Married',
  'Widowed',
  'Separated',
  'Live-in / Common-law',
]

const RELATION_OPTIONS = [
  'Spouse',
  'Son',
  'Daughter',
  'Mother',
  'Father',
  'Brother',
  'Sister',
  'Grandchild',
  'Grandparent',
  'In-law',
  'Relative',
  'Other',
]

function detectBarangayFromText(text) {
  if (!text) return ''
  const t = text.toLowerCase()
  for (const b of NAGA_BARANGAYS_LIST) {
    if (t.includes(b.toLowerCase())) return b
  }
  return ''
}

const EMPTY_FORM = {
  disasterType: 'Typhoon',
  requesterName: '',
  contactNumber: '',
  barangay: '',
  purokSitio: '',
  location: '',
  lat: null,
  lng: null,
  familyMembers: '',
  hasEvacuationCenter: false,
  is4PsBeneficiary: false,
  houseOwnership: 'owner',
  shelterDamage: 'partially-damaged',
  householdNumber: '',
  description: '',
  primaryNeed: '',
  primaryNeeds: [],
  assistiveDevice: '',
  repBirthDate: '',
  repAge: '',
  repSex: '',
  repCivilStatus: '',
  repOccupation: '',
  repMonthlyIncome: '',
  familyMembersList: [],
  categories: {
    pregnantWomen: { count: '' },
    elders: { count: '' },
    pwd: { count: '' },
    childrenBelow7: { count: '' },
  },
}

function totalAffected(categories) {
  if (!categories) return 0
  return Object.values(categories).reduce((sum, c) => sum + (Number(c.count) || 0), 0)
}

export default function Requests() {
  const { user } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [profile, setProfile] = useState(null)
  const [requests, setRequests] = useState([])
  const [highRiskAreas, setHighRiskAreas] = useState([])
  const [priorityCriteria, setPriorityCriteria] = useState(DEFAULT_PRIORITY_CRITERIA)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState(null)
  const [statusFilter, setStatusFilter] = useState('all')
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [showForm, setShowForm] = useState(() => Boolean(location.state?.openForm))
  const [form, setForm] = useState(EMPTY_FORM)
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [updatingId, setUpdatingId] = useState(null)
  const [detailRequest, setDetailRequest] = useState(null)
  const [editingRequest, setEditingRequest] = useState(null)
  const [locating, setLocating] = useState(false)
  const [newRequestImages, setNewRequestImages] = useState([])
  const [imageUploadError, setImageUploadError] = useState('')
  const [createUploadProgress, setCreateUploadProgress] = useState(null)
  const [lightboxImage, setLightboxImage] = useState(null)
  const createImageInputRef = useRef(null)

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type })
    setTimeout(() => setToast(null), 4500)
  }, [])

  const detectLocation = () => {
    if (!navigator.geolocation) return
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords
        setForm((f) => ({ ...f, lat: latitude, lng: longitude }))
        try {
          const params = new URLSearchParams({ lat: latitude.toFixed(5), lon: longitude.toFixed(5), format: 'json' })
          const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`, {
            headers: { 'User-Agent': 'ReliefTrack/1.0' },
          })
          const data = await res.json()
          if (data?.display_name) {
            setForm((f) => {
              const detected = !f.barangay ? detectBarangayFromText(data.display_name) : ''
              return { ...f, location: data.display_name, ...(detected ? { barangay: detected } : {}) }
            })
          }
        } catch {
          // ignore reverse geocoding lookup failure
        }
        setLocating(false)
      },
      () => setLocating(false),
      { timeout: 10000, enableHighAccuracy: true }
    )
  }

  const displayName =
    profile?.displayName || user?.displayName || user?.email?.split('@')[0] || 'User'
  const email = profile?.email || user?.email || ''
  const isAdmin = profile?.role === 'Admin'
  const userBarangay = useMemo(
    () => resolveUserBarangay({ barangay: profile?.barangay, location: profile?.location }),
    [profile?.barangay, profile?.location]
  )

  const currentActor = useMemo(
    () => ({
      uid: user?.uid,
      email: user?.email,
      displayName,
      role: profile?.role || 'Member',
      barangay: profile?.barangay || userBarangay,
      location: profile?.location || '',
    }),
    [user?.uid, user?.email, displayName, profile?.role, profile?.barangay, profile?.location, userBarangay]
  )

  useEffect(() => {
    if (!user?.uid) return
    getUserProfile(user.uid).then(setProfile).catch(() => setProfile(null))
  }, [user?.uid])

  useEffect(() => {
    if (!user?.uid) return
    const unsubscribe = subscribeReliefRequests(
      (data) => {
        setRequests(data)
        setLoading(false)
        setError('')
      },
      (err) => {
        setError(err.message || 'Failed to load relief requests from Firestore.')
        setLoading(false)
      },
      {
        uid: user.uid,
        role: profile?.role,
        barangay: profile?.barangay,
        location: profile?.location,
      }
    )
    const unsubAreas = subscribeHighRiskAreas(
      (data) => setHighRiskAreas(data),
      () => {}
    )
    const unsubCriteria = subscribePriorityCriteria(
      (data) => setPriorityCriteria(data),
      () => {}
    )
    return () => {
      unsubscribe()
      unsubAreas()
      unsubCriteria()
    }
  }, [user?.uid, profile?.role, profile?.barangay, profile?.location])

  // Enrich every request with automatic High-Risk / Low-Risk classification from Admin's High-Risk Areas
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

  // Keep open detail panel synced with live Firestore updates
  const liveDetailRequest = useMemo(() => {
    if (!detailRequest) return null
    return evaluatedRequests.find((r) => r.docId === detailRequest.docId) || detailRequest
  }, [detailRequest, evaluatedRequests])

  useEffect(() => {
    if (location.state?.openForm) {
      window.history.replaceState({}, document.title)
    }
  }, [location.state?.openForm])

  const filtered = useMemo(() => {
    let result = evaluatedRequests
    if (statusFilter !== 'all') result = result.filter((r) => r.status === statusFilter)
    if (priorityFilter !== 'all') result = result.filter((r) => r.priorityLevel === priorityFilter)
    if (categoryFilter !== 'all') {
      result = result.filter((r) => r.categories && r.categories[categoryFilter] && (r.categories[categoryFilter].count || r.categories[categoryFilter].needs))
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      result = result.filter((r) =>
        (r.requesterName || '').toLowerCase().includes(q) ||
        (r.location || '').toLowerCase().includes(q) ||
        (r.barangayResolved || '').toLowerCase().includes(q) ||
        (r.purokSitioResolved || '').toLowerCase().includes(q) ||
        (r.householdNumber || '').toLowerCase().includes(q) ||
        (r.requestId || '').toLowerCase().includes(q)
      )
    }
    return result
  }, [evaluatedRequests, statusFilter, priorityFilter, categoryFilter, search])

  // Pagination for Relief Requests (5 items per page)
  const [currentPage, setCurrentPage] = useState(1)
  const PAGE_SIZE = 5

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(Math.max(1, currentPage), totalPages)

  const paginatedRequests = useMemo(() => {
    const startIndex = (safePage - 1) * PAGE_SIZE
    return filtered.slice(startIndex, startIndex + PAGE_SIZE)
  }, [filtered, safePage])

  const getPageNumbers = () => {
    const pages = []
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i)
      }
    } else {
      if (safePage <= 4) {
        pages.push(1, 2, 3, 4, 5, '...', totalPages)
      } else if (safePage >= totalPages - 3) {
        pages.push(
          1,
          '...',
          totalPages - 4,
          totalPages - 3,
          totalPages - 2,
          totalPages - 1,
          totalPages
        )
      } else {
        pages.push(1, '...', safePage - 1, safePage, safePage + 1, '...', totalPages)
      }
    }
    return pages
  }

  const handlePageChange = useCallback((newPage, e) => {
    if (e) {
      e.preventDefault()
      e.stopPropagation()
      if (typeof e.currentTarget?.blur === 'function') {
        e.currentTarget.blur()
      }
    }

    const dashContent = document.querySelector('.dashboard-content')
    const currentDashScroll = dashContent ? dashContent.scrollTop : 0
    const currentWindowScroll = window.scrollY || window.pageYOffset || 0

    setCurrentPage(newPage)

    requestAnimationFrame(() => {
      if (dashContent && dashContent.scrollTop !== currentDashScroll) {
        dashContent.scrollTop = currentDashScroll
      }
      if ((window.scrollY || window.pageYOffset || 0) !== currentWindowScroll) {
        window.scrollTo({ top: currentWindowScroll, behavior: 'instant' })
      }
      requestAnimationFrame(() => {
        if (dashContent && dashContent.scrollTop !== currentDashScroll) {
          dashContent.scrollTop = currentDashScroll
        }
        if ((window.scrollY || window.pageYOffset || 0) !== currentWindowScroll) {
          window.scrollTo({ top: currentWindowScroll, behavior: 'instant' })
        }
      })
    })
  }, [])

  const stats = useMemo(() => {
    const total = requests.length
    const totalPeople = requests.reduce((sum, r) => sum + totalAffected(r.categories), 0)
    const totalFamilies = requests.reduce((sum, r) => sum + (Number(r.familyMembers) || 0), 0)
    const withEvac = requests.filter((r) => r.hasEvacuationCenter).length
    const pending = requests.filter((r) => r.status === 'pending').length
    return { total, totalPeople, totalFamilies, withEvac, pending }
  }, [requests])

  const openForm = () => {
    setError('')
    setImageUploadError('')
    setSubmitted(false)
    newRequestImages.forEach((img) => {
      if (img.previewUrl) URL.revokeObjectURL(img.previewUrl)
    })
    setNewRequestImages([])
    setCreateUploadProgress(null)
    setForm({
      ...EMPTY_FORM,
      barangay: userBarangay || '',
    })
    setShowForm(true)
  }

  const handleCreateImageSelect = (e) => {
    setImageUploadError('')
    const files = Array.from(e.target.files || [])
    if (files.length === 0) return

    const added = []
    const errs = []
    for (const file of files) {
      const isImg =
        (file.type || '').startsWith('image/') || /\.(jpe?g|png)$/i.test(file.name || '')
      if (!isImg) {
        errs.push(`"${file.name}" is not a valid image (use JPG, JPEG, or PNG).`)
        continue
      }
      const err = validateEvidenceFile(file)
      if (err) {
        errs.push(err)
        continue
      }
      added.push({
        id: `newimg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        description: '',
      })
    }
    if (errs.length > 0) setImageUploadError(errs.join(' '))
    if (added.length > 0) setNewRequestImages((prev) => [...prev, ...added])
    if (createImageInputRef.current) createImageInputRef.current.value = ''
  }

  const handleRemoveCreateImage = (id) => {
    setNewRequestImages((prev) => {
      const target = prev.find((img) => img.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((img) => img.id !== id)
    })
  }

  const handleCreateImageCaption = (id, value) => {
    setNewRequestImages((prev) =>
      prev.map((img) => (img.id === id ? { ...img, description: value } : img))
    )
  }

  const togglePrimaryNeed = (opt) => {
    setForm((f) => {
      const current = f.primaryNeeds || (f.primaryNeed ? [f.primaryNeed] : [])
      const next = current.includes(opt)
        ? current.filter((item) => item !== opt)
        : [...current, opt]
      return {
        ...f,
        primaryNeeds: next,
        primaryNeed: next.join(', '),
      }
    })
  }

  const handleBirthDateChange = (dob) => {
    setForm((f) => {
      let calculatedAge = f.repAge
      if (dob) {
        const birth = new Date(dob)
        if (!isNaN(birth.getTime())) {
          const today = new Date()
          let age = today.getFullYear() - birth.getFullYear()
          const m = today.getMonth() - birth.getMonth()
          if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) {
            age--
          }
          if (age >= 0 && age <= 130) {
            calculatedAge = String(age)
          }
        }
      }
      return { ...f, repBirthDate: dob, repAge: calculatedAge }
    })
  }

  const handleAddFamilyMember = () => {
    const totalCount = parseInt(form.familyMembers, 10) || 0
    if (totalCount <= 0) {
      setError('Please enter the Number of Family Members first.')
      return
    }
    const maxRoster = Math.max(0, totalCount - 1)
    if ((form.familyMembersList || []).length >= maxRoster) {
      setError(`Cannot add more than ${maxRoster} additional members (Total family: ${totalCount}, including Head of Family).`)
      return
    }
    setError('')
    setForm((f) => ({
      ...f,
      familyMembersList: [
        ...(f.familyMembersList || []),
        {
          id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: '',
          relation: 'Son',
          age: '',
          sex: 'Male',
        },
      ],
    }))
  }

  const handleUpdateFamilyMember = (index, field, value) => {
    setForm((f) => {
      const nextList = [...(f.familyMembersList || [])]
      if (nextList[index]) {
        nextList[index] = { ...nextList[index], [field]: value }
      }
      return { ...f, familyMembersList: nextList }
    })
  }

  const handleRemoveFamilyMember = (index) => {
    setForm((f) => {
      const nextList = (f.familyMembersList || []).filter((_, i) => i !== index)
      return { ...f, familyMembersList: nextList }
    })
  }

  const activeNeeds = (form.primaryNeeds && form.primaryNeeds.length > 0)
    ? form.primaryNeeds
    : (form.primaryNeed ? [form.primaryNeed] : [])

  const normHH = normalizeHouseholdNumber(form.householdNumber)
  const activeOpId = priorityCriteria?.activeReliefOperationId || 'OP-DEFAULT'
  const duplicateRequest = useMemo(() => {
    if (!normHH) return null
    return evaluatedRequests.find((r) => {
      if (r.status === 'rejected') return false
      const existingHH = normalizeHouseholdNumber(r.householdNumber)
      if (!existingHH || existingHH !== normHH) return false
      return getRequestOperationKey(r, activeOpId) === activeOpId
    })
  }, [normHH, evaluatedRequests, activeOpId])

  // Live automatic priority preview for the new request form (read-only)
  const formPriorityPreview = useMemo(() => {
    if (!form.barangay && !form.location) return null
    return evaluateRequestPriority(
      {
        barangay: form.barangay || detectBarangayFromText(form.location),
        purokSitio: form.purokSitio,
        location: form.location,
        shelterDamage: form.shelterDamage,
        houseOwnership: form.houseOwnership,
        familyMembers: Number(form.familyMembers) || 0,
        is4PsBeneficiary: form.is4PsBeneficiary,
        categories: form.categories,
      },
      highRiskAreas,
      priorityCriteria
    )
  }, [form, highRiskAreas, priorityCriteria])

  const nameInvalid = submitted && !form.requesterName.trim()
  const familyInvalid = submitted && (!form.familyMembers || Number(form.familyMembers) <= 0)
  const contactInvalid = submitted && !form.contactNumber.trim()
  const locationInvalid = submitted && !form.location.trim()
  const hhInvalid = submitted && !form.householdNumber.trim()
  const needsInvalid = submitted && activeNeeds.length === 0

  const handleCreate = async (e) => {
    e.preventDefault()
    setSubmitted(true)

    if (
      !form.requesterName.trim() ||
      !form.location.trim() ||
      !form.familyMembers ||
      Number(form.familyMembers) <= 0 ||
      !form.contactNumber.trim() ||
      !form.householdNumber.trim() ||
      activeNeeds.length === 0
    ) {
      setError('Please fill in the highlighted required fields.')
      return
    }

    if (duplicateRequest) {
      setError(
        `Household Number "${form.householdNumber}" already has an active relief request (${duplicateRequest.requestId}) in the current relief operation. View or edit the existing request instead of creating a duplicate.`
      )
      return
    }

    const familyCount = parseInt(form.familyMembers, 10)
    const hasFamilyLimit = !isNaN(familyCount) && familyCount > 0
    const totalVuln = totalAffected(form.categories)

    if (hasFamilyLimit && totalVuln > familyCount) {
      setError(`Total vulnerable count (${totalVuln}) cannot exceed total family members (${familyCount}).`)
      return
    }

    if (hasFamilyLimit) {
      const maxRoster = Math.max(0, familyCount - 1)
      const currentRoster = (form.familyMembersList || []).length

      if (familyCount > 1 && currentRoster < maxRoster) {
        setError(
          `Household roster incomplete: Please add all ${maxRoster} additional family member${
            maxRoster > 1 ? 's' : ''
          } (currently ${currentRoster}/${maxRoster} added for a family size of ${familyCount}).`
        )
        return
      }

      if (currentRoster > maxRoster) {
        setError(
          `Household roster has ${currentRoster} members, but maximum allowed is ${maxRoster} additional members for a family size of ${familyCount} (including Head of Family).`
        )
        return
      }

      if (familyCount > 1) {
        const emptyNameIndex = (form.familyMembersList || []).findIndex(
          (m) => !m.name || !m.name.trim()
        )
        if (emptyNameIndex !== -1) {
          setError(
            `Please enter the full name for Family Member #${emptyNameIndex + 1} in the household roster.`
          )
          return
        }
      }
    }

    if (hasFamilyLimit) {
      for (const [key, meta] of Object.entries(CATEGORY_META)) {
        const c = parseInt(form.categories[key]?.count, 10) || 0
        if (c > familyCount) {
          setError(`${meta.label} count (${c}) cannot exceed the number of family members (${familyCount}).`)
          return
        }
      }
    }

    setSaving(true)
    setError('')
    try {
      const preGeneratedDocId = doc(collection(db, 'reliefRequests')).id
      const uploadedImages = []

      if (newRequestImages.length > 0) {
        for (let i = 0; i < newRequestImages.length; i++) {
          const item = newRequestImages[i]
          setCreateUploadProgress({ current: i + 1, total: newRequestImages.length, pct: 0 })
          const uploaded = await uploadEvidenceFile(
            preGeneratedDocId,
            item.file,
            item.description,
            currentActor,
            (pct) => setCreateUploadProgress({ current: i + 1, total: newRequestImages.length, pct })
          )
          uploadedImages.push(uploaded)
        }
      }
      setCreateUploadProgress(null)

      const created = await createReliefRequest(
        {
          disasterType: form.disasterType || 'Typhoon',
          location: form.location,
          barangay: form.barangay || detectBarangayFromText(form.location) || userBarangay,
          purokSitio: form.purokSitio,
          contactNumber: form.contactNumber,
          is4PsBeneficiary: form.is4PsBeneficiary,
          houseOwnership: form.houseOwnership,
          shelterDamage: form.shelterDamage,
          householdNumber: form.householdNumber,
          description: form.description,
          requesterName: form.requesterName,
          familyMembers: form.familyMembers,
          hasEvacuationCenter: form.hasEvacuationCenter,
          categories: form.categories,
          primaryNeed: activeNeeds.join(', '),
          primaryNeeds: activeNeeds,
          assistiveDevice: form.assistiveDevice,
          repBirthDate: form.repBirthDate,
          repAge: form.repAge,
          repSex: form.repSex,
          repCivilStatus: form.repCivilStatus,
          repOccupation: form.repOccupation,
          repMonthlyIncome: form.repMonthlyIncome,
          familyMembersList: form.familyMembersList,
          evidenceFiles: uploadedImages,
          preGeneratedDocId,
          lat: form.lat,
          lng: form.lng,
        },
        user
      )
      newRequestImages.forEach((img) => {
        if (img.previewUrl) URL.revokeObjectURL(img.previewUrl)
      })
      setNewRequestImages([])
      setForm(EMPTY_FORM)
      setShowForm(false)
      showToast(
        `Request ${created.requestId} submitted (${created.evaluation?.priorityLevel === 'HIGH-RISK' ? 'HIGH-RISK PRIORITY' : 'LOW-RISK PRIORITY'}).`
      )
    } catch (err) {
      setError(err.message || 'Failed to create request.')
    } finally {
      setSaving(false)
      setCreateUploadProgress(null)
    }
  }

  const handleStatusChange = async (docId, status) => {
    setUpdatingId(docId)
    setError('')
    try {
      await updateReliefRequestStatus(docId, status, currentActor)
    } catch (err) {
      setError(err.message || 'Failed to update status.')
    } finally {
      setUpdatingId(null)
    }
  }

  const handleDelete = async (docId) => {
    if (!window.confirm('Delete this relief request?')) return
    setUpdatingId(docId)
    setError('')
    try {
      await deleteReliefRequest(docId)
      if (detailRequest?.docId === docId) setDetailRequest(null)
    } catch (err) {
      setError(err.message || 'Failed to delete request.')
    } finally {
      setUpdatingId(null)
    }
  }

  const modalFamilyCount = parseInt(form.familyMembers, 10)
  const hasFamilyLimit = !isNaN(modalFamilyCount) && modalFamilyCount > 0
  const maxRosterMembers = hasFamilyLimit ? Math.max(0, modalFamilyCount - 1) : 0
  const currentRosterCount = form.familyMembersList?.length || 0
  const isRosterFull = hasFamilyLimit && currentRosterCount >= maxRosterMembers
  const isRosterExceeded = hasFamilyLimit && currentRosterCount > maxRosterMembers
  const isRosterIncomplete = hasFamilyLimit && modalFamilyCount > 1 && currentRosterCount < maxRosterMembers
  const hasIncompleteMemberNames = (form.familyMembersList || []).some((m) => !m.name || !m.name.trim())
  const totalVulnCount = totalAffected(form.categories)
  const isTotalExceeded = hasFamilyLimit && totalVulnCount > modalFamilyCount
  const hasAnyIndividualExceeded = hasFamilyLimit && Object.values(form.categories).some(
    (c) => (parseInt(c.count, 10) || 0) > modalFamilyCount
  )
  const isFormExceeded = isTotalExceeded || hasAnyIndividualExceeded || isRosterExceeded
  const isSubmitDisabled = saving || isFormExceeded || isRosterIncomplete || hasIncompleteMemberNames

  return (
    <DashboardLayout title="Requests" userLabel={displayName} userEmail={email}>
      {toast && (
        <div className={`brgy-toast ${toast.type}`}>
          {toast.type === 'error' ? <AlertTriangle size={17} /> : <CheckCircle2 size={17} />}
          <span>{toast.message}</span>
        </div>
      )}

      <div className="requests-header">
        <div className="requests-header-text">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2>Barangay Relief Requests</h2>
            {userBarangay && !isAdmin && (
              <span className="brgy-scope-pill">
                <MapPin size={13} />
                <span>Brgy. {userBarangay}</span>
              </span>
            )}
          </div>
          <p>
            {userBarangay && !isAdmin
              ? `Manage, edit, and track household relief requests submitted for Barangay ${userBarangay}.`
              : 'Create, manage, edit, and monitor community relief aid requests across City of Naga.'}
          </p>
        </div>
        <button type="button" className="requests-btn-primary" onClick={openForm}>
          <Plus size={18} />
          <span>New Relief Request</span>
        </button>
      </div>

      {error && <div className="requests-error">{error}</div>}

      {!loading && !error && (
        <div className="requests-summary">
          <div className="requests-summary-card">
            <div className="requests-summary-icon-wrap icon-navy">
              <ClipboardList size={22} />
            </div>
            <div className="requests-summary-content">
              <div className="requests-summary-value">{stats.total}</div>
              <div className="requests-summary-label">Total Requests</div>
            </div>
          </div>
          <div className="requests-summary-card">
            <div className="requests-summary-icon-wrap icon-blue">
              <Users size={22} />
            </div>
            <div className="requests-summary-content">
              <div className="requests-summary-value">{stats.totalPeople}</div>
              <div className="requests-summary-label">Affected People</div>
            </div>
          </div>
          <div className="requests-summary-card">
            <div className="requests-summary-icon-wrap icon-navy">
              <UsersRound size={22} />
            </div>
            <div className="requests-summary-content">
              <div className="requests-summary-value">{stats.totalFamilies}</div>
              <div className="requests-summary-label">Family Members</div>
            </div>
          </div>
          <div className="requests-summary-card">
            <div className="requests-summary-icon-wrap icon-green">
              <Home size={22} />
            </div>
            <div className="requests-summary-content">
              <div className="requests-summary-value">{stats.withEvac}</div>
              <div className="requests-summary-label">In Evacuation Centers</div>
            </div>
          </div>
          <div className="requests-summary-card pending">
            <div className="requests-summary-icon-wrap icon-orange">
              <Hourglass size={22} />
            </div>
            <div className="requests-summary-content">
              <div className="requests-summary-value">{stats.pending}</div>
              <div className="requests-summary-label">Pending Action</div>
            </div>
          </div>
        </div>
      )}

      <div className="requests-toolbar">
        <div className="requests-filters">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`requests-filter-tab ${statusFilter === f.id ? 'active' : ''}`}
              onClick={() => setStatusFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
          <span className="requests-filter-divider" />
          {[
            { id: 'all', label: 'All Priorities' },
            { id: 'HIGH-RISK', label: 'High-Risk' },
            { id: 'LOW-RISK', label: 'Low-Risk' },
          ].map((pf) => (
            <button
              key={pf.id}
              type="button"
              className={`requests-filter-tab ${priorityFilter === pf.id ? 'active' : ''} ${
                pf.id === 'HIGH-RISK' ? 'filter-high-risk' : ''
              }`}
              onClick={() => setPriorityFilter(pf.id)}
            >
              {pf.label}
            </button>
          ))}
          <span className="requests-filter-divider" />
          {Object.entries(CATEGORY_META).map(([key, meta]) => {
            const Icon = meta.icon
            return (
              <button
                key={key}
                type="button"
                className={`requests-filter-tab cat ${categoryFilter === key ? 'active' : ''}`}
                onClick={() => setCategoryFilter(categoryFilter === key ? 'all' : key)}
              >
                <Icon size={14} />
                <span>{meta.label}</span>
              </button>
            )
          })}
        </div>
        <div className="requests-search-wrap">
          <span className="requests-search-icon">
            <Search size={16} />
          </span>
          <input
            type="text"
            className="requests-search-input"
            placeholder="Search by Household #, requestor name, purok..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="dashboard-activity">
        {loading && !error ? (
          <p className="requests-loading">Loading relief requests...</p>
        ) : error ? (
          <p className="dashboard-empty">
            Unable to load requests. Check Firestore permissions and try again.
          </p>
        ) : filtered.length === 0 ? (
          <p className="dashboard-empty">
            {requests.length === 0
              ? 'No relief requests recorded yet. Click "New Relief Request" to create one.'
              : 'No requests match your current filters.'}
          </p>
        ) : (
          <>
            <div className="requests-table-wrapper">
              <table className="dashboard-table brgy-requests-table">
                <thead>
                  <tr>
                    <th>Household #</th>
                    <th>Requestor Name</th>
                    <th>Household Address</th>
                    <th>Purok / Sitio</th>
                    <th>Damage Classification</th>
                    <th>Priority Level</th>
                    <th>Date Submitted</th>
                    <th>Request Status</th>
                    <th>Last Updated</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedRequests.map((row) => {
                    const isHighRisk = row.priorityLevel === 'HIGH-RISK'
                    const canEdit = row.status !== 'completed'
                    const evCount = Array.isArray(row.evidenceFiles) ? row.evidenceFiles.length : 0
                    return (
                      <tr
                        key={row.docId}
                        className={`requests-row-clickable ${isHighRisk ? 'brgy-row-high-risk' : ''}`}
                        onClick={() => setDetailRequest(row)}
                      >
                        <td className="requests-id-cell">
                          <div style={{ fontWeight: 700, color: '#123B66' }}>
                            {row.householdNumber || '—'}
                          </div>
                          <span className="requests-table-hh" title="Request ID">
                            {row.requestId}
                          </span>
                          {evCount > 0 && (
                            <span className="brgy-ev-count-tag" title="Uploaded Evidence Files">
                              <Paperclip size={10} /> {evCount}
                            </span>
                          )}
                        </td>
                        <td>
                          <span className="requests-name-cell">{row.requesterName || '—'}</span>
                        </td>
                        <td className="requests-loc-cell" title={row.location}>
                          {row.location || (row.barangayResolved !== '—' ? `Brgy. ${row.barangayResolved}` : '—')}
                        </td>
                        <td>{row.purokSitioResolved}</td>
                        <td>
                          <span className={`brgy-damage-badge ${row.damageInfo.badgeClass}`}>
                            {row.damageInfo.code === 'none' ? 'Legacy / Unspecified' : row.damageInfo.label}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`brgy-prio-badge ${isHighRisk ? 'high-risk' : 'low-risk'}`}
                            title={row.priorityReasons?.[0] || ''}
                          >
                            {isHighRisk && <AlertTriangle size={11} />}
                            <span>{isHighRisk ? 'HIGH-RISK' : 'LOW-RISK'}</span>
                          </span>
                        </td>
                        <td className="requests-date-cell">{formatRequestDate(row.createdAt)}</td>
                        <td>
                          <span className={`dashboard-status ${getStatusClass(row.status)}`}>
                            {getStatusLabel(row.status)}
                          </span>
                        </td>
                        <td className="requests-date-cell">
                          {formatRequestDate(row.updatedAt || row.createdAt)}
                        </td>
                        <td className="requests-actions-cell" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="brgy-action-btn view"
                            onClick={() => setDetailRequest(row)}
                            title="View Complete Details & History"
                          >
                            <Eye size={13} />
                            <span>View</span>
                          </button>

                          {canEdit && (
                            <button
                              type="button"
                              className="brgy-action-btn edit"
                              onClick={() => setEditingRequest(row)}
                              title="Edit Request, Add Remarks & Upload Evidence"
                            >
                              <Edit3 size={13} />
                              <span>Edit</span>
                            </button>
                          )}

                          {isAdmin && (
                            <select
                              className="requests-status-select"
                              value={row.status}
                              disabled={updatingId === row.docId}
                              onChange={(e) => handleStatusChange(row.docId, e.target.value)}
                              aria-label="Update request status"
                            >
                              {REQUEST_STATUSES.map((s) => (
                                <option key={s} value={s}>{getStatusLabel(s)}</option>
                              ))}
                            </select>
                          )}

                          <button
                            type="button"
                            className="requests-delete-btn"
                            disabled={updatingId === row.docId}
                            onClick={() => handleDelete(row.docId)}
                            title="Delete request"
                          >
                            <Trash2 size={12} />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            <div className="requests-table-pagination">
              <div className="pagination-info">
                Showing <strong>{(safePage - 1) * PAGE_SIZE + 1}</strong> to{' '}
                <strong>{Math.min(safePage * PAGE_SIZE, filtered.length)}</strong> of{' '}
                <strong>{filtered.length}</strong> requests
              </div>

              <div className="pagination-controls">
                <button
                  type="button"
                  className="pagination-btn nav-btn"
                  onClick={(e) => handlePageChange(Math.max(1, safePage - 1), e)}
                  disabled={safePage === 1}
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
                        className={`pagination-btn page-num ${safePage === item ? 'active' : ''}`}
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
                  onClick={(e) => handlePageChange(Math.min(totalPages, safePage + 1), e)}
                  disabled={safePage === totalPages}
                  title="Next Page"
                >
                  <span>Next</span>
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {liveDetailRequest && (
        <div className="requests-overlay" onClick={() => setDetailRequest(null)}>
          <aside className="requests-detail-panel" onClick={(e) => e.stopPropagation()}>
            <div className="requests-detail-header">
              <h3>{liveDetailRequest.requesterName || 'Relief Request Details'}</h3>
              <button
                type="button"
                className="requests-detail-close"
                onClick={() => setDetailRequest(null)}
                aria-label="Close request details"
              >
                <X size={16} />
              </button>
            </div>
            <div className="requests-detail-body">
              {/* Automatic Priority Classification Banner */}
              <div
                className={`brgy-priority-banner ${
                  liveDetailRequest.priorityLevel === 'HIGH-RISK' ? 'is-high' : 'is-low'
                }`}
                style={{ marginBottom: 14 }}
              >
                <div className="brgy-priority-banner-left">
                  {liveDetailRequest.priorityLevel === 'HIGH-RISK' ? (
                    <ShieldAlert size={18} className="text-red" />
                  ) : (
                    <ShieldCheck size={18} className="text-bright-blue" />
                  )}
                  <div>
                    <div className="brgy-priority-banner-title">
                      <span
                        className={`brgy-prio-badge ${
                          liveDetailRequest.priorityLevel === 'HIGH-RISK' ? 'high-risk' : 'low-risk'
                        }`}
                      >
                        {liveDetailRequest.priorityLevel === 'HIGH-RISK'
                          ? 'HIGH-RISK PRIORITY'
                          : 'LOW-RISK PRIORITY'}
                      </span>
                      <span className="brgy-prio-readonly-tag">Auto-Classified</span>
                    </div>
                    <p className="brgy-priority-banner-desc">
                      {liveDetailRequest.priorityLevel === 'HIGH-RISK'
                        ? `Registered High-Risk Area match: ${liveDetailRequest.matchedHighRiskArea?.areaName || liveDetailRequest.barangayResolved} (${liveDetailRequest.matchedHighRiskArea?.riskLevel || 'High'} Risk).`
                        : 'Household is not currently located in a registered active High-Risk Area.'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Admin Remarks / Correction Request Notice */}
              {liveDetailRequest.adminRemarks && (
                <div className="brgy-admin-remark-callout" style={{ marginBottom: 14 }}>
                  <AlertTriangle size={16} />
                  <div>
                    <strong>Admin Review / Correction Remarks:</strong>
                    <p>{liveDetailRequest.adminRemarks}</p>
                  </div>
                </div>
              )}

              <div className="requests-detail-section">
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Request ID</span>
                  <span className="requests-detail-value">{liveDetailRequest.requestId}</span>
                </div>
                {liveDetailRequest.disasterType && (
                  <div className="requests-detail-row">
                    <span className="requests-detail-label">Disaster Incident</span>
                    <span className="requests-detail-value" style={{ fontWeight: 600, color: '#1674D1' }}>
                      {liveDetailRequest.disasterType}
                    </span>
                  </div>
                )}
                {liveDetailRequest.householdNumber && (
                  <div className="requests-detail-row">
                    <span className="requests-detail-label">Household No.</span>
                    <span className="requests-detail-value" style={{ fontWeight: 700, color: '#1674D1' }}>
                      {liveDetailRequest.householdNumber}
                    </span>
                  </div>
                )}
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Household Address</span>
                  <span className="requests-detail-value">{liveDetailRequest.location}</span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Barangay</span>
                  <span className="requests-detail-value">{liveDetailRequest.barangayResolved}</span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Purok / Sitio</span>
                  <span className="requests-detail-value">{liveDetailRequest.purokSitioResolved}</span>
                </div>
                {liveDetailRequest.contactNumber && (
                  <div className="requests-detail-row">
                    <span className="requests-detail-label">Contact</span>
                    <span className="requests-detail-value">{liveDetailRequest.contactNumber}</span>
                  </div>
                )}
                <div className="requests-detail-row">
                  <span className="requests-detail-label">4Ps Beneficiary</span>
                  <span className="requests-detail-value">{liveDetailRequest.is4PsBeneficiary ? 'Yes (4Ps Registered)' : 'No'}</span>
                </div>
                {liveDetailRequest.houseOwnership && (
                  <div className="requests-detail-row">
                    <span className="requests-detail-label">House Ownership</span>
                    <span className="requests-detail-value" style={{ textTransform: 'capitalize' }}>{liveDetailRequest.houseOwnership}</span>
                  </div>
                )}
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Damage Classification</span>
                  <span className={`brgy-damage-badge ${liveDetailRequest.damageInfo.badgeClass}`}>
                    {liveDetailRequest.damageInfo.code === 'none'
                      ? 'Legacy / Unspecified'
                      : liveDetailRequest.damageInfo.label}
                  </span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Most Needed</span>
                  <span className="requests-detail-value">
                    {liveDetailRequest.primaryNeeds && liveDetailRequest.primaryNeeds.length > 0 ? (
                      <span className="requests-needs-badges">
                        {liveDetailRequest.primaryNeeds.map((need) => (
                          <span key={need} className="requests-need-badge">{need}</span>
                        ))}
                      </span>
                    ) : (
                      liveDetailRequest.primaryNeed || '—'
                    )}
                  </span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">PWD Assistive Device</span>
                  <span className="requests-detail-value">{liveDetailRequest.assistiveDevice || 'None'}</span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Family Members</span>
                  <span className="requests-detail-value">{liveDetailRequest.familyMembers || '—'}</span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Evacuation Center</span>
                  <span className="requests-detail-value">
                    {liveDetailRequest.hasEvacuationCenter ? 'Yes (Evacuated)' : 'No (Home / Unverified)'}
                  </span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Status</span>
                  <span className={`dashboard-status ${getStatusClass(liveDetailRequest.status)}`}>
                    {getStatusLabel(liveDetailRequest.status)}
                  </span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Date Submitted</span>
                  <span className="requests-detail-value">{formatRequestDate(liveDetailRequest.createdAt)}</span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Last Updated</span>
                  <span className="requests-detail-value">
                    {formatRequestDate(liveDetailRequest.updatedAt || liveDetailRequest.createdAt)}
                  </span>
                </div>
                <div className="requests-detail-row">
                  <span className="requests-detail-label">Submitted By</span>
                  <span className="requests-detail-value">{liveDetailRequest.createdByName || '—'}</span>
                </div>
              </div>

              {/* Uploaded Evidence Gallery */}
              {Array.isArray(liveDetailRequest.evidenceFiles) && liveDetailRequest.evidenceFiles.length > 0 && (
                <div className="requests-detail-section">
                  <div className="requests-detail-section-title">
                    <Paperclip size={13} style={{ marginRight: 5, verticalAlign: 'middle' }} />
                    Uploaded Evidence ({liveDetailRequest.evidenceFiles.length})
                  </div>
                  <div className="brgy-detail-evidence-grid">
                    {liveDetailRequest.evidenceFiles.map((ev) =>
                      ev.isImage ? (
                        <div
                          key={ev.id}
                          className="brgy-detail-evidence-card is-clickable"
                          onClick={() =>
                            setLightboxImage({
                              url: ev.downloadUrl,
                              name: ev.fileName,
                              description: ev.description || '',
                            })
                          }
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              setLightboxImage({
                                url: ev.downloadUrl,
                                name: ev.fileName,
                                description: ev.description || '',
                              })
                            }
                          }}
                          title="Click to view full image"
                        >
                          <div className="brgy-detail-ev-img-wrap">
                            <img src={ev.downloadUrl} alt={ev.fileName} className="brgy-detail-ev-img" />
                            <span className="brgy-detail-ev-zoom">
                              <ZoomIn size={14} /> View
                            </span>
                          </div>
                          <div className="brgy-detail-ev-info">
                            <div className="brgy-detail-ev-name">
                              <span>{ev.fileName}</span>
                              <Eye size={12} />
                            </div>
                            {ev.description && <p className="brgy-detail-ev-desc">{ev.description}</p>}
                            <span className="brgy-detail-ev-meta">
                              {formatFileSize(ev.size)} • {ev.uploadedByName || 'Barangay'}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <a
                          key={ev.id}
                          href={ev.downloadUrl && !ev.downloadUrl.startsWith('data:') ? ev.downloadUrl : '#'}
                          target="_blank"
                          rel="noreferrer"
                          className="brgy-detail-evidence-card"
                          onClick={(e) => {
                            if (ev.downloadUrl?.startsWith('data:')) {
                              e.preventDefault()
                              openEvidenceFile(ev.downloadUrl)
                            }
                          }}
                        >
                          <div className="brgy-detail-ev-pdf">
                            <FileText size={24} />
                            <span>PDF Document</span>
                          </div>
                          <div className="brgy-detail-ev-info">
                            <div className="brgy-detail-ev-name">
                              <span>{ev.fileName}</span>
                              <ExternalLink size={11} />
                            </div>
                            {ev.description && <p className="brgy-detail-ev-desc">{ev.description}</p>}
                            <span className="brgy-detail-ev-meta">
                              {formatFileSize(ev.size)} • {ev.uploadedByName || 'Barangay'}
                            </span>
                          </div>
                        </a>
                      )
                    )}
                  </div>
                </div>
              )}

              {/* Correction Remarks History */}
              {Array.isArray(liveDetailRequest.correctionRemarks) && liveDetailRequest.correctionRemarks.length > 0 && (
                <div className="requests-detail-section">
                  <div className="requests-detail-section-title">
                    <MessageSquare size={13} style={{ marginRight: 5, verticalAlign: 'middle' }} />
                    Correction Remarks ({liveDetailRequest.correctionRemarks.length})
                  </div>
                  <div className="brgy-remarks-list">
                    {[...liveDetailRequest.correctionRemarks].reverse().map((rem) => (
                      <div key={rem.id} className="brgy-remark-item">
                        <div className="brgy-remark-text">{rem.message}</div>
                        <div className="brgy-remark-meta">
                          <span>{rem.authorName || rem.authorEmail || 'Barangay Official'}</span>
                          <span>•</span>
                          <span>{rem.createdAt ? new Date(rem.createdAt).toLocaleString() : '—'}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Request History / Activity Logs */}
              <RequestHistoryTimeline request={liveDetailRequest} />

              {(liveDetailRequest.repBirthDate || liveDetailRequest.repAge || liveDetailRequest.repSex || liveDetailRequest.repCivilStatus || liveDetailRequest.repOccupation || liveDetailRequest.repMonthlyIncome) && (
                <div className="requests-detail-section">
                  <div className="requests-detail-section-title">Head of Family Demographics</div>
                  {liveDetailRequest.repBirthDate && (
                    <div className="requests-detail-row">
                      <span className="requests-detail-label">Date of Birth</span>
                      <span className="requests-detail-value">{liveDetailRequest.repBirthDate}</span>
                    </div>
                  )}
                  {liveDetailRequest.repAge && (
                    <div className="requests-detail-row">
                      <span className="requests-detail-label">Age</span>
                      <span className="requests-detail-value">{liveDetailRequest.repAge} yrs old</span>
                    </div>
                  )}
                  {liveDetailRequest.repSex && (
                    <div className="requests-detail-row">
                      <span className="requests-detail-label">Sex</span>
                      <span className="requests-detail-value">{liveDetailRequest.repSex}</span>
                    </div>
                  )}
                  {liveDetailRequest.repCivilStatus && (
                    <div className="requests-detail-row">
                      <span className="requests-detail-label">Civil Status</span>
                      <span className="requests-detail-value">{liveDetailRequest.repCivilStatus}</span>
                    </div>
                  )}
                  {liveDetailRequest.repOccupation && (
                    <div className="requests-detail-row">
                      <span className="requests-detail-label">Occupation</span>
                      <span className="requests-detail-value">{liveDetailRequest.repOccupation}</span>
                    </div>
                  )}
                  {liveDetailRequest.repMonthlyIncome && (
                    <div className="requests-detail-row">
                      <span className="requests-detail-label">Monthly Net Income</span>
                      <span className="requests-detail-value">{liveDetailRequest.repMonthlyIncome}</span>
                    </div>
                  )}
                </div>
              )}

              {liveDetailRequest.familyMembersList && liveDetailRequest.familyMembersList.length > 0 && (
                <div className="requests-detail-section">
                  <div className="requests-detail-section-title">
                    Household Members ({liveDetailRequest.familyMembersList.length})
                  </div>
                  <div className="requests-detail-members-table-wrap">
                    <table className="requests-detail-members-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Name</th>
                          <th>Relation</th>
                          <th>Age</th>
                          <th>Sex</th>
                        </tr>
                      </thead>
                      <tbody>
                        {liveDetailRequest.familyMembersList.map((m, idx) => (
                          <tr key={idx}>
                            <td>{idx + 1}</td>
                            <td style={{ fontWeight: 600 }}>{m.name || '—'}</td>
                            <td>{m.relation || '—'}</td>
                            <td>{m.age ? `${m.age} yrs` : '—'}</td>
                            <td>{m.sex || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {liveDetailRequest.categories && Object.keys(liveDetailRequest.categories).length > 0 && (
                <div className="requests-detail-section">
                  <div className="requests-detail-section-title">Affected Vulnerable Groups</div>
                  {Object.entries(CATEGORY_META).map(([key, meta]) => {
                    const cat = liveDetailRequest.categories[key]
                    if (!cat || (!cat.count && !cat.needs)) return null
                    const Icon = meta.icon
                    return (
                      <div key={key} className="requests-detail-category">
                        <div className="requests-detail-category-header">
                          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Icon size={14} />
                            <span>{meta.label}</span>
                          </span>
                          {cat.count > 0 && <span className="requests-detail-count">×{cat.count}</span>}
                        </div>
                        {cat.needs && <div className="requests-detail-needs">{cat.needs}</div>}
                      </div>
                    )
                  })}
                </div>
              )}

              {liveDetailRequest.description && (
                <div className="requests-detail-section requests-detail-notes">
                  <div className="requests-detail-section-title">Additional Notes</div>
                  <p>{liveDetailRequest.description}</p>
                </div>
              )}

              {isAdmin && (
                <RequestMiniMap
                  request={liveDetailRequest}
                  onOpenMap={(target) => {
                    navigate('/map', {
                      state: {
                        focusRequestId: target.docId,
                        focusLat: target.lat,
                        focusLng: target.lng,
                        focusName: target.requesterName,
                        focusLocation: target.location,
                        status: target.status,
                      },
                    })
                  }}
                />
              )}
            </div>
            <div className="requests-detail-footer">
              {isAdmin ? (
                <select
                  className="requests-status-select"
                  value={liveDetailRequest.status}
                  disabled={updatingId === liveDetailRequest.docId}
                  onChange={(e) => handleStatusChange(liveDetailRequest.docId, e.target.value)}
                  aria-label="Change request status"
                >
                  {REQUEST_STATUSES.map((s) => (
                    <option key={s} value={s}>{getStatusLabel(s)}</option>
                  ))}
                </select>
              ) : (
                <span className={`dashboard-status ${getStatusClass(liveDetailRequest.status)}`}>
                  {getStatusLabel(liveDetailRequest.status)}
                </span>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {liveDetailRequest.status !== 'completed' && (
                  <button
                    type="button"
                    className="brgy-action-btn edit"
                    onClick={() => setEditingRequest(liveDetailRequest)}
                  >
                    <Edit3 size={13} />
                    <span>Edit Request</span>
                  </button>
                )}
                <button
                  type="button"
                  className="requests-delete-btn"
                  disabled={updatingId === liveDetailRequest.docId}
                  onClick={() => handleDelete(liveDetailRequest.docId)}
                  title="Delete this request"
                >
                  <Trash2 size={12} />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}

      {showForm && (
        <div className="requests-modal-overlay" onClick={() => !saving && setShowForm(false)}>
          <div className="requests-modal requests-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="requests-modal-header">
              <h3>New Relief Request</h3>
              <p>Enter the details of the affected family or individual in your community.</p>
            </div>
            <form onSubmit={handleCreate}>
              {error && <div className="requests-error" style={{ marginBottom: '16px' }}>{error}</div>}

              {/* Upload Image Section (Above Disaster Incident) */}
              <div className="brgy-create-upload-box">
                <div className="brgy-create-upload-header">
                  <div className="brgy-create-upload-title">
                    <ImageIcon size={16} className="text-bright-blue" />
                    <span>Upload Image (Household / Damage Photo)</span>
                  </div>
                  <button
                    type="button"
                    className="brgy-upload-trigger-btn"
                    onClick={() => createImageInputRef.current?.click()}
                    disabled={saving}
                  >
                    <Upload size={14} />
                    <span>{newRequestImages.length > 0 ? 'Add More Photos' : 'Upload Image'}</span>
                  </button>
                  <input
                    ref={createImageInputRef}
                    type="file"
                    multiple
                    accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                    onChange={handleCreateImageSelect}
                    style={{ display: 'none' }}
                  />
                </div>

                {imageUploadError && (
                  <div className="brgy-file-error" style={{ marginTop: 8, marginBottom: 0 }}>
                    <AlertTriangle size={14} />
                    <span>{imageUploadError}</span>
                  </div>
                )}

                {newRequestImages.length > 0 ? (
                  <div className="brgy-create-img-grid">
                    {newRequestImages.map((img) => (
                      <div key={img.id} className="brgy-create-img-card">
                        <div
                          className="brgy-create-img-thumb-wrap"
                          onClick={() =>
                            setLightboxImage({
                              url: img.previewUrl,
                              name: img.file.name,
                              description: img.description,
                            })
                          }
                          title="Click to view full image"
                        >
                          <img src={img.previewUrl} alt={img.file.name} />
                          <span className="brgy-create-img-view-badge">
                            <ZoomIn size={13} /> View
                          </span>
                        </div>
                        <div className="brgy-create-img-footer">
                          <input
                            type="text"
                            className="brgy-evidence-desc-input"
                            value={img.description}
                            onChange={(e) => handleCreateImageCaption(img.id, e.target.value)}
                            placeholder="Photo caption (optional)..."
                            disabled={saving}
                          />
                          <div className="brgy-create-img-actions">
                            <button
                              type="button"
                              className="brgy-action-btn view"
                              onClick={() =>
                                setLightboxImage({
                                  url: img.previewUrl,
                                  name: img.file.name,
                                  description: img.description,
                                })
                              }
                            >
                              <Eye size={12} />
                              <span>View</span>
                            </button>
                            <button
                              type="button"
                              className="brgy-evidence-remove"
                              onClick={() => handleRemoveCreateImage(img.id)}
                              disabled={saving}
                              title="Remove image"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    className="brgy-create-upload-drop"
                    onClick={() => !saving && createImageInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !saving) {
                        e.preventDefault()
                        createImageInputRef.current?.click()
                      }
                    }}
                  >
                    <Upload size={18} className="text-bright-blue" />
                    <span>Click to upload photos of the affected house or calamity area (JPG, PNG — max 10 MB)</span>
                  </div>
                )}

                {createUploadProgress && (
                  <div className="brgy-upload-progress">
                    <div className="brgy-upload-progress-text">
                      <Loader2 size={14} className="spin-icon" />
                      <span>
                        Uploading image {createUploadProgress.current} of {createUploadProgress.total} ({createUploadProgress.pct}%)...
                      </span>
                    </div>
                    <div className="brgy-upload-bar">
                      <div
                        className="brgy-upload-bar-fill"
                        style={{ width: `${createUploadProgress.pct}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Disaster Incident Type */}
              <div className="requests-form-field" style={{ marginBottom: '16px' }}>
                <label htmlFor="rr-disaster-type">Disaster Incident (Type of Calamity)</label>
                <select
                  id="rr-disaster-type"
                  className="requests-form-select"
                  value={form.disasterType || 'Typhoon'}
                  onChange={(e) => setForm((f) => ({ ...f, disasterType: e.target.value }))}
                  disabled={saving}
                >
                  {DISASTER_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </div>

              {/* Head of Family & Family Members */}
              <div className="requests-form-grid">
                <div className="requests-form-field">
                  <label htmlFor="rr-name">Name of Person / Family Representative</label>
                  <input
                    id="rr-name"
                    type="text"
                    className={nameInvalid ? 'requests-field-invalid' : ''}
                    placeholder="e.g. Juan Dela Cruz"
                    value={form.requesterName}
                    onChange={(e) => setForm((f) => ({ ...f, requesterName: e.target.value }))}
                    disabled={saving}
                  />
                  {nameInvalid && (
                    <span className="requests-field-error-text">Please enter the representative name</span>
                  )}
                </div>
                <div className="requests-form-field">
                  <label htmlFor="rr-family">Number of Family Members</label>
                  <input
                    id="rr-family"
                    type="number"
                    min="1"
                    className={familyInvalid ? 'requests-field-invalid' : ''}
                    placeholder="e.g. 5"
                    value={form.familyMembers}
                    onChange={(e) => setForm((f) => ({ ...f, familyMembers: e.target.value }))}
                    disabled={saving}
                  />
                  {familyInvalid && (
                    <span className="requests-field-error-text">Please enter number of members</span>
                  )}
                </div>
              </div>

              {/* Representative Demographic Details */}
              <div className="requests-subform-section">
                <div className="requests-subform-title">
                  <span>Representative Details (Head of Family)</span>
                </div>
                <div className="requests-form-grid-3">
                  <div className="requests-form-field">
                    <label htmlFor="rr-dob">Date of Birth</label>
                    <input
                      id="rr-dob"
                      type="date"
                      value={form.repBirthDate}
                      onChange={(e) => handleBirthDateChange(e.target.value)}
                      disabled={saving}
                    />
                  </div>
                  <div className="requests-form-field">
                    <label htmlFor="rr-age">Age</label>
                    <input
                      id="rr-age"
                      type="number"
                      min="0"
                      max="130"
                      placeholder="e.g. 42"
                      value={form.repAge}
                      onChange={(e) => setForm((f) => ({ ...f, repAge: e.target.value }))}
                      disabled={saving}
                    />
                  </div>
                  <div className="requests-form-field">
                    <label htmlFor="rr-sex">Sex</label>
                    <select
                      id="rr-sex"
                      className="requests-form-select"
                      value={form.repSex}
                      onChange={(e) => setForm((f) => ({ ...f, repSex: e.target.value }))}
                      disabled={saving}
                    >
                      <option value="">Select Sex</option>
                      <option value="Male">Male</option>
                      <option value="Female">Female</option>
                    </select>
                  </div>
                </div>

                <div className="requests-form-grid-3">
                  <div className="requests-form-field">
                    <label htmlFor="rr-civil-status">Civil Status</label>
                    <select
                      id="rr-civil-status"
                      className="requests-form-select"
                      value={form.repCivilStatus}
                      onChange={(e) => setForm((f) => ({ ...f, repCivilStatus: e.target.value }))}
                      disabled={saving}
                    >
                      <option value="">Select Civil Status</option>
                      {CIVIL_STATUS_OPTIONS.map((st) => (
                        <option key={st} value={st}>{st}</option>
                      ))}
                    </select>
                  </div>
                  <div className="requests-form-field">
                    <label htmlFor="rr-occupation">Occupation</label>
                    <input
                      id="rr-occupation"
                      type="text"
                      placeholder="e.g. Fisherman, Farmer"
                      value={form.repOccupation}
                      onChange={(e) => setForm((f) => ({ ...f, repOccupation: e.target.value }))}
                      disabled={saving}
                    />
                  </div>
                  <div className="requests-form-field">
                    <label htmlFor="rr-income">Monthly Family Net Income</label>
                    <input
                      id="rr-income"
                      type="text"
                      placeholder="e.g. ₱5,000"
                      value={form.repMonthlyIncome}
                      onChange={(e) => setForm((f) => ({ ...f, repMonthlyIncome: e.target.value }))}
                      disabled={saving}
                    />
                  </div>
                </div>
              </div>

              {/* Household Number (Unique per Family & Duplicate Detection) */}
              <div className="requests-form-field">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <label htmlFor="rr-household" style={{ margin: 0 }}>
                    Household Number
                  </label>
                  {duplicateRequest && (
                    <span className="requests-duplicate-badge">
                      ⚠️ Duplicate Household Request Detected
                    </span>
                  )}
                </div>
                <input
                  id="rr-household"
                  type="text"
                  className={hhInvalid || duplicateRequest ? 'requests-field-invalid' : ''}
                  placeholder="e.g. HH-2026-0014"
                  value={form.householdNumber}
                  onChange={(e) => setForm((f) => ({ ...f, householdNumber: e.target.value }))}
                  disabled={saving}
                />
                {hhInvalid && !duplicateRequest && (
                  <span className="requests-field-error-text">Please enter the household number</span>
                )}
                {duplicateRequest && (
                  <div className="requests-duplicate-alert">
                    <div className="requests-duplicate-alert-header">
                      <AlertTriangle size={15} />
                      <span>This Family has an Existing Request ({duplicateRequest.requestId})</span>
                    </div>
                    <p>
                      Household Number <strong>{form.householdNumber}</strong> is already registered to{' '}
                      <strong>{duplicateRequest.requesterName || 'a family'}</strong> in{' '}
                      <strong>{duplicateRequest.location || duplicateRequest.barangay || 'City of Naga'}</strong>.
                    </p>
                    <div className="requests-duplicate-action-note">
                      <span>
                        ⚠️ <strong>Duplicate blocked in current relief operation:</strong> Review or edit the existing record (<strong>{duplicateRequest.requestId}</strong>) instead of creating a duplicate.
                      </span>
                      <button
                        type="button"
                        className="brgy-view-dup-btn"
                        onClick={() => {
                          setShowForm(false)
                          setDetailRequest(duplicateRequest)
                        }}
                      >
                        <Eye size={13} />
                        <span>View Existing Request</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Household Family Members List */}
              <div className="requests-subform-section requests-members-section">
                <div className="requests-subform-title" style={{ flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <Users size={14} />
                    <span>Family Members (Household Roster)</span>
                    {hasFamilyLimit ? (
                      <span
                        className={`vuln-counter-badge ${
                          isRosterExceeded
                            ? 'exceeded'
                            : isRosterIncomplete
                            ? 'incomplete'
                            : isRosterFull
                            ? 'full'
                            : 'neutral'
                        }`}
                        style={
                          isRosterExceeded
                            ? { background: '#fef2f2', color: '#b91c1c', borderColor: '#fca5a5' }
                            : isRosterIncomplete
                            ? { background: '#fffbeb', color: '#b45309', borderColor: '#fde68a' }
                            : isRosterFull
                            ? { background: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0' }
                            : {}
                        }
                      >
                        {isRosterExceeded
                          ? `⚠️ Exceeds limit (${currentRosterCount} / ${maxRosterMembers} max)`
                          : isRosterIncomplete
                          ? `⚠️ Roster Required (${currentRosterCount} / ${maxRosterMembers} added, Total: ${modalFamilyCount})`
                          : isRosterFull
                          ? `✓ Complete roster (${currentRosterCount} / ${maxRosterMembers} + 1 Head = ${modalFamilyCount})`
                          : `${currentRosterCount} / ${maxRosterMembers} added (Total: ${modalFamilyCount})`}
                      </span>
                    ) : (
                      <span style={{ fontSize: '11px', color: '#64748B', fontWeight: 'normal' }}>
                        (Enter family count above)
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="requests-add-member-btn"
                    onClick={handleAddFamilyMember}
                    disabled={saving || !hasFamilyLimit || modalFamilyCount <= 1 || isRosterFull}
                    title={
                      !hasFamilyLimit
                        ? 'Please enter Number of Family Members first'
                        : modalFamilyCount <= 1
                        ? 'Single person household (1 Head, no additional members)'
                        : isRosterFull
                        ? `Maximum limit reached (${maxRosterMembers} additional members for family of ${modalFamilyCount})`
                        : `Add a family member (${currentRosterCount}/${maxRosterMembers})`
                    }
                  >
                    <Plus size={13} />
                    <span>{isRosterFull ? 'Roster Full' : 'Add Member'}</span>
                  </button>
                </div>

                {(!form.familyMembersList || form.familyMembersList.length === 0) ? (
                  <div
                    className="requests-members-empty"
                    style={
                      hasFamilyLimit && modalFamilyCount > 1
                        ? { background: '#fffdf5', borderColor: '#fde68a' }
                        : {}
                    }
                  >
                    {!hasFamilyLimit ? (
                      <p>Please enter the <strong>Number of Family Members</strong> above to add household members.</p>
                    ) : modalFamilyCount === 1 ? (
                      <p>Single-member household (Head of family only). No additional household members needed.</p>
                    ) : (
                      <div>
                        <p style={{ color: '#b45309', fontWeight: 600, marginBottom: 4 }}>
                          ⚠️ Roster Required: Please add all <strong>{maxRosterMembers}</strong> additional family member{maxRosterMembers > 1 ? 's' : ''} to this household roster.
                        </p>
                        <p style={{ fontSize: '12px', color: '#64748B' }}>
                          Click <strong>+ Add Member</strong> to record names, relationship, age, and sex. You cannot create the relief request until all household members are added.
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {isRosterIncomplete && (
                      <div
                        style={{
                          marginBottom: 10,
                          padding: '8px 12px',
                          background: '#fffbeb',
                          border: '1px solid #fde68a',
                          borderRadius: '6px',
                          fontSize: '12px',
                          color: '#b45309',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                        <span>
                          Still need <strong>{maxRosterMembers - currentRosterCount}</strong> more member{maxRosterMembers - currentRosterCount > 1 ? 's' : ''} to complete the household roster ({currentRosterCount} / {maxRosterMembers} added).
                        </span>
                      </div>
                    )}
                    <div className="requests-members-list">
                    {form.familyMembersList.map((member, idx) => (
                      <div key={member.id || idx} className="requests-member-card">
                        <div className="requests-member-card-header">
                          <span className="requests-member-num">#{idx + 1} Family Member</span>
                          <button
                            type="button"
                            className="requests-member-remove-btn"
                            onClick={() => handleRemoveFamilyMember(idx)}
                            disabled={saving}
                            title="Remove this member"
                          >
                            <Trash2 size={12} />
                            <span>Remove</span>
                          </button>
                        </div>
                        <div className="requests-member-card-grid">
                          <div className="requests-form-field compact">
                            <label>Full Name</label>
                            <input
                              type="text"
                              placeholder="e.g. Maria Dela Cruz"
                              value={member.name}
                              onChange={(e) => handleUpdateFamilyMember(idx, 'name', e.target.value)}
                              disabled={saving}
                            />
                          </div>
                          <div className="requests-form-field compact">
                            <label>Relationship</label>
                            <select
                              className="requests-form-select"
                              value={member.relation}
                              onChange={(e) => handleUpdateFamilyMember(idx, 'relation', e.target.value)}
                              disabled={saving}
                            >
                              {RELATION_OPTIONS.map((rel) => (
                                <option key={rel} value={rel}>{rel}</option>
                              ))}
                            </select>
                          </div>
                          <div className="requests-form-field compact">
                            <label>Age</label>
                            <input
                              type="number"
                              min="0"
                              max="130"
                              placeholder="e.g. 14"
                              value={member.age}
                              onChange={(e) => handleUpdateFamilyMember(idx, 'age', e.target.value)}
                              disabled={saving}
                            />
                          </div>
                          <div className="requests-form-field compact">
                            <label>Sex</label>
                            <select
                              className="requests-form-select"
                              value={member.sex}
                              onChange={(e) => handleUpdateFamilyMember(idx, 'sex', e.target.value)}
                              disabled={saving}
                            >
                              <option value="Male">Male</option>
                              <option value="Female">Female</option>
                            </select>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
                )}
              </div>

              <div className="requests-form-field">
                <label htmlFor="rr-contact">Contact Number</label>
                <input
                  id="rr-contact"
                  type="tel"
                  className={contactInvalid ? 'requests-field-invalid' : ''}
                  placeholder="e.g. 0917-123-4567"
                  value={form.contactNumber}
                  onChange={(e) => setForm((f) => ({ ...f, contactNumber: e.target.value }))}
                  disabled={saving}
                />
                {contactInvalid && (
                  <span className="requests-field-error-text">Please provide a contact number</span>
                )}
              </div>

              {/* Barangay & Purok/Sitio */}
              <div className="requests-form-grid">
                <div className="requests-form-field">
                  <label htmlFor="rr-barangay">Barangay</label>
                  <select
                    id="rr-barangay"
                    className="requests-form-select"
                    value={form.barangay}
                    onChange={(e) => setForm((f) => ({ ...f, barangay: e.target.value }))}
                    disabled={saving}
                  >
                    <option value="">Select Barangay (or auto-detect from address)</option>
                    {ALL_NAGA_BARANGAYS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="requests-form-field">
                  <label htmlFor="rr-purok">Purok / Sitio</label>
                  <input
                    id="rr-purok"
                    type="text"
                    placeholder="e.g. Purok 3 / Sitio Sindulan"
                    value={form.purokSitio}
                    onChange={(e) => setForm((f) => ({ ...f, purokSitio: e.target.value }))}
                    disabled={saving}
                  />
                </div>
              </div>

              {/* Location / Address */}
              <div className="requests-form-field">
                <label htmlFor="rr-location">Location / Address</label>
                <div className="requests-location-row">
                  <LocationAutocomplete
                    id="rr-location"
                    value={form.location}
                    onChange={(v) =>
                      setForm((f) => {
                        const detected = !f.barangay ? detectBarangayFromText(v) : ''
                        return { ...f, location: v, ...(detected ? { barangay: detected } : {}) }
                      })
                    }
                    onCoordChange={(c) => setForm((f) => ({ ...f, lat: c.lat, lng: c.lng }))}
                    disabled={saving}
                    className={locationInvalid ? 'requests-field-invalid' : ''}
                    placeholder="e.g. Sitio Sindulan, Brgy. Tinaan, City of Naga"
                  />
                  <button
                    type="button"
                    className="requests-locate-btn"
                    onClick={detectLocation}
                    disabled={saving || locating}
                    title="Use my current GPS location"
                  >
                    {locating ? <Loader2 size={16} className="spin-icon" /> : <MapPin size={16} />}
                  </button>
                </div>
                {locationInvalid && (
                  <span className="requests-field-error-text">Please enter the location / address</span>
                )}
              </div>

              {/* Live Automatic Priority Preview Banner (Read-Only) */}
              {formPriorityPreview && (
                <div
                  className={`brgy-priority-banner ${
                    formPriorityPreview.priorityLevel === 'HIGH-RISK' ? 'is-high' : 'is-low'
                  }`}
                  style={{ marginBottom: 16 }}
                >
                  <div className="brgy-priority-banner-left">
                    {formPriorityPreview.priorityLevel === 'HIGH-RISK' ? (
                      <ShieldAlert size={18} className="text-red" />
                    ) : (
                      <ShieldCheck size={18} className="text-bright-blue" />
                    )}
                    <div>
                      <div className="brgy-priority-banner-title">
                        <span
                          className={`brgy-prio-badge ${
                            formPriorityPreview.priorityLevel === 'HIGH-RISK' ? 'high-risk' : 'low-risk'
                          }`}
                        >
                          {formPriorityPreview.priorityLevel === 'HIGH-RISK'
                            ? 'HIGH-RISK PRIORITY'
                            : 'LOW-RISK PRIORITY'}
                        </span>
                        <span className="brgy-prio-readonly-tag">Auto-Assigned by Admin Rules</span>
                      </div>
                      <p className="brgy-priority-banner-desc">
                        {formPriorityPreview.priorityLevel === 'HIGH-RISK'
                          ? `Matches active High-Risk Area "${formPriorityPreview.matchedHighRiskArea?.areaName}" (${formPriorityPreview.matchedHighRiskArea?.riskLevel} Risk). Admin will be alerted automatically.`
                          : 'Not currently in a registered active High-Risk Area. Priority is determined automatically upon submission.'}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Most Needed Relief Items (Multiple Choice) */}
              <div className="requests-form-field">
                <label>
                  Most Needed Relief Items
                  <span style={{ fontSize: '12px', fontWeight: 'normal', color: '#64748B', marginLeft: '6px' }}>
                    (Choose all that apply)
                  </span>
                </label>
                <div className={`requests-needs-multiselect ${needsInvalid ? 'requests-multiselect-invalid' : ''}`}>
                  {PRIMARY_NEED_OPTIONS.map((opt) => {
                    const isSelected = (form.primaryNeeds || []).includes(opt)
                    return (
                      <button
                        key={opt}
                        type="button"
                        className={`requests-need-btn ${isSelected ? 'active' : ''}`}
                        onClick={() => togglePrimaryNeed(opt)}
                        disabled={saving}
                      >
                        <span className="need-btn-check">{isSelected ? '✓' : '+'}</span>
                        <span>{opt}</span>
                      </button>
                    )
                  })}
                </div>
                {needsInvalid && (
                  <span className="requests-field-error-text">Please choose at least one relief item</span>
                )}
              </div>

              {/* PWD Assistive Device */}
              <div className="requests-form-field">
                <label htmlFor="rr-assistive">PWD Assistive Device</label>
                <select
                  id="rr-assistive"
                  className="requests-form-select"
                  value={form.assistiveDevice}
                  onChange={(e) => setForm((f) => ({ ...f, assistiveDevice: e.target.value }))}
                  disabled={saving}
                >
                  <option value="">None / Not needed</option>
                  {ASSISTIVE_DEVICE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </select>
              </div>

              {/* Housing & Damage Classification */}
              <div className="requests-form-grid">
                <div className="requests-form-field">
                  <label htmlFor="rr-ownership">House Ownership</label>
                  <select
                    id="rr-ownership"
                    className="requests-form-select"
                    value={form.houseOwnership}
                    onChange={(e) => setForm((f) => ({ ...f, houseOwnership: e.target.value }))}
                    disabled={saving}
                  >
                    {HOUSE_OWNERSHIP_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </select>
                </div>
                <div className="requests-form-field">
                  <label htmlFor="rr-damage">Shelter Damage Classification</label>
                  <select
                    id="rr-damage"
                    className="requests-form-select"
                    value={form.shelterDamage}
                    onChange={(e) => setForm((f) => ({ ...f, shelterDamage: e.target.value }))}
                    disabled={saving}
                  >
                    {SHELTER_DAMAGE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 4Ps Beneficiary & Evacuation Center */}
              <div className="requests-form-grid" style={{ alignItems: 'center' }}>
                <div className="requests-form-field">
                  <label>Special Classification</label>
                  <label className="requests-checkbox" style={{ marginTop: '8px' }}>
                    <input
                      type="checkbox"
                      checked={form.is4PsBeneficiary}
                      onChange={(e) => setForm((f) => ({ ...f, is4PsBeneficiary: e.target.checked }))}
                      disabled={saving}
                    />
                    <span>4Ps Beneficiary (Pantawid Pamilya)</span>
                  </label>
                </div>
                <div className="requests-form-field">
                  <label>Evacuation Center in Barangay?</label>
                  <div className="requests-radio-group">
                    <label className="requests-radio">
                      <input
                        type="radio"
                        name="form-evac"
                        checked={form.hasEvacuationCenter === true}
                        onChange={() => setForm((f) => ({ ...f, hasEvacuationCenter: true }))}
                        disabled={saving}
                      />
                      <span>Yes, inside center</span>
                    </label>
                    <label className="requests-radio">
                      <input
                        type="radio"
                        name="form-evac"
                        checked={form.hasEvacuationCenter === false}
                        onChange={() => setForm((f) => ({ ...f, hasEvacuationCenter: false }))}
                        disabled={saving}
                      />
                      <span>No, at home</span>
                    </label>
                  </div>
                </div>
              </div>

              <div className="requests-section-header-row">
                <div className="requests-section-label">Affected Vulnerable Groups</div>
                {hasFamilyLimit && (
                  <span className={`vuln-counter-badge ${isFormExceeded ? 'exceeded' : 'neutral'}`}>
                    {isFormExceeded
                      ? `⚠️ Exceeds limit (${totalVulnCount} / ${modalFamilyCount})`
                      : `${totalVulnCount} / ${modalFamilyCount} allocated`}
                  </span>
                )}
              </div>

              <div className="requests-category-grid">
                {Object.entries(CATEGORY_META).map(([key, meta]) => {
                  const Icon = meta.icon
                  const catCount = parseInt(form.categories[key]?.count, 10) || 0
                  const isIndividualExceeded = hasFamilyLimit && catCount > modalFamilyCount
                  const isCardExceeded = isIndividualExceeded || (isTotalExceeded && catCount > 0)
                  return (
                    <div key={key} className={`requests-category-card ${key}`}>
                      <div className="requests-category-card-header">
                        <Icon size={16} />
                        <span>{meta.label}</span>
                      </div>
                      <div className="requests-category-card-fields">
                        <div className="requests-form-field compact">
                          <label htmlFor={`fc-${key}`}>
                            Count
                            {hasFamilyLimit && (
                              <span style={{ fontSize: '11px', color: isCardExceeded ? '#DC2626' : '#718096', marginLeft: '6px', fontWeight: 'normal' }}>
                                (Max {modalFamilyCount})
                              </span>
                            )}
                          </label>
                          <input
                            id={`fc-${key}`}
                            type="number"
                            min="0"
                            max={hasFamilyLimit ? modalFamilyCount : undefined}
                            className={isCardExceeded ? 'input-exceeded' : ''}
                            placeholder="0"
                            value={form.categories[key].count}
                            onChange={(e) =>
                              setForm((f) => ({
                                ...f,
                                categories: {
                                  ...f.categories,
                                  [key]: { ...f.categories[key], count: e.target.value },
                                },
                              }))
                            }
                            disabled={saving}
                          />
                          {isIndividualExceeded && (
                            <span className="requests-count-error">
                              Exceeds family limit of {modalFamilyCount}
                            </span>
                          )}
                          {!isIndividualExceeded && isTotalExceeded && catCount > 0 && (
                            <span className="requests-count-error">
                              Total count ({totalVulnCount}) exceeds limit ({modalFamilyCount})
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="requests-form-field">
                <label htmlFor="rr-notes">Additional Situation Notes (Optional)</label>
                <textarea
                  id="rr-notes"
                  placeholder="Provide any additional emergency or relief details..."
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  disabled={saving}
                />
              </div>

              {isRosterIncomplete && (
                <div
                  style={{
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    borderRadius: '8px',
                    padding: '10px 14px',
                    marginBottom: '14px',
                    fontSize: '12.5px',
                    color: '#b45309',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    lineHeight: '1.4',
                  }}
                >
                  <AlertTriangle size={16} style={{ flexShrink: 0 }} />
                  <span>
                    <strong>Cannot create request:</strong> You specified <strong>{modalFamilyCount}</strong> family members, but{' '}
                    <strong>{maxRosterMembers - currentRosterCount}</strong> additional household member{maxRosterMembers - currentRosterCount > 1 ? 's are' : ' is'} still missing from the roster ({currentRosterCount} / {maxRosterMembers} added). Please click <strong>+ Add Member</strong> above to complete the roster before creating the request.
                  </span>
                </div>
              )}

              {hasIncompleteMemberNames && !isRosterIncomplete && (
                <div
                  style={{
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    borderRadius: '8px',
                    padding: '10px 14px',
                    marginBottom: '14px',
                    fontSize: '12.5px',
                    color: '#b45309',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    lineHeight: '1.4',
                  }}
                >
                  <AlertTriangle size={16} style={{ flexShrink: 0 }} />
                  <span>
                    <strong>Cannot create request:</strong> Please provide the full name for every member listed in the household roster.
                  </span>
                </div>
              )}

              <div className="requests-modal-actions">
                <button type="button" className="requests-btn-secondary" onClick={() => setShowForm(false)} disabled={saving}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="requests-btn-primary"
                  disabled={isSubmitDisabled}
                  title={
                    isRosterIncomplete
                      ? `Household roster incomplete: Please add all ${maxRosterMembers} additional family members (${currentRosterCount}/${maxRosterMembers} added)`
                      : hasIncompleteMemberNames
                      ? 'Please enter the full name for all members in the roster'
                      : isFormExceeded
                      ? `Counts exceed family members limit (${modalFamilyCount})`
                      : ''
                  }
                >
                  <Plus size={16} />
                  <span>{saving ? 'Creating Request...' : 'Create Relief Request'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {editingRequest && (
        <EditRequestModal
          request={editingRequest}
          allRequests={evaluatedRequests}
          highRiskAreas={highRiskAreas}
          priorityCriteria={priorityCriteria}
          currentUser={currentActor}
          onClose={() => setEditingRequest(null)}
          onSaved={(msg) => {
            setEditingRequest(null)
            showToast(msg)
          }}
          onViewDuplicate={(dup) => {
            setEditingRequest(null)
            setDetailRequest(dup)
          }}
        />
      )}
      {lightboxImage && (
        <div className="brgy-lightbox-overlay" onClick={() => setLightboxImage(null)}>
          <div className="brgy-lightbox-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="brgy-lightbox-header">
              <div className="brgy-lightbox-title">
                <ImageIcon size={17} />
                <span>{lightboxImage.name || 'Uploaded Image'}</span>
              </div>
              <div className="brgy-lightbox-actions">
                <a
                  href={lightboxImage.url && !lightboxImage.url.startsWith('data:') ? lightboxImage.url : '#'}
                  target="_blank"
                  rel="noreferrer"
                  className="brgy-action-btn view"
                  onClick={(e) => {
                    if (lightboxImage.url?.startsWith('data:')) {
                      e.preventDefault()
                      openEvidenceFile(lightboxImage.url)
                    }
                  }}
                >
                  <ExternalLink size={13} />
                  <span>Open Original</span>
                </a>
                <button
                  type="button"
                  className="requests-detail-close"
                  onClick={() => setLightboxImage(null)}
                  aria-label="Close image viewer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="brgy-lightbox-body">
              <img src={lightboxImage.url} alt={lightboxImage.name || 'Uploaded evidence'} />
            </div>
            {lightboxImage.description && (
              <div className="brgy-lightbox-caption">{lightboxImage.description}</div>
            )}
          </div>
        </div>
      )}
    </DashboardLayout>
  )
}
