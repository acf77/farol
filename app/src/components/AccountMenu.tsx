import { useEffect, useState } from 'react'
import { REMOTE_ENABLED } from '@shared/features'
import { ArrowUpRight, CircleCheck, LogOut, Plus, Settings2, ShieldCheck } from 'lucide-react'
import type { RemoteAccount, RepositoryAccess } from '@shared/types'
import { BARE_BUTTON, C, ELLIPSIS, EYEBROW, MONO } from '../theme'
import { PAYMENT_NOT_SEEN, PLAN_LABEL } from '@shared/billing'
import { remoteAccount, useRemoteAccount } from '../remote-account'
import { remoteBilling, useRemoteBilling } from '../remote-billing'
import { BillingButton } from './BillingButton'
import { Button, CopyCode } from './controls'
import { RefreshIcon, Spinner, UserIcon } from './icons'
import { CHROME_ROW } from './side-panel'

/**
 * The toolbar shows the shared GitHub device code even when remote runs are off.
 * Only service-backed accounts have a billing plan.
 */

const noDrag = { WebkitAppRegion: 'no-drag' } as React.CSSProperties

function Avatar({ account, size }: { account: RemoteAccount | null; size: number }) {
  const signedIn = account?.state === 'signedIn' ? account : null
  if (signedIn?.avatar) {
    return <img src={signedIn.avatar} alt="" width={size} height={size} style={{ borderRadius: '50%', display: 'block' }} />
  }
  if (signedIn) {
    const initial = (signedIn.displayName || signedIn.login || '?').charAt(0).toUpperCase()
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          display: 'grid',
          placeItems: 'center',
          background: C.accent,
          color: C.accentInk,
          fontSize: Math.round(size * 0.45),
          fontWeight: 700
        }}
      >
        {initial}
      </span>
    )
  }
  return <UserIcon size={Math.round(size * 0.6)} />
}

const row: React.CSSProperties = {
  ...BARE_BUTTON, padding: '0 10px', display: 'flex', alignItems: 'center', gap: 10, width: '100%', color: C.textSoft
}
const divider = { height: 1, background: C.hair, margin: '8px 10px' }
const links = [
  { action: 'manage', label: 'Manage repository access', Icon: Settings2 },
  { action: 'install', label: 'Install on another account', Icon: Plus },
  { action: 'authorizations', label: 'Review GitHub authorization', Icon: ShieldCheck }
] as const

