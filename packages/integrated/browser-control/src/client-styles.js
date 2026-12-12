/** Panel styles for the browser setup surface; theme tokens only. @module */
export const STYLE = `
.oceanBrowserPanel{display:grid;gap:12px;min-width:0;font-size:13px;color:var(--dsw-alias-label-primary)}
.oceanBrowserPanel h3,.oceanBrowserPanel h4,.oceanBrowserPanel p{margin:0}
.oceanBrowserPanel p{color:var(--dsw-alias-label-secondary);line-height:1.6}
.oceanBrowserHead{display:flex;flex-wrap:wrap;align-items:start;justify-content:space-between;gap:8px 16px}
.oceanBrowserHead>div{min-width:0;max-width:62ch}
.oceanBrowserStatus{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:999px;white-space:nowrap}
.oceanBrowserStatusDot{width:8px;height:8px;border-radius:50%;background:currentColor;flex:none}
.oceanBrowserStatusOk{color:var(--dsw-alias-state-success-label,var(--dsw-alias-state-success-primary,#2e9e5b))}
.oceanBrowserStatusWarn{color:var(--dsw-alias-state-warn-label,#c98a12)}
.oceanBrowserStatusBad{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,#cf4b4b))}
.oceanBrowserStatusIdle{color:var(--dsw-alias-label-tertiary)}
/* Nested tone and invalid rules must out-specify the panel paragraph and field small rules (phase-0 A9). */
.oceanBrowserPanel .oceanBrowserStatus.oceanBrowserStatusOk{color:var(--dsw-alias-state-success-label,var(--dsw-alias-state-success-primary,#2e9e5b))}
.oceanBrowserPanel .oceanBrowserStatus.oceanBrowserStatusWarn{color:var(--dsw-alias-state-warn-label,#c98a12)}
.oceanBrowserPanel .oceanBrowserStatus.oceanBrowserStatusBad{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,#cf4b4b))}
.oceanBrowserPanel .oceanBrowserStatus.oceanBrowserStatusIdle{color:var(--dsw-alias-label-tertiary)}
.oceanBrowserPanel .oceanBrowserField small.oceanBrowserInvalid{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,#cf4b4b))}
.oceanBrowserPanel .oceanBrowserLoading{color:var(--dsw-alias-label-tertiary)}
.oceanBrowserConnect,.oceanBrowserGuide{display:grid;gap:10px;padding:16px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,12px);min-width:0}
.oceanBrowserGuide ol{margin:0;padding-left:20px;display:grid;gap:6px}
.oceanBrowserGuide code,.oceanBrowserChoices code{font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:12px;overflow-wrap:anywhere}
.oceanBrowserChoices{margin:0;padding-left:0;list-style:none;display:grid;gap:8px}
.oceanBrowserChoices li{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.oceanBrowserLoading{color:var(--dsw-alias-label-tertiary)}
.oceanBrowserFields,.oceanBrowserConfirmation{display:grid;gap:16px;padding:16px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,12px);min-width:0}
.oceanBrowserField{display:grid;gap:6px}
.oceanBrowserField label{display:grid;gap:6px}
.oceanBrowserField input[type=text],.oceanBrowserField textarea{box-sizing:border-box;width:100%;padding:8px;color:var(--dsw-alias-label-primary);background:transparent;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm,8px);font:inherit}
.oceanBrowserField input:focus-visible,.oceanBrowserField textarea:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.oceanBrowserField small{color:var(--dsw-alias-label-tertiary)}
.oceanBrowserInvalid{color:var(--dsw-alias-state-error-label,var(--dsw-alias-color-danger,#cf4b4b))}
.oceanBrowserToggleRow{display:grid;gap:6px}
.oceanBrowserToggle{display:flex;align-items:center;gap:8px}
.oceanBrowserActions{display:flex;flex-wrap:wrap;gap:8px}
/* The connection surface stays primary; the raw relay fields open on demand. */
.oceanBrowserAdvanced{border:0.5px solid var(--dsw-alias-border-l3);border-radius:12px;padding:10px 12px}
.oceanBrowserAdvanced>summary{cursor:pointer;color:var(--dsw-alias-label-tertiary);font-size:12px;user-select:none}
.oceanBrowserAdvanced>summary::marker{content:''}
.oceanBrowserAdvanced>summary::before{content:'▸';display:inline-block;width:12px}
.oceanBrowserAdvanced[open]>summary::before{content:'▾'}
.oceanBrowserAdvanced>fieldset{margin-top:12px}
/* iOS Safari zooms the visual viewport for a focused field under 16px; keep coarse pointers above it. */
@media (pointer: coarse){
  .oceanBrowserField input[type=text],.oceanBrowserField textarea{font-size:16px}
}
`
