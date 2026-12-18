import { Link, useSearchParams } from 'react-router'
import { useState } from 'react'
import { api, errorMessage, type User } from '../api'
import Dialog from '../components/Dialog'
import Icon from '../components/Icon'
import type { Application, ApplicationList, ApplicationStatus } from '../hooks/useApplications'
import type { StudyCatalog } from '../hooks/useStudies'

const statuses = {
  submitted: {
    title: 'Pending review',
    message: 'Your application is with the study team. Check here for the screening decision.',
    tone: 'amber',
    icon: 'clock',
  },
  invited: {
    title: 'Invited for screening',
    message: 'The study team has invited you to a screening visit at Community Biobank. Eligibility and enrollment are discussed at screening.',
    tone: 'green',
    icon: 'check',
  },
  ineligible: {
    title: 'Not eligible',
    message: 'The study team determined that your fictional application did not meet the study’s eligibility criteria.',
    tone: 'neutral',
    icon: 'info',
  },
  withdrawn: {
    title: 'Application canceled',
    message: 'You canceled this application. You can browse recruiting studies if you want to apply again.',
    tone: 'neutral',
    icon: 'close',
  },
  invitation_cancelled: {
    title: 'Invitation withdrawn',
    message: 'The study team withdrew the screening invitation.',
    tone: 'neutral',
    icon: 'info',
  },
} as const

type Confirmation = { kind: 'reset' } | { kind: 'withdraw'; application: Application }

type Decision = 'invited' | 'ineligible' | 'invitation_cancelled'

const dateFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Sarajevo',
})

function StatusBadge({ status }: { status: ApplicationStatus }) {
  const { title, tone, icon } = statuses[status]
  return <span className={`tag status-tag tag-${tone}`}><Icon name={icon} size={16} /> {title}</span>
}

function ApplicationDetails({ item, showName }: { item: Application; showName: boolean }) {
  return (
    <dl className="application-details">
      {showName && <div><dt>Full name</dt><dd>{item.applicantName || 'Not provided'}</dd></div>}
      <div><dt>Email address</dt><dd>{item.applicantEmail || 'Not provided'}</dd></div>
      <div><dt>Fictional age</dt><dd>{item.age}</dd></div>
      <div><dt>Diagnosis status</dt><dd>{item.diagnosis}</dd></div>
      <div><dt>Current medications</dt><dd>{item.medications || 'None listed'}</dd></div>
      <div className="history-detail"><dt>Medical history</dt><dd>{item.history}</dd></div>
    </dl>
  )
}

