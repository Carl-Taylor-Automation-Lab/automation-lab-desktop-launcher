import {
  atom,
  Badge,
  Button,
  ErrorState,
  Input,
  Loader,
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
  STATUSBAR_AREAS,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  host,
  useMutation,
  useQuery,
  useQueryClient,
  useValue
} from '@hermes/plugin-sdk'
import * as sdk from '@hermes/plugin-sdk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'automation-lab-marketplace'
const GITHUB_DEVICE_URL = 'https://github.com/login/device'
const LAUNCHER_REPO = 'https://github.com/Carl-Taylor-Automation-Lab/automation-lab-desktop-launcher.git#automation-lab-marketplace'
const LAUNCHER_VERSION = '0.2.0'
const RELEASE_MANIFEST = 'https://raw.githubusercontent.com/Carl-Taylor-Automation-Lab/automation-lab-desktop-launcher/main/release.json'
const RELEASE_CHECK_MS = 6 * 60 * 60 * 1000

const PAGE = '/automation-lab'
// ponytail: the redesigned rail SDK is the capability marker. Older Classic
// builds keep their launcher even if they expose the earlier route constants.
const hasNativePage = typeof sdk.usePortalShell === 'function' && typeof sdk.ROUTES_AREA === 'string' && typeof sdk.SIDEBAR_NAV_AREA === 'string'
const useRedesignedShell = hasNativePage ? sdk.usePortalShell : () => false
const key = (...parts) => [ID, ...parts]
const currentScope = () => JSON.stringify([host.state.connectionId.get(), host.state.profile.get()])
const explicitProfile = profile => typeof profile === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(profile) && !['all', 'current'].includes(profile.toLowerCase())
const exactRevision = revision => typeof revision === 'string' && /^[0-9a-f]{40}$/.test(revision)
const compatibilityLabel = value => value === 'hermes' ? 'Built for Hermes' : value === 'compatible' ? 'Hermes compatible' : null

function AgentPicker({ scope, disabled }) {
  const [connection, profile] = JSON.parse(scope)
  const current = JSON.stringify([connection, profile])
  const [busy, setBusy] = useState(false)
  const supported = !!sdk.Select && typeof host.agents === 'function' && typeof host.ensureAgent === 'function'
  const roster = useQuery({ queryKey: key('agent-picker'), queryFn: () => host.agents(), enabled: supported, staleTime: 30_000, retry: false })
  const options = new Map()
  for (const row of roster.data?.agents || []) {
    if (typeof row.connectionId !== 'string' || !explicitProfile(row.profile)) continue
    options.set(JSON.stringify([row.connectionId, row.profile]), row.handle || `${row.profile} · ${row.connectionLabel || row.connectionId}`)
  }
  if (!options.has(current)) options.set(current, profile)
  if (!supported || options.size < 2) return jsx('span', { className: 'text-sm', children: `Agent: ${options.get(current)}` })
  return jsxs(sdk.Select, { value: current, disabled: disabled || busy, onValueChange: async value => {
    if (disabled || busy || currentScope() !== current || !options.has(value) || value === current) return
    setBusy(true)
    try { await host.ensureAgent(...JSON.parse(value)) }
    catch { host.notify({ kind: 'error', message: 'Could not connect to that agent. Check its connection and try again.' }) }
    finally { setBusy(false) }
  }, children: [
    jsx(sdk.SelectTrigger, { 'aria-label': 'Automation Lab agent', children: jsx(sdk.SelectValue, {}) }),
    jsx(sdk.SelectContent, { children: [...options].map(([value, label]) => jsx(sdk.SelectItem, { value, children: label }, value)) })
  ] })
}

const HEALTH_ROWS = [
  ['manager_native', 'Automation Lab setup', { compatible: 'Ready', unsupported: 'Check this agent’s Hermes setup', native_api_unavailable: 'Update Hermes and the Automation Lab manager for this agent', mcp_http_oauth_unavailable: 'The manager could not check Library sign-in. Check it in Connections.' }],
  ['marketplace', 'Private marketplace', { verified: 'Repository access verified', sign_in_required: 'Connect GitHub', signed_out: 'Sign in again', expired: 'Sign in again', marketplace_access_denied: 'Access not granted' }],
  ['connector', 'Library connector', { absent: 'Not added', enabled: 'Enabled', disabled: 'Turned off', name_conflict: 'An existing connector needs review' }],
  ['library_authenticated_read', 'Library search', { native_search_required: 'Not tested yet. Try a Library search on this agent.', not_ready: 'Connect the Library first' }],
  ['standing_rule', 'Use Library on business tasks', { present: 'Rule is in place', absent: 'Rule not added', manual_review: 'Review the existing rule' }]
]

function LabHealth({ rest, active, disabled }) {
  const pending = useRef(false)
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const check = async () => {
    if (!active() || pending.current || disabled) return
    pending.current = true
    setBusy(true)
    setResult(null)
    try {
      const report = await rest('/library/health', { body: { verify_marketplace: true }, timeoutMs: 45_000 })
      if (active()) setResult(report)
    } catch {
      if (active()) setResult({ error: true })
    } finally {
      pending.current = false
      if (active()) setBusy(false)
    }
  }
  return jsxs('section', { 'aria-label': 'Automation Lab health', className: 'space-y-2 px-6 py-2 text-sm', children: [
    jsx(Button, { variant: 'ghost', disabled: disabled || busy, onClick: check, children: busy ? 'Checking this agent…' : 'Run health check' }),
    result?.error ? jsx('p', { role: 'status', children: 'Could not check this agent. Confirm it is connected, then try again.' })
      : result ? jsx('ul', { 'aria-live': 'polite', className: 'space-y-1', children: HEALTH_ROWS.map(([key, title, labels]) => {
        const { state, reason } = result[key] || {}
        const label = state === 'unsupported' && Object.hasOwn(labels, reason) ? reason : state
        return jsx('li', { children: `${title}: ${Object.hasOwn(labels, label) ? labels[label] : 'Needs review'}` }, key)
      }) }) : null
  ] })
}

const LIBRARY_ACTIONS = {
  connector: ['library/connector-preview', 'library/connector-add', 'Add Library connector'],
  offboard: ['library/offboard-preview', 'library/offboard', 'Turn off Lab services'],
  rule: ['library/rule-preview', 'library/rule-handoff', 'Confirm rule for review']
}

