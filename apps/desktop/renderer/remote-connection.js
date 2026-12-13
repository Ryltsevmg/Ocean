const form = document.querySelector('form')
const address = document.querySelector('#address')
const token = document.querySelector('#token')
const remember = document.querySelector('#remember')
const connect = document.querySelector('#connect')
const password = document.querySelector('#password')
const closeButton = document.querySelector('#close')
const failure = document.querySelector('#failure')
const forgetUnreadable = document.querySelector('#forget-unreadable')
const title = document.querySelector('#title')
const hint = document.querySelector('#hint')
const machinesSection = document.querySelector('#machines')
const machinesLabel = document.querySelector('#machines-label')
const machineList = document.querySelector('#machine-list')
const nearbyLabel = document.querySelector('#nearby-label')
const machineTemplate = document.querySelector('#machine')
const setupProgress = document.querySelector('#setup-progress')
const setupStatus = document.querySelector('#setup-status')
const discoverStatus = document.querySelector('#discover-status')
const refresh = document.querySelector('#refresh')
const passwordField = document.querySelector('#password-field')
const back = document.querySelector('#back')
const otherWays = document.querySelector('#other-ways')
const rememberRow = document.querySelector('#remember-row')
const saveHint = document.querySelector('#save-hint')
const identity = document.querySelector('#host-identity')
const sshField = document.querySelector('#ssh-field')
const sshHost = document.querySelector('#ssh-host')
const sshStart = document.querySelector('#ssh-start')
const phone = document.querySelector('#phone')
const qr = document.querySelector('#qr')
const bridge = globalThis.oceanRemoteForm

const view = await bridge.load()
const messages = view.messages
for (const name of ['address', 'token', 'remember']) {
  document.querySelector(`#${name}-label`).textContent = messages[name]
}
document.querySelector('#show-qr').textContent = messages.showQr
document.querySelector('#qr-hint').textContent = messages.qrHint
function drawCode(image, rows) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', rows.map((row, y) => row.map((black, x) => black ? `M${x} ${y}h1v1h-1z` : '').join('')).join(''))
  image.setAttribute('viewBox', `0 0 ${rows.length} ${rows.length}`)
  image.append(path)
  image.removeAttribute('hidden')
}

const invite = document.querySelector('#invite')
const phoneDialog = document.querySelector('dialog')
const phoneInfo = document.querySelector('#phone-info')
const phoneRetry = document.querySelector('#phone-retry')
const phoneBack = document.querySelector('#phone-back')
const phoneImage = document.querySelector('#phone-code')
const relayHint = document.querySelector('#relay-hint')
relayHint.textContent = messages.relayHint
const relayStart = document.querySelector('#relay-start')
const relayStop = document.querySelector('#relay-stop')
relayStart.textContent = messages.relayStart
relayStop.textContent = messages.relayStop
relayStop.hidden = view.relay !== 'active' && view.relay !== 'starting'
let invitationTimer
let invitationRevision = 0
invite.textContent = document.querySelector('#phone-title').textContent = messages.phone
phoneBack.textContent = messages.back
phoneRetry.textContent = messages.retry
function clearInvitation() {
  ++invitationRevision
  clearTimeout(invitationTimer)
  phoneImage.replaceChildren()
  phoneImage.setAttribute('hidden', '')
}
async function invitePhone() {
  clearInvitation()
  const revision = invitationRevision
  relayHint.hidden = !view.relay
  relayStart.hidden = !view.relay || !relayStop.hidden
  phoneRetry.hidden = true
  phoneInfo.textContent = messages.connecting
  const result = await bridge.phone(!relayStop.hidden).catch(() => undefined)
  if (!phoneDialog.open || invitationRevision !== revision) return
  if (!result) {
    phoneInfo.textContent = relayStop.hidden ? messages.phoneUnavailable : messages.relayFailed
    phoneRetry.hidden = false
    return
  }
  const expire = () => {
    clearInvitation()
    phoneInfo.textContent = messages.phoneExpired
    phoneRetry.hidden = false
  }
  const remaining = result.expiresAt - Date.now()
  if (remaining <= 0) return expire()
  phoneInfo.textContent = messages.phoneHint.replace('{address}', () => result.address)
  drawCode(phoneImage, result.rows)
  invitationTimer = setTimeout(expire, remaining)
}
invite.addEventListener('click', () => {
  phoneDialog.showModal()
  void invitePhone()
})
relayStart.addEventListener('click', async () => {
  clearInvitation()
  phoneRetry.hidden = true
  const revision = invitationRevision
  relayStart.disabled = true
  phoneInfo.textContent = messages.connecting
  relayStop.hidden = false
  const started = await bridge.relay(true).catch(() => false)
  relayStart.disabled = false
  relayStop.hidden = !started
  if (!phoneDialog.open || revision !== invitationRevision) return
  if (started) await invitePhone()
  else {
    phoneInfo.textContent = messages.relayFailed
    phoneRetry.hidden = false
  }
})
relayStop.addEventListener('click', async () => {
  relayStop.disabled = true
  relayStop.hidden = await bridge.relay(false).catch(() => false)
  relayStop.disabled = false
  if (!relayStop.hidden) {
    failure.textContent = messages.failure
    failure.hidden = false
  }
})
phoneRetry.addEventListener('click', invitePhone)
phoneBack.addEventListener('click', () => phoneDialog.close())
phoneDialog.addEventListener('close', clearInvitation)

