import { useState } from 'react'
import { Link, useNavigate, useLocation } from 'react-router-dom'
import { Mail, Lock, Eye, EyeOff, AlertCircle, Loader2 } from 'lucide-react'
import nagaLogo from '../assets/naga-logo.jpg'
import { signInWithEmail, signUpWithEmail, signOutUser } from '../firebase/auth'
import { ensureUserProfile, getUserProfile, updateUserProfile } from '../firebase/users'
import { getAuthErrorMessage } from '../utils/authErrors'
import { getBrowserLocation } from '../utils/getBrowserLocation'
import '../styles/Login.css'

export default function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const [showPassword, setShowPassword] = useState(false)
  const [email, setEmail] = useState(location.state?.email || '')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(true)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleLogin = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      let user
      try {
        user = await signInWithEmail(email, password)
      } catch (signInErr) {
        if (signInErr.code === 'auth/user-not-found') {
          try {
            sessionStorage.setItem('relieftrack_new_signup', 'true')
          } catch {
            // non-fatal
          }
          user = await signUpWithEmail(email, password)
        } else {
          throw signInErr
        }
      }
      await ensureUserProfile(user)
      const profile = await getUserProfile(user.uid)
      if (profile?.status === 'Deleted') {
        await signOutUser()
        setError('This account has been deleted by an administrator. Please contact admin@relieftrack.com.')
        return
      }
      if (profile?.status === 'On Hold' && profile?.role !== 'Admin') {
        await signOutUser()
        setError('Your account has been placed on hold by the administrator. Please contact admin@relieftrack.com.')
        return
      }
      const loc = await getBrowserLocation()
      if (loc) updateUserProfile(user.uid, { location: loc })
      const adminEmail = import.meta.env.VITE_ADMIN_EMAIL
      navigate(adminEmail && user.email === adminEmail ? '/admin' : '/home')
    } catch (err) {
      const message = getAuthErrorMessage(err, 'Sign in failed. Please try again.')
      if (message) setError(message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="login-split-page">
      <div className="login-split-container">
        {/* =========================================================
            LEFT SECTION: LOGIN FORM (~45% width)
            ========================================================= */}
        <section className="login-form-section" aria-label="Login Form">
          <div className="login-form-inner">
            {/* Form Brand Header */}
            <div className="login-brand-header">
              <img
                src={nagaLogo}
                alt="ReliefTrack Logo"
                className="login-brand-header-logo"
              />
              <div className="login-brand-header-text">
                <span className="login-brand-header-title">ReliefTrack</span>
                <span className="login-brand-header-sub">Community Portal</span>
              </div>
            </div>

            {/* Welcome Headings */}
            <div className="login-heading-group">
              <h1 className="login-welcome-title">Welcome Back!</h1>
              <p className="login-welcome-subtitle">
                Sign in to access your ReliefTrack Community Portal.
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
            <form onSubmit={handleLogin} noValidate={false}>
              {/* Email Input */}
              <div className="login-field-group">
                <label className="login-field-label" htmlFor="login-email">
                  Email Address
                </label>
                <div className="login-input-wrapper">
                  <Mail size={18} className="login-input-icon" />
                  <input
                    id="login-email"
                    className="login-input"
                    type="email"
                    placeholder="yourname@gmail.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    disabled={loading}
                    autoComplete="email"
                  />
                </div>
              </div>

              {/* Password Input */}
              <div className="login-field-group">
                <label className="login-field-label" htmlFor="login-password">
                  Password
                </label>
                <div className="login-input-wrapper">
                  <Lock size={18} className="login-input-icon" />
                  <input
                    id="login-password"
                    className="login-input"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    disabled={loading}
                    autoComplete="current-password"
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
              </div>

              {/* Remember Me & Forgot Password */}
              <div className="login-options-row">
                <label className="login-remember-label">
                  <input
                    type="checkbox"
                    className="login-remember-checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                    disabled={loading}
                  />
                  <span>Remember me</span>
                </label>
                <Link to="/forgot-password" className="login-forgot-link">
                  Forgot password?
                </Link>
              </div>

              {/* Sign In Button */}
              <button
                className="login-submit-button"
                type="submit"
                disabled={loading}
              >
                {loading ? (
                  <>
                    <Loader2 size={18} className="login-spinner" />
                    <span>Signing in...</span>
                  </>
                ) : (
                  <span>Sign In</span>
                )}
              </button>
            </form>

            {/* Sign Up Navigation */}
            <div className="login-signup-prompt">
              Don&apos;t have an account?
              <Link to="/signup" className="login-signup-link">
                Sign up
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
              {/* Geometric square grid pattern */}
              <pattern
                id="geoGrid"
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

              {/* Glowing Linear Gradients */}
              <linearGradient id="geoGlow1" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#398EF0" stopOpacity="0.85" />
                <stop offset="50%" stopColor="#1678D0" stopOpacity="0.35" />
                <stop offset="100%" stopColor="#398EF0" stopOpacity="0.85" />
              </linearGradient>

              <linearGradient id="geoGlow2" x1="100%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.75" />
                <stop offset="50%" stopColor="#103D68" stopOpacity="0.2" />
                <stop offset="100%" stopColor="#398EF0" stopOpacity="0.65" />
              </linearGradient>

              {/* Soft Neon Blur Filter */}
              <filter id="neonBlur" x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="4.5" result="blur1" />
                <feGaussianBlur stdDeviation="1.5" result="blur2" />
                <feMerge>
                  <feMergeNode in="blur1" />
                  <feMergeNode in="blur2" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Orthogonal Square Matrix */}
            <rect width="600" height="700" fill="url(#geoGrid)" />

            {/* Angled Perspective Guide Lines */}
            <g stroke="rgba(57, 142, 240, 0.12)" strokeWidth="1.2">
              <line x1="-100" y1="80" x2="700" y2="480" />
              <line x1="-100" y1="200" x2="700" y2="600" />
              <line x1="-100" y1="320" x2="700" y2="720" />
              <line x1="700" y1="80" x2="-100" y2="480" />
              <line x1="700" y1="200" x2="-100" y2="600" />
              <line x1="700" y1="320" x2="-100" y2="720" />
            </g>

            {/* Concentric Geometric Diamond Squares around Center (cx=300, cy=235) */}
            {/* Layer 1: Inner Diamond Square */}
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

            {/* Layer 2: Mid Glowing Pulsing Diamond */}
            <rect
              x="195"
              y="130"
              width="210"
              height="210"
              rx="28"
              fill="none"
              stroke="url(#geoGlow1)"
              strokeWidth="2"
              filter="url(#neonBlur)"
              className="geometric-pulse"
              transform="rotate(45 300 235)"
            />

            {/* Layer 3: Accent Square */}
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

            {/* Layer 4: Outer Glowing Diamond */}
            <rect
              x="115"
              y="50"
              width="370"
              height="370"
              rx="46"
              fill="none"
              stroke="url(#geoGlow2)"
              strokeWidth="1.8"
              filter="url(#neonBlur)"
              className="geometric-pulse-delayed"
              transform="rotate(45 300 235)"
            />

            {/* Layer 5: Large Perimeter Diamond */}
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

            {/* Orthogonal Concentric Dashed Squares */}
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

            {/* Tech Corner Crosses & Coordinates */}
            <g fill="#398EF0">
              <circle cx="300" cy="51" r="3.5" filter="url(#neonBlur)" />
              <circle cx="300" cy="419" r="3.5" filter="url(#neonBlur)" />
              <circle cx="116" cy="235" r="3.5" filter="url(#neonBlur)" />
              <circle cx="484" cy="235" r="3.5" filter="url(#neonBlur)" />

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
              Coordinated relief assistance, transparent inventory tracking, and
              rapid emergency response for the City of Naga, Cebu.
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
    </div>
  )
}