function LabLibrary({ rest, request, active, disabled, profile, scope, targetId, destination, onChanged }) {
  const redesigned = useRedesignedShell()
  const [manage, setManage] = useState(false)
  const [setup, setSetup] = useState(false)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(null)
  const [message, setMessage] = useState('')
  const [canOpen, setCanOpen] = useState(false)
  const [reviewedRule, setReviewedRule] = useState(null)
  const status = useQuery({ queryKey: key('library-status', scope, targetId), retry: false, refetchOnWindowFocus: true,
    queryFn: async () => {
      const plan = await rest('/library/connector-preview', { body: {}, timeoutMs: 45_000 })
      if (plan.connector?.state !== 'enabled') return { plan }
      // Cached runtime status never starts OAuth, connects, or sends a Library search.
      const native = await request('mcp.servers.status', { profile }, 5_000).catch(() => null)
      const row = native?.servers?.find?.(server => server.name === 'automation-lab')
      const connected = row?.status === 'connected' && row.connected === true && row.needs_auth !== true
      const rule = connected ? await rest('/library/rule-preview', { body: { enable: true }, timeoutMs: 45_000 }).catch(() => null) : null
      return { plan, connected, needsAuth: row?.needs_auth === true, rule }
    }
  })
  const library = status.isError ? null : status.data
  const connector = library?.plan.connector?.state
  const ruleState = library?.rule?.state
  const needsRule = library?.connected && ruleState !== 'unchanged'
  const run = async fn => {
    if (!active() || pending.current || disabled) return
    pending.current = true
    setBusy(true)
    setMessage('')
    try { await fn() } catch {
      if (active()) {
        setReview(null)
        setMessage('Could not verify this step. Check the selected agent and review it again. Nothing will retry automatically.')
      }
    } finally {
      pending.current = false
      if (active()) setBusy(false)
    }
  }
  const preview = (type, enable) => run(async () => {
    setReview(null)
    setCanOpen(false)
    setReviewedRule(null)
    const fields = type === 'rule' ? { enable } : {}
    const plan = await rest(`/${LIBRARY_ACTIONS[type][0]}`, { body: fields, timeoutMs: 45_000 })
    if (!active()) return
    if (type === 'connector' && ['enabled', 'disabled'].includes(plan.connector?.state)) {
      setCanOpen(true)
      setMessage('The connector is already configured. Check this agent in Connectors and sign in there if needed.')
    } else if (type === 'rule' && plan.state === 'unchanged') {
      setMessage('No change to this agent’s rule is needed.')
    } else if (typeof plan.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(plan.fingerprint)) {
      setReview({ type, fields, plan })
    } else {
      setMessage('This agent’s existing connector or settings need review. Nothing was changed.')
    }
  })
  const confirm = () => run(async () => {
    if (!review) return
    const { type, fields, plan } = review
    const result = await rest(`/${LIBRARY_ACTIONS[type][1]}`, {
      body: { ...fields, fingerprint: plan.fingerprint, consent: true }, timeoutMs: 60_000
    })
    if (!active()) return
    setReview(null)
    if (type === 'connector') {
      void status.refetch()
      setCanOpen(result.connector?.state === 'disabled')
      setMessage(result.connector?.state === 'disabled'
        ? 'Step 1 complete. Open Connections, turn on the Library and sign in. Return here to finish setup.'
        : 'Connector status could not be verified. Check this agent in Hermes.')
    } else if (type === 'offboard') {
      void status.refetch()
      const connector = { disabled: 'The Lab connector was turned off.', preserved: 'The connector was left unchanged.' }[result.connector_action]
      setMessage(`${result.auto_updates === false ? 'Lab automatic updates are off.' : 'Automatic update status needs review.'} ${connector || 'The connector still needs review.'} Installed plugins and agent instructions were kept.`)
      onChanged()
    } else {
      setReviewedRule(result.state === 'owner_edit_required' && typeof result.rule === 'string' ? result.rule : null)
      setMessage(result.state === 'unchanged' ? 'No change is needed.' : 'Rule reviewed, not applied. Use this agent’s identity editor or your approved instruction workflow to apply it after a backup.')
    }
  })
  const closeSetup = () => { if (!pending.current) { setSetup(false); setReview(null); setMessage(''); setCanOpen(false) } }
  const connectorsButton = (label) => jsx(Button, { variant: 'ghost', onClick: () => {
    if (active()) host.navigate(`${redesigned ? '/connections' : '/capabilities'}?${new URLSearchParams({ tab: 'connectors', connection: 'local', agentProfile: profile, profile, server: 'automation-lab' })}`)
  }, children: label })
  const headline = status.isError ? 'Couldn’t check the Library' : !library ? 'Checking your Library connection…'
    : library.connected ? '✓ Library connected' : connector === 'enabled' ? (library.needsAuth ? 'Sign in to the Library' : 'Library added · connection not yet confirmed')
      : connector === 'disabled' ? 'Library added · turned off' : connector === 'absent' && library.plan.fingerprint ? 'Connect your Automation Lab Library' : 'Your Library setup needs a look'
  return jsxs('section', { 'aria-label': 'Automation Lab Library', className: 'mx-6 my-3 space-y-2 rounded-lg border border-(--ui-stroke-secondary) p-4 text-sm', children: [
    jsxs('h2', { className: 'flex items-center gap-2 font-medium', role: 'status', children: [
      status.isFetching && !library ? jsx('span', { 'aria-hidden': true, children: sdk.GlyphSpinner ? jsx(sdk.GlyphSpinner, {}) : '…' }) : null, headline
    ] }),
    jsx('p', { className: 'text-(--ui-text-secondary)', children: status.isError ? 'Try again or open Connections to check this agent.' : !library ? 'Nothing is changed by this check.'
      : needsRule ? 'Step 3 of 3: Review the instruction that tells this agent when to use the Library.'
        : library.connected ? '✓ Agent instructions set. Ask your agent: “Search the Automation Lab Library for a guide to setting up my AI executive assistant.”'
        : connector === 'disabled' || connector === 'enabled' ? 'Step 2 of 3: Turn on the Library if needed, then sign in with your Lab membership email.'
        : 'Give this agent access to Lab guides, playbooks and tool recommendations. Sign in with your Lab membership email.' }),
    jsxs('div', { className: 'flex flex-wrap gap-1', children: [
      status.isError ? jsx(Button, { onClick: () => void status.refetch(), children: 'Check again' }) : null,
      (status.isError || (library && !library.connected && (connector !== 'absent' || !library.plan.fingerprint))) ? connectorsButton(connector === 'enabled' ? 'Check sign-in in Connections' : 'Open Library in Connections') : null,
      needsRule ? jsx(Button, { disabled: disabled || busy || !!review, onClick: () => void preview('rule', true), children: 'Review agent instruction' }) : null,
      jsxs(Dialog, { open: setup, onOpenChange: open => {
        if (open && active() && !disabled && !pending.current) {
          setSetup(true)
          const plan = library?.plan
          if (connector === 'absent' && typeof plan?.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(plan.fingerprint)) setReview({ type: 'connector', fields: {}, plan })
          else void preview('connector')
        }
        else if (!open) closeSetup()
      }, children: [
        jsx(DialogTrigger, { asChild: true, children: connector === 'absent' && typeof library.plan.fingerprint === 'string'
          ? jsx(Button, { disabled: disabled || busy || !!review, children: 'Set up Library' }) : jsx('span', { hidden: true }) }),
        jsxs(DialogContent, { showCloseButton: false, onEscapeKeyDown: event => { if (pending.current) event.preventDefault() },
          onPointerDownOutside: event => { if (pending.current) event.preventDefault() }, children: [
          jsx(DialogTitle, { children: 'Set up the Automation Lab Library' }),
          jsx(DialogDescription, { children: `Agent: ${destination}` }),
          jsxs('div', { role: 'status', className: 'flex items-start gap-2', children: [
            busy ? jsx('div', { 'aria-hidden': true, 'data-lab-busy': '', children: sdk.GlyphSpinner ? jsx(sdk.GlyphSpinner, {}) : jsx(Loader, { type: 'lemniscate-bloom' }) }) : null,
            busy ? (review ? 'Adding the connector and checking that it was saved…' : 'Checking this agent for an existing Library connection. Nothing is being changed.') :
              (message || 'Step 1 of 3: Add the Library connector. Next, sign in and review when this agent should use the Library.')
          ] }),
          review?.type === 'connector' ? jsx(Button, { disabled: disabled || busy, onClick: confirm, children: 'Add Library connector' }) : null,
          canOpen ? connectorsButton('Open Connectors for this agent') : null,
          jsx(Button, { variant: 'ghost', disabled: busy, onClick: closeSetup, children: review || !message ? 'Cancel' : 'Close' })
        ] })
      ] }),
      library && connector !== 'absent' ? jsxs(Dialog, { open: manage, onOpenChange: setManage, children: [
        jsx(DialogTrigger, { asChild: true, children: jsx(Button, { variant: 'ghost', disabled: disabled || busy || !!review, children: 'Manage Library' }) }),
        jsxs(DialogContent, { children: [
          jsx(DialogTitle, { children: 'Manage Library' }),
          jsx(DialogDescription, { children: `Fix or turn off the Library on ${destination}. Installed plugins are kept.` }),
          connectorsButton('Repair connection'),
          jsx(LabHealth, { rest, active, disabled }),
          ...[...(ruleState === 'unchanged' ? [['Review rule removal', 'rule', false]] : []), ['Review turning off Library', 'offboard']].map(([label, type, enable]) =>
            jsx(Button, { variant: 'ghost', onClick: () => { setManage(false); void preview(type, enable) }, children: label }, label))
        ] })
      ] }) : null
    ] }),
    message && !setup ? jsx('p', { role: 'status', children: message }) : null,
    reviewedRule ? jsx('pre', { className: 'max-h-36 overflow-auto whitespace-pre-wrap', children: reviewedRule }) : null,
    review && review.type !== 'connector' ? jsxs('section', { 'aria-label': 'Review Library change', className: 'space-y-2 py-2', children: [
      jsx('p', { children: `Agent: ${destination}` }),
      jsx('p', { children: review.type === 'offboard' ? `Stop automatic Lab updates. ${review.plan.connector_action === 'disable' ? 'Turn off this Lab connector.' : 'Keep the existing connector unchanged.'} No plugins, sign-ins or instructions will be deleted.`
          : `${review.fields.enable ? 'Add' : 'Remove'} only the Library rule. This review does not edit the agent’s instructions.` }),
      review.type === 'rule' ? jsx('pre', { className: 'max-h-36 overflow-auto whitespace-pre-wrap', children: review.plan.rule }) : null,
      jsx(Button, { disabled: disabled || busy, onClick: confirm, children: LIBRARY_ACTIONS[review.type][2] }),
      jsx(Button, { variant: 'ghost', disabled: busy, onClick: () => setReview(null), children: 'Cancel review' })
    ] }) : null
  ] })
}

function newerLauncherVersion(version) {
  if (typeof version !== 'string' || !/^(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}$/.test(version)) return false
  const current = LAUNCHER_VERSION.split('.').map(Number)
  const remote = version.split('.').map(Number)
  const difference = remote.findIndex((part, index) => part !== current[index])
  return difference !== -1 && remote[difference] > current[difference]
}

function observeLauncherRelease(ctx) {
  const version = atom(null)
  let checking = null
  let disposed = false
  const check = async () => {
    if (disposed || checking) return
    const controller = new AbortController()
    checking = controller
    const timeout = setTimeout(() => controller.abort(), 10_000)
    try {
      // ponytail: fixed public feed; read only version and optional exact artifact pins.
      const response = await fetch(RELEASE_MANIFEST, { credentials: 'omit', redirect: 'error', signal: controller.signal })
      if (!response.ok || Number(response.headers.get('content-length')) > 4096) return
      const text = await response.text()
      if (text.length > 4096 || disposed) return
      const release = JSON.parse(text)
      const available = release?.id === ID && newerLauncherVersion(release.version) ? release.version : null
      version.set(available ? { version: available, revision: release.revision, sha256: release.sha256 } : null)
      if (available && ctx.storage.get('seen-launcher-update', null) !== available) {
        ctx.storage.set('seen-launcher-update', available)
        host.notify({ kind: 'info', message: 'An Automation Lab update is available. Open Automation Lab to review it.' })
      }
    } catch {
      // Loss of connectivity is not evidence there is no update.
    } finally {
      clearTimeout(timeout)
      checking = null
    }
  }
  const timer = setInterval(check, RELEASE_CHECK_MS)
  ctx.onDispose(() => { disposed = true; clearInterval(timer); checking?.abort() })
  void check()
  return version
}

function notifyPackageUpdates(ctx, scope, catalogue) {
  const updates = catalogue.plugins.filter(item => item.installed === true && item.update_available === true
    && !item.source_conflict && !item.downgrade_blocked && exactRevision(item.revision))
  if (!updates.length) return
  const last = `package-notice:${JSON.stringify([...JSON.parse(scope).slice(0, 2), catalogue.target.id])}`
  const revisions = updates.map(item => JSON.stringify([item.marketplace, item.name, item.revision]))
  const saved = ctx.storage.get(last, [])
  const seen = Array.isArray(saved) ? saved : []
  const fresh = revisions.filter(revision => !seen.includes(revision))
  if (!fresh.length) return
  ctx.storage.set(last, [...seen, ...fresh].slice(-256))
  host.notify({ kind: 'info', message: fresh.length === 1
    ? 'An installed Automation Lab plugin has an update. See Updates to review it.'
    : `${fresh.length} installed Automation Lab plugins have updates. See Updates to review them.` })
}