phone.addEventListener('toggle', async () => {
  qr.replaceChildren()
  qr.setAttribute('hidden', '')
  syncFooter()
  if (!phone.open || connected || form.getAttribute('aria-busy') === 'true') return
  failure.hidden = true
  try {
    const rows = await bridge.qr()
    if (!phone.open) return
    if (!rows) throw new Error()
    drawCode(qr, rows)
  } catch (_error) {
    phone.open = false
    failure.textContent = messages.failure
    failure.hidden = false
  }
})
title.textContent = messages.title
hint.textContent = messages.hint
connect.textContent = messages.connect
closeButton.textContent = messages.cancel
forgetUnreadable.textContent = messages.forget
saveHint.textContent = messages.saveUnavailable
machinesLabel.textContent = messages.machines
nearbyLabel.textContent = messages.nearby
refresh.textContent = messages.refresh
document.querySelector('#other-ways-summary').textContent = messages.otherWays
document.querySelector('#password-label').textContent = messages.password
back.textContent = messages.back
for (const name of ['label', 'hint', 'start']) document.querySelector(`#ssh-${name}`).textContent = messages[`ssh${name[0].toUpperCase()}${name.slice(1)}`]
saveHint.hidden = view.canSave
rememberRow.hidden = !view.canSave
failure.textContent = view.notice ?? messages.failure
failure.hidden = view.notice === undefined
forgetUnreadable.hidden = !view.unreadable
remember.disabled = !view.canSave
if (view.address !== undefined) {
  address.value = view.address
}
/** Address of a pairing link waiting for the user's confirmation, or undefined in the ordinary form. */
let pairing = view.pairing?.address
/** Discovered machine whose pairing password is being entered, or undefined in the list. */
let passwordTarget
let setupTarget
/** Saved machines as last read, each with its identity and routes; tokens never reach this document. */
let machines = view.machines
let unreadable = view.unreadable
let sshTargets = []
let tailscaleHosts = []
let lanHosts = []
let connected = false
let discovering = false
let failedHost

/** The route a saved machine is offered at: its most recently saved address, else the one it was just discovered at. */
function savedRoute(machine) {
  return tailscaleHosts.find(host => host.known && host.hostId === machine.hostId)?.address ?? machine.routes.at(-1)
}
/** A route without its scheme, as the list captions it. */
function routeLabel(route) {
  try { return new URL(route).host } catch (_error) { return route }
}
/**
 * Build the machine list: saved machines first, then SSH destinations, then Tailscale machines
 * without a saved token. Each row carries one action.
 */