export default function TrialApplications({ user, list, catalog, queuePage = false }: { user: User; list: ApplicationList; catalog: StudyCatalog; queuePage?: boolean }) {
  const [searchParams] = useSearchParams()
  const admin = user.role === 'admin'
  const { endpoint, applications, loading, loadError, refreshing, updateApplications } = list
  const [statusFilter, setStatusFilter] = useState('all')
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState(
    !admin && searchParams.get('submitted') === '1' ? 'Application submitted.' : '',
  )
  const [busy, setBusy] = useState(false)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({})

  function refresh() {
    setFeedback('')
    setError('')
    list.refresh()
  }

  function update(application: Application) {
    updateApplications(items => items.map(item => item.id === application.id ? application : item))
    setFeedback(`Application updated. ${statuses[application.status].title}.`)
  }

  async function runAction(action: () => Promise<void>) {
    setBusy(true)
    setFeedback('')
    setError('')
    try {
      await action()
      setConfirmation(null)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  function recordDecision(item: Application, status: Decision) {
    const note = decisionNotes[item.id] ?? ''
    void runAction(async () => {
      const { application } = await api<{ application: Application }>(`${endpoint}/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, expectedStatus: item.status, note }),
      })
      update(application)
      setDecisionNotes(current => ({ ...current, [item.id]: '' }))
    })
  }

  function confirm() {
    if (!confirmation) return
    void runAction(async () => {
      if (confirmation.kind === 'reset') {
        const { count } = await api<{ count: number }>(endpoint, {
          method: 'DELETE',
          body: JSON.stringify({ confirm: true }),
        })
        updateApplications(() => [])
        setFeedback(`Cleared ${count} demo ${count === 1 ? 'application' : 'applications'}.`)
      } else {
        const { application } = await api<{ application: Application }>(`${endpoint}/${confirmation.application.id}/withdraw`, {
          method: 'PATCH',
          body: '{}',
        })
        update(application)
      }
    })
  }

  function closeConfirmation() {
    setConfirmation(null)
    setError('')
  }

  const visibleApplications = admin
    ? applications.filter(item => statusFilter === 'all' || item.status === statusFilter)
      .sort((left, right) => Number(right.status === 'submitted') - Number(left.status === 'submitted'))
    : applications
  const pending = applications.filter(item => item.status === 'submitted').length
  const invited = applications.filter(item => item.status === 'invited').length
  const listedIds = catalog.status === 'ready' ? new Set(catalog.studies.map(study => study.id)) : null
  const isListed = (id: number) => listedIds?.has(id) ?? true

  return (
    <section className="container page-content dashboard">
      <header className="page-heading heading-with-action">
        <div>
          <p className="eyebrow">{admin ? 'Study team · Demo admin' : `Signed in as ${user.name} · Fictional patient`}</p>
          <h1>{admin ? queuePage ? 'Applications' : 'Admin dashboard' : 'My Applications'}</h1>
          <p>{admin ? 'Review fictional applications and record screening decisions.' :
            'Track your screening applications and cancel an active application.'}</p>
        </div>
        {admin
          ? <div className="button-row">
              <Link className="button button-primary" to="/admin?view=studies">Manage studies <Icon name="arrow" /></Link>
              <Link className="button button-secondary" to="/admin/studies/new">Add study</Link>
              <button className="button button-danger" type="button" disabled={busy || loading || !!loadError || applications.length === 0}
                onClick={() => { setError(''); setConfirmation({ kind: 'reset' }) }}>Clear all applications</button>
            </div>
          : <Link className="button button-navy" to="/recruiting">Browse recruiting studies <Icon name="arrow" /></Link>}
      </header>

      {feedback && <p className="notice notice-success" role="status"><Icon name="check" /> {feedback}</p>}
      {error && !confirmation && <p className="notice notice-error" role="alert">{error}</p>}
      {loadError && !loading && <p className="notice notice-error" role="alert">{loadError}</p>}

      <div className="dashboard-toolbar">
        {admin && !loadError && !loading
          ? <div className="tag-row"><span className="tag">Total <strong>{applications.length}</strong></span>
              <span className="tag tag-amber">Pending <strong>{pending}</strong></span>
              <span className="tag tag-green">Invited <strong>{invited}</strong></span></div>
          : <span />}
        {admin && (
          <label className="field-label queue-filter">
            Application status
            <select value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
              <option value="all">All statuses</option>
              {Object.entries(statuses).map(([status, info]) => <option key={status} value={status}>{info.title}</option>)}
            </select>
          </label>
        )}
        <button className="button button-secondary" type="button" disabled={busy || refreshing} onClick={refresh}>
          <Icon name="refresh" /> Refresh {admin ? 'queue' : 'applications'}
        </button>
      </div>

      {loading
        ? <p className="muted" role="status">Loading applications…</p>
        : !loadError && (applications.length === 0
          ? <div className="panel empty-state">
              <h2>No applications yet</h2>
              <p>{admin ? 'New patient applications will appear here.' : 'Choose a recruiting study to apply for screening.'}</p>
              {!admin && <Link className="text-link" to="/recruiting">Browse recruiting studies</Link>}
            </div>
          : visibleApplications.length === 0
            ? <div className="panel empty-state"><h2>No applications match this status</h2></div>
            : <div className="content-stack">
              {visibleApplications.map(item => (
                <article className="panel application-card" key={item.id}>
                  <header className="application-card-heading">
                    <div>
                      <p className="record-meta">Submitted <time dateTime={item.submittedAt}>{dateFormat.format(new Date(item.submittedAt))}</time></p>
                      <h2>{admin && item.applicantName ? item.applicantName : item.studyTitle}</h2>
                      {admin && item.applicantName && <p className="record-meta">{item.studyTitle}</p>}
                    </div>
                    <StatusBadge status={item.status} />
                  </header>
                  {admin ? (
                    <details className="review-details animated-disclosure">
                      <summary>Review application <Icon name="chevron" /></summary>
                      <ApplicationDetails item={item} showName={!item.applicantName} />
                      {item.status !== 'withdrawn' && (
                        <div className="review-actions">
                          <label className="field-label">
                            Optional decision note
                            <textarea rows={3} maxLength={500} value={decisionNotes[item.id] ?? ''}
                              onChange={event => setDecisionNotes(current => ({ ...current, [item.id]: event.target.value }))}
                              aria-describedby={`decision-note-hint-${item.id}`} />
                          </label>
                          <p className="field-hint" id={`decision-note-hint-${item.id}`}>
                            Up to 500 characters. Leave blank to clear any previous note; canceling an invitation always clears it.
                          </p>
                          {isListed(item.studyId)
                            ? <Link className="text-link" to={`/studies/${item.studyId}`}>Review study details</Link>
                            : <p className="muted">Study removed from the public catalog.</p>}
                          <div className="button-row">
                            <button type="button" className="button button-primary" disabled={busy || item.status === 'invited'}
                              onClick={() => recordDecision(item, 'invited')}>Invite for screening</button>
                            <button type="button" className="button button-danger" disabled={busy || item.status === 'ineligible'}
                              onClick={() => recordDecision(item, 'ineligible')}>Mark as ineligible</button>
                            <button type="button" className="button button-secondary" disabled={busy || item.status !== 'invited'}
                              onClick={() => recordDecision(item, 'invitation_cancelled')}>Cancel invitation</button>
                          </div>
                        </div>
                      )}
                    </details>
                  ) : (
                    <>
                      <p className="notice status-message">{statuses[item.status].message}</p>
                      {item.decisionNote && <p className="notice status-message">Study team note: {item.decisionNote}</p>}
                      <ApplicationDetails item={item} showName />
                      <div className="application-card-footer">
                        {isListed(item.studyId)
                          ? <Link className="text-link" to={`/studies/${item.studyId}`}>Study details and compensation</Link>
                          : <p className="muted">Study removed from the public catalog.</p>}
                        {(item.status === 'submitted' || item.status === 'invited') && (
                          <button className="button button-danger" type="button" disabled={busy}
                            onClick={() => { setError(''); setConfirmation({ kind: 'withdraw', application: item }) }}>
                            Cancel application
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </article>
              ))}
            </div>)}

      {confirmation && (
        <Dialog title={confirmation.kind === 'reset' ? 'Clear all applications?' : 'Cancel this application?'}
          onClose={closeConfirmation} busy={busy}>
          <p className="dialog-description muted">{confirmation.kind === 'reset'
            ? `This permanently deletes all ${applications.length} fictional applications and their screening decisions from the demo.`
            : `Your application for ${confirmation.application.studyTitle} will be marked as canceled.`}</p>
          {error && <p className="notice notice-error" role="alert">{error}</p>}
          <div className="button-row dialog-actions">
            <button className="button button-secondary" type="button" onClick={closeConfirmation} disabled={busy}>
              {confirmation.kind === 'reset' ? 'Keep applications' : 'Keep application'}
            </button>
            <button className="button button-danger-solid" type="button" onClick={confirm} disabled={busy}>
              {busy ? 'Saving…' : confirmation.kind === 'reset' ? 'Clear all applications' : 'Cancel application'}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  )
}
