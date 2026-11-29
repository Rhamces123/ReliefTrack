const NAGA_BARANGAYS_LIST = [
  'Alpaco',
  'Bairan',
  'Balirong',
  'Cabungahan',
  'Cantao-an',
  'Central Poblacion',
  'Cogon',
  'Colon',
  'East Poblacion',
  'Inayagan',
  'Inoburan',
  'Jaguimit',
  'Lanas',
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
  'West Poblacion',
]

export const DEFAULT_PRIORITY_CRITERIA = {
  highRiskAreaWeight: 50,
  highRiskAreaEnabled: true,
  totallyDamagedWeight: 30,
  totallyDamagedEnabled: true,
  partiallyDamagedWeight: 15,
  partiallyDamagedEnabled: true,
  vulnerableMembersWeight: 15,
  vulnerableMembersEnabled: true,
  is4PsBeneficiaryWeight: 10,
  is4PsBeneficiaryEnabled: true,
  informalSettlerWeight: 5,
  informalSettlerEnabled: true,
  largeHouseholdWeight: 5,
  largeHouseholdEnabled: true,
  largeHouseholdThreshold: 5,
  activeReliefOperationId: 'OP-DEFAULT',
  activeReliefOperationName: 'Current Relief Operation',
}

export const RISK_LEVEL_RANK = {
  Critical: 3,
  High: 2,
  Elevated: 1,
}

