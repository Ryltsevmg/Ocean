/** Explicit, review-before-write configuration; live relay observation is separate from saved settings. @module */
import { useEffect } from 'react'
import { Button } from '@ocean/ocean-client-ui-primitives'

/** Background refresh cadence while the panel is open; reads status only, never contacts the relay. */
const STATUS_POLL_MS = 5000
const stateKeyOf = relay => relay.state === 'unconfigured' ? 'relayUnconfigured'
  : relay.state === 'disabled' ? 'relayDisabled'
    : relay.state === 'offline' ? 'relayOffline'
      : relay.state === 'version-mismatch' ? 'relayVersionMismatch'
        : relay.state === 'token-invalid' ? 'relayTokenInvalid'
          : relay.state === 'config-invalid' ? 'relayConfigInvalid'
            : relay.state === 'connected' && relay.pairedOffline ? 'relayPairedOffline'
              : relay.paired ? 'relayPaired' : 'relayConnectedUnpaired'
const toneOf = relay => relay.state === 'connected' && relay.paired ? 'Ok'
  : relay.state === 'connected' || relay.state === 'version-mismatch' ? 'Warn'
    : relay.state === 'disabled' || relay.state === 'unconfigured' ? 'Idle' : 'Bad'
const connectTone = key => key === 'connectPaired' ? 'Ok'
  : key === 'connectFound' || key === 'connectAmbiguous' || key === 'connectPairedOffline' ? 'Warn'
    : key === 'connectNotFound' || key === 'connectTokenInvalid' || key === 'connectTokenUnset' || key === 'connectUnreachable' || key === 'connectFailed' || key === 'connectStale' ? 'Bad' : 'Idle'

/** Configuration form never handles token contents.
 * @param props - injected controller face and localized `t`.
 * @returns the setup section for the bundle detail page.
 */
export function SetupPanel(props) {
  const view = props.useSetup()
  useEffect(() => {
    props.refresh()
    const timer = setInterval(props.refresh, STATUS_POLL_MS)
    return () => { clearInterval(timer) }
  }, [props.refresh])
  const t = props.t
  if (view.status === null) {
    return <section className="oceanBrowserPanel" aria-label={t('title')}>
      <h3>{t('title')}</h3>
      {view.error === 'read' && <p role="alert">{t('readError')} <Button variant="outline" onClick={props.refresh}>{t('refresh')}</Button></p>}
      {!view.error && <p className="oceanBrowserLoading">{t('loading')}</p>}
    </section>
  }
  const relay = view.status.relay
  // The pill owns the panel's single status region: one observation label, or the save outcome once confirmed.
  const disabled = view.busy || !view.status.writable || view.status.blocked
  return <section className="oceanBrowserPanel" aria-label={t('title')}>
    <header className="oceanBrowserHead">
      <div><h3>{t('title')}</h3><p>{t('help')}</p></div>
      <p className={`oceanBrowserStatus oceanBrowserStatus${toneOf(relay)}`} role="status" aria-label={t('statusLabel')}><span className="oceanBrowserStatusDot" aria-hidden="true" /><span>{view.saved ? t('saved') : t(stateKeyOf(relay))}</span></p>
    </header>
    {view.status.blocked && <p role="alert">{t('blocked')}</p>}
    {!view.status.writable && <p>{t('readOnly')}</p>}
    {view.error === 'save' && <p role="alert">{t('saveError')}</p>}
    <section className="oceanBrowserConnect">
      <h4>{t('extensionTitle')}</h4>
      <p>{t('installStore')}</p>
      <div className="oceanBrowserActions">
        <Button disabled={view.installState?.pending || view.busy} onClick={props.install}>{t('install')}</Button>
        <Button disabled={view.connecting || view.status.blocked} onClick={() => props.connect()}>{view.connecting ? t('connecting') : t('connect')}</Button>
      </div>
      {view.installState && !view.installState.pending && <p className={`oceanBrowserStatus oceanBrowserStatus${view.installState.key === 'installOpened' ? 'Idle' : 'Bad'}`} role="status">
        <span className="oceanBrowserStatusDot" aria-hidden="true" />
        <span>{t(view.installState.key)}{view.installState.code ? ` (${view.installState.code})` : ''}</span>
      </p>}
      {view.connectState && <p className={`oceanBrowserStatus oceanBrowserStatus${connectTone(view.connectState.key)}`} role="status" aria-label={t('connectStatusLabel')}>
        <span className="oceanBrowserStatusDot" aria-hidden="true" />
        <span>{t(view.connectState.key)}{view.connectState.endpoint ? `: ${view.connectState.endpoint}` : ''}</span>
      </p>}
      {view.connectState?.key === 'connectAmbiguous' && <ul className="oceanBrowserChoices">
        {view.connectState.candidates.map(candidate => <li key={candidate.port}>
          <code>{`127.0.0.1:${candidate.port} · ${candidate.instanceId}`}</code>{' '}
          <Button variant="outline" disabled={view.connecting || view.status.blocked} onClick={() => { props.connect(candidate.port) }}>{t('connectSelect')}</Button>
        </li>)}
      </ul>}
    </section>
    {view.status.enabled && !view.confirming && <div className="oceanBrowserActions">
      <Button variant="outline" disabled={disabled} onClick={() => { props.edit('enabled', false); props.requestSave() }}>
        {t('disconnect')}
      </Button>
    </div>}
    {view.confirming && <section className="oceanBrowserConfirmation" role="alertdialog" aria-label={t('confirm')}>
      <h4>{t('confirm')}</h4><p>{t('consequences')}</p>
      <div className="oceanBrowserActions">
        <Button disabled={view.busy} onClick={props.confirmSave}>{t('confirmSave')}</Button>
        <Button variant="outline" disabled={view.busy} onClick={props.cancelSave}>{t('cancel')}</Button>
      </div>
    </section>}
  </section>
}