function GitHubAccess({ projectPath, login }: { projectPath?: string; login: string }) {
  const [access, setAccess] = useState<RepositoryAccess>()
  const [failure, setFailure] = useState('')
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!projectPath) return
    let live = true
    const refresh = () => setRevision((value) => value + 1)
    setAccess(undefined)
    void window.farol.remote.repositoryAccess(projectPath).then((result) => {
      if (!live) return
      setAccess(result)
      if (result.state === 'signedOut') remoteAccount.refresh()
    }, () => {
      if (live) setAccess({ state: 'error' })
    })
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      window.removeEventListener('focus', refresh)
    }
  }, [projectPath, revision])

  async function open(action: typeof links[number]['action']) {
    setFailure('')
    const result = await window.farol.remote.githubSettings(action).catch(() => ({ error: 'Could not open GitHub.' }))
    setFailure(result.error ?? '')
  }

  const target = access && 'owner' in access ? access : null
  const own = target?.owner.toLowerCase() === login.toLowerCase()
  const install = access?.state === 'uninstalled'
  const primary = install ? 'install' : access?.state === 'excluded' ? 'manage' : null

  return (
    <>
      <div role="separator" style={divider} />
      {projectPath && (
        <div style={{ padding: '2px 10px 12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ ...EYEBROW, color: C.textMuted }}>Current repository</span>
            <button type="button" className="bf-focus bf-icon-btn" aria-label="Check repository access" title="Check repository access"
              disabled={!access} onClick={() => setRevision((n) => n + 1)}
              style={{ ...BARE_BUTTON, color: C.textMuted, width: 24, height: 24, display: 'grid', placeItems: 'center', borderRadius: 6, cursor: 'pointer' }}>
              {access ? <RefreshIcon size={13} /> : <Spinner />}
            </button>
          </div>
          <div role="status" style={{ fontSize: 13, lineHeight: '19px', color: C.textMuted }}>
            {target && <div style={{ fontSize: 15, lineHeight: '22px', color: C.text, overflowWrap: 'anywhere', marginBottom: 4 }}>{target.owner}/{target.repo}</div>}
            {!access && 'Checking access…'}
            {access?.state === 'connected' && (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: C.green }}><CircleCheck size={14} />Connected</span>
            )}
            {access?.state === 'error' && 'Couldn’t check access. Check your connection and GitHub remote.'}
            {access?.state === 'signedOut' && 'Sign in again to check access.'}
            {access?.state === 'suspended' && 'The GitHub App is suspended. Ask the account owner to restore access.'}
            {primary && own && 'Select this repository when configuring Farol on GitHub.'}
            {install && !own && 'Choose the organization on GitHub to request access. For a personal repository, ask its owner to install Farol.'}
            {primary === 'manage' && !own && 'Ask the owner to add this repository to Farol and confirm you have access.'}
          </div>
          {primary && (
            <Button size="md" variant="primary" onClick={() => void open(primary)} style={{ width: '100%', marginTop: 12 }}>
              {install ? (own ? 'Install Farol' : 'Request access') : 'Manage repository access'} <ArrowUpRight size={14} />
            </Button>
          )}
        </div>
      )}
      {links.map(({ action, label, Icon }) => action !== primary && (
        <button key={action} type="button" className="bf-focus bf-menu-item" style={row} onClick={() => void open(action)}>
          <Icon size={15} strokeWidth={1.6} color={C.textMuted} />{label}
          <ArrowUpRight size={13} color={C.textMuted} style={{ marginLeft: 'auto' }} />
        </button>
      ))}
      {failure && <div role="alert" style={{ color: C.red, padding: '4px 10px', overflowWrap: 'anywhere' }}>{failure}</div>}
    </>
  )
}