export function normalizeText(value) {
  if (!value || typeof value !== 'string') return ''
  return value
    .toLowerCase()
    .replace(/\b(brgy\.?|barangay|purok|prk\.?|sitio|st\.?)\b/gi, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeHouseholdNumber(value) {
  if (!value || typeof value !== 'string') return ''
  return value.trim().toUpperCase().replace(/\s+/g, '')
}

export function extractBarangay(request) {
  if (request?.barangay && request.barangay.trim()) {
    return request.barangay.trim()
  }
  const loc = (request?.location || '').toLowerCase()
  if (!loc) return '—'
  for (const b of NAGA_BARANGAYS_LIST) {
    if (loc.includes(b.toLowerCase())) {
      return b
    }
  }
  return '—'
}

export function extractPurokSitio(request) {
  if (request?.purokSitio && request.purokSitio.trim()) {
    return request.purokSitio.trim()
  }
  const loc = request?.location || ''
  if (!loc) return '—'
  const match = loc.match(/\b((?:purok|prk\.?|sitio|zone)\s+[a-z0-9][a-z0-9\s-]{0,24})/i)
  if (match && match[1]) {
    return match[1].split(',')[0].trim()
  }
  return '—'
}

export function getDamageClassification(shelterDamage) {
  const raw = (shelterDamage || '').toLowerCase().trim()
  if (raw === 'totally-damaged' || raw === 'totally damaged') {
    return { code: 'totally-damaged', label: 'Totally Damaged', badgeClass: 'damage-total' }
  }
  if (raw === 'partially-damaged' || raw === 'partially damaged') {
    return { code: 'partially-damaged', label: 'Partially Damaged', badgeClass: 'damage-partial' }
  }
  return { code: 'none', label: 'Not Damaged', badgeClass: 'damage-none' }
}

/**
 * Matches a relief request against all Active high-risk areas.
 * Returns the highest-risk matching area or null.
 */
export function matchHighRiskArea(request, highRiskAreas = []) {
  if (!request || !Array.isArray(highRiskAreas) || highRiskAreas.length === 0) {
    return null
  }

  const activeAreas = highRiskAreas.filter((a) => (a.status || 'Active') === 'Active')
  if (activeAreas.length === 0) return null

  const reqBarangayNorm = normalizeText(extractBarangay(request))
  const reqPurokNorm = normalizeText(extractPurokSitio(request))
  const reqLocationNorm = normalizeText(request.location || '')
  const reqCombinedNorm = `${reqBarangayNorm} ${reqPurokNorm} ${reqLocationNorm}`.trim()

  if (!reqCombinedNorm) return null

  const matches = []

  for (const area of activeAreas) {
    const areaBarangayNorm = normalizeText(area.barangay || '')
    const areaPurokNorm = normalizeText(area.purokSitio || '')
    const areaNameNorm = normalizeText(area.areaName || '')

    if (!areaBarangayNorm && !areaPurokNorm && !areaNameNorm) continue

    const barangayMatches =
      !!areaBarangayNorm &&
      (reqBarangayNorm === areaBarangayNorm ||
        reqBarangayNorm.includes(areaBarangayNorm) ||
        reqLocationNorm.includes(areaBarangayNorm))

    const purokMatches =
      !!areaPurokNorm &&
      (reqPurokNorm === areaPurokNorm ||
        reqPurokNorm.includes(areaPurokNorm) ||
        reqLocationNorm.includes(areaPurokNorm))

    const areaNameMatches = !!areaNameNorm && reqLocationNorm.includes(areaNameNorm)

    let isMatch = false
    if (areaBarangayNorm && areaPurokNorm) {
      // Specific Purok/Sitio inside a Barangay
      isMatch = barangayMatches && (purokMatches || areaNameMatches)
    } else if (areaBarangayNorm) {
      // Entire Barangay registered as high-risk
      isMatch = barangayMatches || areaNameMatches
    } else if (areaPurokNorm) {
      isMatch = purokMatches || areaNameMatches
    } else if (areaNameNorm) {
      isMatch = areaNameMatches
    }

    if (isMatch) {
      matches.push(area)
    }
  }

  if (matches.length === 0) return null

  matches.sort((a, b) => {
    const rankDiff = (RISK_LEVEL_RANK[b.riskLevel] || 0) - (RISK_LEVEL_RANK[a.riskLevel] || 0)
    if (rankDiff !== 0) return rankDiff
    // Prefer more specific Purok/Sitio match over whole-barangay match
    const aSpec = a.purokSitio ? 1 : 0
    const bSpec = b.purokSitio ? 1 : 0
    return bSpec - aSpec
  })

  const best = matches[0]
  return {
    docId: best.docId || best.id || '',
    areaName: best.areaName || '',
    barangay: best.barangay || '',
    purokSitio: best.purokSitio || '',
    riskLevel: best.riskLevel || 'High',
  }
}

/**
 * Automatically evaluates a relief request using active High-Risk Areas and configured Priority Assessment Criteria.
 * High-risk locations ALWAYS receive 'HIGH-RISK' classification and highest priority ranking.
 */
export function evaluateRequestPriority(request, highRiskAreas = [], rawCriteria = {}) {
  const criteria = { ...DEFAULT_PRIORITY_CRITERIA, ...(rawCriteria || {}) }
  const matchedArea = matchHighRiskArea(request, highRiskAreas)
  const reasons = []
  let score = 0

  // 1. High-Risk Area Location (Primary Classification Factor)
  const isHighRisk = !!matchedArea
  if (isHighRisk) {
    const weight = Math.max(1, Number(criteria.highRiskAreaWeight) || DEFAULT_PRIORITY_CRITERIA.highRiskAreaWeight)
    score += weight
    const locParts = [
      matchedArea.areaName,
      matchedArea.barangay ? `Brgy. ${matchedArea.barangay}` : '',
      matchedArea.purokSitio || '',
    ]
      .filter(Boolean)
      .join(', ')
    reasons.push(
      `Household located in registered High-Risk Area (${locParts} — ${matchedArea.riskLevel} Risk) [+${weight} pts]`
    )
  } else {
    reasons.push('Household is not located in any registered active High-Risk Area (Low-Risk Location)')
  }

  // 2. Damage Classification (existing shelterDamage field)
  const damage = getDamageClassification(request?.shelterDamage)
  if (damage.code === 'totally-damaged' && criteria.totallyDamagedEnabled) {
    const w = Math.max(0, Number(criteria.totallyDamagedWeight) || 0)
    score += w
    reasons.push(`Shelter classified as Totally Damaged [+${w} pts]`)
  } else if (damage.code === 'partially-damaged' && criteria.partiallyDamagedEnabled) {
    const w = Math.max(0, Number(criteria.partiallyDamagedWeight) || 0)
    score += w
    reasons.push(`Shelter classified as Partially Damaged [+${w} pts]`)
  }

  // 3. Vulnerable Household Members (existing categories object)
  if (criteria.vulnerableMembersEnabled && request?.categories) {
    const vulnerableParts = []
    if (Number(request.categories.pwd?.count) > 0) {
      vulnerableParts.push(`${request.categories.pwd.count} PWD`)
    }
    if (Number(request.categories.pregnantWomen?.count) > 0) {
      vulnerableParts.push(`${request.categories.pregnantWomen.count} Pregnant`)
    }
    if (Number(request.categories.elders?.count) > 0) {
      vulnerableParts.push(`${request.categories.elders.count} Elderly`)
    }
    if (Number(request.categories.childrenBelow7?.count) > 0) {
      vulnerableParts.push(`${request.categories.childrenBelow7.count} Children ≤7`)
    }
    if (vulnerableParts.length > 0) {
      const w = Math.max(0, Number(criteria.vulnerableMembersWeight) || 0)
      score += w
      reasons.push(`Vulnerable household members present: ${vulnerableParts.join(', ')} [+${w} pts]`)
    }
  }

  // 4. 4Ps Beneficiary (existing is4PsBeneficiary field)
  if (criteria.is4PsBeneficiaryEnabled && request?.is4PsBeneficiary) {
    const w = Math.max(0, Number(criteria.is4PsBeneficiaryWeight) || 0)
    score += w
    reasons.push(`Registered 4Ps Beneficiary household [+${w} pts]`)
  }

  // 5. House Ownership — Informal Settler (existing houseOwnership field)
  if (
    criteria.informalSettlerEnabled &&
    (request?.houseOwnership || '').toLowerCase() === 'informal-settler'
  ) {
    const w = Math.max(0, Number(criteria.informalSettlerWeight) || 0)
    score += w
    reasons.push(`Informal settler household classification [+${w} pts]`)
  }

  // 6. Large Household Size (existing familyMembers field)
  const threshold = Math.max(1, Number(criteria.largeHouseholdThreshold) || 5)
  const memberCount = Number(request?.familyMembers) || 0
  if (criteria.largeHouseholdEnabled && memberCount >= threshold) {
    const w = Math.max(0, Number(criteria.largeHouseholdWeight) || 0)
    score += w
    reasons.push(`Large household size (${memberCount} members, ≥ ${threshold}) [+${w} pts]`)
  }

  return {
    priorityLevel: isHighRisk ? 'HIGH-RISK' : 'LOW-RISK',
    priorityScore: score,
    priorityReasons: reasons,
    matchedHighRiskArea: matchedArea,
  }
}

/**
 * Sorts requests so HIGH-RISK PRIORITY always appears first,
 * then by highest priorityScore, then by newest createdAt.
 */
export function sortRequestsByPriority(requests = []) {
  return [...requests].sort((a, b) => {
    const aHigh = a.priorityLevel === 'HIGH-RISK' ? 1 : 0
    const bHigh = b.priorityLevel === 'HIGH-RISK' ? 1 : 0
    if (aHigh !== bHigh) return bHigh - aHigh

    const scoreDiff = (Number(b.priorityScore) || 0) - (Number(a.priorityScore) || 0)
    if (scoreDiff !== 0) return scoreDiff

    const aMs = a.createdAt?.getTime ? a.createdAt.getTime() : new Date(a.createdAt || 0).getTime()
    const bMs = b.createdAt?.getTime ? b.createdAt.getTime() : new Date(b.createdAt || 0).getTime()
    return (isNaN(bMs) ? 0 : bMs) - (isNaN(aMs) ? 0 : aMs)
  })
}

/**
 * Returns the relief operation key for a request to scope duplicate detection per relief operation.
 */
export function getRequestOperationKey(request, fallbackOperationId = 'OP-DEFAULT') {
  if (request?.reliefOperationId && String(request.reliefOperationId).trim()) {
    return String(request.reliefOperationId).trim()
  }
  if (request?.disasterType && String(request.disasterType).trim()) {
    return `DISASTER:${String(request.disasterType).trim().toLowerCase()}`
  }
  return fallbackOperationId
}

/**
 * Finds duplicate household numbers within the same relief operation (ignoring rejected requests).
 * Returns a Map of normalizedHouseholdNumber -> array of matching requests (only where count > 1).
 */
export function findDuplicateHouseholdGroups(requests = [], fallbackOperationId = 'OP-DEFAULT') {
  const groups = new Map()
  for (const req of requests) {
    if (req.status === 'rejected') continue
    const hhNorm = normalizeHouseholdNumber(req.householdNumber)
    if (!hhNorm) continue
    const opKey = getRequestOperationKey(req, fallbackOperationId)
    const compositeKey = `${opKey}::${hhNorm}`
    if (!groups.has(compositeKey)) {
      groups.set(compositeKey, [])
    }
    groups.get(compositeKey).push(req)
  }

  const duplicates = []
  for (const [key, items] of groups.entries()) {
    if (items.length > 1) {
      const [operationKey, householdNumber] = key.split('::')
      duplicates.push({
        key,
        operationKey,
        householdNumber,
        requests: items,
      })
    }
  }
  return duplicates
}