function observePackageNotices(ctx, scopeState) {
  // ponytail: only the focused local destination; never list agents or open the full catalogue.
  let disposed = false
  let pending
  let checking
  const check = async () => {
    const scope = scopeState.get()
    const [connection, profile] = JSON.parse(scope)
    const gateway = host.getGateway()
    if (disposed || connection !== 'local' || !gateway || !explicitProfile(profile) ||
        (checking?.scope === scope && checking.gateway === gateway)) return
    const run = { scope, gateway }
    checking = run
    const active = () => !disposed && scopeState.get() === scope && host.getGateway() === gateway &&
      currentScope() === JSON.stringify([connection, profile])
    try {
      const result = await scopedRest(guarded(active, (...args) => gateway.request(...args)), profile, null, '/updates/notice', { timeoutMs: 120_000 })
      if (!active() || !['checked', 'partial'].includes(result.status) || !Array.isArray(result.updates)) return
      notifyPackageUpdates(ctx, scope, { target: result.target, plugins: result.updates.filter(row =>
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row?.name) && ['lab', 'premium'].includes(row.marketplace))
        .map(row => ({ ...row, installed: true, update_available: true })) })
    } catch { /* Older managers and unconfirmed accounts stay quiet. */ }
    finally { if (checking === run) checking = undefined }
  }
  const schedule = () => {
    clearTimeout(pending)
    pending = setTimeout(check, 300)
  }
  const unlisten = scopeState.listen(schedule)
  const timer = setInterval(check, 3_600_000)
  ctx.onDispose(() => { disposed = true; clearTimeout(pending); clearInterval(timer); unlisten() })
  schedule()
}

function LauncherUpdateHelp({ onNavigate, beforeChat, launcherRelease }) {
  const available = useValue(launcherRelease)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  if (!available) return null
  const { version, revision, sha256 } = available
  if (!exactRevision(revision) || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
      !host.newChat || !host.composer?.submit || !host.requestProfile) {
    return jsx(Button, { variant: 'ghost', onClick: onNavigate, children: 'Review Automation Lab update' })
  }
  return jsx(Button, { variant: 'ghost', disabled: busy, children: busy ? 'Opening update chat…' : 'Update Automation Lab', onClick: async () => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    const initialScope = currentScope()
    const local = { connectionId: 'local', mode: 'local', profile: 'default', targetProfile: 'default' }
    try {
      const request = (method, params, timeout) => host.requestProfile(local, method, params, timeout)
      const state = await scopedRest(request, 'default', null, '/state')
      if (currentScope() !== initialScope || launcherRelease.get() !== available) return
      if (state.features?.launcher_update !== true) throw new Error('missing updater')
      beforeChat?.()
      await host.newChat(local)
      if (currentScope() !== JSON.stringify(['local', 'default']) || host.state.focusedSessionId?.get() !== null || launcherRelease.get() !== available) throw new Error('wrong draft')
      const command = `hermes -p default automation-lab launcher/update --profile-name default --request '${JSON.stringify({ version, revision, sha256 })}'`
      if (!host.composer.submit('new', `Update only the local Automation Lab Desktop launcher. Run this exact command using the terminal, without bypassing any approval or using an alternative installer:\n${command}\nReport whether the command verified installation. Do not restart Hermes, change other profiles, or claim the screen reloaded without checking.`)) throw new Error('draft not ready')
    } catch {
      host.notify({ kind: 'error', message: 'Could not start the update on this device. Nothing was sent to another agent.' })
    } finally { pending.current = false; setBusy(false) }
  } })
}

// Release engineering replaces this only in a reviewed immutable launcher artifact.
// Never populated from storage, RPC, query strings or user-entered repository URLs.
const BOOTSTRAP_RELEASE = {"source": "https://github.com/Carl-Taylor-Automation-Lab/automation-lab-hermes-marketplace.git", "revision": "f389b4ad60f7e3a177b936eb3a9615187317ce3b"}

async function nativeCli(request, profile, argv, timeoutMs = 240_000) {
  if (!explicitProfile(profile)) throw new Error('An explicit profile is required')
  const timeout = Math.min(600, Math.ceil(timeoutMs / 1000))
  const result = await request('cli.exec', { argv: ['-p', profile, ...argv], timeout }, timeout * 1000 + 15_000)
  if (result?.blocked || result?.code !== 0) throw new Error('Native command failed or was denied. Nothing will be retried automatically.')
  return result.output
}

const guarded = (active, request) => async (...args) => {
  if (!active()) throw new Error('Backend/profile changed; reopen the marketplace')
  const result = await request(...args)
  if (!active()) throw new Error('Backend/profile changed; discarded old response')
  return result
}

async function managerInventory(request, profile) {
  const inventory = await request('plugins.manage', { action: 'list', profile })
  if (!Array.isArray(inventory?.plugins)) throw new Error('Native plugin inventory unavailable')
  return inventory.plugins
}

async function scopedRest(request, profile, target, path, options = {}) {
  if (path === '/state') {
    const inventory = await managerInventory(request, profile)
    const installed = inventory.find(row => row.name === ID && row.source !== 'bundled')
    if (!installed || installed.status !== 'enabled') {
      const error = new Error(installed ? 'Marketplace Agent component is disabled; enable the reviewed installation in Agent Plugins.' : 'Marketplace Agent component is not installed on this agent.')
      error.setupRequired = !inventory.some(row => row.name === ID)
      throw error
    }
  } else if (path !== '/updates/notice' && (!target?.id || target.profile !== profile)) throw new Error('Installation destination is unconfirmed')
  const output = await nativeCli(request, profile, ['automation-lab', path.slice(1), '--profile-name', profile,
    '--request', JSON.stringify({ ...options.body, ...(target ? { expected_target: target.id } : {}) })], options.timeoutMs)
  const lines = output.split('\n').filter(line => line.startsWith('AUTOMATION_LAB_JSON:'))
  if (lines.length !== 1) throw new Error('Marketplace CLI is incompatible; install the reviewed Agent release')
  const envelope = JSON.parse(lines[0].slice('AUTOMATION_LAB_JSON:'.length))
  if (!envelope.ok) throw new Error(envelope.error || 'Marketplace operation failed')
  const result = envelope.result
  if (result?.target?.protocol !== 1 || typeof result.target.id !== 'string' || !result.target.id || result.target.profile !== profile || (target && result.target.id !== target.id)) {
    throw new Error('Backend cannot confirm the selected installation destination; reopen the marketplace')
  }
  return result
}

async function setupAgent(request, profile) {
  const release = BOOTSTRAP_RELEASE
  if (!exactRevision(release?.revision)) throw new Error('Publication gate: no reviewed immutable release is configured')
  await nativeCli(request, profile, ['plugins', 'install', release.source, '--ref', release.revision, '--no-enable'])
  // Stock exact-ref installer verifies the detached commit and writes pinned
  // provenance before returning. Never force past scanner/collision refusal.
  await nativeCli(request, profile, ['plugins', 'enable', ID])
  const state = await scopedRest(request, profile, null, '/state')
  if (!state.backend?.enabled || !state.backend.pinned || state.backend.revision !== release.revision || state.backend.source !== release.source) {
    throw new Error('Setup provenance did not match the reviewed release; do not connect GitHub')
  }
  return state
}

const fleetSupported = connection => connection === 'local' && [host.agents, host.profileRoutes, host.requestProfile].every(fn => typeof fn === 'function')
const localRoute = route => route.connectionId === 'local' && route.mode === 'local' && explicitProfile(route.profile) && route.profile === route.targetProfile

async function fleetRoutes(active) {
  // ponytail: the native local registry proves machine authority. Remote roster entries do not.
  const roster = await guarded(active, () => host.agents())()
  const routes = await guarded(active, () => host.profileRoutes())()
  const sources = new Map(roster.sources.map(source => [source.connectionId, source]))
  const usable = routes.filter(route => localRoute(route) && sources.get(route.connectionId)?.kind === 'local' &&
    sources.get(route.connectionId)?.reachable === true && !sources.get(route.connectionId)?.needsSignIn &&
    roster.agents.some(agent => agent.connectionId === route.connectionId && agent.profile === route.profile && agent.reachable !== false))
  return { usable, sources, routes }
}

async function checkFleetAgent(request, route, item, account, previous, intent) {
  const profile = route.targetProfile
  const native = await request('profiles.list', { include_sessions: false, profile })
  if (typeof native?.install_id !== 'string' || !native.install_id || !native.profiles?.some(row => row.name === profile) ||
      (previous?.installId && previous.installId !== native.install_id)) return { skip: 'Native destination could not be confirmed' }
  if (intent === 'library') {
    const state = await scopedRest(request, profile, previous?.target, '/state')
    if (state.features?.library_onboarding !== true) return { skip: 'Library setup is not available on this agent' }
    const plan = await scopedRest(request, profile, state.target, '/library/connector-preview', { timeoutMs: 45_000 })
    if (plan.connector?.state !== 'absent' || typeof plan.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(plan.fingerprint)) {
      return { skip: ['enabled', 'disabled'].includes(plan.connector?.state) ? 'Library already configured' : 'Connector needs individual review' }
    }
    if (previous?.fingerprint && plan.fingerprint !== previous.fingerprint) return { skip: 'Library setup changed since review' }
    return { installId: native.install_id, target: state.target, fingerprint: plan.fingerprint }
  }

  const state = await scopedRest(request, profile, previous?.target, '/state')
  if (state.features?.bulk_install !== true) return { skip: 'Manager does not support safe batch installs' }
  if (state.connected !== true) return { skip: 'Matching GitHub sign-in not verified' }
  const catalog = await scopedRest(request, profile, state.target, '/catalog', { timeoutMs: 120_000 })
  const binding = catalog.install_account
  if (!validAccount(binding) || binding.account_id !== account) return { skip: 'Matching GitHub sign-in not verified' }
  if (previous?.binding && previous.binding.generation !== binding.generation) return { skip: 'GitHub sign-in changed since review' }
  const row = catalog.plugins?.find(row => row.name === item.name && row.marketplace === item.marketplace)
  if (row?.installed || row?.source_conflict || row?.downgrade_blocked) return { skip: 'Already installed or conflicts with an existing package' }
  if (row?.installed !== false || row.enabled === true || row.revision !== item.revision || row.source !== item.source || row.tree_sha !== item.tree_sha) {
    return { skip: 'Exact release not available for a new install' }
  }
  return { installId: native.install_id, target: state.target, binding }
}