export default function AccountMenu({ liquid, projectPath }: { liquid?: boolean; projectPath?: string }) {
  const { account, userCode, busy, error, menuOpen: open } = useRemoteAccount()

  const { billing, notSeen } = useRemoteBilling()

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') remoteAccount.setMenuOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const signedIn = account?.state === 'signedIn' ? account : null
  const signedInLogin = signedIn?.login

  // The plan is only worth asking for while signed in.
  useEffect(() => {
    if (!REMOTE_ENABLED) return
    if (signedInLogin === undefined) {
      remoteBilling.reset()
      return
    }
    return remoteBilling.start()
  }, [signedInLogin])

  useEffect(() => {
    if (REMOTE_ENABLED && open && signedInLogin !== undefined) remoteBilling.refresh()
  }, [open, signedInLogin])

  const label = signedIn ? `Account: ${signedIn.login}` : 'Account: not signed in'

  return (
    <>
      <button
        type="button"
        className="bf-focus bf-icon-btn"
        onClick={() => remoteAccount.setMenuOpen(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={label}
        style={{
          ...noDrag,
          width: 28,
          height: 28,
          padding: 0,
          borderRadius: '50%',
          border: `1px solid ${C.border}`,
          background: C.sidebar,
          color: C.text,
          display: 'grid',
          placeItems: 'center',
          cursor: 'pointer',
          position: 'relative'
        }}
      >
        <Avatar account={account} size={signedIn?.avatar ? 26 : 22} />
        {account?.state === 'error' && (
          <span
            aria-hidden
            style={{
              position: 'absolute',
              right: -1,
              top: -1,
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: C.red,
              border: `1.5px solid ${C.app}`
            }}
          />
        )}
      </button>

      {open && (
        <>
          <div aria-hidden onClick={() => remoteAccount.setMenuOpen(false)} style={{ ...noDrag, position: 'fixed', inset: 0, zIndex: 40 }} />
          <div
            role="dialog"
            aria-label="Account"
            style={{
              ...noDrag,
              position: 'fixed',
              top: CHROME_ROW,
              right: 24,
              zIndex: 50,
              width: 'min(308px, calc(100vw - 48px))',
              boxSizing: 'border-box',
              maxHeight: `calc(100vh - ${CHROME_ROW + 20}px)`,
              overflowY: 'auto',
              background: liquid ? C.panel : C.sidebar,
              border: `1px solid ${C.border}`,
              borderRadius: 12,
              boxShadow: '0 12px 32px rgba(0,0,0,0.5)',
              padding: signedIn && !userCode ? 6 : 16,
              fontSize: 13,
              lineHeight: '20px',
              color: C.text
            }}
          >
            {signedIn && !userCode ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 10px 2px' }}>
                  <Avatar account={account} size={36} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ ...ELLIPSIS, fontWeight: 500, fontSize: 15 }}>{signedIn.displayName || signedIn.login}</div>
                    <div style={{ ...ELLIPSIS, color: C.textMuted }}>{signedIn.displayName ? `@${signedIn.login}` : 'GitHub'}</div>
                  </div>
                </div>
                {!REMOTE_ENABLED && <GitHubAccess key={signedIn.login} login={signedIn.login} projectPath={projectPath} />}
                {billing?.state === 'ok' && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 }}>
                    <span
                      title="Your plan"
                      style={{
                        border: `1px solid ${C.border}`,
                        borderRadius: 6,
                        padding: '1px 7px',
                        fontSize: 11,
                        fontWeight: 600,
                        color: C.textSoft
                      }}
                    >
                      {PLAN_LABEL[billing.plan]}
                    </span>
                    <BillingButton />
                  </div>
                )}
                {notSeen && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                    <span style={{ flex: 1, color: C.textSoft, lineHeight: 1.45 }}>{PAYMENT_NOT_SEEN}</span>
                    <Button variant="secondary" onClick={remoteBilling.recheck}>
                      Refresh
                    </Button>
                  </div>
                )}
                <div role="separator" style={divider} />
                <button type="button" className="bf-focus bf-menu-item" disabled={busy} onClick={() => void remoteAccount.signOut()} style={row}>
                  <LogOut size={15} strokeWidth={1.6} color={C.textMuted} />Sign out on this device
                </button>
              </>
            ) : account?.state === 'error' && !userCode ? (
              <>
                <div style={{ color: C.textSoft, lineHeight: 1.45 }}>{account.message}</div>
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <Button variant="primary" disabled={busy} onClick={remoteAccount.refresh} style={{ flex: 1 }}>
                    Try again
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => void remoteAccount.signOut()} style={{ flex: 1 }}>
                    Sign out
                  </Button>
                </div>
              </>
            ) : userCode ? (
              <>
                <div style={{ fontSize: 16, fontWeight: 500, marginBottom: 6 }}>Authorize Farol</div>
                <div style={{ color: C.textMuted }}>Enter this code on the GitHub page that opened.</div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '16px 0' }}>
                  <span style={{ fontFamily: MONO, fontSize: 21, letterSpacing: '0.08em', userSelect: 'all' }}>{userCode}</span>
                  <CopyCode code={userCode} />
                </div>
                <Button variant="secondary" onClick={remoteAccount.cancelSignIn} style={{ width: '100%' }}>
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <div style={{ fontSize: 16, fontWeight: 500, marginBottom: 6 }}>Connect GitHub</div>
                <div style={{ color: C.textMuted }}>
                  {(account?.state === 'signedOut' && account.message) || (REMOTE_ENABLED ? 'Sign in to run remote pipelines.' : 'Sign in to use GitHub issues and pull requests.')}
                </div>
                <Button
                  variant="primary"
                  size="md"
                  disabled={busy}
                  onClick={() => void remoteAccount.signIn()}
                  style={{ width: '100%', marginTop: 10 }}
                >
                  Sign in with GitHub
                </Button>
              </>
            )}
            {error && <div role="alert" style={{ color: C.red, marginTop: 8, lineHeight: 1.45 }}>{error}</div>}
          </div>
        </>
      )}
    </>
  )
}