function renderMachines() {
  const saved = machines.map(machine => {
    const route = savedRoute(machine)
    return {
      caption: routeLabel(route), badge: messages.savedBadge, action: failedHost === machine.hostId ? messages.retry : messages.connect,
      run: async button => {
        button.textContent = messages.connecting
        await perform(() => bridge.connect(route, '', remember.checked))
        if (!connected) {
          failedHost = machine.hostId
          renderMachines()
          document.querySelector('#saved-machines').children[machines.indexOf(machine)]?.querySelector('button').focus()
        }
      },
      forget: () => forgetMachine(machine),
    }
  })
  const nearby = [
    ...lanHosts.map(host => ({
      caption: routeLabel(host.address), badge: messages.lanBadge, action: messages.pair,
      run: () => showPassword(host),
    })),
    ...sshTargets.map(target => ({
      caption: target.label, badge: messages.sshBadge, action: messages.setup,
      run: () => confirmSetup(target.host),
    })),
    ...tailscaleHosts.filter(host => !host.known).map(host => ({
      caption: routeLabel(host.address), badge: messages.tailscaleBadge, action: messages.pair,
      run: () => { showPassword(host) },
    })),
  ]
  machinesLabel.hidden = saved.length === 0
  nearbyLabel.hidden = nearby.length === 0
  document.querySelector('#saved-machines').replaceChildren(...saved.map(machineRow))
  document.querySelector('#nearby-machines').replaceChildren(...nearby.map(machineRow))
  if (!saved.length && !nearby.length && !discoverStatus.textContent) discoverStatus.textContent = messages.empty
}
function machineRow(row) {
  const item = machineTemplate.content.firstElementChild.cloneNode(true)
  item.querySelector('.name').textContent = row.caption
  item.querySelector('.badge').textContent = row.badge
  const action = item.querySelector('.action')
  action.disabled = connected || form.getAttribute('aria-busy') === 'true'
  action.textContent = row.action
  action.setAttribute('aria-label', `${row.action} · ${row.caption}`)
  action.addEventListener('click', () => { void row.run(action) })
  if (row.forget !== undefined) {
    const forget = document.createElement('button')
    forget.type = 'button'
    forget.className = 'link'
    forget.disabled = action.disabled
    forget.textContent = messages.forgetMachine
    forget.setAttribute('aria-label', `${messages.forgetMachine} · ${row.caption}`)
    forget.addEventListener('click', () => { void row.forget() })
    item.append(forget)
  }
  return item
}
/** Focus the action of the first machine, so the keyboard starts in the list. */
function focusFirstMachine() {
  machineList.querySelector('button')?.focus()
}
/** Whether the list state is showing: no pairing link, password prompt, or finished connection. */
const inList = () => passwordTarget === undefined && setupTarget === undefined && pairing === undefined && !connected
/**
 * The footer submits the address form, which only Other ways shows: with the section collapsed
 * in the list state it has nothing to submit, and each machine row carries its own action. A
 * disabled footer over the list reads as a broken button in the dark theme, so it is hidden there.
 */
function syncFooter() {
  connect.hidden = phone.open || (inList() && !otherWays.open)
  connect.disabled = form.getAttribute('aria-busy') === 'true' || (inList() && !otherWays.open)
}
/**
 * The list and its discovery status leave the window while Other ways is open in the list state:
 * the manual form and the footer need the height. The pairing, password and done states hide the
 * list themselves.
 */