const validAccount = binding => Number.isSafeInteger(binding?.account_id) && binding.account_id > 0 &&
  typeof binding.generation === 'string' && /^[0-9a-f]{64}$/.test(binding.generation)

function createPage(ctx, scopeState, refreshScope) {
  function MarketplacePage({ scope, initialTab, fullPage }) {
    const [connection, profile] = JSON.parse(scope)
    const alive = useRef(true)
    useEffect(() => {
      alive.current = true
      return () => { alive.current = false }
    }, [])
    const active = () => alive.current && scopeState.get() === scope && currentScope() === JSON.stringify([connection, profile]) && host.getGateway() === gateway
    const target = useRef(null)
    const gateway = useRef(host.getGateway()).current
    const request = guarded(() => !!gateway && active(), (...args) => gateway.request(...args))
    const rest = (path, options) => scopedRest(request, profile, target.current, path, options)
    const queryClient = useQueryClient()
    const [search, setSearch] = useState('')
    const [flow, setFlow] = useState(null)
    const [confirmDisconnect, setConfirmDisconnect] = useState(false)
    const [copyStatus, setCopyStatus] = useState('idle')
    const copyPending = useRef(false)
    const liveFlow = useRef(null)
    liveFlow.current = flow
    const [tab, setTab] = useState(initialTab || null)
    const [marketplace, setMarketplace] = useState('all')
    const installPending = useRef(false)
    const [review, setReview] = useState(null)
    const [removal, setRemoval] = useState(null)
    const [pluginDetails, setPluginDetails] = useState(null)
    const [restartNotice, setRestartNotice] = useState({})
    const [restartOpen, setRestartOpen] = useState(false)
    const [restarting, setRestarting] = useState(false)
    const [fleet, setFleet] = useState(null)
    const fleetPending = useRef(false)

    const state = useQuery({
      queryKey: key('state', scope),
      queryFn: () => rest('/state'),
      retry: false
    })
    if (!target.current && !state.isError) target.current = state.data?.target
    // ponytail: do not carry unverified or dismissed restart claims across visits.
    const restartProcesses = new Set(Object.values(restartNotice).flat())
    const rememberRestart = (name, result) => {
      if (!active()) return
      const processes = result?.restart_required === true && Array.isArray(result.restart_processes)
        ? result.restart_processes.filter(process => process === 'gateway' || process === 'backend') : []
      setRestartNotice(previous => ({ ...previous, [name]: processes }))
    }
    const destinationName = useQuery({
      queryKey: key('connection-label', scope), retry: false,
      queryFn: async () => {
        if (connection === 'local') return { label: 'Local', kind: 'local' }
        const rows = await host.connections()
        if (!active()) throw new Error('Connection changed')
        const row = rows.find(row => row.id === connection)
        return { label: row?.label || 'Connection name unavailable', kind: row?.cloudMachineId || row?.kind === 'cloud' ? 'cloud' : 'remote' }
      }
    })
    const destination = `${destinationName.data?.label || 'Connection name unavailable'} → ${target.current?.profile || 'destination unavailable'}`
    const catalog = useQuery({
      queryKey: key('catalog', scope, target.current?.id),
      staleTime: 3_600_000,
      refetchOnWindowFocus: false,
      queryFn: () => rest('/catalog', { timeoutMs: 120_000 }),
      enabled: !state.isError && state.data?.connected === true && !!target.current,
      retry: false
    })
    useEffect(() => {
      if (active() && !catalog.isError && state.data?.connected === true && catalog.data?.target?.id === target.current?.id && catalog.data) {
        notifyPackageUpdates(ctx, scope, catalog.data)
      }
    }, [catalog.data, catalog.isError, state.data?.connected, scope])
    const settingsPending = useRef(false)
    const changeUpdates = useMutation({
      retry: false,
      mutationFn: async auto_updates => {
        const live = await rest('/state')
        if (live.features?.scheduled_updates !== true || live.connected !== true) throw new Error('Scheduled updates are unavailable on this agent.')
        await rest('/settings', { method: 'POST', body: { auto_updates } })
        const saved = await rest('/state')
        if (saved.auto_updates !== auto_updates) throw new Error('Could not confirm the update preference.')
        return saved
      },
      onSuccess: saved => { if (active()) queryClient.setQueryData(key('state', scope), saved) },
      onError: error => { if (active()) host.notify({ kind: 'error', message: error.message }) },
      onSettled: () => { settingsPending.current = false }
    })
    const openGitHub = async () => {
      if (!active()) return
      // ponytail: the SDK uses native IPC; window.open is denied by Electron.
      if (!await ctx.os.openExternal(GITHUB_DEVICE_URL) && active()) {
        host.notify({ kind: 'error', message: 'Could not open your browser. Open https://github.com/login/device manually and enter the code shown here.' })
      }
    }
    const copyCode = async () => {
      if (!active() || !flow || liveFlow.current !== flow || copyPending.current) return
      copyPending.current = true
      setCopyStatus('pending')
      try {
        const copied = await ctx.os.writeClipboard(flow.user_code)
        if (active() && liveFlow.current === flow) setCopyStatus(copied === true ? 'copied' : 'failed')
      } catch {
        if (active() && liveFlow.current === flow) setCopyStatus('failed')
      } finally {
        copyPending.current = false
      }
    }
    const copyAndOpenGitHub = async () => {
      if (!active() || !flow || liveFlow.current !== flow || copyPending.current) return
      await copyCode()
      if (active() && liveFlow.current === flow) await openGitHub()
    }
    const startAuth = useMutation({
      mutationFn: () => rest('/auth/start', { method: 'POST' }),
      onSuccess: next => {
        if (!active()) return
        setCopyStatus('idle')
        setFlow(next)
      },
      onError: error => active() && host.notify({ kind: 'error', message: error instanceof Error ? error.message : 'Could not start GitHub connection' })
    })
    const disconnect = useMutation({
      mutationFn: () => rest('/logout', { method: 'POST' }),
      onSuccess: async () => {
        if (!active()) return
        setFlow(null)
        await queryClient.invalidateQueries({ queryKey: key('state', scope) })
        queryClient.removeQueries({ queryKey: key('catalog', scope) })
      },
      onError: error => active() && host.notify({ kind: 'error', message: error instanceof Error ? error.message : 'Could not confirm GitHub was disconnected. Check this agent before retrying.' })
    })
    const exactSingleInstall = state.data?.features?.exact_single_install === true
    const install = useMutation({
      mutationFn: async ({ name, marketplace, requested_revision, reviewed_revision }) => {
        const result = await rest('/install', {
          method: 'POST',
          body: { name, marketplace, requested_revision, reviewed_revision, enable: true },
          timeoutMs: 700_000
        })
        if (result.review_required === true && result.revision === requested_revision && result.name === name && result.marketplace === marketplace) return result
        if (result.review_required || result.ok !== true) throw new Error('Install was not confirmed. Review the catalogue and try again.')
        return result
      },
      onSuccess: (result, item) => {
        if (!active()) return
        if (result.review_required) { setReview(result); return }
        setReview(null)
        const previous = catalog.data?.plugins.find(row => row.name === item.name && row.marketplace === item.marketplace)
        const staysDisabled = previous?.installed && !previous.enabled
        rememberRestart(result.name, staysDisabled ? null : result)
        host.notify({ kind: 'success', message: `${result.name} ${result.version} installed.${staysDisabled ? ' This plugin stays disabled.' : ''}` })
        void queryClient.invalidateQueries({ queryKey: key('catalog', scope) })
      },
      onError: error => {
        if (!active()) return
        setReview(null)
        void queryClient.invalidateQueries({ queryKey: key('catalog', scope) })
        host.notify({ kind: 'error', message: error instanceof Error ? error.message : 'Install failed' })
      },
      onSettled: () => { installPending.current = false }
    })
    const installPackage = item => {
      if (!active() || !exactSingleInstall || !exactRevision(item.requested_revision)
          || fleetPending.current || installPending.current || remove.isPending || toggle.isPending) return
      // ponytail: one manual install at a time, matching the backend lock.
      installPending.current = true
      install.mutate(item)
    }

    const remove = useMutation({
      mutationFn: item => rest('/uninstall', { method: 'POST', body: { name: item.name, marketplace: item.marketplace, confirm_name: item.name } }),
      onSuccess: (_result, item) => {
        if (!active()) return
        setRemoval(null)
        rememberRestart(item.name, null)
        void queryClient.invalidateQueries({ queryKey: key('catalog', scope) })
      },
      onError: error => active() && host.notify({ kind: 'error', message: error.message })
    })
    const toggle = useMutation({
      mutationFn: item => rest('/enabled', { method: 'POST', body: { name: item.name, enabled: !item.enabled } }),
      onSuccess: (result, item) => {
        if (!active()) return
        rememberRestart(item.name, item.enabled ? null : result)
        void catalog.refetch()
      },
      onError: error => active() && host.notify({ kind: 'error', message: error.message })
    })
    useEffect(() => {
      if (!flow) return undefined
      let stopped = false
      let timer
      const poll = async () => {
        try {
          const result = await rest('/auth/poll', {
            method: 'POST',
            body: { flow_id: flow.flow_id }
          })
          if (stopped || !active()) return
          if (result.status === 'connected') {
            setFlow(null)
            await queryClient.invalidateQueries({ queryKey: key('state', scope) })
            if (active()) host.notify({ kind: 'success', message: `Connected to GitHub as ${result.username}` })
            return
          }
          timer = window.setTimeout(poll, Math.max(1, result.retry_after || flow.interval) * 1000)
        } catch (error) {
          if (!stopped && active()) {
            setFlow(null)
            host.notify({ kind: 'error', message: error instanceof Error ? error.message : 'GitHub connection failed' })
          }
        }
      }
      timer = window.setTimeout(poll, flow.interval * 1000)
      return () => {
        stopped = true
        window.clearTimeout(timer)
      }
    }, [connection, ctx, flow, profile, queryClient])

    const setupPending = useRef(false)
    const setup = useMutation({
      mutationFn: () => setupAgent(request, profile),
      onSuccess: result => {
        if (!active()) return
        target.current = result.target
        queryClient.setQueryData(key('state', scope), result)
      },
      onError: error => { if (active()) host.notify({ kind: 'error', message: error.message }) },
      onSettled: () => { setupPending.current = false }
    })
    const packageFleet = fleetSupported(connection) && state.data?.features?.bulk_install === true &&
      state.data.connected === true && !catalog.isError && validAccount(catalog.data?.install_account)
    const routedRequest = route => guarded(active, (method, params, timeout) => host.requestProfile(route, method, params, timeout))
    const fleetBusy = fleet?.phase === 'checking' || fleet?.phase === 'installing'
    const mutationBusy = () => installPending.current || setupPending.current || settingsPending.current || remove.isPending || toggle.isPending || disconnect.isPending
    const beginFleet = async (item, intent) => {
      // ponytail: no batch manager bootstrap without a native pre-write destination fence.
      if (!item && intent !== 'library') return
      if (!active() || !fleetSupported(connection) || fleetPending.current || mutationBusy() ||
          (item && (!packageFleet || !exactRevision(item.revision) || item.source_conflict || item.downgrade_blocked))) return
      const account = item ? catalog.data.install_account.account_id : null
      fleetPending.current = true
      setFleet({ item, intent, phase: 'checking', rows: [] })
      const rows = []
      try {
        const { usable, sources, routes } = await fleetRoutes(active)
        for (const route of routes) {
          if (!active()) return
          const source = sources.get(route.connectionId)
          const row = { route, label: `${source?.label || route.connectionId} → ${route.targetProfile}`,
            key: JSON.stringify([route.connectionId, route.profile]) }
          let check
          if (!usable.includes(route)) check = { skip: !localRoute(route) ? 'Remote authority not verified' : 'Offline or sign-in unavailable' }
          else {
            try {
              const expected = { installId: source.installId, target: route.profile === profile && (item || intent === 'library') ? target.current : undefined }
              check = await checkFleetAgent(routedRequest(route), route, item, account, expected, intent)
            } catch { check = { skip: 'Manager, account access or destination could not be verified' } }
          }
          rows.push({ ...row, ...check })
        }
      } catch { /* No verified routes; the preview will say so. */ }
      finally {
        if (active()) setFleet({ item, intent, account, rows, selected: [], phase: 'preview' })
        fleetPending.current = false
      }
    }

    const applyFleet = async preview => {
      if (!active() || fleetPending.current || preview.phase !== 'preview' || !preview.selected.length || mutationBusy()) return
      fleetPending.current = true
      setFleet({ ...preview, phase: 'installing' })
      const rows = []
      let currentInstall = false
      try {
        const { usable } = await fleetRoutes(active).catch(() => ({ usable: [] }))
        for (const row of preview.rows) {
          if (!active()) return
          let outcome = row.skip ? `Skipped: ${row.skip}` : 'Not selected'
          if (!row.skip && preview.selected.includes(row.key)) {
            try {
              const route = usable.find(route => route.connectionId === row.route.connectionId &&
                route.profile === row.route.profile && route.targetProfile === row.route.targetProfile)
              if (!route) outcome = 'Skipped: route no longer verified'
              else {
                const request = routedRequest(route)
                const fresh = await checkFleetAgent(request, route, preview.item, preview.account, row, preview.intent)
                if (fresh.skip) outcome = `Skipped: ${fresh.skip}`
                else if (preview.intent === 'library') {
                  const result = await scopedRest(request, route.targetProfile, fresh.target, '/library/connector-add', {
                    body: { fingerprint: fresh.fingerprint, consent: true }, timeoutMs: 60_000
                  })
                  outcome = result.connector?.state === 'disabled'
                    ? 'Connector added. Open Connectors on this agent to enable it and sign in.'
                    : 'Connector setup not confirmed. Check this agent before trying again.'
                } else {
                  const { name, marketplace, revision } = preview.item
                  const result = await scopedRest(request, route.targetProfile, fresh.target, '/install', {
                    body: { name, marketplace, new_install_revision: revision, install_account: fresh.binding, enable: true }, timeoutMs: 700_000
                  })
                  if (result.review_required === true) outcome = 'Not installed: security review required on this agent'
                  else if (result.skipped) outcome = 'Skipped: already installed'
                  else if (result.ok !== true || result.name !== name) outcome = 'Install not confirmed. Check this agent before trying again.'
                  else {
                    if (route.profile === profile && fresh.target.id === target.current?.id) {
                      currentInstall = true
                      rememberRestart(name, result)
                    }
                    outcome = result.restart_required ? 'Installed. Restart this agent when ready.' : 'Installed'
                  }
                }
              }
            } catch { outcome = 'Not confirmed. Check this agent before trying again.' }
          }
          rows.push({ ...row, outcome })
        }
        if (!active()) return
        setFleet({ ...preview, phase: 'results', rows })

        if (currentInstall) void queryClient.invalidateQueries({ queryKey: key('catalog', scope) })
      } finally { fleetPending.current = false }
    }

    const eligible = fleet?.rows.filter(row => !row.skip) || []
    const fleetPanel = fleet ? jsxs('section', { role: 'region', 'aria-label': 'Agent install preview and results',
      className: 'max-h-64 shrink-0 space-y-2 overflow-auto border-b border-(--ui-stroke-secondary) px-4 py-3 text-sm', children: [
        jsx('h2', { children: fleet.intent === 'library' ? 'Add the Library to local agents' : fleet.item ? `Install ${fleet.item.name} on local agents` : 'Set up Automation Lab on local agents' }),
        jsx('p', { children: 'Only verified profiles on this computer are eligible. Remote agents are not included. No automatic retries or restarts.' }),
        jsx('p', { children: fleet.intent === 'library' ? 'Adds the connector turned off. Enable it and sign in separately on each agent. No rules are edited.' : `Exact revision: ${fleet.item?.revision || BOOTSTRAP_RELEASE.revision}` }),
        fleetBusy ? jsx('p', { role: 'status', children: fleet.phase === 'checking' ? 'Checking agents…' : fleet.intent === 'library' ? 'Adding Library connectors…' : 'Installing on selected agents…' }) : null,
        fleet.phase === 'preview' && !eligible.length ? jsx('p', { role: 'status', children: 'No eligible local profiles could be verified.' }) : null,
        fleet.phase === 'preview' && eligible.length > 1 ? jsx(Button, { onClick: () => setFleet({ ...fleet, selected: eligible.map(row => row.key) }), children: 'Select all eligible' }) : null,
        jsx('ul', { children: fleet.rows.map(row => jsx('li', { children: fleet.phase === 'preview' && !row.skip
          ? jsxs('label', { className: 'flex items-center gap-2', children: [jsx('input', { type: 'checkbox', checked: fleet.selected.includes(row.key), onChange: event => {
              const checked = event.target.checked
              setFleet(current => ({ ...current, selected: checked ? [...current.selected, row.key] : current.selected.filter(key => key !== row.key) }))
            } }), row.label] })
          : `${row.label}${row.outcome || row.skip ? ` — ${row.outcome || `Skipped: ${row.skip}`}` : ''}` }, row.key)) }),
        fleet.phase === 'preview' ? jsx(Button, { disabled: !fleet.selected.length, onClick: () => void applyFleet(fleet), children: fleet.intent === 'library' ? 'Confirm Library setup on selected agents' : 'Confirm install on selected agents' }) : null,
        fleet.phase === 'preview' || fleet.phase === 'results' ? jsx(Button, { variant: 'ghost', onClick: () => setFleet(null), children: fleet.phase === 'results' ? 'Dismiss results' : 'Cancel preview' }) : null
      ] }) : null
    const plugins = catalog.isError ? [] : catalog.data?.plugins || []
    useEffect(() => {
      if (catalog.data && tab === null) setTab(plugins.some(item => item.installed) ? 'installed' : 'browse')
    }, [catalog.data, tab])
    const selectedTab = tab || (plugins.some(item => item.installed) ? 'installed' : 'browse')
    const groups = useMemo(() => {
      const needle = search.trim().toLowerCase()
      const matches = (catalog.isError ? [] : catalog.data?.plugins || []).filter(item =>
        (marketplace === 'all' || item.marketplace === marketplace) &&
        `${item.name} ${item.display_name} ${item.description}`.toLowerCase().includes(needle))
      return {
        browse: matches.filter(item => !item.installed && compatibilityLabel(item.hermes_compatibility))
          .sort((a, b) => Number(b.hermes_compatibility === 'hermes') - Number(a.hermes_compatibility === 'hermes')),
        installed: matches.filter(item => item.installed),
        updates: matches.filter(item => item.installed && item.update_available)
      }
    }, [catalog.data, catalog.isError, search, marketplace])
    const rows = groups[selectedTab]
    const marketplaces = [...new Map(plugins.map(item => [item.marketplace, item.marketplace_label])).entries()]

    const picker = jsx(AgentPicker, { scope, disabled: fleetBusy || mutationBusy() || !!flow })
    if (state.isLoading) return jsxs('div', { className: 'space-y-4 p-6', children: [picker,
      jsxs('p', { role: 'status', className: 'flex items-center gap-2 text-sm', children: [
        sdk.GlyphSpinner ? jsx(sdk.GlyphSpinner, {}) : null, 'Checking Automation Lab on this agent…'
      ] })
    ] })
    if (state.isError) {
      const error = setup.error || state.error
      const message = error instanceof Error ? error.message : 'Backend connection failed'
      const missing = state.error?.setupRequired === true && !setup.isError
      const selectedTarget = jsx('p', {
        className: 'rounded-md border border-(--ui-stroke-secondary) px-4 py-3 text-sm',
        style: { overflowWrap: 'anywhere' },
        children: `Selected agent: ${destinationName.data?.label || 'Connection name unavailable'} → Profile: ${profile}`
      })
      // ponytail: native details gives keyboard-accessible disclosure without extra state.
      const details = jsxs('details', { className: 'text-sm text-(--ui-text-secondary)', children: [
        jsx('summary', { className: 'cursor-pointer py-3', children: 'Setup details' }),
        missing ? jsxs('div', { className: 'space-y-2', style: { overflowWrap: 'anywhere' }, children: [
          jsx('p', { children: 'Setup installs and enables the Automation Lab Agent component in the selected profile. No agent restart is needed.' }),
          jsx('p', { children: 'This uses your administrator access to the agent. Profiles keep settings separate; they do not limit OS permissions.' }),
          BOOTSTRAP_RELEASE ? jsxs('div', { children: [
            jsx('p', { children: `Source: ${BOOTSTRAP_RELEASE.source}` }),
            jsx('p', { children: `Exact revision: ${BOOTSTRAP_RELEASE.revision}` })
          ] }) : null
        ] }) : jsx('p', { style: { overflowWrap: 'anywhere' }, children: message })
      ] })
      if (missing) return jsxs('main', { className: 'h-full space-y-4 overflow-y-auto p-6', children: [picker,
        jsxs('section', { 'aria-label': 'Set up Automation Lab', className: 'mx-auto max-w-xl rounded-lg border border-(--ui-stroke-secondary) p-6', children: [
          jsx('h2', { className: 'text-lg font-semibold', children: 'Set up Automation Lab on this agent' }),
          jsx('p', { className: 'mt-2 mb-4 text-sm text-(--ui-text-secondary)', children: 'Add Automation Lab so this agent can use the Library and install member plugins.' }),
          jsx('ol', { 'aria-label': 'Setup steps', className: 'my-6 space-y-4', children: [
            ['Set up this agent', null],
            ['Connect what you need', 'Use your Lab email for the Library, or GitHub for member plugins.'],
            ['Start using the Lab', null]
          ].map(([label, why], index) => jsxs('li', { className: 'flex items-start gap-3', children: [
            jsx('span', { 'aria-hidden': true, className: 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-(--ui-stroke-secondary) text-xs', children: index + 1 }),
            jsxs('div', { children: [jsx('p', { className: 'text-sm font-medium', children: label }),
              why ? jsx('p', { className: 'mt-1 text-sm text-(--ui-text-secondary)', children: why }) : null] })
          ] }, label)) }),
          jsx(Button, { disabled: !BOOTSTRAP_RELEASE || setup.isPending || fleetBusy,
            onClick: () => { if (active() && !setupPending.current && !fleetPending.current) { setupPending.current = true; setup.mutate() } },
            children: setup.isPending ? 'Setting up Automation Lab…' : 'Set up Automation Lab' }),

          jsxs('p', { role: 'status', className: 'mt-2 flex items-center gap-2 text-sm text-(--ui-text-secondary)', children: [
            setup.isPending && sdk.GlyphSpinner ? jsx(sdk.GlyphSpinner, {}) : null, setup.isPending
            ? 'Installing and checking Automation Lab on this agent…'
            : !BOOTSTRAP_RELEASE ? 'Setup is not available yet. A reviewed release is needed before we can continue.' : '' ] }),
          details
        ] })
      ] })
      const auth = /\b401\b|unauthorized/i.test(message)
      const denied = /\b403\b|denied|forbidden/i.test(message) && !message.includes('failed or was denied')
      const network = /network|timed? out|fetch|offline/i.test(message)
      return jsx(ErrorState, {
        title: auth ? 'Sign in to your agent again' : denied ? 'The agent could not allow this step' : network ? 'We couldn’t reach your agent' : setup.isError ? 'Setup could not finish' : 'Installation destination unavailable',
        description: auth ? 'Your agent sign-in needs attention. Reconnect to the agent, then check again.'
          : denied ? 'Check your access with the agent’s owner. Nothing will be retried automatically.'
          : network ? 'Check your connection, then try the destination check again.'
          : 'Check the selected agent and profile before continuing. Open Setup details for the reason. Nothing will be retried automatically.',
        children: jsxs('div', { className: 'space-y-3 text-left', children: [
          jsx(AgentPicker, { scope, disabled: setup.isPending }), selectedTarget, details,
          jsx(Button, { disabled: setup.isPending, onClick: () => { if (active()) refreshScope() }, children: 'Retry destination check' })
        ] })
      })
    }

    return jsxs('div', {
      className: 'flex h-full flex-col overflow-hidden',
      children: [
        jsxs('header', {
          className: 'flex shrink-0 items-center justify-between gap-4 border-b border-(--ui-stroke-secondary) px-6 py-4',
          children: [
            jsxs('div', {
              children: [
                state.data?.connected ? jsx(fullPage ? 'h2' : 'h1', { className: 'text-lg font-semibold', children: fullPage ? 'Marketplace' : 'Automation Lab Marketplace' }) : null,
                picker
              ]
            }),
            state.data?.connected
              ? jsxs('div', {
                  className: 'flex items-center gap-2',
                  children: [
                    jsx(Badge, { children: `GitHub: ${state.data.username || 'connected'}` }),
                    jsx(Button, {
                      variant: 'ghost',
                      disabled: disconnect.isPending || fleetBusy || changeUpdates.isPending,
                      onClick: () => setConfirmDisconnect(true), children: 'Manage GitHub'
                    })
                  ]
                })
              : null
          ]
        }),
        jsx(Dialog, { open: confirmDisconnect, onOpenChange: setConfirmDisconnect, children: jsxs(DialogContent, { children: [
          jsx(DialogTitle, { children: 'Disconnect GitHub from this agent?' }),
          jsx(DialogDescription, { children: `${destination} will lose access to private plugin downloads and updates until you sign in again. Installed plugins and the Library stay as they are.` }),
          jsx(Button, { variant: 'destructive', disabled: disconnect.isPending || fleetBusy || changeUpdates.isPending, onClick: () => {
            if (!active() || fleetPending.current || settingsPending.current) return
            setConfirmDisconnect(false)
            disconnect.mutate()
          }, children: 'Disconnect GitHub' }),
          jsx(Button, { variant: 'ghost', onClick: () => setConfirmDisconnect(false), children: 'Keep connected' })
        ] }) }),
        fleetPanel,
        connection !== 'local' && state.data?.features?.library_onboarding === true && target.current
          ? jsx(LabHealth, { rest, active, disabled: fleetBusy || mutationBusy() }, `health:${target.current.id}`) : null,
        connection === 'local' && state.data?.features?.library_onboarding === true && target.current
          ? jsx(LabLibrary, { rest, request, active, disabled: fleetBusy || mutationBusy(), profile, scope, targetId: target.current.id, destination,
            onChanged: () => void queryClient.invalidateQueries({ queryKey: key('state', scope) }) }, `library:${target.current.id}`) : null,

        connection === 'local' && state.data?.connected === true && state.data.features?.bulk_install === false
          ? jsx('p', { className: 'px-6 py-2 text-sm text-(--ui-text-secondary)', children: 'Hermes installs private plugins one agent at a time. Switch agents at the top.' }) : null,
        connection === 'local' && state.data?.connected === true && state.data.features?.scheduled_updates === true && typeof state.data.auto_updates === 'boolean'
          ? jsxs('section', { className: 'space-y-1 px-6 py-2 text-sm', children: [
              jsxs('label', { className: 'flex items-center gap-2', children: [
                jsx(Switch, { checked: state.data.auto_updates, disabled: changeUpdates.isPending || fleetBusy, onCheckedChange: value => {
                  if (!active() || fleetPending.current || settingsPending.current || typeof value !== 'boolean') return
                  settingsPending.current = true
                  changeUpdates.mutate(value)
                } }),
                'Automatically update installed private packages on this agent'
              ] }),
              jsx('p', { children: 'Off unless you opt in. Does not update the launcher or restart this agent.' }),
              typeof state.data.auto_update_status?.message === 'string' ? jsx('p', { role: 'status', children: state.data.auto_update_status.message }) : null
            ] }) : null,
        restartProcesses.size > 0
          ? jsxs('section', {
              'aria-label': 'Agent restart reminder',
              className: 'flex shrink-0 flex-wrap items-center gap-2 border-b border-(--ui-stroke-secondary) px-6 py-2 text-sm',
              children: [
                jsx('p', { role: 'status', children: restartProcesses.has('backend')
                  ? destinationName.data?.kind === 'cloud' ? 'Restart this machine in Hermes Cloud to finish setup.'
                    : connection === 'local' ? 'The local backend needs a restart. Reopen Hermes if Desktop runs it; otherwise restart the separately running backend.'
                      : 'Ask the server owner to restart the Hermes backend for this agent.'
                  : destinationName.data?.kind === 'cloud' ? 'Restart this machine in Hermes Cloud to load the plugin in its gateway.'
                    : 'The Hermes gateway needs a restart to load the plugin.' }),
                restartProcesses.has('gateway') && connection === 'local' && profile === 'default' && typeof host.restartGateway === 'function'
                  ? jsx(Button, { disabled: restarting || fleetBusy || mutationBusy(), onClick: () => setRestartOpen(true), children: restarting ? 'Restarting gateway…' : 'Restart gateway' }) : null,
                jsx(Dialog, { open: restartOpen, onOpenChange: setRestartOpen, children: jsxs(DialogContent, { children: [
                  jsx(DialogTitle, { children: 'Restart the local Hermes gateway?' }),
                  jsx(DialogDescription, { children: 'Wait for active work to finish. This can briefly interrupt other agents that share this gateway.' }),
                  jsx(Button, { onClick: async () => {
                    if (!active() || restarting || fleetBusy || mutationBusy()) return
                    setRestartOpen(false)
                    setRestarting(true)
                    try {
                      if (await host.restartGateway() === true && active()) setRestartNotice(previous => Object.fromEntries(
                        Object.entries(previous).map(([name, processes]) => [name, processes.filter(process => process !== 'gateway')])) )
                    } finally { setRestarting(false) }
                  }, children: 'Confirm restart' })
                ] }) }),
                jsx(Button, { variant: 'ghost', onClick: () => setRestartNotice({}), children: 'Hide reminder' })
              ]
            })
          : null,
        !state.data?.configured
          ? jsx(ErrorState, {
              title: 'Sign-in is not ready yet',
              description: 'Ask the person who manages Automation Lab to finish setting up GitHub sign-in.'
            })
          : !state.data?.connected
            ? jsx('div', {
                className: 'min-h-0 flex-1 overflow-y-auto p-6',
                children: flow
                  ? jsxs('div', {
                      className: 'mx-auto max-w-xl rounded-lg border border-(--ui-stroke-secondary) p-6',
                      children: [
                        jsx('h2', { className: 'text-lg font-semibold', children: 'Finish signing in' }),
                        jsx(Button, { disabled: copyStatus === 'pending', onClick: () => void copyAndOpenGitHub(), children: 'Copy code and open GitHub' }),
                        jsxs('ol', { className: 'mt-4 space-y-4 text-left', children: [
                          jsxs('li', { children: [
                            jsx('h3', { className: 'font-medium', children: '1. Copy code' }),
                            jsx('div', { className: 'my-2 select-text rounded-md border border-(--ui-stroke-secondary) p-4 font-mono text-xl tracking-widest', children: flow.user_code }),
                            jsx(Button, { disabled: copyStatus === 'pending', onClick: () => void copyCode(),
                              children: copyStatus === 'pending' ? 'Copying…' : copyStatus === 'copied' ? 'Copied' : 'Copy code' }),
                            jsx('p', { role: 'status', className: 'mt-2 text-sm', children:
                              copyStatus === 'failed' ? 'Could not copy. Select the code above and copy it manually, or try again.' :
                              copyStatus === 'copied' ? 'Code copied to clipboard.' : '' })
                          ] }),
                          jsxs('li', { children: [
                            jsx('h3', { className: 'font-medium', children: '2. Open GitHub and paste code' }),
                            jsx(Button, { asChild: true, variant: 'link', children: jsx('a', {
                              href: GITHUB_DEVICE_URL,
                              onClick: event => { event.preventDefault(); void openGitHub() },
                              children: 'Open GitHub'
                            }) }),
                            jsx('p', { className: 'text-xs text-(--ui-text-tertiary)', children: GITHUB_DEVICE_URL })
                          ] }),
                          jsxs('li', { children: [
                            jsx('h3', { className: 'font-medium', children: '3. Return here' }),
                            jsx('p', { role: 'status', className: 'mt-2 text-sm text-(--ui-text-tertiary)', children: 'Waiting for you to finish on GitHub. Your plugins will appear here when you’re done.' })
                          ] })
                        ] })
                      ]
                    })
                  : jsxs('div', {
                      className: 'mx-auto max-w-xl rounded-lg border border-(--ui-stroke-secondary) p-6',
                      children: [
                        jsx('h2', { className: 'text-lg font-semibold', children: 'See your plugins' }),
                        jsx('p', { className: 'mt-2 text-sm text-(--ui-text-secondary)', children: 'GitHub sign-in is for private plugin downloads.' }),
                        state.data?.features?.library_onboarding === true && connection === 'local'
                          ? jsx('p', { className: 'mt-2 text-sm text-(--ui-text-secondary)', children: 'Only want the Library? Choose Set up Library above. Use your Automation Lab membership email, not GitHub.' }) : null,
                        jsx('p', { className: 'my-4 text-sm text-(--ui-text-secondary)', children: 'Get a code, then paste it on GitHub to approve your access.' }),
                        jsx(Button, {
                          disabled: startAuth.isPending,
                          onClick: () => startAuth.mutate(),
                          children: startAuth.isPending ? 'Getting your code…' : 'Connect GitHub'
                        }),
                        jsx('p', { role: 'status', className: 'mt-2 text-sm text-(--ui-text-secondary)', children: startAuth.isPending ? 'Getting a sign-in code from GitHub.' : '' }),
                        jsx('p', { className: 'mt-2 text-sm', children: 'GitHub sign-in applies only to the selected agent.' })
                      ]
                    })
              })
            : jsxs('main', {
                className: 'flex min-h-0 flex-1 flex-col gap-4 p-6',
                children: [
                  removal ? jsxs('section', { role: 'region', 'aria-label': 'Confirm uninstall', children: [
                    jsx('h2', { children: `Uninstall ${removal.name} from ${destination}?` }),
                    jsx('p', { children: 'Disable keeps the package installed. Uninstall removes its entire package folder and install record. Separate user skills, memories and plugin data are kept. Files edited inside the package folder will be removed. Restart afterward to unload running code.' }),
                    jsx(Button, { disabled: fleetBusy || remove.isPending || install.isPending || toggle.isPending, onClick: () => { if (active() && !fleetPending.current) remove.mutate(removal) }, children: `Confirm uninstall ${removal.name} from ${destination}` }),
                    jsx(Button, { variant: 'ghost', disabled: remove.isPending, onClick: () => setRemoval(null), children: 'Cancel uninstall' })
                  ] }) : null,
                  !exactSingleInstall ? jsx('p', { children: 'Update the Automation Lab manager on this agent to install a reviewed revision.' }) : null,
                  review ? jsxs('section', { role: 'region', 'aria-label': 'Plugin security review', children: [
                    jsx('h2', { children: `Review ${review.name} before installing` }),
                    jsx('pre', { className: 'max-h-64 overflow-auto whitespace-pre-wrap text-xs', children: review.report }),
                    jsx('p', { children: `Only continue if you trust revision ${review.revision}. Dangerous findings cannot be overridden.` }),
                    jsx(Button, { disabled: !exactSingleInstall || install.isPending, onClick: () => installPackage({
                      name: review.name, marketplace: review.marketplace, requested_revision: review.revision, reviewed_revision: review.revision
                    }), children: install.isPending ? 'Installing…' : 'I reviewed the findings — install this revision' }),
                    jsx(Button, { variant: 'ghost', onClick: () => setReview(null), children: 'Cancel' })
                  ] }) : null,
                  jsxs(Tabs, { value: selectedTab, onValueChange: setTab, children: [
                    jsx(TabsList, { 'aria-label': 'Plugin views', children: Object.entries({ browse: 'Browse', installed: 'Installed', updates: 'Updates' }).map(([value, label]) =>
                      jsx(TabsTrigger, { value, id: `marketplace-tab-${value}`, 'aria-controls': 'marketplace-results', children: catalog.isError || !catalog.data ? label : `${label} (${groups[value].length})` }, value)) })
                  ] }),
                  marketplaces.length > 1 ? jsxs('label', { className: 'flex items-center gap-2 text-sm', children: [
                    'Marketplace',
                    jsx('select', { 'aria-label': 'Marketplace', value: marketplace, onChange: event => setMarketplace(event.target.value),
                      children: [jsx('option', { value: 'all', children: 'All marketplaces' }),
                        ...marketplaces.map(([value, label]) => jsx('option', { value, children: label }, value))] })
                  ] }) : null,
                  install.isPending ? jsx('p', { role: 'status', children: `Installing ${install.variables?.name} from ${install.variables?.marketplace}… This may take a little while.` }) : null,
                  jsx(Input, {
                    value: search,
                    onChange: event => setSearch(event.target.value),
                    placeholder: 'Search plugins…',
                    'aria-label': 'Search Automation Lab plugins'
                  }),
                  catalog.isLoading
                    ? jsxs('p', { role: 'status', className: 'flex items-center gap-2 text-sm', children: [sdk.GlyphSpinner ? jsx(sdk.GlyphSpinner, {}) : null, 'Loading plugins available to this agent…'] })
                    : catalog.isError
                      ? jsx(ErrorState, {
                          title: 'Could not load the marketplace',
                          description: catalog.error instanceof Error ? catalog.error.message : 'Try again.',
                          children: jsxs('div', {
                            className: 'flex gap-2',
                            children: [
                              jsx(Button, { onClick: () => void catalog.refetch(), children: 'Try again' }),
                              jsx(Button, { variant: 'ghost', onClick: () => setConfirmDisconnect(true), children: 'Manage GitHub' })
                            ]
                          })
                        })
                      : jsxs('div', {
                          role: 'tabpanel', id: 'marketplace-results', 'aria-labelledby': `marketplace-tab-${selectedTab}`, tabIndex: 0,
                          className: 'grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3 overflow-y-auto',
                          children: [!rows.length ? jsx('p', { role: 'status', children:
                            search.trim() || marketplace !== 'all'
                              ? 'No plugins match these filters in this tab. Try another tab or clear your search and marketplace filter.'
                              : !plugins.length ? 'No plugins are available to this GitHub account. Only marketplaces you have access to are shown.'
                                : { browse: 'You’ve installed all available plugins. Manage them in Installed.', installed: 'No plugins installed yet. Find your first plugin in Browse.', updates: 'All up to date. No plugin updates are available.' }[selectedTab]
                          }) : null, ...rows.map(item =>
                            jsxs('article', {
                              className: 'flex flex-col rounded-lg border border-(--ui-stroke-secondary) p-4',
                              children: [
                                jsx('h2', { className: 'font-medium', children: item.display_name }),
                                jsxs('div', { className: 'mt-2 flex flex-wrap items-center gap-2', children: [
                                  compatibilityLabel(item.hermes_compatibility) ? jsx(Badge, { variant: 'outline', children: compatibilityLabel(item.hermes_compatibility) }) : null,
                                  marketplaces.length > 1 ? jsx('span', { className: 'text-xs text-(--ui-text-secondary)', children: item.marketplace_label }) : null
                                ] }),
                                jsx('p', {
                                  className: 'mt-2 line-clamp-3 text-sm text-(--ui-text-tertiary)',
                                  children: item.description
                                }),
                                item.connectors > 0 && !item.installed ? jsx('p', { className: 'mt-2 text-xs text-(--ui-text-secondary)', children: 'Some connected apps may ask you to sign in.' }) : null,
                                item.installed ? jsx('p', { className: 'mt-2 text-sm', children: item.source_conflict ? 'Installed from another source' : item.downgrade_blocked ? 'A newer version is already installed' : item.enabled ? 'On for this agent' : 'Off for this agent' }) : null,
                                jsxs('div', {
                                  className: 'mt-auto flex flex-wrap gap-2 pt-4',
                                  children: [(!item.installed || item.update_available) && !item.source_conflict && !item.downgrade_blocked ? jsx(Button, {
                                    disabled: !exactSingleInstall || !exactRevision(item.revision) || fleetBusy || install.isPending || remove.isPending || toggle.isPending,
                                    onClick: () => installPackage({ name: item.name, marketplace: item.marketplace, requested_revision: item.revision }),
                                    children: install.isPending && install.variables?.name === item.name && install.variables?.marketplace === item.marketplace
                                      ? item.installed ? 'Updating…' : 'Installing…'
                                      : item.installed ? 'Update' : 'Install'
                                  }) : null, jsxs(Dialog, { open: pluginDetails === `${item.marketplace}:${item.name}`, onOpenChange: open => setPluginDetails(open ? `${item.marketplace}:${item.name}` : null), children: [
                                    jsx(DialogTrigger, { asChild: true, children: jsx(Button, { variant: 'ghost', children: item.installed ? 'Manage' : 'Details' }) }),
                                    jsxs(DialogContent, { children: [
                                      jsx(DialogTitle, { children: item.display_name }),
                                      jsx(DialogDescription, { children: item.description }),
                                      jsx('p', { className: 'text-sm', children: [item.marketplace_label, item.installed ? `Installed: ${item.installed_version || 'version unknown'}` : `Version ${item.version || 'unknown'}`, item.installed && item.update_available ? `Update: ${item.version}` : '', item.skills > 0 ? `${item.skills} ${item.skills === 1 ? 'skill' : 'skills'}` : '', item.connectors > 0 ? `${item.connectors} ${item.connectors === 1 ? 'connector' : 'connectors'}` : ''].filter(Boolean).join(' · ') }),
                                      item.installed && !item.source_conflict ? jsx(Button, { disabled: fleetBusy || mutationBusy(), onClick: () => { if (active() && !fleetPending.current) toggle.mutate(item) }, children: item.enabled ? 'Turn off' : 'Turn on' }) : null,
                                      item.installed && !item.source_conflict && item.name !== ID ? jsx(Button, { variant: 'ghost', disabled: fleetBusy || mutationBusy(), onClick: () => { if (active()) { setPluginDetails(null); setRemoval(item) } }, children: 'Uninstall' }) : null
                                    ] })
                                  ] }), packageFleet && exactRevision(item.revision) && !item.source_conflict && !item.downgrade_blocked ? jsx(Button, {
                                    variant: 'ghost', disabled: fleetBusy || mutationBusy(),
                                    onClick: () => void beginFleet(item), children: 'Install on selected agents'
                                  }) : null]
                                })
                              ]
                            },
                            `${item.marketplace}:${item.name}`)
                          )]
                        })
                ]
              })
      ]
    })
  }
  return function ScopedMarketplace(props) {
    const scope = useValue(scopeState)
    return jsx(MarketplacePage, { ...props, scope }, scope)
  }
}

export default {
  id: ID,
  name: 'Automation Lab Marketplace',
  defaultEnabled: false,
  register(ctx) {
    let generation = Date.now()
    const scopeState = atom(JSON.stringify([...JSON.parse(currentScope()), generation]))
    const changed = () => scopeState.set(JSON.stringify([...JSON.parse(currentScope()), ++generation]))
    ctx.onDispose(host.state.connectionId.listen(changed))
    ctx.onDispose(host.state.profile.listen(changed))
    const launcherRelease = observeLauncherRelease(ctx)
    observePackageNotices(ctx, scopeState)

    const MarketplacePage = createPage(ctx, scopeState, changed)
    function Launcher({ scope }) {
      const [connection, profile] = JSON.parse(scope)
      const [initialTab, setInitialTab] = useState(null)
      const [open, setOpen] = useState(false)
      const opener = useRef(null)
      const mainTrigger = useRef(null)
      // Read cached results only. A closed Classic launcher must not touch credentials.
      const state = useQuery({ queryKey: key('state', scope), enabled: false })
      const catalog = useQuery({ queryKey: key('catalog', scope, state.data?.target?.id), enabled: false })
      const count = !state.isError && state.data?.connected === true && !catalog.isError
        ? catalog.data?.plugins.filter(item => item.installed && item.update_available).length ?? 0 : 0
      return jsxs(Dialog, {
        open, onOpenChange: setOpen,
        children: [
          jsx(DialogTrigger, { asChild: true,
            children: jsx(Button, { ref: mainTrigger, variant: 'ghost', size: 'sm', onClick: event => { opener.current = event.currentTarget; setInitialTab(null) }, children: 'Automation Lab' }) }),
          count > 0 ? jsx(DialogTrigger, { asChild: true,
            children: jsx(Button, { variant: 'ghost', size: 'sm', style: { color: 'var(--ui-accent)' },
              'aria-label': `${count} updates available`, onClick: event => { opener.current = event.currentTarget; setInitialTab('updates') }, children: `+${count}` }) }) : null,

          jsxs(DialogContent, {
            onCloseAutoFocus: event => { event.preventDefault(); (opener.current?.isConnected ? opener.current : mainTrigger.current)?.focus() },
            style: { width: '92vw', maxWidth: '1100px' },
            bodyClassName: 'flex min-h-0 flex-col',
            children: [
              jsx(DialogTitle, { children: 'Automation Lab Marketplace' }),
              jsx(DialogDescription, { children: 'Set up your Lab Library and give your agents new capabilities.' }),
              jsx(LauncherUpdateHelp, { launcherRelease, beforeChat: () => setOpen(false), onNavigate: () => {
                if (scopeState.get() !== scope || currentScope() !== JSON.stringify([connection, profile])) return
                setOpen(false)
                host.navigate('/capabilities?tab=plugins')
              } }),
              jsx('div', { style: { height: '65vh', minHeight: 0 }, children: jsx(MarketplacePage, { initialTab }) })
            ]
          })
        ]
      })
    }
    function ScopedLauncher() {
      const redesigned = useRedesignedShell()
      const scope = useValue(scopeState)
      return redesigned ? null : jsx(Launcher, { scope }, scope)
    }
    if (hasNativePage) {
      ctx.register({ id: 'page', area: sdk.ROUTES_AREA, title: 'Automation Lab', data: { path: PAGE }, render: () =>
        jsxs('section', { 'aria-label': 'Automation Lab', className: 'mx-auto flex h-full w-full max-w-6xl flex-col overflow-hidden', children: [
          jsxs('header', { className: 'flex flex-wrap items-baseline justify-between gap-2 px-6 pt-5', children: [
            jsxs('div', { className: 'space-y-1', children: [
              jsx('h1', { className: 'text-xl font-semibold', children: 'Automation Lab' }),
              jsx('p', { className: 'text-sm text-(--ui-text-secondary)', children: 'Connect your Lab Library and give your agents new capabilities.' })
            ] }),
            jsx(LauncherUpdateHelp, { launcherRelease, onNavigate: () => host.navigate('/capabilities?tab=plugins') })
          ] }),
          jsx('div', { className: 'min-h-0 flex-1', children: jsx(MarketplacePage, { fullPage: true }) })
        ] }) })
      // ponytail: read the host's shell marker; never alter the shell or its preferences.
      const root = document.documentElement
      let removeNav
      const syncNav = () => {
        if (root.dataset.shell === 'portal') {
          removeNav ||= ctx.register({ id: 'nav', area: sdk.SIDEBAR_NAV_AREA,
            data: { path: PAGE, label: 'Automation Lab', codicon: 'package' } })
        } else if (removeNav) {
          removeNav()
          removeNav = undefined
        }
      }
      const watchShell = new MutationObserver(syncNav)
      watchShell.observe(root, { attributes: true, attributeFilter: ['data-shell'] })
      ctx.onDispose(() => { watchShell.disconnect(); removeNav?.() })
      syncNav()
    }
    // Native Dialog owns dismissal and focus on Classic; one fallback slot.
    ctx.register({ id: 'launcher', area: STATUSBAR_AREAS.left, render: () => jsx(ScopedLauncher, {}) })
  }
}
