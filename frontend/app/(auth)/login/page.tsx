'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Check, Eye, EyeOff, ImagePlus, KeyRound, Palette } from 'lucide-react'
import { isClerkAPIResponseError } from '@clerk/nextjs/errors'
import { useClerk } from '@clerk/nextjs'
import { useSignIn } from '@clerk/nextjs/legacy'
import { AuthShell } from '@/components/auth/auth-shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SegmentedControl } from '@/components/ui/segmented-control'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'

type LoginMethod = 'password' | 'link'
type SignInAttempt = NonNullable<ReturnType<typeof useSignIn>['signIn']>
type ExistingSession = { status: string; task?: string }

function clerkMessage(err: unknown): string {
  if (isClerkAPIResponseError(err) && err.errors[0]?.longMessage) {
    return err.errors[0].longMessage
  }
  return 'Something went wrong. Please try again.'
}

export default function LoginPage() {
  const clerk = useClerk()
  const { isLoaded, signIn, setActive } = useSignIn()
  // A session this browser already holds (active, or pending a task). Signing
  // in again would fail with session_exists, so offer to continue or sign out.
  const [existing, setExisting] = useState<ExistingSession | null>(null)
  const [navigating, setNavigating] = useState(false)
  const [method, setMethod] = useState<LoginMethod>('password')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [checkingInbox, setCheckingInbox] = useState(false)
  // New-device check (Clerk Client Trust): password was right, but Clerk
  // wants an emailed code before it trusts this browser.
  const [awaitingCode, setAwaitingCode] = useState(false)
  const [code, setCode] = useState('')
  const [resending, setResending] = useState(false)
  const cancelFlowRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      cancelFlowRef.current?.()
    }
  }, [])

  useEffect(() => {
    if (!isLoaded) return
    return clerk.addListener(() => {
      const s = clerk.session
      setExisting(s ? { status: s.status, task: s.currentTask?.key } : null)
    })
  }, [clerk, isLoaded])

  async function handlePassword(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!isLoaded || !signIn || !setActive) return
    setLoading(true)

    try {
      const result = await signIn.create({
        identifier: email,
        password,
        strategy: 'password',
      })
      if (result.status === 'complete' && result.createdSessionId) {
        await finish(result.createdSessionId)
        return
      }
      if (result.status === 'needs_client_trust' || result.status === 'needs_second_factor') {
        if (await sendEmailCode(result)) {
          setCode('')
          setAwaitingCode(true)
          return
        }
        setError('This sign-in needs a verification step this page does not support.')
        return
      }
      setError('Unable to complete sign-in. Please try again.')
    } catch (err) {
      if (!handledSessionExists(err)) setError(clerkMessage(err))
    } finally {
      setLoading(false)
    }
  }

  async function finish(sessionId: string) {
    if (!setActive) return
    // Set before setActive so the "already signed in" card doesn't flash.
    setNavigating(true)
    try {
      await setActive({ session: sessionId })
    } catch (err) {
      setNavigating(false)
      throw err
    }
    goToApp()
  }

  // Full page load, not router.push: the client router may still hold the
  // pre-sign-in redirect from /brands to /login and would bounce us back here.
  function goToApp() {
    setNavigating(true)
    window.location.assign('/brands')
  }

  async function handleSignOut() {
    setError(null)
    await clerk.signOut()
    setExisting(null)
  }

  // Returns true when the error was "already signed in" and has been handled.
  function handledSessionExists(err: unknown): boolean {
    if (!isClerkAPIResponseError(err) || err.errors[0]?.code !== 'session_exists') return false
    const s = clerk.session
    setExisting(s ? { status: s.status, task: s.currentTask?.key } : { status: 'active' })
    return true
  }

  // Sends the second-factor email code. Returns false when the account
  // offers no email_code second factor.
  async function sendEmailCode(attempt: SignInAttempt): Promise<boolean> {
    const factor = attempt.supportedSecondFactors?.find(
      (f): f is Extract<typeof f, { strategy: 'email_code' }> => f.strategy === 'email_code',
    )
    if (!factor) return false
    await attempt.prepareSecondFactor({
      strategy: 'email_code',
      emailAddressId: factor.emailAddressId,
    })
    return true
  }

  async function handleVerifyCode(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!isLoaded || !signIn) return
    setLoading(true)

    try {
      const result = await signIn.attemptSecondFactor({ strategy: 'email_code', code: code.trim() })
      if (result.status === 'complete' && result.createdSessionId) {
        await finish(result.createdSessionId)
        return
      }
      setError('Unable to complete sign-in. Please try again.')
    } catch (err) {
      setError(clerkMessage(err))
    } finally {
      setLoading(false)
    }
  }

  async function handleResendCode() {
    if (!isLoaded || !signIn) return
    setError(null)
    setResending(true)
    try {
      await sendEmailCode(signIn)
    } catch (err) {
      setError(clerkMessage(err))
    } finally {
      setResending(false)
    }
  }

  function handleBackToLogin() {
    setAwaitingCode(false)
    setCode('')
    setError(null)
  }

  async function handleMagicLink(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!isLoaded || !signIn || !setActive) return
    setLoading(true)
    cancelFlowRef.current?.()

    try {
      const { startEmailLinkFlow, cancelEmailLinkFlow } = signIn.createEmailLinkFlow()
      cancelFlowRef.current = cancelEmailLinkFlow

      const created = await signIn.create({ identifier: email })
      const emailLinkFactor = created.supportedFirstFactors?.find(
        (factor): factor is Extract<typeof factor, { strategy: 'email_link' }> =>
          factor.strategy === 'email_link',
      )
      if (!emailLinkFactor) {
        setError('Email link sign-in is not available for this account.')
        setLoading(false)
        return
      }

      setCheckingInbox(true)
      setLoading(false)

      const attempt = await startEmailLinkFlow({
        emailAddressId: emailLinkFactor.emailAddressId,
        redirectUrl: `${window.location.origin}/auth/verify`,
      })

      if (
        attempt.firstFactorVerification.status === 'verified' &&
        attempt.status === 'complete' &&
        attempt.createdSessionId
      ) {
        await finish(attempt.createdSessionId)
        return
      }

      if (attempt.firstFactorVerification.status === 'expired') {
        setCheckingInbox(false)
        setError('The email link has expired. Request a new one.')
        return
      }

      setCheckingInbox(false)
      setError('Unable to complete sign-in. Please try again.')
    } catch (err) {
      setCheckingInbox(false)
      if (!handledSessionExists(err)) setError(clerkMessage(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthShell
      hero={
        <>
          Walk into <em className="text-[#6FB2C0]">your own studio.</em>
        </>
      }
      subcopy="Basar remembers your brand — kit, colors, tone — and hands back platform-ready images."
      features={[
        { icon: Palette, label: 'Your kit, colors, and tone — remembered' },
        { icon: ImagePlus, label: 'Every image, sized for the platform' },
        { icon: KeyRound, label: 'Bring your own OpenAI or Gemini key' },
      ]}
    >
      {existing && !navigating ? (
        <Card className="shadow-sm">
          <CardHeader>
            <CardTitle className="text-[22px] font-semibold tracking-tight">
              {existing.status === 'pending' ? 'One more step' : 'You\u2019re already signed in'}
            </CardTitle>
            <CardDescription>
              {existing.status === 'pending'
                ? `Your account has an unfinished step (${existing.task ?? 'unknown'}) that this page can\u2019t complete. Sign out and try again, or contact support.`
                : 'This browser already has an active session.'}
            </CardDescription>
          </CardHeader>
          <CardFooter className="flex flex-col gap-3">
            {existing.status !== 'pending' && (
              <Button size="lg" className="w-full" onClick={goToApp}>
                Continue to your brands
              </Button>
            )}
            <Button
              size="lg"
              variant="outline"
              className="w-full"
              onClick={handleSignOut}
            >
              Sign out
            </Button>
          </CardFooter>
        </Card>
      ) : awaitingCode ? (
        <Card className="shadow-sm">
          <CardHeader>
            <CardTitle className="text-[22px] font-semibold tracking-tight">
              Check your email
            </CardTitle>
            <CardDescription>
              You&apos;re signing in from a new device. Enter the code we sent to{' '}
              <strong className="text-foreground">{email}</strong>.
            </CardDescription>
          </CardHeader>
          <form onSubmit={handleVerifyCode}>
            <CardContent className="space-y-4">
              {error && (
                <div className="rounded-md bg-[color-mix(in_srgb,hsl(var(--destructive))_8%,white)] p-3 text-[13px] text-destructive">
                  {error}
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="code">Verification code</Label>
                <Input
                  id="code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  required
                  autoFocus
                />
              </div>
            </CardContent>
            <CardFooter className="flex flex-col gap-4">
              <Button
                type="submit"
                size="lg"
                className="w-full"
                disabled={loading || code.length < 6}
              >
                {loading ? 'Verifying…' : 'Verify and log in'}
              </Button>
              <div className="flex w-full items-center justify-between text-[12px] text-muted-foreground">
                <button
                  type="button"
                  onClick={handleBackToLogin}
                  className="underline underline-offset-[2px] hover:text-foreground"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleResendCode}
                  disabled={resending}
                  className="font-medium text-brand underline underline-offset-[2px] disabled:opacity-50"
                >
                  {resending ? 'Sending…' : 'Resend code'}
                </button>
              </div>
            </CardFooter>
          </form>
        </Card>
      ) : checkingInbox ? (
        <Card className="shadow-sm">
          <CardHeader className="items-center text-center">
            <span className="mb-2 inline-flex h-[46px] w-[46px] items-center justify-center rounded-full bg-[color-mix(in_srgb,hsl(var(--success))_14%,white)] text-success">
              <Check className="h-5 w-5" />
            </span>
            <CardTitle className="text-[22px] font-semibold tracking-tight">Check your inbox</CardTitle>
            <CardDescription>
              We sent a sign-in link to <strong className="text-foreground">{email}</strong>. Open
              it in this browser to continue.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <Card className="shadow-sm">
          <CardHeader>
            <CardTitle className="text-[22px] font-semibold tracking-tight">Log in</CardTitle>
            <CardDescription>
              Enter your email and password, or have us email you a link.
            </CardDescription>
          </CardHeader>
          <form onSubmit={method === 'password' ? handlePassword : handleMagicLink}>
            <CardContent className="space-y-4">
              {error && (
                <div className="rounded-md bg-[color-mix(in_srgb,hsl(var(--destructive))_8%,white)] p-3 text-[13px] text-destructive">
                  {error}
                </div>
              )}
              <SegmentedControl
                aria-label="Sign-in method"
                className="w-full"
                value={method}
                onChange={setMethod}
                options={[
                  { value: 'password', label: 'Password' },
                  { value: 'link', label: 'Email me a link' },
                ]}
              />
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                />
              </div>
              {method === 'password' && (
                <div className="space-y-2">
                  <Label htmlFor="password">Password</Label>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      autoComplete="current-password"
                      className="pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              )}
            </CardContent>
            <CardFooter className="flex flex-col gap-4">
              <Button type="submit" size="lg" className="w-full" disabled={loading || !isLoaded}>
                {loading
                  ? method === 'password'
                    ? 'Logging in…'
                    : 'Sending link…'
                  : method === 'password'
                    ? 'Log in'
                    : 'Email me a link'}
              </Button>
              <p className="text-center text-[12px] text-muted-foreground">
                Don&apos;t have an account?{' '}
                <Link href="/signup" className="font-medium text-brand underline underline-offset-[2px]">
                  Sign up
                </Link>
              </p>
            </CardFooter>
          </form>
        </Card>
      )}
    </AuthShell>
  )
}
