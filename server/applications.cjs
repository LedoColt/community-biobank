const { randomUUID } = require('node:crypto')
const { requireRole } = require('./session.cjs')

const conditions = ['Type 2 diabetes', 'Another condition', 'No diagnosis']
const decisions = ['invited', 'ineligible', 'invitation_cancelled']
const changedMessage = 'This application has changed. Refresh the list for its current status.'

function ensureContactColumns(db) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const columns = db.prepare('PRAGMA table_info(applications)').all().map(column => column.name)
    if (!columns.includes('applicant_name')) db.exec('ALTER TABLE applications ADD COLUMN applicant_name TEXT')
    if (!columns.includes('applicant_email')) db.exec('ALTER TABLE applications ADD COLUMN applicant_email TEXT')
    if (!columns.includes('decision_note')) db.exec('ALTER TABLE applications ADD COLUMN decision_note TEXT')
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function registerApplications(app, db, isRecruitingStudy) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      patient_username TEXT NOT NULL,
      study_id INTEGER NOT NULL REFERENCES studies (id),
      applicant_name TEXT,
      applicant_email TEXT,
      decision_note TEXT,
      age INTEGER NOT NULL CHECK (age BETWEEN 1 AND 120),
      diagnosis TEXT NOT NULL,
      history TEXT NOT NULL,
      medications TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('submitted', 'invited', 'ineligible', 'withdrawn', 'invitation_cancelled')),
      submitted_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_application_per_study
      ON applications (patient_username, study_id) WHERE status IN ('submitted', 'invited');
  `)
  ensureContactColumns(db)

  const selectApplications = `
    SELECT applications.id, study_id AS studyId, studies.title AS studyTitle,
      applicant_name AS applicantName, applicant_email AS applicantEmail, age, diagnosis,
      history, medications, decision_note AS decisionNote, status,
      submitted_at AS submittedAt, updated_at AS updatedAt
    FROM applications JOIN studies ON studies.id = study_id
  `
  const order = 'ORDER BY submitted_at DESC, applications.id DESC'
  const patientList = db.prepare(`${selectApplications} WHERE patient_username = ? ${order}`)
  const adminList = db.prepare(`${selectApplications} ${order}`)
  const find = db.prepare(`${selectApplications} WHERE applications.id = ?`)
  const insert = db.prepare(`
    INSERT INTO applications (id, patient_username, study_id, applicant_name, applicant_email,
      age, diagnosis, history, medications, status, submitted_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?
    WHERE EXISTS (
      SELECT 1 FROM study_details WHERE study_id = ? AND status = 'Recruiting' AND demo = 1 AND deleted_at IS NULL
    )
    ON CONFLICT (patient_username, study_id) WHERE status IN ('submitted', 'invited') DO NOTHING
  `)
  const withdraw = db.prepare(`
    UPDATE applications SET status = 'withdrawn', decision_note = NULL, updated_at = ?
    WHERE id = ? AND patient_username = ? AND status IN ('submitted', 'invited')
  `)
  const decide = db.prepare(`
    UPDATE applications SET status = ?, decision_note = ?, updated_at = ? WHERE id = ? AND status = ?
      AND (? <> 'invited' OR NOT EXISTS (
        SELECT 1 FROM applications AS active
        WHERE active.patient_username = applications.patient_username
          AND active.study_id = applications.study_id AND active.id <> applications.id
          AND active.status IN ('submitted', 'invited')
      ))
  `)
  const deleteAll = db.prepare('DELETE FROM applications')

  app.get('/api/applications', requireRole('patient'), (req, res) => {
    res.json({ applications: patientList.all(req.user.username) })
  })

  app.post('/api/applications', requireRole('patient'), (req, res) => {
    const { studyId, applicantName, applicantEmail, age, diagnosis, history, medications = '' } = req.body ?? {}
    if (!isRecruitingStudy(studyId)) {
      return res.status(400).json({ message: 'Choose a recruiting study first.' })
    }
    const name = typeof applicantName === 'string' ? applicantName.trim() : ''
    const email = typeof applicantEmail === 'string' ? applicantEmail.trim() : ''
    if (!name || name.length > 100) {
      return res.status(400).json({ message: 'Enter a fictional name of up to 100 characters.' })
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
      return res.status(400).json({ message: 'Enter a valid fictional email address, such as amira@example.com.' })
    }
    if (!Number.isInteger(age) || age < 1 || age > 120 || !conditions.includes(diagnosis) ||
        typeof history !== 'string' || !history.trim() || history.length > 600 ||
        typeof medications !== 'string' || medications.length > 400) {
      return res.status(400).json({ message: 'Check the fictional age, diagnosis and application details.' })
    }

    const id = randomUUID()
    const now = new Date().toISOString()
    const result = insert.run(id, req.user.username, studyId, name, email,
      age, diagnosis, history.trim(), medications.trim(), now, now, studyId)
    if (!result.changes) {
      if (!isRecruitingStudy(studyId)) return res.status(400).json({ message: 'Choose a recruiting study first.' })
      return res.status(409).json({ message: 'You already have an active application for this study. Open My Applications to track it.' })
    }
    res.status(201).json({ application: find.get(id) })
  })

  app.patch('/api/applications/:id/withdraw', requireRole('patient'), (req, res) => {
    const result = withdraw.run(new Date().toISOString(), req.params.id, req.user.username)
    if (!result.changes) {
      return res.status(409).json({ message: 'This application is no longer available to cancel. Refresh the list for its current status.' })
    }
    res.json({ application: find.get(req.params.id) })
  })

  app.get('/api/admin/applications', requireRole('admin'), (_req, res) => {
    res.json({ applications: adminList.all() })
  })

  app.patch('/api/admin/applications/:id', requireRole('admin'), (req, res) => {
    const { status, expectedStatus, note: rawNote = '' } = req.body ?? {}
    if (!decisions.includes(status)) {
      return res.status(400).json({ message: 'Choose a valid application decision.' })
    }
    if (typeof rawNote !== 'string') {
      return res.status(400).json({ message: 'The decision note must be text of up to 500 characters.' })
    }
    const note = rawNote.trim()
    if (note.length > 500) {
      return res.status(400).json({ message: 'The decision note must be text of up to 500 characters.' })
    }

    const previous = find.get(req.params.id)
    if (!previous) return res.status(409).json({ message: changedMessage })
    if (previous.status === 'withdrawn') {
      return res.status(409).json({ message: 'The patient canceled this application.' })
    }
    if (previous.status === status) return res.json({ application: previous })
    if (expectedStatus !== undefined && expectedStatus !== previous.status) {
      return res.status(409).json({ message: changedMessage })
    }
    if (status === 'invitation_cancelled' && previous.status !== 'invited') {
      return res.status(409).json({ message: 'Only an active screening invitation can be canceled.' })
    }

    const decisionNote = status === 'invitation_cancelled' ? null : note || null
    const result = decide.run(status, decisionNote, new Date().toISOString(), req.params.id, previous.status, status)
    if (!result.changes) {
      if (status === 'invited' && find.get(req.params.id)?.status === previous.status) {
        return res.status(409).json({ message: 'This patient already has another active application for the same study.' })
      }
      return res.status(409).json({ message: changedMessage })
    }
    res.json({ application: find.get(req.params.id) })
  })

  app.delete('/api/admin/applications', requireRole('admin'), (req, res) => {
    if (req.body?.confirm !== true) {
      return res.status(400).json({ message: 'Confirm that you want to clear all demo applications.' })
    }
    const result = deleteAll.run()
    res.json({ count: result.changes })
  })
}

module.exports = registerApplications
