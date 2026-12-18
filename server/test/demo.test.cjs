const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { createApp } = require('../index.cjs')

const patient = { role: 'patient', username: 'patient_1', password: process.env.DEMO_PATIENT_PASSWORD || 'Patient123' }
const admin = { role: 'admin', username: 'admin_1', password: process.env.DEMO_ADMIN_PASSWORD || 'Reviewer123' }
const application = {
  studyId: 2,
  applicantName: 'Amira Kovač',
  applicantEmail: 'amira@example.com',
  age: 46,
  diagnosis: 'Type 2 diabetes',
  history: 'Fictional history for a classroom demonstration.',
}

async function runServer(file) {
  const { app, db } = createApp(file)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`

  return {
    async request(path, options = {}) {
      const { body, cookie, method } = options
      const response = await fetch(base + '/api' + path, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      return {
        status: response.status,
        cookie: response.headers.get('set-cookie')?.split(';')[0],
        data: response.status === 204 ? undefined : await response.json(),
      }
    },

    async close() {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      db.close()
    },
  }
}

test('demo accounts enforce their roles and persist screening decisions until an admin reset', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'biobank-test-'))
  const file = join(dir, 'demo.sqlite')
  let server = await runServer(file)
  t.after(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })

  const login = (body, cookie) => server.request('/session', { method: 'POST', body, cookie })
  assert.equal((await login({ ...patient, role: 'admin' })).status, 401)
  assert.equal((await login({ ...admin, role: 'patient' })).status, 401)
  assert.equal((await server.request('/applications')).status, 401)
  assert.equal((await server.request('/studies')).status, 200)

  const patientSession = await login(patient)
  assert.equal(patientSession.data.user.role, 'patient')
  const patientCookie = patientSession.cookie
  const adminSession = await login(admin)
  assert.equal(adminSession.data.user.role, 'admin')
  const adminCookie = adminSession.cookie

  const patientRequest = (path, options) => server.request(`/applications${path}`, { ...options, cookie: patientCookie })
  const adminRequest = (path, options) => server.request(`/admin/applications${path}`, { ...options, cookie: adminCookie })

  assert.equal((await server.request('/admin/applications', { cookie: patientCookie })).status, 403)
  assert.equal((await server.request('/applications', { cookie: adminCookie })).status, 403)
  assert.equal((await server.request('/admin/applications', {
    method: 'DELETE', body: { confirm: true }, cookie: patientCookie,
  })).status, 403)
  assert.equal((await patientRequest('', { method: 'POST', body: { ...application, studyId: 3 } })).status, 400)
  assert.equal((await patientRequest('', { method: 'POST', body: { ...application, applicantName: ' ' } })).status, 400)
  assert.equal((await patientRequest('', { method: 'POST', body: { ...application, applicantEmail: 'amira' } })).status, 400)

  const attempts = await Promise.all([
    patientRequest('', { method: 'POST', body: application }),
    patientRequest('', { method: 'POST', body: application }),
  ])
  assert.deepEqual(attempts.map(result => result.status).sort(), [201, 409])
  const id = attempts.find(result => result.status === 201).data.application.id
  const received = (await adminRequest('')).data.applications[0]
  assert.equal(received.status, 'submitted')
  assert.equal(received.applicantName, application.applicantName)
  assert.equal(received.applicantEmail, application.applicantEmail)
  assert.equal(received.decisionNote, null)

  const decide = (status, applicationId = id, expectedStatus, note) => adminRequest(`/${applicationId}`, {
    method: 'PATCH', body: { status, expectedStatus, ...(note === undefined ? {} : { note }) },
  })
  assert.equal((await decide('invitation_cancelled')).status, 409)
  assert.equal((await decide('invited', id, undefined, '  Please call to arrange screening.  ')).data.application.decisionNote,
    'Please call to arrange screening.')
  assert.equal((await patientRequest('')).data.applications[0].decisionNote, 'Please call to arrange screening.')
  assert.equal((await decide('ineligible', id, 'invited', 'x'.repeat(501))).status, 400)
  assert.equal((await decide('ineligible', id, 'invited', 123)).status, 400)

  await server.close()
  server = await runServer(file)
  const afterRestart = (await patientRequest('')).data.applications[0]
  assert.equal(afterRestart.status, 'invited')
  assert.equal(afterRestart.applicantEmail, application.applicantEmail)
  assert.equal(afterRestart.decisionNote, 'Please call to arrange screening.')
  assert.equal((await decide('ineligible', id, 'submitted')).status, 409)
  assert.equal((await decide('ineligible', id, 'invited')).data.application.decisionNote, null)
  const maximumNote = 'x'.repeat(500)
  assert.equal((await decide('invited', id, 'ineligible', maximumNote)).data.application.decisionNote, maximumNote)
  assert.equal((await decide('invitation_cancelled', id, 'invited', 'This note must not persist.')).status, 200)
  const canceledInvitation = (await patientRequest('')).data.applications[0]
  assert.equal(canceledInvitation.status, 'invitation_cancelled')
  assert.equal(canceledInvitation.decisionNote, null)
  assert.equal((await decide('invited', id, 'invitation_cancelled')).status, 200)
  assert.equal((await decide('invitation_cancelled', id, 'invited')).status, 200)

  const second = (await patientRequest('', { method: 'POST', body: application })).data.application.id
  const overlapping = await decide('invited', id, 'invitation_cancelled')
  assert.equal(overlapping.status, 409)
  assert.match(overlapping.data.message, /another active application/)
  assert.equal((await decide('ineligible', second)).status, 200)
  assert.equal((await patientRequest('')).data.applications.find(item => item.id === second).status, 'ineligible')

  const third = (await patientRequest('', { method: 'POST', body: application })).data.application.id
  assert.equal((await patientRequest(`/${third}/withdraw`, { method: 'PATCH', body: {} })).status, 200)
  assert.equal((await adminRequest('')).data.applications.find(item => item.id === third).status, 'withdrawn')
  assert.equal((await decide('invited', third)).status, 409)
  assert.equal((await decide('ineligible', third)).status, 409)

  assert.equal((await adminRequest('', { method: 'DELETE', body: { confirm: false } })).status, 400)
  assert.equal((await adminRequest('', { method: 'DELETE', body: { confirm: true } })).data.count, 3)
  assert.deepEqual((await patientRequest('')).data.applications, [])
  assert.deepEqual((await adminRequest('')).data.applications, [])
  assert.equal((await server.request('/studies')).data.length, 3)

  assert.equal((await server.request('/session', { method: 'DELETE', body: {}, cookie: adminCookie })).status, 204)
  assert.equal((await adminRequest('')).status, 401)
})

test('adding contact and decision note fields preserves older applications and their decisions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'biobank-legacy-test-'))
  const file = join(dir, 'legacy.sqlite')
  let server
  t.after(async () => {
    await server?.close()
    await rm(dir, { recursive: true, force: true })
  })
  const { db } = createApp(file)
  db.exec(`
    ALTER TABLE applications DROP COLUMN applicant_name;
    ALTER TABLE applications DROP COLUMN applicant_email;
    ALTER TABLE applications DROP COLUMN decision_note;
    INSERT INTO applications (id, patient_username, study_id, age, diagnosis, history, medications,
      status, submitted_at, updated_at)
    VALUES ('legacy', 'patient_1', 2, 41, 'Type 2 diabetes', 'Fictional legacy history', '',
      'ineligible', '2026-12-08T09:00:00Z', '2026-12-08T09:20:00Z');
  `)
  db.close()

  server = await runServer(file)
  const { cookie } = await server.request('/session', { method: 'POST', body: admin })
  const { data } = await server.request('/admin/applications', { cookie })
  const [saved] = data.applications
  assert.equal(saved.id, 'legacy')
  assert.equal(saved.status, 'ineligible')
  assert.equal(saved.history, 'Fictional legacy history')
  assert.equal(saved.applicantName, null)
  assert.equal(saved.applicantEmail, null)
  assert.equal(saved.decisionNote, null)
  assert.equal((await server.request('/admin/applications/legacy', {
    method: 'PATCH', body: { status: 'invited', expectedStatus: 'ineligible', note: 'Migrated application.' }, cookie,
  })).data.application.decisionNote, 'Migrated application.')
})

test('admins can publish recruiting and completed studies to the public catalog', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'biobank-studies-test-'))
  const file = join(dir, 'catalog.sqlite')
  const legacy = createApp(file).db
  legacy.exec('DROP TABLE study_details')
  legacy.close()
  let server = await runServer(file)
  t.after(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })

  const login = body => server.request('/session', { method: 'POST', body })
  const { cookie: patientCookie } = await login(patient)
  const { cookie: adminCookie } = await login(admin)
  const publish = (body, cookie) => server.request('/admin/studies', { method: 'POST', body, cookie })
  const recruiting = {
    submissionId: randomUUID(),
    status: 'Recruiting',
    title: 'Community Visit Study',
    summary: 'A fictional classroom study.',
    topics: 'Visits, Accessibility, visits',
    eligibility: 'Adults in Sarajevo.',
    visits: 'One study visit at the biobank.',
  }

  assert.equal((await publish(recruiting)).status, 401)
  assert.equal((await publish(recruiting, patientCookie)).status, 403)
  assert.equal((await publish({ ...recruiting, paperUrl: 'ftp://example.com' }, adminCookie)).status, 400)
  const submissions = await Promise.all([publish(recruiting, adminCookie), publish(recruiting, adminCookie)])
  assert.deepEqual(submissions.map(response => response.status).sort(), [200, 201])
  const [first, second] = submissions.map(response => response.data.study)
  assert.equal(first.id, second.id)
  assert.equal(first.status, 'Recruiting')
  assert.equal(first.demo, true)
  assert.deepEqual(first.topics, ['visits', 'accessibility'])
  assert.equal(first.paperUrl, null)

  const completed = await publish({
    submissionId: randomUUID(), status: 'Completed', demo: false, title: 'Community Health Results',
    summary: 'A published study overview for the classroom.', topics: 'Diabetes, prevention',
    methods: 'Researchers compared two follow-up schedules.', findings: 'More participants completed the shorter schedule.',
    paperUrl: 'https://example.com/paper',
  }, adminCookie)
  assert.equal(completed.status, 201)
  const paper = completed.data.study
  assert.equal(paper.status, 'Completed')
  assert.equal(paper.demo, false)
  assert.equal(paper.paperUrl, 'https://example.com/paper')

  const apply = studyId => server.request('/applications', {
    method: 'POST', body: { ...application, studyId }, cookie: patientCookie,
  })
  assert.equal((await apply(first.id)).status, 201)
  assert.equal((await apply(paper.id)).status, 400)

  await server.close()
  server = await runServer(file)
  const { data: publicCatalog } = await server.request('/studies')
  assert.deepEqual(publicCatalog.map(study => study.id), [1, 2, 3, first.id, paper.id])
  assert.equal(publicCatalog[3].title, recruiting.title)
  assert.equal(publicCatalog[4].paperUrl, paper.paperUrl)
})

test('admins can edit and delete studies while preserving past applications', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'biobank-study-management-test-'))
  const file = join(dir, 'catalog.sqlite')
  const legacy = createApp(file).db
  legacy.exec('ALTER TABLE study_details DROP COLUMN deleted_at; ALTER TABLE study_details DROP COLUMN version;')
  legacy.close()
  let server = await runServer(file)
  t.after(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })

  const login = body => server.request('/session', { method: 'POST', body })
  const { cookie: patientCookie } = await login(patient)
  const { cookie: adminCookie } = await login(admin)
  const publicCatalog = async () => (await server.request('/studies')).data
  const apply = () => server.request('/applications', { method: 'POST', body: application, cookie: patientCookie })
  const edit = (body, cookie = adminCookie) => server.request('/admin/studies/2', { method: 'PATCH', body, cookie })
  const remove = (body, cookie = adminCookie) => server.request('/admin/studies/2', { method: 'DELETE', body, cookie })

  const submitted = await apply()
  assert.equal(submitted.status, 201)
  const applicationId = submitted.data.application.id

  const study = (await publicCatalog()).find(item => item.id === 2)
  assert.equal(study.version, 1)
  const updatedStudy = {
    ...study, version: study.version, title: 'Community Treatment Results', studyType: study.study_type,
    status: 'Completed', topics: 'diabetes, access', methods: 'Compared two fictional visit schedules.',
    findings: 'The fictional participants had similar attendance.', paperUrl: 'https://example.com/report',
  }
  assert.equal((await edit(updatedStudy, patientCookie)).status, 403)
  assert.equal((await remove({ version: study.version, confirm: true }, patientCookie)).status, 403)
  const edited = await edit(updatedStudy)
  assert.equal(edited.status, 200)
  assert.equal(edited.data.study.version, 2)
  assert.equal(edited.data.study.status, 'Completed')
  assert.equal(edited.data.study.paperUrl, updatedStudy.paperUrl)
  assert.equal((await apply()).status, 400)
  assert.equal((await edit(updatedStudy)).status, 409)

  const restored = await edit({
    ...updatedStudy, version: 2, status: 'Recruiting', eligibility: study.eligibility,
    visits: study.visits, paperUrl: '',
  })
  assert.equal(restored.data.study.paperUrl, null)
  assert.equal((await remove({ version: 2, confirm: true })).status, 409)
  assert.equal((await remove({ version: 3 })).status, 400)
  assert.equal((await remove({ version: 3, confirm: true })).status, 204)
  assert.equal((await remove({ version: 3, confirm: true })).status, 204)
  assert.equal((await edit({ ...updatedStudy, version: 3 })).status, 404)
  assert.equal((await apply()).status, 400)

  await server.close()
  server = await runServer(file)
  assert.deepEqual((await publicCatalog()).map(item => item.id), [1, 3])
  const patientList = await server.request('/applications', { cookie: patientCookie })
  assert.equal(patientList.data.applications[0].id, applicationId)
  const decision = await server.request('/admin/applications/' + applicationId, {
    method: 'PATCH', cookie: adminCookie, body: { status: 'ineligible', expectedStatus: 'submitted' },
  })
  assert.equal(decision.status, 200)
})

test('registered volunteers have isolated applications and account status takes effect immediately', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'biobank-accounts-'))
  const file = join(directory, 'biobank.sqlite')
  let server = await runServer(file)
  t.after(async () => {
    await server.close()
    await rm(directory, { recursive: true, force: true })
  })

  const signIn = body => server.request('/session', { method: 'POST', body })
  const register = (body) => server.request('/register', { method: 'POST', body })
  const details = { username: 'Volunteer_1', password: 'Volunteer123', name: 'Fictional Volunteer' }
  assert.equal((await register({ ...details, password: 'weakpass' })).status, 400)
  const created = await register({ ...details, role: 'admin' })
  assert.equal(created.status, 201)
  assert.deepEqual(created.data.user, { username: 'volunteer_1', role: 'patient', name: details.name })
  assert.equal((await register(details)).status, 409)
  assert.equal((await signIn({ ...details, role: 'admin' })).status, 401)
  assert.equal((await server.request('/admin/users', { cookie: created.cookie })).status, 403)
  assert.equal((await server.request('/applications', {
    method: 'POST', cookie: created.cookie, body: application,
  })).status, 201)

  const originalPatient = await signIn(patient)
  assert.deepEqual((await server.request('/applications', { cookie: originalPatient.cookie })).data.applications, [])
  const staff = await signIn(admin)
  const adminUsers = (suffix, options = {}) => server.request('/admin/users' + suffix, { ...options, cookie: staff.cookie })
  const setActive = (name, active) => adminUsers('/' + name, { method: 'PATCH', body: { active } })
  assert.equal((await setActive('admin_1', false)).status, 403)
  assert.equal((await setActive('volunteer_1', false)).data.user.active, false)
  assert.equal((await server.request('/applications', { cookie: created.cookie })).status, 401)

  await server.close()
  server = await runServer(file)
  assert.equal((await signIn({ ...details, role: 'patient' })).status, 403)
  const accounts = (await adminUsers('')).data.users
  assert.deepEqual(accounts.find(account => account.username === 'volunteer_1'), { ...created.data.user, active: false })
  const reviewQueue = await server.request('/admin/applications', { cookie: staff.cookie })
  assert.equal(reviewQueue.data.applications.length, 1)

  assert.equal((await setActive('volunteer_1', true)).data.user.active, true)
  assert.equal((await server.request('/applications', { cookie: created.cookie })).status, 401)
  const newSession = await signIn({ ...details, role: 'patient' })
  assert.equal((await server.request('/applications', { cookie: newSession.cookie })).data.applications.length, 1)
})

test('Swagger describes the existing study, application and account routes', async t => {
  const server = await runServer(':memory:')
  t.after(() => server.close())
  const documentation = await server.request('/openapi.json')
  assert.equal(documentation.status, 200)
  assert.match(documentation.data.openapi, /^3\./)
  assert.ok(documentation.data.paths['/studies'].get)
  assert.ok(documentation.data.paths['/applications'].post.security)
  assert.ok(documentation.data.paths['/admin/users/{username}'].patch.security)
  assert.ok(documentation.data.paths['/register'].post.responses[201])
})