function syncList() {
  machinesSection.hidden = !inList() || otherWays.open
  refresh.hidden = machinesSection.hidden
}
otherWays.addEventListener('toggle', () => { syncList(); syncFooter() })
/** Enable or disable every control that a pending or finished connection takes out of use. */
function setBusy(busy) {
  form.setAttribute('aria-busy', String(busy))
  const settled = busy || connected
  syncFooter()
  phone.hidden = settled || pairing === undefined
  invite.disabled = settled
  address.disabled = settled
  token.disabled = settled
  password.disabled = settled
  back.disabled = settled
  remember.disabled = settled || !view.canSave
  forgetUnreadable.disabled = settled
  refresh.disabled = settled || discovering
  sshStart.disabled = settled
  sshHost.disabled = settled
  for (const button of machineList.querySelectorAll('button')) button.disabled = settled
  connect.textContent = busy ? messages.connecting : connected ? messages.done : passwordTarget === undefined ? messages.connect : messages.pair
  if (setupTarget !== undefined) connect.textContent = busy ? messages.sshStarting : messages.retry
  if (connected) back.hidden = true
}
function showPairing(target) {
  setupTarget = undefined
  back.hidden = true
  refresh.hidden = true
  phone.hidden = false
  pairing = target
  passwordTarget = undefined
  hint.textContent = messages.pairHint.replace('{address}', target)
  for (const section of [machinesSection, passwordField, otherWays]) section.hidden = true
  forgetUnreadable.hidden = true
  failure.hidden = true
  address.value = ''
  connect.textContent = messages.connect
  connect.hidden = false
  connect.disabled = false
  connect.focus()
}
/** Ask for the pairing password of a discovered machine that has no saved token. */
function showPassword(target) {
  back.hidden = false
  refresh.hidden = true
  passwordTarget = target
  hint.textContent = messages.passwordHint.replace('{address}', target.address)
  for (const section of [machinesSection, otherWays]) section.hidden = true
  passwordField.hidden = false
  forgetUnreadable.hidden = true
  failure.hidden = true
  connect.textContent = messages.pair
  connect.hidden = false
  connect.disabled = false
  password.focus()
}
/** Return to the machine list or the manually entered destination. */
function showList() {
  passwordTarget = undefined
  setupTarget = undefined
  back.hidden = true
  syncFooter()
  syncList()
  password.value = ''
  hint.textContent = messages.hint
  passwordField.hidden = true
  otherWays.hidden = false
  forgetUnreadable.hidden = !unreadable
  failure.hidden = true
  connect.textContent = messages.connect
  if (otherWays.open) sshHost.focus()
  else focusFirstMachine()
}
function validAddress() {
  if (address.value.trim() === '') return true
  const url = URL.parse(address.value.trim())
  return url !== null && url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
}
/**
 * Probe the entered address without sending a token, so the form can name the machine
 * it reaches and refuse an address that answers as a different one.
 */
let probeSequence = 0
let probeTimer
async function probeAddress() {
  const sequence = ++probeSequence
  const target = address.value.trim()
  identity.hidden = true
  if (pairing !== undefined || !validAddress() || target === '') return
  let result
  try { result = await bridge.probe(target) } catch (_error) { return }
  if (sequence !== probeSequence || result.kind === 'failed') return
  const shortId = result.hostId.slice(0, 8)
  const routes = result.routes ?? []
  identity.textContent = result.known && routes.length > 0
    ? messages.hostRoutes.replace('{id}', shortId).replace('{routes}', routes.join(', '))
    : messages.hostIdentity.replace('{id}', shortId)
  identity.hidden = false
}
address.addEventListener('input', () => {
  if (address.hasAttribute('aria-invalid')) {
    address.removeAttribute('aria-invalid')
    failure.hidden = true
  }
  clearTimeout(probeTimer)
  probeTimer = setTimeout(() => { void probeAddress() }, 400)
})
renderMachines()
syncFooter()
if (pairing !== undefined) showPairing(pairing)
else focusFirstMachine()

/** Ask the main process which machines are reachable now, and list them. */
async function discover() {
  if (discovering || connected) return
  discovering = true
  discoverStatus.textContent = messages.discovering
  refresh.disabled = true
  let result
  try { result = await bridge.discover() } catch (_error) {
    // Keep saved connections available without exposing raw IPC errors.
    result = undefined
  }
  discovering = false
  refresh.disabled = connected || form.getAttribute('aria-busy') === 'true'
  if (result === undefined) {
    discoverStatus.textContent = messages.discoveryFailed
    return
  }
  sshTargets = result.ssh
  tailscaleHosts = result.tailscale
  lanHosts = result.lan ?? []
  discoverStatus.textContent = result.tailscaleAvailable ? '' : messages.tailscaleMissing
  renderMachines()
  if (!machinesSection.hidden && document.activeElement === document.body) focusFirstMachine()
}
refresh.addEventListener('click', () => { void discover() })

