import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  User,
  Mail,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  Loader2,
  CheckCircle2,
} from 'lucide-react'
import nagaLogo from '../assets/naga-logo.jpg'
import { signUpWithEmail, signOutUser } from '../firebase/auth'
import { createUserProfile, updateUserProfile } from '../firebase/users'
import { getAuthErrorMessage } from '../utils/authErrors'
import { getBrowserLocation } from '../utils/getBrowserLocation'
import { validatePassword, getPasswordValidationState } from '../utils/passwordValidator'
import { validateGmail } from '../utils/emailValidator'
import '../styles/Login.css'

export default function SignUp() {
  const navigate = useNavigate()
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [emailTouched, setEmailTouched] = useState(false)
  const [emailCustomError, setEmailCustomError] = useState('')
  const [checkingEmail, setCheckingEmail] = useState(false)
  const [emailExistenceVerified, setEmailExistenceVerified] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [successModal, setSuccessModal] = useState(false)
  const [registeredEmail, setRegisteredEmail] = useState('')

  const pwRules = getPasswordValidationState(password)
  const gmailError = validateGmail(email)
  const hasEmailError = emailTouched && (Boolean(emailCustomError) || (email.trim().length > 0 && Boolean(gmailError)))
  const displayEmailError = emailCustomError || (emailTouched && email.trim().length > 0 ? gmailError : '')

  const checkGmailExistenceLive = async (targetEmail) => {
    const clean = (targetEmail || '').trim().toLowerCase()
    if (!clean.endsWith('@gmail.com')) return false

    const formatErr = validateGmail(clean)
    if (formatErr) {
      setEmailTouched(true)
      setEmailCustomError(formatErr)
      setEmailExistenceVerified(false)
      return false
    }

    setCheckingEmail(true)
    try {
      const res = await fetch('/api/check-gmail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: clean }),
      })
      if (res.ok) {
        const data = await res.json()
        if (data.exists === false) {
          setEmailTouched(true)
          setEmailCustomError(data.error || 'This Gmail address does not exist on Google.')
          setEmailExistenceVerified(false)
          return false
        } else if (data.exists === true) {
          setEmailCustomError('')
          setEmailExistenceVerified(true)
          return true
        }
      }
    } catch {
      // Network/offline fallback
    } finally {
      setCheckingEmail(false)
    }
    return true
  }

  const handleSignUp = async (e) => {
    e.preventDefault()
    setError('')

    const gmailErr = validateGmail(email)
    if (gmailErr) {
      setEmailTouched(true)
      setEmailCustomError(gmailErr)
      setError(gmailErr)
      return
    }

    // Verify existence on Google
    const isRealGmail = await checkGmailExistenceLive(email)
    if (isRealGmail === false) {
      setError('This Gmail address does not exist on Google. Please enter an active Gmail.')
      return
    }

    const pwError = validatePassword(password)
    if (pwError) {
      setError(pwError)
      return
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }

    setLoading(true)
    try {
      try {
        sessionStorage.setItem('relieftrack_new_signup', 'true')
        sessionStorage.setItem('relieftrack_signup_success', 'true')
      } catch {
        // non-fatal
      }
      const user = await signUpWithEmail(email, password, displayName.trim() || undefined)
      const adminEmail = import.meta.env.VITE_ADMIN_EMAIL
      const role = adminEmail && user.email === adminEmail ? 'Admin' : 'Member'
      await createUserProfile(user.uid, {
        email: user.email,
        displayName: displayName.trim() || user.displayName || '',
        role,
        status: 'Active',
        isOnline: false,
      })
      try {
        const loc = await getBrowserLocation()
        if (loc) await updateUserProfile(user.uid, { location: loc })
      } catch {
        // Location lookup failure is non-fatal
      }

      setRegisteredEmail(user.email || email)
      await signOutUser()
      setSuccessModal(true)
    } catch (err) {
      try {
        sessionStorage.removeItem('relieftrack_signup_success')
      } catch {}
      if (err?.code === 'auth/email-already-in-use') {
        setEmailTouched(true)
        setEmailCustomError('This Gmail address is already registered.')
      } else if (err?.code === 'auth/invalid-email') {
        setEmailTouched(true)
        setEmailCustomError('This Gmail address does not exist or is invalid.')
      }
      const message = getAuthErrorMessage(err, 'Sign up failed. Please try again.')
      if (message) setError(message)
    } finally {
      setLoading(false)
    }
  }

  const handleSuccessOk = () => {
    try {
      sessionStorage.removeItem('relieftrack_signup_success')
    } catch {}
    navigate('/login', { replace: true, state: { email: registeredEmail } })
  }

  return (
    <div className="login-split-page">
      <div className="login-split-container">
        {/* =========================================================
            LEFT SECTION: SIGN UP FORM (~46% width)
            ========================================================= */}
        <section className="login-form-section signup-form-section" aria-label="Sign Up Form">
          <div className="login-form-inner">
            {/* Headings */}
            <div className="login-heading-group">
              <h1 className="login-welcome-title">Create Account</h1>
              <p className="login-welcome-subtitle">
                Sign up to get started with ReliefTrack.
              </p>
            </div>

            {/* Error Message */}
            {error && (
              <div className="login-error-alert" role="alert">
                <AlertCircle size={17} />
                <span>{error}</span>
              </div>
            )}

            {/* Form */}
            <form onSubmit={handleSignUp} noValidate={false}>
              {/* Full Name */}
              <div className="login-field-group">
                <label className="login-field-label" htmlFor="signup-name">
                  Full Name
                </label>
                <div className="login-input-wrapper">
                  <User size={18} className="login-input-icon" />
                  <input
                    id="signup-name"
                    className="login-input"
                    type="text"
                    placeholder="Enter your full name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    disabled={loading}
                    autoComplete="name"
                  />
                </div>
              </div>

              {/* Email Input */}
              <div className="login-field-group">
                <label className="login-field-label" htmlFor="signup-email">
                  Email Address (Gmail only)
                </label>
                <div className="login-input-wrapper">
                  <Mail size={18} className="login-input-icon" />
                  <input
                    id="signup-email"
                    className={`login-input ${hasEmailError ? 'input-error' : ''} ${emailExistenceVerified ? 'input-success' : ''}`}
                    type="email"
                    placeholder="yourname@gmail.com"
                    value={email}
                    onChange={(e) => {
                      const val = e.target.value
                      setEmail(val)
                      setEmailCustomError('')
                      setEmailExistenceVerified(false)
                      if (val.includes('@') || emailTouched) {
                        setEmailTouched(true)
                      }
                    }}
                    onBlur={() => {
                      if (email.trim().length > 0) {
                        setEmailTouched(true)
                        checkGmailExistenceLive(email)
                      }
                    }}
                    required
                    disabled={loading || checkingEmail}
                    autoComplete="email"
                  />
                </div>
                {checkingEmail && (
                  <div className="login-field-info">
                    <span>⏳</span> Checking if Gmail exists on Google...
                  </div>
                )}
                {!checkingEmail && hasEmailError && (
                  <div className="login-field-error" role="alert">
                    <span>⚠</span> {displayEmailError}
                  </div>
                )}
                {!checkingEmail && emailExistenceVerified && (
                  <div className="login-field-success">
                    <span>✓</span> Real Gmail account verified
                  </div>
                )}
              </div>

              {/* Password */}
              <div className="login-field-group">
                <label className="login-field-label" htmlFor="signup-password">
                  Password
                </label>
                <div className="login-input-wrapper">
                  <Lock size={18} className="login-input-icon" />
                  <input
                    id="signup-password"
                    className="login-input"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Create a strong password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    disabled={loading}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="login-eye-btn"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>

                {/* Password Requirements Checklist */}
                <div className="login-password-rules" aria-live="polite">
                  <div className="login-password-rules-header">Password Requirements</div>
                  <div className={`login-rule-item ${pwRules.startsWithCapital ? 'valid' : ''}`}>
                    <span className="login-rule-icon">{pwRules.startsWithCapital ? '✓' : '•'}</span>
                    Starts with capital (A-Z)
                  </div>
                  <div className={`login-rule-item ${pwRules.hasMinLength ? 'valid' : ''}`}>
                    <span className="login-rule-icon">{pwRules.hasMinLength ? '✓' : '•'}</span>
                    At least 8 characters
                  </div>
                  <div className={`login-rule-item ${pwRules.hasNumber ? 'valid' : ''}`}>
                    <span className="login-rule-icon">{pwRules.hasNumber ? '✓' : '•'}</span>
                    At least one number (0-9)
                  </div>
                  <div className={`login-rule-item ${pwRules.hasSymbol ? 'valid' : ''}`}>
                    <span className="login-rule-icon">{pwRules.hasSymbol ? '✓' : '•'}</span>
                    At least one symbol (!@#$)
                  </div>
                </div>
              </div>

              {/* Confirm Password */}
              <div className="login-field-group">
                <label className="login-field-label" htmlFor="signup-confirm-password">
                  Confirm Password
                </label>
                <div className="login-input-wrapper">
                  <Lock size={18} className="login-input-icon" />
                  <input
                    id="signup-confirm-password"
                    className="login-input"
                    type={showConfirmPassword ? 'text' : 'password'}
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    disabled={loading}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="login-eye-btn"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                    tabIndex={-1}
                  >
                    {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              {/* Submit Button */}
              <button
                className="login-submit-button"
                type="submit"
                disabled={loading || checkingEmail}
              >
                {loading ? (
                  <>
                    <Loader2 size={18} className="login-spinner" />
                    <span>Creating account...</span>
                  </>
                ) : (
                  <span>Create Account</span>
                )}
              </button>
            </form>

            {/* Link back to Sign In */}
            <div className="login-signup-prompt">
              Already have an account?
              <Link to="/login" className="login-signup-link">
                Sign in
              </Link>
            </div>
          </div>

          {/* Privacy & Copyright Footer */}
          <footer className="login-form-footer">
            <span>&copy; 2026 ReliefTrack</span>
            <span>&bull;</span>
            <span>City of Naga, Cebu</span>
            <span>&bull;</span>
            <Link to="/home">Community Portal</Link>
          </footer>
        </section>

        {/* =========================================================
            RIGHT SECTION: BRANDING PANEL (~54% width)
            - Deep navy background (#103D68)
            - Geometric square-line patterns & glowing accents
            - Centered ReliefTrack original logo
            ========================================================= */}
        <section className="login-brand-section" aria-label="ReliefTrack Branding">
          {/* Ambient Lighting Glows */}
          <div className="brand-glow-radial brand-glow-top" />
          <div className="brand-glow-radial brand-glow-center" />
          <div className="brand-glow-radial brand-glow-bottom" />

          {/* Geometric Square-Line SVG Patterns */}
          <svg
            className="login-geometric-svg"
            viewBox="0 0 600 700"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden="true"
          >
            <defs>
              <pattern
                id="geoGridSignup"
                width="48"
                height="48"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 48 0 L 0 0 0 48"
                  fill="none"
                  stroke="rgba(57, 142, 240, 0.08)"
                  strokeWidth="1"
                />
                <circle cx="0" cy="0" r="1.5" fill="rgba(57, 142, 240, 0.28)" />
              </pattern>

              <linearGradient id="geoGlow1Signup" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#398EF0" stopOpacity="0.85" />
                <stop offset="50%" stopColor="#1678D0" stopOpacity="0.35" />
                <stop offset="100%" stopColor="#398EF0" stopOpacity="0.85" />
              </linearGradient>

              <linearGradient id="geoGlow2Signup" x1="100%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.75" />
                <stop offset="50%" stopColor="#103D68" stopOpacity="0.2" />
                <stop offset="100%" stopColor="#398EF0" stopOpacity="0.65" />
              </linearGradient>

              <filter id="neonBlurSignup" x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="4.5" result="blur1" />
                <feGaussianBlur stdDeviation="1.5" result="blur2" />
                <feMerge>
                  <feMergeNode in="blur1" />
                  <feMergeNode in="blur2" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            <rect width="600" height="700" fill="url(#geoGridSignup)" />

            <g stroke="rgba(57, 142, 240, 0.12)" strokeWidth="1.2">
              <line x1="-100" y1="80" x2="700" y2="480" />
              <line x1="-100" y1="200" x2="700" y2="600" />
              <line x1="-100" y1="320" x2="700" y2="720" />
              <line x1="700" y1="80" x2="-100" y2="480" />
              <line x1="700" y1="200" x2="-100" y2="600" />
              <line x1="700" y1="320" x2="-100" y2="720" />
            </g>

            {/* Concentric Geometric Diamond Squares around Center */}
            <rect
              x="235"
              y="170"
              width="130"
              height="130"
              rx="18"
              fill="none"
              stroke="rgba(57, 142, 240, 0.45)"
              strokeWidth="1.5"
              transform="rotate(45 300 235)"
            />

            <rect
              x="195"
              y="130"
              width="210"
              height="210"
              rx="28"
              fill="none"
              stroke="url(#geoGlow1Signup)"
              strokeWidth="2"
              filter="url(#neonBlurSignup)"
              className="geometric-pulse"
              transform="rotate(45 300 235)"
            />

            <rect
              x="155"
              y="90"
              width="290"
              height="290"
              rx="36"
              fill="none"
              stroke="rgba(57, 142, 240, 0.24)"
              strokeWidth="1.5"
              transform="rotate(45 300 235)"
            />

            <rect
              x="115"
              y="50"
              width="370"
              height="370"
              rx="46"
              fill="none"
              stroke="url(#geoGlow2Signup)"
              strokeWidth="1.8"
              filter="url(#neonBlurSignup)"
              className="geometric-pulse-delayed"
              transform="rotate(45 300 235)"
            />

            <rect
              x="75"
              y="10"
              width="450"
              height="450"
              rx="56"
              fill="none"
              stroke="rgba(57, 142, 240, 0.12)"
              strokeWidth="1.2"
              transform="rotate(45 300 235)"
            />

            <rect
              x="170"
              y="105"
              width="260"
              height="260"
              rx="24"
              fill="none"
              stroke="rgba(57, 142, 240, 0.16)"
              strokeWidth="1.2"
              strokeDasharray="6 6"
            />

            <rect
              x="120"
              y="55"
              width="360"
              height="360"
              rx="32"
              fill="none"
              stroke="rgba(57, 142, 240, 0.11)"
              strokeWidth="1.2"
              strokeDasharray="8 8"
            />

            <g fill="#398EF0">
              <circle cx="300" cy="51" r="3.5" filter="url(#neonBlurSignup)" />
              <circle cx="300" cy="419" r="3.5" filter="url(#neonBlurSignup)" />
              <circle cx="116" cy="235" r="3.5" filter="url(#neonBlurSignup)" />
              <circle cx="484" cy="235" r="3.5" filter="url(#neonBlurSignup)" />

              <circle cx="170" cy="105" r="2.5" opacity="0.65" />
              <circle cx="430" cy="105" r="2.5" opacity="0.65" />
              <circle cx="170" cy="365" r="2.5" opacity="0.65" />
              <circle cx="430" cy="365" r="2.5" opacity="0.65" />
            </g>
          </svg>

          {/* Centered Brand Content */}
          <div className="brand-content-wrapper">
            <div className="brand-logo-halo">
              <img
                src={nagaLogo}
                alt="ReliefTrack Emblem"
                className="brand-main-logo"
              />
            </div>

            <h2 className="brand-title-text">ReliefTrack</h2>
            <div className="brand-tagline-text">Community Relief Portal</div>
            <p className="brand-description-text">
              Join your Naga City community to request relief packs, follow dispatch
              updates, and access transparent emergency aid services.
            </p>

            <div className="brand-features-row">
              <span className="brand-feature-pill">
                <span className="brand-feature-pill-dot" />
                City of Naga Operations
              </span>
              <span className="brand-feature-pill">
                <span className="brand-feature-pill-dot" />
                Real-Time Tracking
              </span>
              <span className="brand-feature-pill">
                <span className="brand-feature-pill-dot" />
                Verified Relief Aid
              </span>
            </div>
          </div>
        </section>
      </div>

      {/* Registration Success Modal */}
      {successModal && (
        <div className="login-success-overlay" role="dialog" aria-modal="true">
          <div className="login-success-card">
            <div className="login-success-icon-badge">
              <CheckCircle2 size={32} />
            </div>
            <h3 className="login-success-title">Registration Successful!</h3>
            <p className="login-success-desc">
              Your account
              {registeredEmail ? (
                <> (<strong className="login-success-email">{registeredEmail}</strong>)</>
              ) : ''}{' '}
              has been created successfully. Please sign in to access your dashboard.
            </p>
            <button
              type="button"
              className="login-success-btn"
              onClick={handleSuccessOk}
              autoFocus
            >
              Sign In Now
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
