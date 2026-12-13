/** Account usage on demand for the saved provider route. */
import { useState, type ReactNode } from 'react'
import type { LlmKeyLimit } from '@ocean/ocean-api-remotes/client'
import { Button } from '@ocean/ocean-client-ui-primitives'
import type { ModelsOperations } from './operations.ts'
import type { ModelsKey } from './locales.ts'
import styles from './ModelsSection.module.css'

/**
 * @param props - saved route and injected limit lookup.
 * @returns an explicit lookup action with its most recent result.
 */
export function KeyLimit({ provider, read, disabled, t }: {
  provider: string
  read: NonNullable<ModelsOperations['readKeyLimit']>
  disabled: boolean
  t: (key: ModelsKey) => string
}): ReactNode {
  const [result, setResult] = useState<LlmKeyLimit | 'pending' | 'failed'>()
  const credits = provider === 'openrouter'
  const action = credits ? 'keyLimitCheck' : provider === 'deepseek-official' ? 'checkBalance' : 'checkQuota'
  const check = async (): Promise<void> => {
    setResult('pending')
    const remaining = await read(provider)
    setResult(remaining === undefined ? 'failed' : remaining)
  }
  return (
    <div>
      <Button variant="outline" disabled={disabled || result === 'pending'} onClick={() => { void check() }}>
        {t(result === 'pending' ? 'checking' : action)}
      </Button>
      {result === 'failed' ? <p role="alert" className={styles['error']}>{t(credits ? 'keyLimitFailed' : 'quotaError')}</p>
        : typeof result === 'object'
          ? <div role="status" className={styles['advancedHint']}>
            {result.plan && <strong>{result.plan}</strong>}
            {result.balances?.map(balance => <div key={balance.currency}>{balance.amount} {balance.currency}</div>)}
            {result.windows?.map(window => (
              <div className={styles['quotaWindow']} key={window.label}>
                <span>{window.label} · {t('quotaUsed')} {window.usedPercent}%</span>
                {window.remaining !== undefined && window.limit !== undefined && <span>{window.remaining}/{window.limit}</span>}
                <progress aria-label={window.label} value={window.usedPercent} max={100} />
                {window.resetsAt !== undefined && <time dateTime={new Date(window.resetsAt).toISOString()}>
                  {t('quotaReset')} {new Date(window.resetsAt).toLocaleString()}
                </time>}
              </div>
            ))}
            {credits && <>
              {result.remaining === null ? t('keyLimitNone') : t('keyLimitRemaining').replace('{credits}', String(result.remaining))}
              {result.limit !== undefined && ` · ${t('keyCap')} ${result.limit}`}
              {result.reset && ` · ${t(result.reset === 'daily' ? 'keyDaily' : result.reset === 'weekly' ? 'keyWeekly' : 'keyMonthly')}`}
              {result.usage !== undefined && ` · ${t('keyUsage')} ${result.usage}`}
              {result.isFreeTier !== undefined && ` · ${t(result.isFreeTier ? 'keyFree' : 'keyPaid')}`}
              {result.freeRequests && ` · ${t('keyFreeRequests')} ${result.freeRequests.remaining}/${result.freeRequests.limit}`}
              {result.limit !== undefined && result.limit > 0 && result.remaining !== null && (
                <progress aria-label={t('keyUsage')} max={result.limit} value={Math.max(0, result.limit - result.remaining)} />
              )}
            </>}
          </div>
          : null}
    </div>
  )
}