async function perform(action) {
  failure.hidden = true
  failure.textContent = messages.failure
  setBusy(true)
  try {
    const result = await action()
    connected = result.kind === 'connected'
    failure.textContent = result.message ?? messages.failure
    failure.hidden = result.kind !== 'failed' && result.message === undefined
    if (connected) forgetUnreadable.hidden = true
  } catch (_error) { failure.hidden = false }
  finally {
    setBusy(false)
    closeButton.hidden = connected
    if (connected) connect.focus()
  }
}

/** Remove the most recently saved route of a machine; the machine leaves with its last route. */
async function forgetMachine(machine) {
  await perform(async () => {
    const route = machine.routes.at(-1)
    const removed = await bridge.forget(route)
    if (removed.kind === 'forgotten') {
      const routes = machine.routes.filter(saved => saved !== route)
      machines = routes.length > 0 ? machines.map(saved => saved === machine ? { ...saved, routes } : saved) : machines.filter(saved => saved !== machine)
      tailscaleHosts = tailscaleHosts.map(host => routes.length === 0 && host.hostId === machine.hostId ? { ...host, known: false } : host)
      renderMachines()
    }
    return removed
  })
}

function closeDialog() {
  void bridge.close().catch(() => {
    failure.textContent = messages.failure
    failure.hidden = false
  })
}
function confirmSetup(host) {
  setupTarget = host
  syncList()
  syncFooter()
  otherWays.hidden = true
  forgetUnreadable.hidden = true
  failure.hidden = true
  hint.textContent = messages.setupHint.replace('{host}', () => host)
  connect.textContent = messages.sshInstall
  back.hidden = false
  back.focus()
}

/** Keep progress local to this setup attempt. */
async function provisionOverSsh(host) {
  setupProgress.hidden = false
  setupStatus.textContent = messages.sshSteps.inspect
  await perform(async () => {
    const unsubscribe = bridge.onSshProgress(({ step, done }) => {
      if (!done) setupStatus.textContent = messages.sshSteps[step]
    })
    try {
      const result = await bridge.startSsh(host)
      if (result.kind === 'connected') setupTarget = undefined
      if (result.kind === 'pairing') showPairing(result.address)
      return result
    } finally { unsubscribe() }
  })
  setupProgress.hidden = true
  connect.focus()
}

sshStart.addEventListener('click', () => {
  const host = sshHost.value.trim()
  if (host === '') sshHost.focus()
  else confirmSetup(host)
})
sshHost.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return
  event.preventDefault()
  sshStart.click()
})
closeButton.addEventListener('click', closeDialog)
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  event.preventDefault()
  closeDialog()
})

form.addEventListener('submit', event => {
  event.preventDefault()
  if (form.getAttribute('aria-busy') === 'true') return
  if (setupTarget !== undefined) {
    void provisionOverSsh(setupTarget)
    return
  }
  if (connected) {
    closeDialog()
    return
  }
  if (phone.open) return
  if (pairing !== undefined) {
    void perform(() => bridge.pair())
    return
  }
  if (passwordTarget !== undefined) {
    const target = passwordTarget
    const secret = password.value
    password.value = ''
    if (secret === '') {
      password.focus()
      return
    }
    void perform(() => bridge.pairPassword(target.address, secret, target.hostId))
    return
  }
  const entered = address.value.trim()
  if (entered.startsWith('ocean://') || entered.includes('#pair=')) {
    void perform(async () => {
      const result = await bridge.pairLink(entered)
      if (result.kind === 'pairing') showPairing(result.address)
      return result
    })
    return
  }
  if (!validAddress()) {
    address.setAttribute('aria-invalid', 'true')
    failure.textContent = messages.invalidAddress
    failure.hidden = false
    address.focus()
    return
  }
  const secret = token.value
  token.value = ''
  void perform(() => bridge.connect(address.value, secret, remember.checked))
})
back.addEventListener('click', showList)
forgetUnreadable.addEventListener('click', () => {
  if (!unreadable) return
  void perform(async () => {
    const removed = await bridge.forget()
    if (removed.kind === 'forgotten') {
      unreadable = false
      forgetUnreadable.hidden = true
      failure.hidden = true
    }
    return removed
  })
})
void discover()
